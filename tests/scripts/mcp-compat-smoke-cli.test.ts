import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { describe, it } from "node:test";

import { eventAndProfileWrites, intakeReads, mediaWrites, reviewReads, toolsRequiring } from "../fixtures/mcp-tool-scopes";
import { hostedExpectedToolNames, smokeHostedClientMetadataDocument } from "../../scripts/smoke-vrdex-mcp-compat";

const expectedTools = [
  "search",
  "fetch",
  "vrdex_search",
  "vrdex_get_profile_media",
  "vrdex_get_profile",
  "vrdex_get_event",
  "vrdex_list_upcoming_events",
  "vrdex_get_world",
  "vrdex_list_active_worlds",
];
// Each nested list is one OAuth choice. Appending a mixed batch is the only
// contribution operation that also offers a joint grant.
type ResourceGrants = string | string[][];
const contributionWrites = [["profile:contribute"], ["assets:contribute"]];
const mediaUploads = [["assets:write"], ["assets:contribute"]];
const writeToolScopes: Record<string, ResourceGrants> = {
  ...toolsRequiring(
    "events:contribute",
    "vrdex_event_intake_draft_save",
    "vrdex_event_intake_extract",
    "vrdex_event_intake_publish",
    "vrdex_event_intake_poster_upload_begin",
    "vrdex_event_intake_poster_upload_complete",
    "vrdex_event_intake_artwork_select",
    "vrdex_event_intake_event_update",
    "vrdex_event_intake_event_retract",
  ),
  ...eventAndProfileWrites,
  vrdex_contribution_batch_create: contributionWrites,
  vrdex_contribution_batch_append: [...contributionWrites, ["assets:contribute", "profile:contribute"]],
  vrdex_contribution_batch_archive: contributionWrites,
  vrdex_contribution_item_submit: contributionWrites,
  vrdex_contribution_item_revise: contributionWrites,
  vrdex_media_upload_begin: mediaUploads,
  vrdex_media_upload_complete: mediaUploads,
  ...mediaWrites,
};

// Independent hosted contract fixture, deliberately not imported from runtime schemas.
const contributionSchemas: Record<string, Record<string, unknown>> = {
  vrdex_media_contribution_get: { inputSchema: { type: "object", additionalProperties: false, required: ["submissionId"] }, outputSchema: { required: ["submissionId", "assetId", "contributionVersion", "metadata", "canSelectPrimary", "canClearPrimary", "canProposePlacement", "canEditMetadata", "canRemove"] } },
  vrdex_media_contribution_manage: { inputSchema: { type: "object", oneOf: [
    { additionalProperties: false, required: ["submissionId", "expectedContributionVersion", "idempotencyKey", "action", "metadata"] },
    { additionalProperties: false, required: ["submissionId", "expectedContributionVersion", "idempotencyKey", "action"] },
  ] }, outputSchema: { required: ["operationId", "operationState"] } },
  vrdex_media_contribution_place: { inputSchema: { type: "object", additionalProperties: false, required: ["submissionId", "expectedContributionVersion", "idempotencyKey", "action"], properties: { action: { enum: ["select_primary", "clear_primary"] } } }, outputSchema: { required: ["operationId", "operationState"] } },
  vrdex_media_contribution_propose_placement: { inputSchema: { type: "object", additionalProperties: false, required: ["submissionId", "expectedContributionVersion", "idempotencyKey"] }, outputSchema: { required: ["operationId", "operationState"] } },
};
const expectedWriteTools = Object.keys(writeToolScopes);
const collectionReads = [["profile:contribute"], ["assets:contribute"], ["assets:review:read"]];
const ownedReadToolScopes: Record<string, ResourceGrants> = {
  ...intakeReads,
  vrdex_contribution_capacity: collectionReads,
  vrdex_contribution_status: collectionReads,
  vrdex_contribution_batch_get: collectionReads,
  vrdex_contribution_batch_items: collectionReads,
  vrdex_list_my_media_submissions: "assets:contribute",
  vrdex_list_my_profiles: "profile:read",
  vrdex_get_my_media_submission: "assets:contribute",
  ...reviewReads,
  vrdex_media_submission_get: "assets:publish",
  vrdex_media_contribution_get: "assets:contribute",
  vrdex_media_submission_preview: "assets:publish",
};
const expectedOwnedReadTools = Object.keys(ownedReadToolScopes);

function securitySchemesForTool(name: string) {
  const write = Object.hasOwn(writeToolScopes, name);
  if (!write && !Object.hasOwn(ownedReadToolScopes, name)) {
    return [{ type: "noauth" }, { scopes: ["mcp:read"], type: "oauth2" }];
  }

  const grants = write ? writeToolScopes[name] : ownedReadToolScopes[name];
  assert.ok(grants, name);
  const choices = typeof grants === "string" ? [[grants]] : grants;
  const access = write ? "mcp:write" : "mcp:read";
  return choices.map((resources) => ({ scopes: [access, ...resources], type: "oauth2" }));
}

function smokeEnv() {
  return {
    ...process.env,
    VRDEX_MCP_SMOKE_CIMD: "",
    VRDEX_MCP_SMOKE_CONTINUE_ON_FAILURE: "",
    VRDEX_MCP_SMOKE_DATA: "",
    VRDEX_MCP_SMOKE_DCR: "",
    VRDEX_MCP_SMOKE_HOSTED_ONLY: "",
    VRDEX_MCP_SMOKE_URL: "",
  };
}

function runSmoke(args: string[]) {
  return spawnSync(
    process.execPath,
    ["--import", "tsx", "scripts/smoke-vrdex-mcp-compat.ts", ...args],
    {
      cwd: process.cwd(),
      encoding: "utf8",
      env: smokeEnv(),
    },
  );
}

function runSmokeAsync(args: string[]) {
  return new Promise<{ status: number | null; stderr: string; stdout: string }>((resolve, reject) => {
    const child = spawn(
      process.execPath,
      ["--import", "tsx", "scripts/smoke-vrdex-mcp-compat.ts", ...args],
      {
        cwd: process.cwd(),
        env: smokeEnv(),
        stdio: ["ignore", "pipe", "pipe"],
      },
    );
    const stdout: Buffer[] = [];
    const stderr: Buffer[] = [];
    const timeout = setTimeout(() => {
      child.kill();
      reject(new Error("MCP smoke child process timed out."));
    }, 15_000);

    child.stdout.on("data", (chunk: Buffer) => {
      stdout.push(chunk);
    });
    child.stderr.on("data", (chunk: Buffer) => {
      stderr.push(chunk);
    });
    child.on("error", (error) => {
      clearTimeout(timeout);
      reject(error);
    });
    child.on("close", (status) => {
      clearTimeout(timeout);
      resolve({
        status,
        stderr: Buffer.concat(stderr).toString("utf8"),
        stdout: Buffer.concat(stdout).toString("utf8"),
      });
    });
  });
}

function readRequestBody(request: IncomingMessage) {
  return new Promise<string>((resolve, reject) => {
    const chunks: Buffer[] = [];

    request.on("data", (chunk: Buffer) => {
      chunks.push(chunk);
    });
    request.on("end", () => {
      resolve(Buffer.concat(chunks).toString("utf8"));
    });
    request.on("error", reject);
  });
}

function writeJson(
  response: ServerResponse,
  statusCode: number,
  body: unknown,
  headers: Record<string, string> = {},
) {
  response.writeHead(statusCode, {
    "content-type": "application/json",
    ...headers,
  });
  response.end(JSON.stringify(body));
}

type HostedFixture = {
  failure: boolean;
  extraToolName?: string;
  omittedScope?: string;
};

type HostedRequest = {
  id?: number;
  method?: string;
  params?: {
    arguments?: { id?: string; query?: string; type?: string };
    name?: string;
  };
};

const supportedScopes = [
  "mcp:read", "profile:read", "mcp:write", "assets:write", "assets:contribute",
  "assets:review:read", "assets:review:write", "assets:publish", "events:write",
  "events:contribute", "profile:write", "profile:contribute",
];

async function registerFixtureClient(request: IncomingMessage, response: ServerResponse, origin: string) {
  const registration = JSON.parse(await readRequestBody(request)) as { scope?: string };
  assert.ok(registration.scope?.split(/\s+/).includes("assets:review:read"));
  assert.ok(registration.scope?.split(/\s+/).includes("events:contribute"));
  writeJson(response, 201, {
    client_id: "vrdx_app_0123456789abcdef01234567",
    client_name: "VRDex MCP Client",
    grant_types: ["authorization_code"],
    redirect_uris: ["http://localhost:8765/callback"],
    response_types: ["code"],
    authorization_server: origin,
    resource: `${origin}/mcp`,
    scope: registration.scope,
    token_endpoint_auth_method: "none",
  });
}

function fixtureToolCall(params: HostedRequest["params"], origin: string, failure: boolean) {
  const { name, arguments: args } = params ?? {};
  if (!failure && name === "search") {
    return {
      structuredContent: {
        results: [{ id: "profile:community:afterglow", title: "Afterglow", url: `${origin}/afterglow` }],
      },
    };
  }
  if (!failure && name === "fetch") {
    return { structuredContent: { id: args?.id, text: "Title: Afterglow\nEntity type: profile" } };
  }
  // The protocol smoke sends an empty query before it checks data-backed reads.
  if (args?.query === "") {
    return { structuredContent: { query: "", results: [], type: args.type } };
  }
  if (failure) {
    return { content: [{ text: "Search backend unavailable", type: "text" }], isError: true };
  }
  if (name !== "vrdex_search") return undefined;
  return {
    structuredContent: {
      query: args?.query,
      results: [{
        entityType: "profile",
        profileType: "community",
        routePath: "/afterglow",
        score: 42,
        slug: "afterglow",
        summary: "A warm VRChat club night.",
        title: "Afterglow",
      }],
      type: args?.type,
    },
  };
}

function fixtureResult(body: HostedRequest, origin: string, fixture: HostedFixture) {
  switch (body.method) {
    case "initialize":
      return { protocolVersion: "2025-06-18", serverInfo: { name: "vrdex" } };
    case "tools/list": {
      // Both fixtures need a complete catalog so the smoke reaches the data checks.
      const names = [...expectedTools, ...expectedOwnedReadTools, ...expectedWriteTools];
      if (fixture.extraToolName) names.push(fixture.extraToolName);
      return {
        tools: names.map((name) => ({
          _meta: { securitySchemes: securitySchemesForTool(name) },
          ...contributionSchemas[name],
          name,
        })),
      };
    }
    case "tools/call":
      return fixtureToolCall(body.params, origin, fixture.failure);
    default:
      return undefined;
  }
}

async function serveFixtureMcp(
  request: IncomingMessage,
  response: ServerResponse,
  origin: string,
  fixture: HostedFixture,
) {
  if (request.headers.authorization !== undefined) {
    response.writeHead(401, {
      "www-authenticate": `Bearer resource_metadata="${origin}/.well-known/oauth-protected-resource/mcp", scope="mcp:read"`,
    });
    response.end();
    return;
  }
  const body = JSON.parse(await readRequestBody(request)) as HostedRequest;
  const result = fixtureResult(body, origin, fixture);
  if (result === undefined) {
    writeJson(response, 400, { error: "unsupported_method" });
    return;
  }
  writeJson(response, 200, { id: body.id, jsonrpc: "2.0", result });
}

function assertBoundAddress(address: AddressInfo | string | null): asserts address is AddressInfo {
  assert.equal(typeof address, "object");
  assert.notEqual(address, null);
}

async function startHostedFixture(fixture: HostedFixture) {
  const server = createServer(async (request, response) => {
    const origin = `http://${request.headers.host}`;
    const url = new URL(request.url ?? "/", origin);
    switch (`${request.method} ${url.pathname}`) {
      case "GET /.well-known/oauth-protected-resource/mcp":
        return writeJson(response, 200, {
          authorization_servers: [origin],
          resource: `${origin}/mcp`,
          scopes_supported: supportedScopes.filter((scope) => scope !== fixture.omittedScope),
        });
      case "GET /.well-known/oauth-authorization-server":
        return writeJson(response, 200, {
          authorization_endpoint: `${origin}/oauth/authorize`,
          client_id_metadata_document_supported: true,
          issuer: origin,
          protected_resources: [`${origin}/mcp`],
          registration_endpoint: `${origin}/oauth/register`,
        });
      case "POST /oauth/register":
        if (fixture.failure) return writeJson(response, 500, { error: "server_error" });
        return registerFixtureClient(request, response, origin);
      case "GET /oauth/authorize":
        if (fixture.failure) {
          response.writeHead(200, { "content-type": "text/html" });
          response.end("Authorization request failed");
        } else {
          response.writeHead(302, { location: `${origin}/sign-in?next=/oauth/authorize` });
          response.end();
        }
        return;
      case "POST /mcp":
        return serveFixtureMcp(request, response, origin, fixture);
      default:
        response.writeHead(404);
        response.end("Not found");
    }
  });

  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  assertBoundAddress(address);

  return {
    close: () =>
      new Promise<void>((resolve, reject) => {
        server.close((error) => (error ? reject(error) : resolve()));
      }),
    origin: `http://127.0.0.1:${address.port}`,
  };
}

function startHostedFailureFixture() {
  return startHostedFixture({ failure: true });
}

function startHostedSuccessFixture(extraToolName?: string, omittedScope?: string) {
  return startHostedFixture({ failure: false, extraToolName, omittedScope });
}

describe("MCP compatibility smoke CLI", () => {
  it("matches the independently classified hosted tool catalog", () => {
    assert.deepEqual(
      [...hostedExpectedToolNames].sort(),
      [...expectedTools, ...expectedOwnedReadTools, ...expectedWriteTools].sort(),
    );
  });

  it("fetches and validates the HTTPS CIMD document and authorization redirect", async () => {
    const issuer = "https://app.example.test";
    const clientId = `${issuer}/.well-known/oauth-client/vrdex-mcp-public-client`;
    const metadata = {
      authorizationEndpoint: `${issuer}/oauth/authorize`,
      issuer,
      registrationEndpoint: `${issuer}/oauth/register`,
      resource: `${issuer}/mcp`,
      scopes: ["mcp:read"],
    };
    const options = {
      clientMetadataDocument: true,
      continueOnFailure: false,
      dynamicRegistration: false,
      hostedOnly: true,
      hostedDataPublicReads: false,
      hostedSearchQuery: "club",
    };
    const run = async (status = 200, returnedId = clientId, scope = "mcp:read public:read", location = `${issuer}/sign-in?next=/oauth/authorize`) => {
      const originalFetch = globalThis.fetch;
      const results: { details: string; name: string; status: "fail" | "pass" | "skip" }[] = [];
      let requests = 0;
      globalThis.fetch = async (input, init) => {
        const url = new URL(String(input));
        requests += 1;
        if (requests === 1) {
          assert.equal(url.toString(), clientId);
          assert.deepEqual(init?.headers, { accept: "application/json" });
          return Response.json({ client_id: returnedId, scope }, { status });
        }
        assert.equal(requests, 2);
        assert.equal(url.origin + url.pathname, metadata.authorizationEndpoint);
        assert.equal(url.searchParams.get("client_id"), clientId);
        assert.equal(url.searchParams.get("scope"), "mcp:read public:read");
        assert.equal(url.searchParams.get("redirect_uri"), "http://localhost:8765/callback");
        assert.equal(url.searchParams.get("resource"), metadata.resource);
        assert.equal(init?.redirect, "manual");
        return new Response(null, { status: 302, headers: { location } });
      };
      try {
        await smokeHostedClientMetadataDocument(metadata, options, results);
        return results;
      } finally {
        globalThis.fetch = originalFetch;
      }
    };

    assert.match((await run())[0]?.details ?? "", /accepted for scopes=mcp:read public:read/);
    await assert.rejects(run(404), /expected HTTP 200, got HTTP 404/);
    await assert.rejects(run(200, `${issuer}/wrong-client`), /wrong-client/);
    await assert.rejects(run(200, clientId, "mcp:write"), /mcp:read/);
    await assert.rejects(run(200, clientId, "mcp:read public:read", "https://attacker.example/sign-in?next=/oauth/authorize"), /unexpected authentication redirect/);
  });

  it("rejects protected-resource metadata missing a classified owned-read scope before DCR", async () => {
    const fixture = await startHostedSuccessFixture(undefined, "assets:review:read");

    try {
      const result = await runSmokeAsync(["--hosted-only", "--hosted-url", `${fixture.origin}/mcp`, "--dcr"]);

      assert.equal(result.status, 1);
      assert.match(result.stderr, /metadata omits assets:review:read, required by vrdex_contribution_capacity/);
      assert.doesNotMatch(result.stdout, /Hosted Dynamic Client Registration/);
    } finally {
      await fixture.close();
    }
  });

  it("requests classified owned-read scopes during hosted DCR", async () => {
    const fixture = await startHostedSuccessFixture();

    try {
      const result = await runSmokeAsync([
        "--hosted-only",
        "--hosted-url",
        `${fixture.origin}/mcp`,
        "--dcr",
      ]);

      assert.equal(result.status, 0, result.stderr);
      assert.match(result.stdout, /\| Hosted Dynamic Client Registration \| pass \|/);
      assert.match(result.stdout, /assets:review:read/);
    } finally {
      await fixture.close();
    }
  });

  it("reports one generic local protocol smoke without claiming client compatibility", () => {
    const result = runSmoke([]);

    assert.equal(result.status, 0, result.stderr);
    const localRows = result.stdout.split(/\r?\n/).filter((line) => line.startsWith("| Local stdio MCP"));
    assert.deepEqual(localRows, [
      "| Local stdio MCP protocol | pass | stdio initialize, tool list, and all curated read tool calls passed |",
    ]);
    assert.match(result.stdout, /\| Smoke target \| Status \| Details \|/);
    assert.match(result.stdout, /\| Hosted Streamable HTTP MCP \| skip \|/);
  });

  it("can run hosted-only without the local stdio protocol smoke", () => {
    const result = runSmoke(["--hosted-only"]);

    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stdout, /Hosted Streamable HTTP MCP/);
    assert.match(result.stdout, /skip/);
    assert.doesNotMatch(result.stdout, /Local stdio MCP/);
  });

  it("exits cleanly when a hosted-only target is unreachable", () => {
    const result = runSmoke(["--hosted-only", "--hosted-url", "http://127.0.0.1:9/mcp"]);

    assert.equal(result.status, 1);
    assert.match(result.stderr, /fetch failed|bad port|ECONNREFUSED/i);
    assert.doesNotMatch(result.stderr, /Assertion failed/);
  });

  it("can keep probing hosted diagnostic checks after selected subcheck failures", async () => {
    const fixture = await startHostedFailureFixture();

    try {
      const result = await runSmokeAsync([
        "--hosted-only",
        "--hosted-url",
        `${fixture.origin}/mcp`,
        "--hosted-data",
        "--dcr",
        "--cimd",
        "--continue-on-failure",
      ]);

      assert.equal(result.status, 1);
      assert.match(result.stdout, /\| Hosted data-backed public read tool call \| fail \|/);
      assert.match(result.stdout, /\| Hosted OpenAI-compatible search\/fetch \| fail \|/);
      assert.match(result.stdout, /Search backend unavailable/);
      assert.match(result.stdout, /\| Hosted OAuth metadata \| pass \|/);
      assert.match(result.stdout, /\| Hosted Dynamic Client Registration \| fail \|/);
      assert.match(result.stdout, /expected HTTP 201, got HTTP 500/);
      assert.match(result.stdout, /\| Hosted Client ID Metadata Document \| skip \|/);
      assert.match(result.stdout, /Client ID Metadata Document client ids require HTTPS issuer URLs/);
      assert.match(
        result.stderr,
        /Hosted MCP smoke failed: Hosted data-backed public read tool call, Hosted OpenAI-compatible search\/fetch/,
      );
    } finally {
      await fixture.close();
    }
  });

  it("requires hosted data-backed OpenAI search and fetch aliases", async () => {
    const fixture = await startHostedSuccessFixture();

    try {
      const result = await runSmokeAsync([
        "--hosted-only",
        "--hosted-url",
        `${fixture.origin}/mcp`,
        "--hosted-data",
        "--hosted-query",
        "afterglow",
      ]);

      assert.equal(result.status, 0, result.stderr);
      assert.match(result.stdout, /\| Hosted data-backed public read tool call \| pass \|/);
      assert.match(result.stdout, /\| Hosted OpenAI-compatible search\/fetch \| pass \|/);
      assert.match(result.stdout, /query="afterglow"/);
      assert.match(result.stdout, /id=profile:community:afterglow/);
    } finally {
      await fixture.close();
    }
  });

  it("rejects an unclassified hosted tool even when it advertises public-read metadata", async () => {
    const fixture = await startHostedSuccessFixture("vrdex_future_private_read");

    try {
      const result = await runSmokeAsync(["--hosted-only", "--hosted-url", `${fixture.origin}/mcp`]);

      assert.equal(result.status, 1);
      assert.match(result.stderr, /Hosted tool vrdex_future_private_read is unclassified/);
    } finally {
      await fixture.close();
    }
  });
});

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { listenOnLoopback, readRequestBody, runSmokeChild, writeJson as sendJson } from "./_mcp-smoke-cli";
import { once } from "node:events";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type RequestListener, type ServerResponse } from "node:http";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, it } from "node:test";

function smokeEnv(env: NodeJS.ProcessEnv) {
  return {
    ...process.env,
    OPENAI_API_KEY: "",
    VRDEX_MCP_OAUTH_CLIENT_ID: "",
    VRDEX_MCP_OAUTH_CLIENT_SECRET: "",
    VRDEX_OPENAI_MCP_OAUTH_CLIENT_ID: "",
    VRDEX_OPENAI_MCP_OAUTH_CLIENT_SECRET: "",
    VRDEX_OPENAI_MCP_OAUTH_TOKEN: "",
    ...env,
  };
}

function runOpenAiSmoke(args: string[], env: NodeJS.ProcessEnv = {}) {
  return spawnSync(process.execPath, ["--import", "tsx", "scripts/smoke-openai-mcp-client.ts", "--", ...args], {
    cwd: process.cwd(),
    encoding: "utf8",
    env: smokeEnv(env),
    timeout: 20_000,
  });
}

function writeJson(response: ServerResponse, status: number, body: unknown) {
  sendJson(response, status, body, { connection: "close" });
}

async function startHostedMcpFixture(options: {
  oauthToken?: string;
  searchToolError?: boolean;
  tools?: string[];
} = {}) {
  const tools = options.tools ?? ["search", "fetch", "vrdex_search"];
  let tokenAuthorization: string | undefined;
  const server = createServer(async (request, response) => {
    if (request.url === "/oauth/token" && request.method === "POST" && options.oauthToken !== undefined) {
      tokenAuthorization = request.headers.authorization;
      writeJson(response, 200, {
        access_token: options.oauthToken,
        expires_in: 300,
        scope: "public:read mcp:read",
        token_type: "Bearer",
      });
      return;
    }

    if (request.url !== "/mcp" || request.method !== "POST") {
      response.writeHead(404, { connection: "close" });
      response.end("Not found");
      return;
    }

    const body = JSON.parse(await readRequestBody(request)) as {
      id?: number;
      method?: string;
      params?: {
        name?: string;
      };
    };

    if (body.method === "initialize") {
      writeJson(response, 200, {
        id: body.id,
        jsonrpc: "2.0",
        result: { protocolVersion: "2025-06-18", serverInfo: { name: "vrdex" } },
      });
      return;
    }

    if (body.method === "tools/list") {
      writeJson(response, 200, {
        id: body.id,
        jsonrpc: "2.0",
        result: { tools: tools.map((name) => ({ name })) },
      });
      return;
    }

    if (body.method === "tools/call" && body.params?.name === "search") {
      if (options.searchToolError) {
        writeJson(response, 200, {
          id: body.id,
          jsonrpc: "2.0",
          result: {
            content: [{ text: "Search backend unavailable", type: "text" }],
            isError: true,
          },
        });
        return;
      }

      writeJson(response, 200, {
        id: body.id,
        jsonrpc: "2.0",
        result: {
          structuredContent: {
            results: [
              {
                id: "event:club-night",
                title: "Club Night",
                url: "https://staging.vrdex.net/e/club-night",
              },
            ],
          },
        },
      });
      return;
    }

    if (body.method === "tools/call" && body.params?.name === "fetch") {
      writeJson(response, 200, {
        id: body.id,
        jsonrpc: "2.0",
        result: {
          structuredContent: {
            id: "event:club-night",
            metadata: { entityType: "event", slug: "club-night" },
            text: "Title: Club Night\nEntity type: event",
            title: "Club Night",
            url: "https://staging.vrdex.net/e/club-night",
          },
        },
      });
      return;
    }

    writeJson(response, 400, { error: "unsupported_method" });
  });

  const { close, origin } = await listenOnLoopback(server);
  return {
    close,
    tokenAuthorization: () => tokenAuthorization,
    url: origin + "/mcp",
  };
}

function successResponse() {
  return {
    output: [
      {
        arguments: JSON.stringify({ query: "club" }),
        name: "search",
        output: JSON.stringify({
          results: [{ id: "event:club-night", title: "Club Night", url: "https://staging.vrdex.net/e/club-night" }],
        }),
        type: "mcp_call",
      },
      {
        arguments: JSON.stringify({ id: "event:club-night" }),
        name: "fetch",
        output: JSON.stringify({
          id: "event:club-night",
          metadata: { entityType: "event", slug: "club-night" },
          text: "Title: Club Night\\nEntity type: event",
          title: "Club Night",
          url: "https://staging.vrdex.net/e/club-night",
        }),
        type: "mcp_call",
      },
      {
        content: [{ text: "openai-mcp-ok", type: "output_text" }],
        role: "assistant",
        type: "message",
      },
    ],
    output_text: "openai-mcp-ok",
  };
}

type HostedFixture = Awaited<ReturnType<typeof startHostedMcpFixture>>;

async function runHostedSmoke(
  mcpFixture: HostedFixture,
  handler: RequestListener,
  env: NodeJS.ProcessEnv,
  { hostedUrl = mcpFixture.url, extraArgs = [] }: { hostedUrl?: string; extraArgs?: string[] } = {},
) {
  const server = createServer(handler);
  server.listen(0, "127.0.0.1");
  await once(server, "listening");

  try {
    const address = server.address();

    assert.ok(address !== null && typeof address === "object");

    return await runSmokeChild(
      [
        "scripts/smoke-openai-mcp-client.ts", "--",
        "--hosted-url", hostedUrl, "--hosted-data",
        "--endpoint", `http://127.0.0.1:${address.port}/v1/responses`,
        ...extraArgs,
      ],
      smokeEnv(env),
      20_000,
      "OpenAI MCP smoke",
    );
  } finally {
    await mcpFixture.close();
    await new Promise<void>((resolve, reject) => {
      server.close((error) => (error ? reject(error) : resolve()));
    });
  }
}

async function runBlockedSmoke(mcpFixture: HostedFixture, env: NodeJS.ProcessEnv) {
  let openAiRequests = 0;
  const result = await runHostedSmoke(mcpFixture, (_request, response) => {
    openAiRequests += 1;
    writeJson(response, 200, { output_text: "should-not-run" });
  }, env);
  return { result, openAiRequests };
}

describe("OpenAI Responses API MCP smoke harness", () => {
  it("fails closed when no OpenAI API key is available", () => {
    const result = runOpenAiSmoke([
      "--hosted-url",
      "https://staging.vrdex.net/mcp",
      "--hosted-data",
    ]);

    assert.equal(result.status, 1);
    assert.match(result.stderr, /OPENAI_API_KEY is required/);
    assert.doesNotMatch(result.stderr, /Bearer /);
  });

  it("accepts a fixture-backed MCP tool call response for tests", () => {
    const tempDir = mkdtempSync(path.join(tmpdir(), "vrdex-openai-mcp-test-"));
    const fixturePath = path.join(tempDir, "responses.json");

    try {
      writeFileSync(
        fixturePath,
        JSON.stringify(successResponse()),
        "utf8",
      );

      const result = runOpenAiSmoke([
        "--hosted-url",
        "https://staging.vrdex.net/mcp",
        "--hosted-data",
        "--fixture",
        fixturePath,
      ]);

      assert.equal(result.status, 0, result.stderr);
      assert.match(result.stdout, /OpenAI Responses API hosted anonymous MCP \| pass/);
      assert.match(result.stdout, /ChatGPT app hosted MCP \| skip/);
      assert.match(result.stdout, /query="club", type=all, limit=1/);
    } finally {
      rmSync(tempDir, { force: true, recursive: true });
    }
  });

  it("reports assertion failures without a process abort", () => {
    const tempDir = mkdtempSync(path.join(tmpdir(), "vrdex-openai-mcp-test-"));
    const fixturePath = path.join(tempDir, "responses.json");

    try {
      writeFileSync(
        fixturePath,
        JSON.stringify({
          output: [
            {
              content: [{ text: "not-ok", type: "output_text" }],
              role: "assistant",
              type: "message",
            },
          ],
        }),
        "utf8",
      );

      const result = runOpenAiSmoke([
        "--hosted-url",
        "https://staging.vrdex.net/mcp",
        "--hosted-data",
        "--fixture",
        fixturePath,
      ]);

      assert.equal(result.status, 1);
      assert.match(result.stderr, /OpenAI response did not include a search MCP tool call/);
      assert.doesNotMatch(result.stderr, /Assertion failed/);
    } finally {
      rmSync(tempDir, { force: true, recursive: true });
    }
  });

  it("uses gpt-5.6-luna as the default live smoke model", async () => {
    const mcpFixture = await startHostedMcpFixture();
    let requestBody: Record<string, unknown> | undefined;
    const result = await runHostedSmoke(mcpFixture, async (request, response) => {
      requestBody = JSON.parse(await readRequestBody(request)) as Record<string, unknown>;
      writeJson(response, 200, successResponse());
    }, { OPENAI_API_KEY: "test-key" }, { hostedUrl: new URL(mcpFixture.url).origin });

    assert.equal(result.status, 0, result.stderr);
    assert.equal(requestBody?.model, "gpt-5.6-luna");
    const tools = requestBody?.tools as Array<Record<string, unknown>>;

    assert.equal(tools[0]?.authorization, undefined);
    assert.equal(tools[0]?.server_url, mcpFixture.url);
    assert.match(result.stdout, /gpt-5\.6-luna called search and fetch/);
  });

  it("mints and forwards a hosted MCP OAuth token without printing credentials", async () => {
    const mcpFixture = await startHostedMcpFixture({ oauthToken: "oauth-access-token" });
    let requestBody: Record<string, unknown> | undefined;
    const result = await runHostedSmoke(mcpFixture, async (request, response) => {
      requestBody = JSON.parse(await readRequestBody(request)) as Record<string, unknown>;
      writeJson(response, 200, {
        output: [
          { arguments: JSON.stringify({ query: "club" }), name: "search", output: JSON.stringify({ results: [{ id: "event:club-night" }] }), type: "mcp_call" },
          { arguments: JSON.stringify({ id: "event:club-night" }), name: "fetch", output: JSON.stringify({ text: "Title: Club Night" }), type: "mcp_call" },
          { content: [{ text: "openai-mcp-ok", type: "output_text" }], role: "assistant", type: "message" },
        ],
        output_text: "openai-mcp-ok",
      });
    }, {
      OPENAI_API_KEY: "test-api-key",
      VRDEX_MCP_OAUTH_CLIENT_ID: "oauth-client-id",
      VRDEX_MCP_OAUTH_CLIENT_SECRET: "oauth-client-secret",
    });

    assert.equal(result.status, 0, result.stderr);
    const tools = requestBody?.tools as Array<Record<string, unknown>>;

    assert.equal(tools[0]?.authorization, "oauth-access-token");
    assert.equal(mcpFixture.tokenAuthorization(), `Basic ${Buffer.from("oauth-client-id:oauth-client-secret").toString("base64")}`);
    assert.match(result.stdout, /OpenAI Responses API hosted OAuth MCP \| pass/);
    assert.doesNotMatch(`${result.stdout}\n${result.stderr}`, /test-api-key|oauth-client-secret|oauth-access-token/);
  });

  it("fails closed on partial hosted MCP OAuth client credentials", async () => {
    const mcpFixture = await startHostedMcpFixture();
    const { result, openAiRequests } = await runBlockedSmoke(mcpFixture, {
      OPENAI_API_KEY: "test-api-key",
      VRDEX_MCP_OAUTH_CLIENT_ID: "oauth-client-id",
    });

    assert.equal(result.status, 1);
    assert.equal(openAiRequests, 0);
    assert.match(result.stderr, /OAuth client secret is required/);
    assert.doesNotMatch(result.stderr, /test-api-key|oauth-client-id/);
  });

  it("redacts provider and OAuth credentials from Responses API errors", async () => {
    const mcpFixture = await startHostedMcpFixture();
    const result = await runHostedSmoke(mcpFixture, (_request, response) => {
      writeJson(response, 500, { error: "test-api-key oauth-client-secret oauth-access-token Authorization: Bearer oauth-access-token" });
    }, {
      OPENAI_API_KEY: "test-api-key",
      VRDEX_MCP_OAUTH_CLIENT_SECRET: "oauth-client-secret",
      VRDEX_OPENAI_MCP_OAUTH_TOKEN: "oauth-access-token",
    });

    assert.equal(result.status, 1);
    assert.match(result.stderr, /REDACTED_API_KEY/);
    assert.match(result.stderr, /REDACTED_CLIENT_SECRET/);
    assert.match(result.stderr, /REDACTED_OAUTH_TOKEN|Authorization: Bearer \[REDACTED\]/);
    assert.doesNotMatch(result.stderr, /test-api-key|oauth-client-secret|oauth-access-token/);
  });

  it("fails bounded live requests with a clear timeout message", async () => {
    const mcpFixture = await startHostedMcpFixture();
    const result = await runHostedSmoke(mcpFixture, (_request, _response) => {
      // Hold the socket open so the child process must rely on its request timeout.
    }, { OPENAI_API_KEY: "test-key" }, { extraArgs: ["--request-timeout-ms", "1000"] });

    assert.equal(result.status, 1);
    assert.match(result.stderr, /timed out after 1000ms/);
    assert.doesNotMatch(result.stderr, /test-key/);
    assert.doesNotMatch(result.stderr, /Bearer /);
  });

  it("fails before calling OpenAI when hosted search and fetch tools are missing", async () => {
    const mcpFixture = await startHostedMcpFixture({ tools: ["vrdex_search"] });
    const { result, openAiRequests } = await runBlockedSmoke(mcpFixture, { OPENAI_API_KEY: "test-key" });

    assert.equal(result.status, 1);
    assert.equal(openAiRequests, 0);
    assert.match(result.stderr, /does not expose OpenAI-compatible search, fetch tool\(s\)/);
    assert.doesNotMatch(result.stderr, /test-key/);
  });

  it("fails before calling OpenAI when hosted data-backed search returns a tool error", async () => {
    const mcpFixture = await startHostedMcpFixture({ searchToolError: true });
    const { result, openAiRequests } = await runBlockedSmoke(mcpFixture, { OPENAI_API_KEY: "test-key" });

    assert.equal(result.status, 1);
    assert.equal(openAiRequests, 0);
    assert.match(result.stderr, /OpenAI hosted MCP preflight search failed/);
    assert.match(result.stderr, /Search backend unavailable/);
    assert.doesNotMatch(result.stderr, /test-key/);
  });
});

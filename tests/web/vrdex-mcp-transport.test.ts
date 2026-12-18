import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { jsonBodyFromProbe, runMcpProbe } from "./_vrdexMcpFixture";

describe("VRDex MCP server", () => {
  it("extracts accepted curated tool calls for durable invocation counts", () => {
    const output = runMcpProbe(`
      import {
        acceptedMcpRouteClassForRequest,
        mcpToolCallNamesFromPayload,
        mcpToolCallNamesFromRequest,
      } from "./apps/web/src/lib/server/vrdex-mcp.ts";

      const payloadNames = mcpToolCallNamesFromPayload([
        {
          jsonrpc: "2.0",
          id: 1,
          method: "tools/call",
          params: {
            name: "search",
            arguments: { query: "club" },
          },
        },
        {
          jsonrpc: "2.0",
          id: 2,
          method: "tools/list",
          params: {},
        },
        {
          jsonrpc: "2.0",
          id: 3,
          method: "tools/call",
          params: {
            name: "unknown_tool",
            arguments: {},
          },
        },
        {
          jsonrpc: "2.0",
          id: 5,
          method: "tools/call",
          params: {
            name: "fetch",
            arguments: { id: "profile:community:afterglow" },
          },
        },
        {
          jsonrpc: "2.0",
          id: 6,
          method: "tools/call",
          params: {
            name: "vrdex_get_world",
            arguments: { slug: "world" },
          },
        },
      ]);
      const requestNames = await mcpToolCallNamesFromRequest(new Request("https://app.example.test/mcp", {
        method: "POST",
        headers: {
          "content-type": "application/json",
        },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 7,
          method: "tools/call",
          params: {
            name: "vrdex_list_active_worlds",
            arguments: {},
          },
        }),
      }));
      const malformedNames = await mcpToolCallNamesFromRequest(new Request("https://app.example.test/mcp", {
        method: "POST",
        body: "{",
      }));
      const anonymousRouteClass = acceptedMcpRouteClassForRequest(new Request("https://app.example.test/mcp"));
      const authenticatedRouteClass = acceptedMcpRouteClassForRequest(new Request("https://app.example.test/mcp", {
        headers: {
          authorization: "Bearer test",
        },
      }));

      console.log(JSON.stringify({
        payloadNames,
        requestNames,
        malformedNames,
        anonymousRouteClass,
        authenticatedRouteClass,
      }));
    `);
    const result = JSON.parse(output) as {
      anonymousRouteClass: string;
      authenticatedRouteClass: string;
      malformedNames: string[];
      payloadNames: string[];
      requestNames: string[];
    };

    assert.deepEqual(result.payloadNames, ["search", "fetch", "vrdex_get_world",
    ]);
    assert.deepEqual(result.requestNames, ["vrdex_list_active_worlds"]);
    assert.deepEqual(result.malformedNames, []);
    assert.equal(result.anonymousRouteClass, "anonymous_mcp_public_read");
    assert.equal(result.authenticatedRouteClass, "authenticated_mcp");
  });

  it("rejects declared oversized MCP bodies before parsing", () => {
    const output = runMcpProbe(`
      import { authorizeHostedMcpRequest } from "./apps/web/src/lib/server/vrdex-mcp.ts";

      let rateLimitChecks = 0;
      const authorization = await authorizeHostedMcpRequest(new Request("https://app.example.test/mcp", {
        method: "POST",
        headers: {
          "content-length": String(1024 * 1024 + 1),
          "content-type": "application/json",
        },
        body: "{}",
      }), {
        checkRateLimit: async () => {
          rateLimitChecks += 1;
          return {
            allowed: true,
            key: "test:oversized",
            limit: 60,
            remaining: 59,
            resetAt: Date.now() + 60_000,
            retryAfterSeconds: 60,
          };
        },
      });

      console.log(authorization.response?.status);
      console.log(await authorization.response?.text());
      console.log(\`RATE_LIMIT_CHECKS=\${rateLimitChecks}\`);
    `);

    assert.match(output, /^413/m);
    assert.match(output, /MCP request body exceeds the 1 MiB limit/);
    assert.match(output, /RATE_LIMIT_CHECKS=1/);
  });

  it("returns OAuth discovery details for malformed bearer tokens", () => {
    const output = runMcpProbe(`
      import { rejectInvalidOrRateLimitedMcpRequest } from "./apps/web/src/lib/server/vrdex-mcp.ts";

      const response = await rejectInvalidOrRateLimitedMcpRequest(new Request("https://app.example.test/mcp", {
        headers: {
          authorization: "Bearer not-a-jwt",
        },
      }));

      console.log(response?.status);
      console.log(response?.headers.get("www-authenticate"));
      console.log(await response?.text());
    `);

    assert.match(output, /^401/m);
    assert.match(
      output,
      /Bearer resource_metadata="https:\/\/app\.example\.test\/\.well-known\/oauth-protected-resource\/mcp", scope="mcp:read", error="invalid_token"/,
    );
    assert.match(output, /OAuth bearer token is invalid/);
  });

  it("charges invalid bearer authentication to the anonymous MCP IP bucket", () => {
    const output = runMcpProbe(`
      import assert from "node:assert/strict";
      import { rejectInvalidOrRateLimitedMcpRequest } from "./apps/web/src/lib/server/vrdex-mcp.ts";

      process.env.VERCEL = "1";
      process.env.VERCEL_ENV = "preview";
      process.env.VRDEX_DEPLOYMENT_ENV = "preview";
      process.env.VRDEX_RATE_LIMIT_STORE = "memory";
      process.env.VRDEX_RATE_LIMIT_REDIS_PREFIX = "vrdex:test:mcp-failed-auth";

      function request() {
        return new Request("https://app.example.test/mcp", {
          headers: {
            authorization: "Bearer not-a-jwt",
            "x-vercel-forwarded-for": "203.0.113.46",
          },
        });
      }

      for (let attempt = 0; attempt < 60; attempt += 1) {
        const response = await rejectInvalidOrRateLimitedMcpRequest(request());
        assert.equal(response?.status, 401);
      }

      const blocked = await rejectInvalidOrRateLimitedMcpRequest(request());
      console.log(blocked?.status);
      console.log(blocked?.headers.get("ratelimit-limit"));
      console.log(await blocked?.text());
    `);

    assert.match(output, /^429/m);
    assert.match(output, /^60$/m);
    assert.match(output, /MCP rate limit exceeded/);
  });

  it("returns insufficient-scope challenges for valid MCP-resource tokens without mcp:read", () => {
    const output = runMcpProbe(`
      import { generateKeyPairSync } from "node:crypto";
      import { createOAuthAccessTokenId, signOAuthAccessToken } from "./apps/web/src/lib/server/oauth-jwt.ts";
      import { rejectInvalidOrRateLimitedMcpRequest } from "./apps/web/src/lib/server/vrdex-mcp.ts";

      const { privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
      process.env.VRDEX_OAUTH_ACCESS_TOKEN_SIGNING_KEY = privateKey.export({ format: "pem", type: "pkcs8" }).toString();
      process.env.VRDEX_OAUTH_ACCESS_TOKEN_SIGNING_KID = "test-key";

      const accessToken = signOAuthAccessToken({
        aud: "https://app.example.test/mcp",
        client_id: "vrdx_app_0123456789abcdef01234567",
        exp: Math.floor((Date.now() + 60_000) / 1000),
        iat: Math.floor(Date.now() / 1000),
        iss: "https://app.example.test",
        jti: createOAuthAccessTokenId(),
        scope: "public:read",
        sub: "user_123",
      });
      const response = await rejectInvalidOrRateLimitedMcpRequest(new Request("https://app.example.test/mcp", {
        headers: {
          authorization: \`Bearer \${accessToken}\`,
        },
      }));

      console.log(response?.status);
      console.log(response?.headers.get("www-authenticate"));
      console.log(await response?.text());
    `);

    assert.match(output, /^403/m);
    assert.match(
      output,
      /Bearer resource_metadata="https:\/\/app\.example\.test\/\.well-known\/oauth-protected-resource\/mcp", scope="mcp:read", error="insufficient_scope"/,
    );
    assert.match(output, /OAuth bearer token scope is insufficient/);
  });
});

it("keeps stable modern and legacy transport behavior isolated per request", () => {
  const output = runMcpProbe(`
    import assert from "node:assert/strict";
    import { createVrdexMcpHandler } from "./apps/web/src/lib/server/vrdex-mcp.ts";
    const owners = [];
    const handler = createVrdexMcpHandler({
      adminConvex: {
        mutation: async () => ({}),
        query: async (_fn, args) => {
          owners.push(args.ownerUserId);
          return [{ id: "profile_" + args.ownerUserId, slug: args.ownerUserId,
            profileType: "person", displayName: args.ownerUserId,
            claimState: "claimed_verified", publicationState: "draft_private",
            publicSurfacingState: "opted_out", creationSource: "community", updatedAt: 7 }];
        },
      },
    });
    const version = "2026-07-28";
    let id = 0;
    async function request(method, params = {}, modern = true, authInfo, contentType = "application/json") {
      const headers = { accept: "application/json, text/event-stream" };
      if (contentType !== null) headers["content-type"] = contentType;
      if (modern) { headers["mcp-protocol-version"] = version; headers["mcp-method"] = method; if (params.name) headers["mcp-name"] = params.name; }
      const inbound = new Request("https://app.example.test/mcp", {
        method: "POST", headers,
        body: JSON.stringify({ jsonrpc: "2.0", id: ++id, method, params: {
          ...params,
          ...(modern ? { _meta: { "io.modelcontextprotocol/protocolVersion": version,
            "io.modelcontextprotocol/clientCapabilities": {} } } : {}),
        } }),
      });
      if (contentType === null) inbound.headers.delete("content-type");
      const response = await handler.fetch(inbound, authInfo === undefined ? undefined : { authInfo });
      const text = await response.text();
      const data = text.split(/\\r?\\n/).find(line => line.startsWith("data: "))?.slice(6) ?? text;
      return { status: response.status, body: JSON.parse(data) };
    }
    function principal(userId, scopes = ["mcp:read", "profile:read"]) {
      return { token: "fixture", clientId: "fixture-client", scopes,
        resource: new URL("https://app.example.test/mcp"),
        extra: { userId, subjectType: "user", requestId: userId, tokenId: userId } };
    }
    try {
      const discovered = await request("server/discover");
      assert.equal(discovered.status, 200, JSON.stringify(discovered.body));
      assert.equal(discovered.body.result._meta["io.modelcontextprotocol/serverInfo"].name, "vrdex");
      assert.equal(discovered.body.result.serverInfo, undefined);
      const initialized = await request("initialize", { protocolVersion: "2025-06-18",
        capabilities: {}, clientInfo: { name: "fixture", version: "1" } }, false);
      assert.equal(initialized.body.result.serverInfo.name, "vrdex");
      for (const modern of [false, true]) {
        const listed = await request("tools/list", {}, modern);
        assert.equal(listed.status, 200);
        assert.ok(listed.body.result.tools.some(tool => tool.name === "vrdex_list_my_profiles"));
        for (const userId of ["owner-a", "owner-b"]) {
          const called = await request("tools/call", { name: "vrdex_list_my_profiles", arguments: {} }, modern, principal(userId));
          assert.equal(called.status, 200, JSON.stringify(called.body));
          assert.equal(called.body.result.isError, undefined);
          assert.match(JSON.stringify(called.body.result.structuredContent), new RegExp(userId));
          assert.doesNotMatch(JSON.stringify(called.body.result), new RegExp(userId === "owner-a" ? "owner-b" : "owner-a"));
        }
        for (const authInfo of [principal("denied", ["mcp:read"]), undefined]) {
          const rejected = await request("tools/call", { name: "vrdex_list_my_profiles", arguments: {} }, modern, authInfo);
          assert.equal(rejected.body.result.isError, true);
          assert.doesNotMatch(JSON.stringify(rejected.body.result), /owner-a|owner-b/);
        }
      }
      assert.deepEqual(owners, ["owner-a", "owner-b", "owner-a", "owner-b"]);
      for (const contentType of [null, "text/plain", 'text/plain; note="application/json"']) {
        const rejected = await request("tools/list", {}, true, undefined, contentType);
        assert.equal(rejected.status, 415);
      }
      assert.equal((await request("tools/list", {}, true, undefined, "application/json; charset=utf-8")).status, 200);
      console.log("stable transport verified");
    } finally {
      await handler.close();
    }
  `);
  assert.match(output, /stable transport verified/);
});
it("allows stable browser headers in the hosted OPTIONS response", () => {
  const output = runMcpProbe(`
    import assert from "node:assert/strict";
    import { OPTIONS } from "./apps/web/src/app/mcp/route.ts";
    const response = OPTIONS();
    assert.equal(response.status, 204);
    const allowed = response.headers.get("access-control-allow-headers").split(",").map(value => value.trim());
    for (const header of ["mcp-method", "mcp-name", "mcp-protocol-version", "authorization", "content-type"]) {
      assert.ok(allowed.includes(header), header);
    }
    console.log("preflight verified");
  `);
  assert.match(output, /preflight verified/);
});

it("does not record tool reads rejected by the HTTP transport", () => {
  const output = runMcpProbe(`
    import assert from "node:assert/strict";
    import { recordAcceptedMcpToolInvocations } from "./apps/web/src/lib/server/vrdex-mcp.ts";
    for (const status of [400, 406, 415]) {
      const request = new Request("https://app.example.test/mcp", {
        method: "POST", headers: { "content-type": "application/json" },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call",
          params: { name: "vrdex_get_world", arguments: { slug: "fixture" } } }),
      });
      assert.deepEqual(await recordAcceptedMcpToolInvocations(request, new Response(null, { status })), { recorded: 0 });
      assert.equal(request.bodyUsed, false, "Rejected transport responses must not reach the recorder body parser");
    }
    console.log("rejected reads not recorded");
  `);
  assert.match(output, /rejected reads not recorded/);
});
it("advertises bounded private collection companions and no seed operator methods",()=>{
 const output=runMcpProbe(`
 import {createVrdexMcpHandler} from "./apps/web/src/lib/server/vrdex-mcp.ts";
 const handler=createVrdexMcpHandler();const response=await handler.fetch(new Request("http://localhost:3000/mcp",{method:"POST",headers:{accept:"application/json, text/event-stream","content-type":"application/json"},body:JSON.stringify({jsonrpc:"2.0",id:1,method:"tools/list",params:{}})}));console.log(await response.text());
 `);
 const tools=jsonBodyFromProbe(output).result?.tools??[];
 const batchTools=tools.filter((t) =>t.name?.startsWith("vrdex_contribution_"),
  );assert.equal(batchTools.length,9);
 for(const name of ["vrdex_contribution_capacity_request","vrdex_contribution_capacity_requests"])assert.equal(tools.some(tool=>tool.name===name),false,name);
 for(const tool of batchTools){const meta=tool._meta as {securitySchemes:{type:string;scopes:string[]}[]};assert.ok(meta.securitySchemes.every((s) =>s.type==="oauth2"));assert.ok(meta.securitySchemes.every((s) =>s.scopes.some(
          (scope) =>scope.includes(":contribute")||scope==="assets:review:read",
        ),
      ),
    );}
  assert.equal(tools.some((t) =>/seed.*(publish|import)/i.test(t.name??"")),false,
   );
});

import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { runMcpProbe } from "./_vrdexMcpFixture";

describe("VRDex MCP server", () => {
  it("challenges anonymous hosted writes with the exact write scopes", () => {
    const output = runMcpProbe(`
      import { authorizeHostedMcpRequest } from "./apps/web/src/lib/server/vrdex-mcp.ts";

      const authorization = await authorizeHostedMcpRequest(new Request("https://app.example.test/mcp", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 1,
          method: "tools/call",
          params: {
            name: "vrdex_event_create",
            arguments: { idempotencyKey: "test-key-123" },
          },
        }),
      }));

      console.log(authorization.response?.status);
      console.log(authorization.response?.headers.get("www-authenticate"));
      console.log(await authorization.response?.text());
    `);

    assert.match(output, /^401/m);
    assert.match(output, /scope="mcp:write events:write"/);
    assert.match(output, /OAuth bearer token is required for hosted MCP writes/);
  });

  it("offers an explicit OAuth bootstrap without disabling canonical anonymous reads", () => {
    const output = runMcpProbe(`
      import { authorizeHostedMcpRequest } from "./apps/web/src/lib/server/vrdex-mcp.ts";

      const body = JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "initialize",
        params: {
          capabilities: {},
          clientInfo: { name: "compatibility-test", version: "1.0.0" },
          protocolVersion: "2025-11-25",
        },
      });
      const canonical = await authorizeHostedMcpRequest(new Request("https://app.example.test/mcp", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body,
      }));
      const explicit = await authorizeHostedMcpRequest(new Request(
        "https://app.example.test/mcp?auth=required",
        {
          method: "POST",
          headers: { "content-type": "application/json" },
          body,
        },
      ));

      console.log(JSON.stringify({
        canonical: {
          response: canonical.response,
          routeClass: canonical.routeClass,
        },
        explicit: {
          status: explicit.response?.status,
          challenge: explicit.response?.headers.get("www-authenticate"),
          routeClass: explicit.routeClass,
        },
      }));
    `);
    const result = JSON.parse(output) as {
      canonical: { response: null; routeClass: string };
      explicit: { challenge: string; routeClass: string; status: number };
    };

    assert.equal(result.canonical.response, null);
    assert.equal(result.canonical.routeClass, "anonymous_mcp_public_read");
    assert.equal(result.explicit.status, 401);
    assert.equal(result.explicit.routeClass, "anonymous_mcp_public_read");
    assert.match(result.explicit.challenge, /scope="mcp:read"/);
    assert.match(
      result.explicit.challenge,
      /resource_metadata="https:\/\/app\.example\.test\/\.well-known\/oauth-protected-resource\/mcp"/,
    );
  });

  it("returns an authoritative 403 challenge before dispatch for under-scoped write tokens", () => {
    const output = runMcpProbe(`
      import { generateKeyPairSync } from "node:crypto";
      import { createOAuthAccessTokenId, signOAuthAccessToken } from "./apps/web/src/lib/server/oauth-jwt.ts";
      import { authorizeHostedMcpRequest } from "./apps/web/src/lib/server/vrdex-mcp.ts";

      const { privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
      process.env.VRDEX_OAUTH_ACCESS_TOKEN_SIGNING_KEY =
        privateKey.export({ format: "pem", type: "pkcs8" }).toString();
      process.env.VRDEX_OAUTH_ACCESS_TOKEN_SIGNING_KID = "test-key";
      const accessToken = signOAuthAccessToken({
        aud: "https://app.example.test/mcp",
        client_id: "vrdx_app_0123456789abcdef01234567",
        exp: Math.floor((Date.now() + 60_000) / 1000),
        iat: Math.floor(Date.now() / 1000),
        iss: "https://app.example.test",
        jti: createOAuthAccessTokenId(),
        scope: "mcp:read",
        sub: "user_123",
      });
      const authorization = await authorizeHostedMcpRequest(new Request("https://app.example.test/mcp", {
        method: "POST",
        headers: {
          authorization: \`Bearer \${accessToken}\`,
          "content-type": "application/json",
        },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 2,
          method: "tools/call",
          params: {
            name: "vrdex_event_update",
            arguments: { idempotencyKey: "test-key-123", slug: "event", update: {} },
          },
        }),
      }));

      console.log(authorization.response?.status);
      console.log(authorization.response?.headers.get("www-authenticate"));
      console.log(await authorization.response?.text());
    `);

    assert.match(output, /^403/m);
    assert.match(output, /scope="mcp:write events:write"/);
    assert.match(output, /error="insufficient_scope"/);
  });

  it("challenges an owned-inventory read before dispatch, not inside the tool", () => {
    const output = runMcpProbe(`
      import { generateKeyPairSync } from "node:crypto";
      import { createOAuthAccessTokenId, signOAuthAccessToken } from "./apps/web/src/lib/server/oauth-jwt.ts";
      import { authorizeHostedMcpRequest } from "./apps/web/src/lib/server/vrdex-mcp.ts";

      const { privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
      process.env.VRDEX_OAUTH_ACCESS_TOKEN_SIGNING_KEY =
        privateKey.export({ format: "pem", type: "pkcs8" }).toString();
      process.env.VRDEX_OAUTH_ACCESS_TOKEN_SIGNING_KID = "test-key";
      const now = Math.floor(Date.now() / 1000);
      const accessToken = signOAuthAccessToken({
        aud: "https://app.example.test/mcp",
        client_id: "vrdx_app_0123456789abcdef01234567",
        exp: now + 60,
        iat: now,
        iss: "https://app.example.test",
        jti: createOAuthAccessTokenId(),
        scope: "mcp:read",
        sub: "user_123",
      });
      const authorization = await authorizeHostedMcpRequest(new Request("https://app.example.test/mcp", {
        method: "POST",
        headers: {
          authorization: \`Bearer \${accessToken}\`,
          "content-type": "application/json",
        },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 2,
          method: "tools/call",
          params: { name: "vrdex_list_my_profiles", arguments: {} },
        }),
      }));

      console.log(authorization.response?.status);
      console.log(authorization.response?.headers.get("www-authenticate"));
    `);

    // Classified as an ordinary read, this token passed authorization, was
    // counted as an accepted invocation, and was refused inside the tool -- so
    // the caller never learned which grant to go and obtain.
    assert.match(output, /^403/m);
    assert.match(output, /scope="mcp:read profile:read"/);
    assert.match(output, /error="insufficient_scope"/);
  });

  it("requires the union of read and write scopes for mixed MCP batches", () => {
    const output = runMcpProbe(`
      import { generateKeyPairSync } from "node:crypto";
      import { createOAuthAccessTokenId, signOAuthAccessToken } from "./apps/web/src/lib/server/oauth-jwt.ts";
      import { authorizeHostedMcpRequest } from "./apps/web/src/lib/server/vrdex-mcp.ts";

      const { privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
      process.env.VRDEX_OAUTH_ACCESS_TOKEN_SIGNING_KEY =
        privateKey.export({ format: "pem", type: "pkcs8" }).toString();
      process.env.VRDEX_OAUTH_ACCESS_TOKEN_SIGNING_KID = "test-key";
      const now = Math.floor(Date.now() / 1000);
      const accessToken = signOAuthAccessToken({
        aud: "https://app.example.test/mcp",
        client_id: "vrdx_app_0123456789abcdef01234567",
        exp: now + 60,
        iat: now,
        iss: "https://app.example.test",
        jti: createOAuthAccessTokenId(),
        scope: "mcp:write events:write",
        sub: "user_123",
      });
      const authorization = await authorizeHostedMcpRequest(new Request("https://app.example.test/mcp", {
        method: "POST",
        headers: {
          authorization: \`Bearer \${accessToken}\`,
          "content-type": "application/json",
        },
        body: JSON.stringify([
          {
            jsonrpc: "2.0",
            id: 1,
            method: "tools/call",
            params: { name: "vrdex_search", arguments: { query: "club" } },
          },
          {
            jsonrpc: "2.0",
            id: 2,
            method: "tools/call",
            params: {
              name: "vrdex_event_update",
              arguments: { idempotencyKey: "test-key-123", slug: "event", update: {} },
            },
          },
        ]),
      }));

      console.log(authorization.response?.status);
      console.log(authorization.response?.headers.get("www-authenticate"));
    `);

    assert.match(output, /^403/m);
    assert.match(output, /scope="mcp:read mcp:write events:write"/);
  });

  it("allows write-only OAuth sessions to initialize and list tools without invoking them", () => {
    const output = runMcpProbe(`
      import assert from "node:assert/strict";
      import { generateKeyPairSync } from "node:crypto";
      import { createOAuthAccessTokenId, signOAuthAccessToken } from "./apps/web/src/lib/server/oauth-jwt.ts";
      import {
        authorizeHostedMcpRequest,
        createVrdexMcpHandler,
      } from "./apps/web/src/lib/server/vrdex-mcp.ts";

      const { privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
      process.env.VRDEX_OAUTH_ACCESS_TOKEN_SIGNING_KEY =
        privateKey.export({ format: "pem", type: "pkcs8" }).toString();
      process.env.VRDEX_OAUTH_ACCESS_TOKEN_SIGNING_KID = "test-key";
      process.env.VRDEX_RATE_LIMIT_STORE = "memory";
      const now = Math.floor(Date.now() / 1000);
      const resource = "https://app.example.test/mcp";
      const clientId = "vrdx_app_0123456789abcdef01234567";
      const accessToken = signOAuthAccessToken({
        aud: resource,
        client_id: clientId,
        exp: now + 60,
        iat: now,
        iss: "https://app.example.test",
        jti: createOAuthAccessTokenId(),
        scope: "mcp:write events:write",
        sub: "user_123",
      });
      const handler = createVrdexMcpHandler({ eventWrites: true });
      const validateAccessTokenRecord = async (input) => ({
        ok: true,
        accessTokenRecordId: "token_record_123",
        clientId: input.clientId,
        dynamicClientId: "dynamic_client_123",
        resource: input.resource,
        scopes: ["mcp:write", "events:write"],
        subjectType: "user",
        tokenId: input.tokenId,
        trustTier: "standard",
        userId: "user_123",
      });

      async function dispatch(payload) {
        const request = new Request(resource, {
          method: "POST",
          headers: {
            accept: "application/json, text/event-stream",
            authorization: \`Bearer \${accessToken}\`,
            "content-type": "application/json",
          },
          body: JSON.stringify(payload),
        });
        const authorization = await authorizeHostedMcpRequest(request.clone(), {
          validateAccessTokenRecord,
        });
        assert.equal(authorization.response, null);
        assert.ok("authInfo" in authorization && authorization.authInfo !== undefined);
        return await handler.fetch(request, { authInfo: authorization.authInfo });
      }

      const initialized = await dispatch({
        jsonrpc: "2.0",
        id: 1,
        method: "initialize",
        params: {
          protocolVersion: "2025-06-18",
          capabilities: {},
          clientInfo: { name: "write-only-proof", version: "1.0.0" },
        },
      });
      const listed = await dispatch({
        jsonrpc: "2.0",
        id: 2,
        method: "tools/list",
        params: {},
      });
      const listedBody = await listed.text();

      console.log(JSON.stringify({
        initializedStatus: initialized.status,
        listedStatus: listed.status,
        listsCreate: listedBody.includes('"name":"vrdex_event_create"'),
        listsUpdate: listedBody.includes('"name":"vrdex_event_update"'),
      }));
    `);
    const result = JSON.parse(output) as {
      initializedStatus: number;
      listedStatus: number;
      listsCreate: boolean;
      listsUpdate: boolean;
    };

    assert.deepEqual(result, {
      initializedStatus: 200,
      listedStatus: 200,
      listsCreate: true,
      listsUpdate: true,
    });
  });

  it("composes JWT, durable validation, AuthInfo, and write-subject rejection", () => {
    const output = runMcpProbe(`
      import assert from "node:assert/strict";
      import { generateKeyPairSync } from "node:crypto";
      import { createOAuthAccessTokenId, signOAuthAccessToken } from "./apps/web/src/lib/server/oauth-jwt.ts";
      import {
        authorizeHostedMcpRequest,
        createVrdexMcpHandler,
      } from "./apps/web/src/lib/server/vrdex-mcp.ts";

      const { privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
      process.env.VRDEX_OAUTH_ACCESS_TOKEN_SIGNING_KEY =
        privateKey.export({ format: "pem", type: "pkcs8" }).toString();
      process.env.VRDEX_OAUTH_ACCESS_TOKEN_SIGNING_KID = "test-key";
      process.env.VRDEX_RATE_LIMIT_STORE = "memory";
      const now = Math.floor(Date.now() / 1000);
      const resource = "https://app.example.test/mcp";
      const clientId = "vrdx_app_0123456789abcdef01234567";

      function token(options = {}) {
        return signOAuthAccessToken({
          aud: options.aud ?? resource,
          client_id: clientId,
          exp: options.exp ?? now + 60,
          iat: now,
          iss: "https://app.example.test",
          jti: options.jti ?? createOAuthAccessTokenId(),
          scope: "mcp:read mcp:write events:write",
          sub: options.sub ?? "user_123",
        });
      }

      function request(accessToken) {
        return new Request("https://app.example.test/mcp", {
          method: "POST",
          headers: {
            accept: "application/json, text/event-stream",
            authorization: \`Bearer \${accessToken}\`,
            "content-type": "application/json",
          },
          body: JSON.stringify({
            jsonrpc: "2.0",
            id: 3,
            method: "tools/call",
            params: {
              name: "vrdex_event_create",
              arguments: {
                idempotencyKey: "test-key-123",
                communitySlug: "afterglow",
                startAt: 1780000000000,
                title: "Afterglow Night",
              },
            },
          }),
        });
      }

      const accessToken = token();
      const accepted = await authorizeHostedMcpRequest(request(accessToken), {
        validateAccessTokenRecord: async (input) => ({
          ok: true,
          accessTokenRecordId: "token_record_123",
          clientId: input.clientId,
          dynamicClientId: "dynamic_client_123",
          resource: input.resource,
          scopes: ["mcp:read", "mcp:write", "events:write"],
          subjectType: "user",
          tokenId: input.tokenId,
          trustTier: "standard",
          userId: "user_123",
        }),
      });
      assert.equal(accepted.response, null);
      assert.ok("authInfo" in accepted && accepted.authInfo !== undefined);
      assert.equal(accepted.authInfo.token, accessToken);

      let mutationUserId;
      const handler = createVrdexMcpHandler({
        eventWrites: true,
        adminConvex: {
          mutation: async (_mutation, args) => {
            mutationUserId = args.ownerUserId;
            throw new Error("stop after principal proof");
          },
        },
      });
      const dispatched = await handler.fetch(request(accessToken), {
        authInfo: accepted.authInfo,
      });
      const dispatchedBody = await dispatched.text();

      const revoked = await authorizeHostedMcpRequest(request(token({ jti: createOAuthAccessTokenId() })), {
        validateAccessTokenRecord: async () => ({ ok: false, reason: "revoked" }),
      });
      const clientSubject = await authorizeHostedMcpRequest(request(token({ sub: "client_123" })), {
        validateAccessTokenRecord: async (input) => ({
          ok: true,
          accessTokenRecordId: "token_record_456",
          clientId: input.clientId,
          dynamicClientId: "dynamic_client_456",
          resource: input.resource,
          scopes: ["mcp:read", "mcp:write", "events:write"],
          subjectType: "client",
          tokenId: input.tokenId,
          trustTier: "standard",
        }),
      });
      const wrongAudience = await authorizeHostedMcpRequest(request(token({
        aud: "https://api.example.test",
      })), {
        validateAccessTokenRecord: async () => {
          throw new Error("wrong-audience token reached durable validation");
        },
      });
      const expired = await authorizeHostedMcpRequest(request(token({ exp: now - 1 })), {
        validateAccessTokenRecord: async () => {
          throw new Error("expired token reached durable validation");
        },
      });

      console.log(JSON.stringify({
        accepted: {
          clientId: accepted.authInfo.clientId,
          resource: accepted.authInfo.resource?.toString(),
          routeClass: accepted.routeClass,
          scopes: accepted.authInfo.scopes,
          subjectType: accepted.authInfo.extra?.subjectType,
          tokenMatches: accepted.authInfo.token === accessToken,
          userId: accepted.authInfo.extra?.userId,
        },
        clientSubjectStatus: clientSubject.response?.status,
        dispatchedBody,
        expiredStatus: expired.response?.status,
        mutationUserId,
        revokedStatus: revoked.response?.status,
        wrongAudienceStatus: wrongAudience.response?.status,
      }));
    `);
    const result = JSON.parse(output) as {
      accepted: {
        clientId: string;
        resource: string;
        routeClass: string;
        scopes: string[];
        subjectType: string;
        tokenMatches: boolean;
        userId: string;
      };
      clientSubjectStatus: number;
      dispatchedBody: string;
      expiredStatus: number;
      mutationUserId: string;
      revokedStatus: number;
      wrongAudienceStatus: number;
    };

    assert.deepEqual(result.accepted, {
      clientId: "vrdx_app_0123456789abcdef01234567",
      resource: "https://app.example.test/mcp",
      routeClass: "authenticated_mcp_write",
      scopes: ["mcp:read", "mcp:write", "events:write"],
      subjectType: "user",
      tokenMatches: true,
      userId: "user_123",
    });
    assert.equal(result.mutationUserId, "user_123");
    assert.match(result.dispatchedBody, /may already have accepted the mutation/);
    assert.equal(result.revokedStatus, 401);
    assert.equal(result.clientSubjectStatus, 403);
    assert.equal(result.wrongAudienceStatus, 401);
    assert.equal(result.expiredStatus, 401);
    assert.doesNotMatch(output, /eyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+/);
  });

  it("rejects write callbacks without a user-delegated scoped principal", () => {
    const output = runMcpProbe(`
      import { createVrdexMcpHandler } from "./apps/web/src/lib/server/vrdex-mcp.ts";

      let mutationCalled = false;
      const handler = createVrdexMcpHandler({
        eventWrites: true,
        authInfo: {
          token: "client-token",
          clientId: "vrdx_app_test",
          scopes: ["mcp:write", "events:write"],
          extra: {
            requestId: "request-123",
            subjectType: "client",
            tokenId: "token-123",
          },
        },
        adminConvex: {
          mutation: async () => {
            mutationCalled = true;
          },
        },
      });
      const response = await handler.fetch(new Request("https://app.example.test/mcp", {
        method: "POST",
        headers: {
          accept: "application/json, text/event-stream",
          "content-type": "application/json",
        },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 9,
          method: "tools/call",
          params: {
            name: "vrdex_event_create",
            arguments: {
              idempotencyKey: "operator-key-123",
              communitySlug: "afterglow",
              startAt: 1780000000000,
              title: "Afterglow Night",
            },
          },
        }),
      }));

      console.log(JSON.stringify({ body: await response.text(), mutationCalled }));
    `);
      const result = JSON.parse(output) as { body: string; mutationCalled: boolean };

      assert.equal(result.mutationCalled, false);
      assert.match(result.body, /user-delegated VRDex OAuth session/);
  });

  it("refuses client credentials for contributor status before dispatch", () => {
    const output = runMcpProbe(`
      import { generateKeyPairSync } from "node:crypto";
      import { createOAuthAccessTokenId, signOAuthAccessToken } from "./apps/web/src/lib/server/oauth-jwt.ts";
      import { authorizeHostedMcpRequest } from "./apps/web/src/lib/server/vrdex-mcp.ts";

      const { privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
      process.env.VRDEX_OAUTH_ACCESS_TOKEN_SIGNING_KEY =
        privateKey.export({ format: "pem", type: "pkcs8" }).toString();
      process.env.VRDEX_OAUTH_ACCESS_TOKEN_SIGNING_KID = "test-key";
      process.env.VRDEX_RATE_LIMIT_STORE = "memory";
      const clientId = "vrdx_app_0123456789abcdef01234567";
      const resource = "https://app.example.test/mcp";
      const tokenId = createOAuthAccessTokenId();
      const accessToken = signOAuthAccessToken({
        aud: resource,
        client_id: clientId,
        exp: Math.floor(Date.now() / 1000) + 60,
        iat: Math.floor(Date.now() / 1000),
        iss: "https://app.example.test",
        jti: tokenId,
        scope: "mcp:read assets:contribute",
        sub: "client_123",
      });
      const request = new Request(resource, {
        method: "POST",
        headers: {
          accept: "application/json, text/event-stream",
          authorization: \`Bearer \${accessToken}\`,
          "content-type": "application/json",
        },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 41,
          method: "tools/call",
          params: { name: "vrdex_list_my_media_submissions", arguments: {} },
        }),
      });
      const authorization = await authorizeHostedMcpRequest(request, {
        validateAccessTokenRecord: async () => ({
          ok: true,
          accessTokenRecordId: "token_record_123",
          clientId,
          dynamicClientId: "dynamic_client_123",
          resource,
          scopes: ["mcp:read", "assets:contribute"],
          subjectType: "client",
          tokenId,
          trustTier: "standard",
        }),
      });

      console.log(JSON.stringify({
        body: await authorization.response?.text(),
        status: authorization.response?.status,
      }));
    `);
    const result = JSON.parse(output) as { body: string; status: number };

    assert.equal(result.status, 403);
    assert.match(result.body, /user-delegated OAuth token/);
  });

  it("challenges client tokens for all owned read grants before accepting a request", () => {
    const output = runMcpProbe(`
      import { generateKeyPairSync } from "node:crypto";
      import { createOAuthAccessTokenId, signOAuthAccessToken } from "./apps/web/src/lib/server/oauth-jwt.ts";
      import { authorizeHostedMcpRequest } from "./apps/web/src/lib/server/vrdex-mcp.ts";
      const { privateKey }=generateKeyPairSync("rsa",{modulusLength:2048});
      process.env.VRDEX_OAUTH_ACCESS_TOKEN_SIGNING_KEY=privateKey.export({format:"pem",type:"pkcs8"}).toString();
      process.env.VRDEX_OAUTH_ACCESS_TOKEN_SIGNING_KID="test-key";process.env.VRDEX_RATE_LIMIT_STORE="memory";
      const clientId="vrdx_app_0123456789abcdef01234567",resource="https://app.example.test/mcp",tokenId=createOAuthAccessTokenId();
      const scopes=["mcp:read","assets:contribute","profile:contribute","assets:review:read","assets:publish"];
      const accessToken=signOAuthAccessToken({aud:resource,client_id:clientId,exp:Math.floor(Date.now()/1000)+60,iat:Math.floor(Date.now()/1000),iss:"https://app.example.test",jti:tokenId,scope:scopes.join(" "),sub:"client_123"});
      const results=[];
      for(const name of ["vrdex_contribution_status","vrdex_contribution_batch_get","vrdex_media_review_list","vrdex_media_submission_get","vrdex_get_event"]){
        const request=new Request(resource,{method:"POST",headers:{accept:"application/json, text/event-stream",authorization:"Bearer "+accessToken,"content-type":"application/json"},body:JSON.stringify({jsonrpc:"2.0",id:1,method:"tools/call",params:{name,arguments:{}}})});
        const result=await authorizeHostedMcpRequest(request,{validateAccessTokenRecord:async()=>({ok:true,accessTokenRecordId:"record",clientId,dynamicClientId:"dynamic",resource,scopes,subjectType:"client",tokenId,trustTier:"standard"})});
        results.push({name,status:result.response?.status,body:await result.response?.text()});
      }
      console.log(JSON.stringify(results));
    `);
    const results = JSON.parse(output) as Array<{ name: string; status?: number; body?: string }>;
    for (const result of results.slice(0, -1)) {
      assert.equal(result.status, 403, result.name);
      assert.match(result.body ?? "", /user-delegated OAuth token/);
    }
    assert.equal(results.at(-1)?.status, undefined);
  });

  it("requires OAuth when anonymous hosted reads are disabled", () => {
    const output = runMcpProbe(`
      import assert from "node:assert/strict";
      import {
        hostedMcpAnonymousPublicReadsEnabled,
        rejectInvalidOrRateLimitedMcpRequest,
      } from "./apps/web/src/lib/server/vrdex-mcp.ts";

      assert.equal(hostedMcpAnonymousPublicReadsEnabled(undefined), true);
      assert.equal(hostedMcpAnonymousPublicReadsEnabled("true"), true);
      assert.equal(hostedMcpAnonymousPublicReadsEnabled("false"), false);
      assert.throws(() => hostedMcpAnonymousPublicReadsEnabled("sometimes"), /must be true or false/);

      process.env.VRDEX_HOSTED_MCP_ANONYMOUS_READS = "false";
      const response = await rejectInvalidOrRateLimitedMcpRequest(
        new Request("https://app.example.test/mcp"),
      );

      console.log(response?.status);
      console.log(response?.headers.get("www-authenticate"));
      console.log(await response?.text());
    `);

    assert.match(output, /^401/m);
    assert.match(
      output,
      /Bearer resource_metadata="https:\/\/app\.example\.test\/\.well-known\/oauth-protected-resource\/mcp", scope="mcp:read"/,
    );
    assert.match(output, /OAuth bearer token is required for this MCP deployment/);
  });
});

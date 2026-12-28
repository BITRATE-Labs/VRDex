import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { runMcpProbe } from "./_vrdexMcpFixture";

describe("VRDex MCP server", () => {
  // Both writes carry their full scopes so the one-write batch rule is tested.
  for (const { title, scopes, secondCall } of [
    {
      title: "rejects authenticated batches containing multiple hosted writes",
      scopes: ["mcp:write", "events:write"],
      secondCall: {
        name: "vrdex_event_update",
        arguments: { idempotencyKey: "update-key-123", slug: "event", update: {} },
      },
    },
    {
      title: "rejects authenticated batches pairing a media submission with another hosted write",
      scopes: ["mcp:write", "events:write", "assets:contribute"],
      secondCall: {
        name: "vrdex_profile_media_submit",
        arguments: {
          slug: "community-dj",
          sourceUrl: "https://media.example.test/press.webp",
          credit: "Artist press kit",
          expectedUpdatedAt: 123,
          idempotencyKey: "submit-key-123",
        },
      },
    },
  ]) {
    it(title, () => {
      const output = runMcpProbe(`
        import { generateKeyPairSync } from "node:crypto";
        import { createOAuthAccessTokenId, signOAuthAccessToken } from "./apps/web/src/lib/server/oauth-jwt.ts";
        import { authorizeHostedMcpRequest } from "./apps/web/src/lib/server/vrdex-mcp.ts";

        const { privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
        process.env.VRDEX_OAUTH_ACCESS_TOKEN_SIGNING_KEY =
          privateKey.export({ format: "pem", type: "pkcs8" }).toString();
        process.env.VRDEX_OAUTH_ACCESS_TOKEN_SIGNING_KID = "test-key";
        process.env.VRDEX_RATE_LIMIT_STORE = "memory";
        const now = Math.floor(Date.now() / 1000);
        const accessToken = signOAuthAccessToken({
          aud: "https://app.example.test/mcp",
          client_id: "vrdx_app_0123456789abcdef01234567",
          exp: now + 60,
          iat: now,
          iss: "https://app.example.test",
          jti: createOAuthAccessTokenId(),
          scope: ${JSON.stringify(scopes.join(" "))},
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
              params: {
                name: "vrdex_event_create",
                arguments: { idempotencyKey: "create-key-123" },
              },
            },
            {
              jsonrpc: "2.0",
              id: 2,
              method: "tools/call",
              params: ${JSON.stringify(secondCall)},
            },
          ]),
        }), {
          validateAccessTokenRecord: async (input) => ({
            ok: true,
            accessTokenRecordId: "token_record_123",
            clientId: input.clientId,
            dynamicClientId: "dynamic_client_123",
            resource: input.resource,
            scopes: ${JSON.stringify(scopes)},
            subjectType: "user",
            tokenId: input.tokenId,
            trustTier: "standard",
            userId: "user_123",
          }),
        });

        console.log(authorization.response?.status);
        console.log(await authorization.response?.text());
      `);

      assert.match(output, /^400/m);
      assert.match(output, /MCP batches may contain at most one hosted write/);
    });
  }

  it("refuses under-scoped media submission and status tokens before dispatch", () => {
    const output = runMcpProbe(`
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
      const clientId = "vrdx_app_0123456789abcdef01234567";
      const resource = "https://app.example.test/mcp";

      const convexCalls = [];
      const adminConvex = {
        mutation: async () => { convexCalls.push("mutation"); return {}; },
        query: async () => { convexCalls.push("query"); return null; },
      };

      async function attempt(scope, name, args) {
        const now = Math.floor(Date.now() / 1000);
        const tokenId = createOAuthAccessTokenId();
        const accessToken = signOAuthAccessToken({
          aud: resource,
          client_id: clientId,
          exp: now + 60,
          iat: now,
          iss: "https://app.example.test",
          jti: tokenId,
          scope,
          sub: "user_123",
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
            id: 44,
            method: "tools/call",
            params: { name, arguments: args },
          }),
        });
        const authorization = await authorizeHostedMcpRequest(request, {
          validateAccessTokenRecord: async () => ({
            ok: true,
            accessTokenRecordId: "token_record_123",
            clientId,
            dynamicClientId: "dynamic_client_123",
            resource,
            scopes: scope.split(" "),
            subjectType: "user",
            tokenId,
            trustTier: "standard",
            userId: "user_123",
          }),
        });
        if (authorization.response !== undefined) {
          return {
            challenge: authorization.response.headers.get("www-authenticate"),
            dispatched: false,
            status: authorization.response.status,
          };
        }
        // Authorization let it through, so the tool itself ran against Convex.
        const handler = createVrdexMcpHandler({ adminConvex, eventWrites: true });
        const response = await handler.fetch(request);
        return { body: await response.text(), dispatched: true, status: response.status };
      }

      const submitArgs = {
        slug: "community-dj",
        sourceUrl: "https://media.example.test/press.webp",
        credit: "Artist press kit",
        expectedUpdatedAt: 123,
        idempotencyKey: "operator-key-123",
      };
      console.log(JSON.stringify({
        convexCalls,
        statusWithoutContribute: await attempt("mcp:read", "vrdex_list_my_media_submissions", {}),
        submitWithoutContribute: await attempt("mcp:write", "vrdex_profile_media_submit", submitArgs),
        submitWithoutWrite: await attempt("assets:contribute", "vrdex_profile_media_submit", submitArgs),
      }));
    `);
    const result = JSON.parse(output) as {
      convexCalls: string[];
      statusWithoutContribute: { challenge: string; dispatched: boolean; status: number };
      submitWithoutContribute: { challenge: string; dispatched: boolean; status: number };
      submitWithoutWrite: { challenge: string; dispatched: boolean; status: number };
    };

    // The resource scope is dual-use, so each half of the pair has to be
    // checked on its own; holding either one alone reaches nothing.
    assert.equal(result.submitWithoutContribute.dispatched, false);
    assert.equal(result.submitWithoutContribute.status, 403);
    assert.match(result.submitWithoutContribute.challenge, /scope="mcp:write assets:contribute"/);
    assert.match(result.submitWithoutContribute.challenge, /error="insufficient_scope"/);

    assert.equal(result.submitWithoutWrite.dispatched, false);
    assert.equal(result.submitWithoutWrite.status, 403);
    assert.match(result.submitWithoutWrite.challenge, /scope="mcp:write assets:contribute"/);

    assert.equal(result.statusWithoutContribute.dispatched, false);
    assert.equal(result.statusWithoutContribute.status, 403);
    assert.match(result.statusWithoutContribute.challenge, /scope="mcp:read assets:contribute"/);

    // Refused at the boundary, so no proposal, intent, or audit row was even
    // considered.
    assert.deepEqual(result.convexCalls, []);
  });

  it("passes only sanitized principal attribution and hashes to hosted event mutations", () => {
    const output = runMcpProbe(`
      import { createVrdexMcpHandler } from "./apps/web/src/lib/server/vrdex-mcp.ts";

      process.env.VRDEX_PUBLIC_WEB_ORIGIN = "https://app.example.test";
      let mutationArgs;
      const event = {
        id: "event_123",
        slug: "afterglow-night",
        title: "Afterglow Night",
        startAt: 1780000000000,
        communityName: "Afterglow",
        communitySlug: "afterglow",
        source: { label: "Community submitted", sourceType: "community" },
        watchSurfaceEnabled: false,
        mediaLinks: [],
        participantLinks: [],
        slotLinks: [],
        worlds: [],
      };
      const handler = createVrdexMcpHandler({
        eventWrites: true,
        authInfo: {
          token: "raw-secret-token",
          clientId: "vrdx_app_test",
          scopes: ["mcp:write", "events:write"],
          resource: new URL("https://app.example.test/mcp"),
          extra: {
            requestId: "request-123",
            subjectType: "user",
            tokenId: "token-123",
            userId: "user_123",
          },
        },
        adminConvex: {
          mutation: async (_mutation, args) => {
            mutationArgs = args;
            return {
              eventId: "event_123",
              slug: "afterglow-night",
              eventPath: "/afterglow/events/afterglow-night",
              shortLinkCode: "abc123",
              shortLinkPath: "/s/abc123",
            };
          },
        },
        convex: {
          query: async () => event,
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
          id: 5,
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

      console.log(JSON.stringify({
        body: await response.text(),
        mutationArgs,
        status: response.status,
      }));
    `);
    const result = JSON.parse(output) as {
      body: string;
      mutationArgs: Record<string, unknown>;
      status: number;
    };

    assert.equal(result.status, 200);
    assert.match(result.body, /"canonicalUrl":"https:\/\/app\.example\.test\/afterglow\/events\/afterglow-night"/);
    assert.equal(result.mutationArgs.ownerUserId, "user_123");
    assert.equal(result.mutationArgs.oauthClientId, "vrdx_app_test");
    assert.equal(result.mutationArgs.oauthTokenId, "token-123");
    assert.equal(result.mutationArgs.requestId, "request-123");
    assert.match(String(result.mutationArgs.idempotencyKeyHash), /^[0-9a-f]{64}$/);
    assert.match(String(result.mutationArgs.requestFingerprint), /^[0-9a-f]{64}$/);
    assert.equal(JSON.stringify(result.mutationArgs).includes("operator-key-123"), false);
    assert.equal(JSON.stringify(result.mutationArgs).includes("raw-secret-token"), false);
  });

  it("preserves indeterminate and accepted-readback no-retry behavior for hosted writes", () => {
    const output = runMcpProbe(`
      import { createVrdexMcpHandler } from "./apps/web/src/lib/server/vrdex-mcp.ts";
      import { ConvexError } from "convex/values";

      const authInfo = {
        token: "never-print-this-token",
        clientId: "vrdx_app_test",
        scopes: ["mcp:write", "events:write"],
        resource: new URL("https://app.example.test/mcp"),
        extra: {
          requestId: "request-123",
          subjectType: "user",
          tokenId: "token-123",
          userId: "user_123",
        },
      };
      const write = {
        eventId: "event_123",
        slug: "afterglow-night",
        eventPath: "/afterglow/events/afterglow-night",
        shortLinkCode: "abc123",
        shortLinkPath: "/s/abc123",
      };

      async function call(handler, id) {
        const response = await handler.fetch(new Request("https://app.example.test/mcp", {
          method: "POST",
          headers: {
            accept: "application/json, text/event-stream",
            "content-type": "application/json",
          },
          body: JSON.stringify({
            jsonrpc: "2.0",
            id,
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

        return await response.text();
      }

      const indeterminate = await call(createVrdexMcpHandler({
        eventWrites: true,
        authInfo,
        adminConvex: { mutation: async () => { throw new Error("private commit state"); } },
      }), 7);
      const readback = await call(createVrdexMcpHandler({
        eventWrites: true,
        authInfo,
        adminConvex: { mutation: async () => write },
        convex: { query: async () => { throw new Error("private readback state"); } },
      }), 8);
      const denied = await call(createVrdexMcpHandler({
        eventWrites: true,
        authInfo,
        adminConvex: {
          mutation: async () => {
            throw new ConvexError({ code: "MCP_WRITE_DENIED" });
          },
        },
      }), 9);
      const deniedWithReason = await call(createVrdexMcpHandler({
        eventWrites: true,
        authInfo,
        adminConvex: {
          mutation: async () => {
            throw new ConvexError({ code: "MCP_WRITE_DENIED", message: "Repeat weekday must match the event's start day." });
          },
        },
      }), 12);
      const malformedReadback = await call(createVrdexMcpHandler({
        eventWrites: true,
        authInfo,
        adminConvex: { mutation: async () => write },
        convex: { query: async () => ({ id: "event_123", slug: "afterglow-night" }) },
      }), 10);
      const mismatchedReadback = await call(createVrdexMcpHandler({
        eventWrites: true,
        authInfo,
        adminConvex: { mutation: async () => write },
        convex: { query: async () => ({ id: "event_other", slug: "afterglow-night" }) },
      }), 11);

      console.log(JSON.stringify({ denied, deniedWithReason, indeterminate, malformedReadback, mismatchedReadback, readback }));
    `);
    const result = JSON.parse(output) as {
      denied: string;
      deniedWithReason: string;
      indeterminate: string;
      malformedReadback: string;
      mismatchedReadback: string;
      readback: string;
    };

    assert.match(result.denied, /VRDex rejected the event write/);
    assert.doesNotMatch(result.denied, /may already have accepted/);
    assert.match(result.deniedWithReason, /VRDex rejected the event write\. Repeat weekday must match the event's start day\. Correct the request/);
    assert.doesNotMatch(result.deniedWithReason, /may already have accepted/);
    assert.match(result.indeterminate, /may already have accepted the mutation/);
    assert.match(result.indeterminate, /Do not retry automatically/);
    assert.doesNotMatch(result.indeterminate, /private commit state|never-print-this-token/);
    assert.match(result.readback, /accepted the event write/);
    assert.match(result.readback, /Do not retry the mutation automatically/);
    assert.doesNotMatch(result.readback, /private readback state|never-print-this-token/);
    assert.match(result.malformedReadback, /accepted the event write/);
    assert.match(result.malformedReadback, /did not match the public response contract/);
    assert.match(result.malformedReadback, /Do not retry the mutation automatically/);
    assert.match(result.mismatchedReadback, /accepted the event write/);
    assert.match(result.mismatchedReadback, /public event readback did not match the saved event/);
    assert.match(result.mismatchedReadback, /Do not retry the mutation automatically/);
  });

  it("serves an owner's own drafts and refuses a session without the scope", () => {
    const output = runMcpProbe(`
      import { createVrdexMcpHandler } from "./apps/web/src/lib/server/vrdex-mcp.ts";

      const inventory = {
        profiles: [{
          id: "profile_draft",
          slug: "dj-draft",
          profileType: "person",
          displayName: "DJ Draft",
          claimState: "claimed_verified",
          publicationState: "draft_private",
          publicSurfacingState: "opted_out",
          creationSource: "community",
          updatedAt: 7,
        }],
      };

      function authInfo(scopes) {
        return {
          token: "never-print-this-token",
          clientId: "vrdx_app_test",
          scopes,
          resource: new URL("https://app.example.test/mcp"),
          extra: {
            requestId: "request-123",
            subjectType: "user",
            tokenId: "token-123",
            userId: "user_123",
          },
        };
      }

      async function call(options, id) {
        const handler = createVrdexMcpHandler({
          ...options,
          adminConvex: { mutation: async () => ({}), query: async () => inventory.profiles },
        });
        const response = await handler.fetch(new Request("https://app.example.test/mcp", {
          method: "POST",
          headers: {
            accept: "application/json, text/event-stream",
            "content-type": "application/json",
          },
          body: JSON.stringify({
            jsonrpc: "2.0",
            id,
            method: "tools/call",
            params: { name: "vrdex_list_my_profiles", arguments: {} },
          }),
        }));

        return await response.text();
      }

      const granted = await call({ authInfo: authInfo(["mcp:read", "profile:read"]) }, 31);
      const underScoped = await call({ authInfo: authInfo(["mcp:read"]) }, 32);
      const anonymous = await call({}, 33);

      console.log(JSON.stringify({ anonymous, granted, underScoped }));
    `);
    const result = JSON.parse(output) as {
      anonymous: string;
      granted: string;
      underScoped: string;
    };

    // The whole point of the tool: a profile no public read will ever return,
    // carrying the revision its owner's next update has to pin.
    assert.match(result.granted, /dj-draft/);
    assert.match(result.granted, /"updatedAt":7/);
    // `mcp:read` alone must not reach it. That scope says a hosted session may
    // read; it must not also mean any such session enumerates someone's drafts.
    assert.match(result.underScoped, /user-delegated VRDex OAuth session/);
    assert.doesNotMatch(result.underScoped, /dj-draft/);
    assert.match(result.anonymous, /user-delegated VRDex OAuth session/);
    assert.doesNotMatch(result.anonymous, /dj-draft|never-print-this-token/);
  });

  it("confirms a public profile write against the projection the API actually returns", () => {
    const output = runMcpProbe(`
      import { createVrdexMcpHandler } from "./apps/web/src/lib/server/vrdex-mcp.ts";
      import { toPublicProfile } from "./convex/_profilePublic.ts";

      const authInfo = {
        token: "never-print-this-token",
        clientId: "vrdx_app_test",
        scopes: ["mcp:write", "profile:write", "profile:contribute"],
        resource: new URL("https://app.example.test/mcp"),
        extra: {
          requestId: "request-123",
          subjectType: "user",
          tokenId: "token-123",
          userId: "user_123",
        },
      };
      const write = {
        profileId: "profile_abc",
        slug: "dj-readback",
        profileType: "person",
        profilePath: "/dj-readback",
        publiclyViewable: true,
      };
      // The real projection, not a stand-in shaped to the assertion: a stub with
      // an id hand-written into it would have passed while every live write came
      // back a warning.
      const saved = toPublicProfile({
        _id: "profile_abc",
        profileType: "person",
        slug: "dj-readback",
        displayName: "DJ Readback",
        sortName: "dj readback",
        aliases: [],
        tags: [],
        outboundLinks: [],
        claimState: "unclaimed",
        publicationState: "published",
        publicSurfacingState: "public",
        creationSource: "community",
        person: { roleTags: ["DJ"] },
        publishedAt: 1,
        updatedAt: 7,
      });

      async function call(query, id) {
        const handler = createVrdexMcpHandler({
          authInfo,
          adminConvex: { mutation: async () => write },
          convex: { query },
        });
        const response = await handler.fetch(new Request("https://app.example.test/mcp", {
          method: "POST",
          headers: {
            accept: "application/json, text/event-stream",
            "content-type": "application/json",
          },
          body: JSON.stringify({
            jsonrpc: "2.0",
            id,
            method: "tools/call",
            params: {
              name: "vrdex_profile_update",
              arguments: {
                idempotencyKey: "operator-key-123",
                slug: "dj-readback",
                update: { expectedUpdatedAt: 7, headline: "Bass, mostly" },
              },
            },
          }),
        }));

        return await response.text();
      }

      const confirmed = await call(async () => saved, 21);
      const mismatched = await call(async () => ({ ...saved, id: "profile_other" }), 22);

      console.log(JSON.stringify({ confirmed, mismatched }));
    `);
    const result = JSON.parse(output) as { confirmed: string; mismatched: string };

    // The bug this guards: `PublicProfile` is passthrough, so while the
    // projection carried no `id` the identity check compared `undefined` against
    // the saved id and every publicly viewable profile write came back a warning.
    assert.doesNotMatch(result.confirmed, /readback did not complete cleanly/);
    assert.match(result.confirmed, /dj-readback/);
    assert.match(result.mismatched, /accepted the profile write/);
    assert.match(result.mismatched, /did not match the saved profile/);
    assert.match(result.mismatched, /Do not retry the mutation automatically/);
  });
});

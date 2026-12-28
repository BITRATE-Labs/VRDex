import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { runMcpProbe } from "./_vrdexMcpFixture";

describe("VRDex MCP server", () => {
  it("returns owner media inventory without private storage or upload fields", () => {
    const output = runMcpProbe(`
      import { createVrdexMcpHandler } from "./apps/web/src/lib/server/vrdex-mcp.ts";

      const profile = {
        id: "profile_media",
        slug: "dj-media",
        profileType: "person",
        displayName: "DJ Media",
        claimState: "claimed_verified",
        publicationState: "published",
        publicSurfacingState: "public",
        creationSource: "self",
        updatedAt: 7,
      };
      const media = {
        profileId: "profile_media",
        profileType: "person",
        slug: "dj-media",
        displayName: "DJ Media",
        mediaVersion: "a".repeat(64),
        activePublicAssetCount: 1,
        assets: [{
          assetId: "asset_123",
          state: "active",
          source: "owner_authored",
          label: "Press photo",
          mimeType: "image/webp",
          byteSize: 1024,
          sourcePreserved: true,
          width: 1200,
          height: 800,
          placements: [{ placement: "gallery", position: 0 }],
        }],
      };
      let queryCount = 0;
      const handler = createVrdexMcpHandler({
        authInfo: {
          token: "never-print-this-token",
          clientId: "vrdx_app_test",
          scopes: ["mcp:read", "profile:read"],
          resource: new URL("https://app.example.test/mcp"),
          extra: {
            requestId: "request-123",
            subjectType: "user",
            tokenId: "token-123",
            userId: "user_123",
          },
        },
        adminConvex: {
          mutation: async () => ({}),
          query: async () => ++queryCount === 1 ? profile : media,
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
          id: 34,
          method: "tools/call",
          params: {
            name: "vrdex_list_my_profiles",
            arguments: { mediaSlug: "dj-media" },
          },
        }),
      }));

      console.log(JSON.stringify({ body: await response.text(), queryCount }));
    `);
    const result = JSON.parse(output) as { body: string; queryCount: number };

    assert.equal(result.queryCount, 2);
    assert.match(result.body, /mediaVersion.*a{64}/);
    assert.match(result.body, /assetId.*asset_123/);
    assert.doesNotMatch(
      result.body,
      /storageKey|sourceUrl|uploadToken|processingToken|contentSha256|originalFileName|never-print-this-token/,
    );
  });

  it("imports and updates owner media through one scoped tool with minimal replay fields", () => {
    const output = runMcpProbe(`
      import { createVrdexMcpHandler } from "./apps/web/src/lib/server/vrdex-mcp.ts";

      const media = {
        profileId: "profile_media",
        profileType: "person",
        slug: "dj-media",
        displayName: "DJ Media",
        mediaVersion: "b".repeat(64),
        activePublicAssetCount: 1,
        assets: [{
          assetId: "asset_123",
          state: "active",
          source: "owner_authored",
          label: "Press photo",
          mimeType: "image/webp",
          byteSize: 1024,
          sourcePreserved: true,
          placements: [{ placement: "gallery", position: 0 }],
        }],
      };
      const mutationArgs = [];
      const importedIntentIds = [];
      const handler = createVrdexMcpHandler({
        authInfo: {
          token: "never-print-this-token",
          clientId: "vrdx_app_test",
          scopes: ["mcp:write", "assets:write"],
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
            mutationArgs.push(args);
            if (args.sourceUrl) {
              return { status: "pending", intentId: "intent_private_123" };
            }
            if (args.expectedMediaVersion) {
              return media;
            }
            return {};
          },
          query: async () => media,
        },
        completeProfileMediaImport: async (intentId) => {
          importedIntentIds.push(intentId);
          return { assetIds: ["asset_123"] };
        },
      });

      async function call(id, args) {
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
            params: { name: "vrdex_profile_media_manage", arguments: args },
          }),
        }));
        return await response.text();
      }

      const added = await call(35, {
        operation: "add_from_url",
        slug: "dj-media",
        expectedMediaVersion: "a".repeat(64),
        idempotencyKey: "operator-key-123",
        sourceUrl: "https://media.example.test/press.webp",
        metadata: { label: "Press photo" },
        placements: ["gallery"],
      });
      const updated = await call(36, {
        operation: "update",
        slug: "dj-media",
        expectedMediaVersion: "b".repeat(64),
        asset: {
          assetId: "asset_123",
          metadata: { caption: null },
          placements: ["gallery", "featured"],
        },
        galleryOrder: ["asset_123"],
      });
      const invalidCredit = await call(37, {
        operation: "update",
        slug: "dj-media",
        expectedMediaVersion: "b".repeat(64),
        asset: {
          assetId: "asset_123",
          metadata: { creditUrl: "ftp://media.example.test/credit" },
        },
      });

      console.log(JSON.stringify({ added, importedIntentIds, invalidCredit, mutationArgs, updated }));
    `);
    const result = JSON.parse(output) as {
      added: string;
      importedIntentIds: string[];
      invalidCredit: string;
      mutationArgs: Array<Record<string, unknown>>;
      updated: string;
    };
    const importMutation = result.mutationArgs.find((args) => "sourceUrl" in args)!;
    const updateMutation = result.mutationArgs.find(
      (args) => "expectedMediaVersion" in args && "asset" in args,
    )!;

    assert.deepEqual(result.importedIntentIds, ["intent_private_123"]);
    assert.match(String(importMutation.idempotencyKeyHash), /^[0-9a-f]{64}$/);
    assert.match(String(importMutation.requestFingerprint), /^[0-9a-f]{64}$/);
    assert.equal(JSON.stringify(importMutation).includes("operator-key-123"), false);
    assert.equal("operation" in importMutation, false);
    assert.equal("idempotencyKey" in updateMutation, false);
    assert.equal("idempotencyKeyHash" in updateMutation, false);
    assert.deepEqual(updateMutation.asset, {
      assetId: "asset_123",
      metadata: { caption: null },
      placements: ["gallery", "featured"],
    });
    assert.match(result.added, /"operation":"add_from_url"/);
    assert.match(result.updated, /"operation":"update"/);
    assert.match(result.invalidCredit, /Credit URL must use HTTP or HTTPS/);
    assert.equal(JSON.stringify(result.mutationArgs).includes("ftp://"), false);
    assert.doesNotMatch(
      result.added + result.updated,
      /intent_private_123|uploadToken|processingToken|storageKey|never-print-this-token/,
    );
  });

  it("submits private profile media proposals and reads only the caller's status", () => {
    const output = runMcpProbe(`
      import { createVrdexMcpHandler } from "./apps/web/src/lib/server/vrdex-mcp.ts";

      const submission = {
        submissionId: "submission_123",
        profileSlug: "community-dj",
        profileDisplayName: "Community DJ",
        requestedPlacement: "gallery",
        status: "submitted",
        createdAt: 1,
        updatedAt: 2,
      };
      const mutationArgs = [];
      const queryArgs = [];
      const importedIntentIds = [];
      const statusAuditResults = [];
      let verificationChecks = 0;
      const prepareCounts = new Map();
      const handler = createVrdexMcpHandler({
        authInfo: {
          token: "never-print-this-token",
          clientId: "vrdx_app_test",
          scopes: ["mcp:read", "mcp:write", "assets:contribute"],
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
            if (args.toolName === "vrdex_list_my_media_submissions") {
              statusAuditResults.push(args.result);
              return {};
            }
            mutationArgs.push(args);
            const count = (prepareCounts.get(args.idempotencyKeyHash) ?? 0) + 1;
            prepareCounts.set(args.idempotencyKeyHash, count);
            if (count % 2 === 1) return { status: "verification_required" };
            if (args.sourceUrl.includes("unsupported")) {
              return { status: "failed", errorCode: "MCP_MEDIA_IMPORT_UNSUPPORTED" };
            }
            return { status: "pending", intentId: "intent_private_123", submissionId: "submission_123" };
          },
          query: async (_query, args) => {
            queryArgs.push(args);
            return queryArgs.length === 1
              ? { page: [submission], continueCursor: "", isDone: true }
              : { page: [{ status: "not-a-real-status" }], continueCursor: "", isDone: true };
          },
        },
        completeProfileMediaSubmissionImport: async (intentId) => {
          importedIntentIds.push(intentId);
          return { replayed: false, submission };
        },
        verifyContributorEmail: async (actorUserId) => {
          verificationChecks += 1;
          return actorUserId === "user_123";
        },
      });

      async function call(id, name, args) {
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
            params: { name, arguments: args },
          }),
        }));
        return await response.text();
      }

      const submitted = await call(38, "vrdex_profile_media_submit", {
        slug: "community-dj",
        sourceUrl: "https://images.example.test/press.webp?signature=AbCd&expires=2&issued=1&",
        credit: "Artist   press kit",
        expectedUpdatedAt: 123,
        idempotencyKey: "operator-key-123",
      });
      const status = await call(39, "vrdex_list_my_media_submissions", {});
      const invalid = await call(40, "vrdex_profile_media_submit", {
        slug: "community-dj",
        sourceUrl: "https://media.example.test/press.webp",
        credit: "Artist press kit",
        expectedUpdatedAt: 123,
        idempotencyKey: "operator-key-456",
        placement: "gallery",
      });
      const invalidStatus = await call(41, "vrdex_list_my_media_submissions", {});
      const unsupported = await call(42, "vrdex_profile_media_submit", {
        slug: "community-dj",
        sourceUrl: "https://media.example.test/unsupported.bin",
        credit: "Artist press kit",
        expectedUpdatedAt: 123,
        idempotencyKey: "operator-key-unsupported",
      });
      const unsupportedReplay = await call(43, "vrdex_profile_media_submit", {
        slug: "community-dj",
        sourceUrl: "https://media.example.test/unsupported.bin",
        credit: "Artist press kit",
        expectedUpdatedAt: 123,
        idempotencyKey: "operator-key-unsupported",
      });
      await call(44, "vrdex_profile_media_submit", {
        slug: "community-dj",
        sourceUrl: "https://images.example.test/press.webp?signature=AbCe&expires=2&issued=1&",
        credit: "Artist press kit",
        expectedUpdatedAt: 123,
        idempotencyKey: "operator-key-123",
      });
      console.log(JSON.stringify({
        importedIntentIds,
        invalid,
        invalidStatus,
        mutationArgs,
        queryArgs,
        status,
        statusAuditResults,
        submitted,
        unsupported,
        unsupportedReplay,
        verificationChecks,
      }));
    `);
    const result = JSON.parse(output) as {
      importedIntentIds: string[];
      invalid: string;
      invalidStatus: string;
      mutationArgs: Array<Record<string, unknown>>;
      queryArgs: Array<Record<string, unknown>>;
      status: string;
      statusAuditResults: string[];
      submitted: string;
      unsupported: string;
      unsupportedReplay: string;
      verificationChecks: number;
    };

    assert.deepEqual(result.importedIntentIds, ["intent_private_123", "intent_private_123",
    ]);
    assert.equal(result.mutationArgs.length, 8);
    assert.equal(result.verificationChecks, 4);
    assert.equal(result.mutationArgs[0]?.idempotencyKeyHash, result.mutationArgs[6]?.idempotencyKeyHash);
    assert.notEqual(result.mutationArgs[0]?.requestFingerprint, result.mutationArgs[6]?.requestFingerprint);
    assert.deepEqual(result.statusAuditResults, ["accepted", "readback_warning",
    ]);
    assert.equal(result.mutationArgs[0]?.actorUserId, "user_123");
    assert.equal("ownerUserId" in (result.mutationArgs[0] ?? {}), false);
    assert.equal(result.mutationArgs[0]?.sourceUrl, "https://images.example.test/press.webp?signature=AbCd&expires=2&issued=1&");
    assert.equal(result.mutationArgs[0]?.credit, "Artist press kit");
    assert.equal(result.mutationArgs[1]?.emailVerified, true);
    assert.equal(typeof result.mutationArgs[1]?.emailVerificationAttestedAt, "number");
    assert.match(String(result.mutationArgs[0]?.idempotencyKeyHash), /^[0-9a-f]{64}$/);
    assert.equal(JSON.stringify(result.mutationArgs).includes("operator-key-123"), false);
    assert.deepEqual(result.queryArgs,
      Array.from({ length: 2 }, () => ({ actorUserId: "user_123",
        oauthTokenId: "token-123",
        oauthClientId: "vrdx_app_test",
        oauthResource: "https://app.example.test/mcp",
        paginationOpts: { cursor: null, numItems: 20 },
      })),
    );
    assert.match(result.submitted, /"operation":"submit"/);
    assert.match(result.submitted, /"replayed":false/);
    assert.match(result.submitted, /"requestedPlacement":"gallery"/);
    assert.doesNotMatch(result.submitted, /"isError":true/);
    assert.match(result.status, /"submissions"/);
    assert.match(result.status, /"status":"submitted"/);
    assert.match(result.invalid, /unrecognized|invalid/i);
    assert.match(result.invalidStatus, /temporarily unavailable/i);
    assert.match(result.unsupported, /supported valid still image/i);
    assert.match(result.unsupportedReplay, /supported valid still image/i);
    assert.doesNotMatch(
      result.submitted + result.status,
      /intent_private_123|sourceUrl|uploadToken|storageKey|contentSha256|never-print-this-token/,
    );
  });

  it("sends every uncertain media submission back to status and the same key", () => {
    const output = runMcpProbe(`
      import { createVrdexMcpHandler } from "./apps/web/src/lib/server/vrdex-mcp.ts";
      import { McpProfileMediaImportError } from "./apps/web/src/lib/server/profile-media-mcp-import.ts";

      let mode = "prepare_uncertain";
      const handler = createVrdexMcpHandler({
        authInfo: {
          token: "never-print-this-token",
          clientId: "vrdx_app_test",
          scopes: ["mcp:write", "assets:contribute"],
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
            if (mode === "prepare_uncertain") throw new Error("transport ended mid-prepare");
            if (args.emailVerified === undefined) return { status: "verification_required" };
            if (mode === "processing") return { status: "processing" };
            return { status: "pending", intentId: "intent_private_123", submissionId: "submission_123" };
          },
          query: async () => null,
        },
        completeProfileMediaSubmissionImport: async () => {
          if (mode === "host_rate") throw new McpProfileMediaImportError("private source signature", "indeterminate", "CONTRIBUTION_HOST_RATE");
          throw new McpProfileMediaImportError("transport ended after maybe committing", "indeterminate");
        },
        verifyContributorEmail: async () => true,
      });

      async function submit(id, key) {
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
              name: "vrdex_profile_media_submit",
              arguments: {
                slug: "community-dj",
                sourceUrl: "https://media.example.test/press.webp",
                credit: "Artist press kit",
                expectedUpdatedAt: 123,
                idempotencyKey: key,
              },
            },
          }),
        }));
        return await response.text();
      }

      const prepareUncertain = await submit(44, "operator-key-prepare");
      mode = "processing";
      const processing = await submit(45, "operator-key-processing");
      mode = "import_uncertain";
      const importUncertain = await submit(46, "operator-key-import");
      mode = "host_rate";
      const hostRate = await submit(47, "operator-key-throttle");

      console.log(JSON.stringify({ importUncertain, prepareUncertain, processing, hostRate }));
    `);
    const result = JSON.parse(output) as {
      importUncertain: string;
      prepareUncertain: string;
      processing: string;
      hostRate: string;
    };

    // An unknown commit outcome sends the operator to status and back to the
    // same key. A new key would propose the image a second time.
    assert.match(result.prepareUncertain, /Check your media submission status, then replay only the same idempotency key/);
    assert.doesNotMatch(result.prepareUncertain, /new idempotency key/);

    assert.match(result.processing, /Check your media submission status and do not retry automatically/);
    assert.doesNotMatch(result.processing, /new idempotency key/);

    assert.match(result.importUncertain, /Check your media submission status, then replay only the same idempotency key/);
    assert.doesNotMatch(result.importUncertain, /new idempotency key/);
    const rate = JSON.parse(result.hostRate.split(/\r?\n/).find((line) => line.startsWith("data: "))?.slice(6) ?? result.hostRate).result;
    assert.equal(rate.structuredContent.code, "CONTRIBUTION_HOST_RATE");
    assert.equal(rate.structuredContent.operationState, "in_progress");
    assert.equal(rate.structuredContent.retryable, true);
    assert.equal(rate.structuredContent.nextAction, "retry_same_key");
    assert.equal(rate.structuredContent.retryAfterMs, 60000);
    assert.deepEqual(JSON.parse(rate.content[0].text), rate.structuredContent);
    assert.doesNotMatch(JSON.stringify(rate), /private|operator review|Do not retry automatically/);
  });

  it("reports a Clerk verification failure as nothing submitted with same-key retry guidance", () => {
    const output = runMcpProbe(`
      import { createVrdexMcpHandler } from "./apps/web/src/lib/server/vrdex-mcp.ts";

      const prepareArgs = [];
      const handler = createVrdexMcpHandler({
        authInfo: {
          token: "never-print-this-token",
          clientId: "vrdx_app_test",
          scopes: ["mcp:write", "assets:contribute"],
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
            if (args.toolName !== undefined) return {};
            prepareArgs.push(args);
            return { status: "verification_required" };
          },
          query: async () => null,
        },
        completeProfileMediaSubmissionImport: async () => {
          throw new Error("importer must not run");
        },
        verifyContributorEmail: async () => {
          throw new Error("clerk is unavailable");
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
          id: 47,
          method: "tools/call",
          params: {
            name: "vrdex_profile_media_submit",
            arguments: {
              slug: "community-dj",
              sourceUrl: "https://media.example.test/press.webp",
              credit: "Artist press kit",
              expectedUpdatedAt: 123,
              idempotencyKey: "operator-key-clerk-down",
            },
          },
        }),
      }));
      const body = await response.text();
      const marker = "data: ";
      const markerAt = body.indexOf(marker);
      const payload = markerAt === -1
        ? body
        : body.slice(markerAt + marker.length).split(String.fromCharCode(10))[0];
      const result = JSON.parse(payload).result;

      console.log(JSON.stringify({
        isError: result.isError,
        prepareCalls: prepareArgs.length,
        text: result.content.map((entry) => entry.text).join(" "),
      }));
    `);
    const result = JSON.parse(output) as {
      isError: boolean;
      prepareCalls: number;
      text: string;
    };

    // A Clerk outage before any write is deterministic: nothing landed, so the
    // same key is the only safe retry.
    assert.equal(result.isError, true);
    assert.match(result.text, /nothing was submitted/i);
    assert.match(result.text, /same idempotency key/i);
    assert.doesNotMatch(result.text, /may have started/);
    assert.equal(result.prepareCalls, 1);
  });

  it("rejects stale media updates definitively and does not invoke the importer", () => {
    const output = runMcpProbe(`
      import { ConvexError } from "convex/values";
      import { createVrdexMcpHandler } from "./apps/web/src/lib/server/vrdex-mcp.ts";

      let importerCalled = false;
      const handler = createVrdexMcpHandler({
        authInfo: {
          token: "never-print-this-token",
          clientId: "vrdx_app_test",
          scopes: ["mcp:write", "assets:write"],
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
            if (args.expectedMediaVersion) {
              throw new ConvexError({ code: "MCP_MEDIA_VERSION_CONFLICT" });
            }
            return {};
          },
          query: async () => null,
        },
        completeProfileMediaImport: async () => {
          importerCalled = true;
          return { assetIds: [] };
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
          id: 37,
          method: "tools/call",
          params: {
            name: "vrdex_profile_media_manage",
            arguments: {
              operation: "add_from_url",
              slug: "dj-media",
              expectedMediaVersion: "a".repeat(64),
              idempotencyKey: "operator-key-123",
              sourceUrl: "https://media.example.test/press.webp",
              metadata: { label: "Press photo" },
              placements: ["gallery"],
            },
          },
        }),
      }));

      console.log(JSON.stringify({ body: await response.text(), importerCalled }));
    `);
    const result = JSON.parse(output) as { body: string; importerCalled: boolean };

    assert.equal(result.importerCalled, false);
    assert.match(result.body, /Profile media changed after it was read/);
    assert.match(result.body, /new idempotency key/);
    assert.doesNotMatch(result.body, /may have completed|never-print-this-token/);
  });
});

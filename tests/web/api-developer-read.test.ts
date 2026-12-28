import assert from "node:assert/strict";
import { describe, it } from "node:test";

import {
  type ApiRoute,
  type QueryCredential,
  assertBearerRequired,
  assertQueryTokenRejected,
  runApiProbe,
} from "./_apiRouteProbe";

describe("developer read API authority", () => {
  it("maps user-owned personal tokens and user-delegated OAuth tokens to a developer owner", () => {
    const output = runApiProbe(`
      import assert from "node:assert/strict";
      import {
        developerReadAuthorityForCredential,
        normalizeDeveloperTokenExpiry,
      } from "./apps/web/src/lib/server/api-developer-read.ts";

      assert.deepEqual(
        developerReadAuthorityForCredential({
          kind: "api_token",
          ownerKind: "user",
          ownerUserId: "user_123",
          scopes: ["developer:read"],
          tokenId: "token_123",
          trustTier: "personal",
        }),
        { ok: true, ownerUserId: "user_123", source: "personal_api_token" },
      );

      assert.deepEqual(
        developerReadAuthorityForCredential({
          kind: "oauth",
          clientId: "vrdx_app_000000000000000000000000",
          scopes: ["developer:read"],
          subjectType: "user",
          trustTier: "standard",
          userId: "user_456",
        }),
        { ok: true, ownerUserId: "user_456", source: "user_delegated_oauth" },
      );

      assert.equal(normalizeDeveloperTokenExpiry(2_000, 1_000), 2_000);
      assert.equal(normalizeDeveloperTokenExpiry(undefined, 1_000), undefined);
      assert.throws(() => normalizeDeveloperTokenExpiry(1_000, 1_000), /future timestamp/);
      assert.throws(() => normalizeDeveloperTokenExpiry(999, 1_000), /future timestamp/);

      console.log("ok");
    `);

    assert.match(output, /ok/);
  });

  it("does not treat anonymous, community-owned, or app-only credentials as user authority", () => {
    const output = runApiProbe(`
      import assert from "node:assert/strict";
      import { developerReadAuthorityForCredential } from "./apps/web/src/lib/server/api-developer-read.ts";

      assert.deepEqual(
        developerReadAuthorityForCredential({ kind: "anonymous" }),
        { ok: false, reason: "anonymous" },
      );

      assert.deepEqual(
        developerReadAuthorityForCredential({
          kind: "api_token",
          ownerCommunityProfileId: "profile_123",
          ownerKind: "community",
          ownerUserId: "user_123",
          scopes: ["developer:read"],
          tokenId: "token_123",
          trustTier: "personal",
        }),
        { ok: false, reason: "non_user_authority" },
      );

      assert.deepEqual(
        developerReadAuthorityForCredential({
          kind: "oauth",
          applicationId: "application_123",
          clientId: "vrdx_app_000000000000000000000000",
          ownerKind: "user",
          ownerUserId: "user_123",
          scopes: ["developer:read"],
          subjectType: "client",
          trustTier: "standard",
        }),
        { ok: false, reason: "non_user_authority" },
      );

      console.log("ok");
    `);

    assert.match(output, /ok/);
  });

  it("allows only personal API tokens to mint another personal API token", () => {
    const output = runApiProbe(`
      import assert from "node:assert/strict";
      import { canCreatePersonalApiToken } from "./apps/web/src/lib/server/api-developer-read.ts";

      assert.equal(canCreatePersonalApiToken({
        kind: "api_token",
        ownerKind: "user",
        ownerUserId: "user_123",
        scopes: ["developer:write"],
        tokenId: "token_123",
        trustTier: "personal",
      }), true);

      assert.equal(canCreatePersonalApiToken({
        kind: "oauth",
        clientId: "vrdx_app_000000000000000000000000",
        scopes: ["developer:write"],
        subjectType: "user",
        trustTier: "standard",
        userId: "user_123",
      }), false);

      assert.equal(canCreatePersonalApiToken({ kind: "anonymous" }), false);
      console.log("ok");
    `);

    assert.match(output, /ok/);
  });

  it("passes the authenticated owner and bounded list options to both developer queries", () => {
    runApiProbe(`
      import assert from "node:assert/strict";
      import { getFunctionName } from "convex/server";
      import { createApiTokenValue } from "./packages/api-contracts/src/tokens.ts";
      import { withRouteModules } from "./tests/web/_routeModules.mjs";

      process.env.VRDEX_API_TOKEN_PEPPER = "fixture";
      const calls = [];
      let ownerUserId, item;
      globalThis.listClient = {
        async mutation(ref, { requiredScopes, routeClass }) {
          calls.push([getFunctionName(ref), requiredScopes, routeClass]);
          return { ok: true, ownerKind: "user", ownerUserId, tokenId: "id", scopes: requiredScopes, trustTier: "personal" };
        },
        async query(ref, args) {
          calls.push([getFunctionName(ref), args]);
          return item ? [{ ...item, internalOnly: "not a response field" }] : [];
        },
      };
      const sources = {
        "@/lib/server/convex-http": 'export const convexAdminHttpClient = () => globalThis.listClient; export const convexHttpClient = () => { throw Error("unexpected public client"); };',
      };
      await withRouteModules(sources, async () => {
        const tokens = await import("./apps/web/src/app/api/v0/developer/tokens/route.ts");
        const apps = await import("./apps/web/src/app/api/v0/developer/oauth-apps/route.ts");
        const routes = [
          {
            get: tokens.GET, path: "tokens", key: "tokens", query: "apiTokens:listDeveloperTokensForApiOwner",
            row: { id: "token", tokenPrefix: "prefix", label: "Test", scopes: ["developer:read"], trustTier: "personal" },
          },
          {
            get: apps.GET, path: "oauth-apps", key: "applications", query: "oauthApps:listDeveloperApplicationsForApiOwner",
            row: {
              id: "app", clientId: "test", clientType: "public", displayName: "Test", trustTier: "standard",
              redirectUris: [], allowedScopes: [], allowedGrants: [], activeSecretPrefixes: [],
            },
          },
        ];
        for (const [owner, options, includeRevoked, limit, empty] of [
          ["first", "?includeRevoked=true&limit=501", true, 100, false],
          ["second", "", false, 50, false],
          ["empty", "?limit=2", false, 2, true],
        ]) {
          ownerUserId = owner;
          const headers = { authorization: "Bearer " + createApiTokenValue().tokenValue };
          for (const { get, path, key, query, row } of routes) {
            item = empty ? undefined : { ...row, ownerUserId, ownerKind: "user", status: "active", createdAt: 1000, updatedAt: 2000 };
            const response = await get(new Request("https://example.test/api/v0/developer/" + path + options, { headers }));
            assert.equal(response.status, 200);
            assert.deepEqual(await response.json(), { [key]: empty ? [] : [item] });
            assert.deepEqual(calls.splice(0), [
              ["apiTokens:validateBearerTokenHash", ["developer:read"], "developer_credential_management"],
              [query, { ownerUserId, includeRevoked, limit }],
            ]);
          }
        }
      });
    `);
  });

  it("rejects expired dashboard requests before preparing a token", () => {
    runApiProbe(`
      import assert from "node:assert/strict";
      import { withRouteModules } from "./tests/web/_routeModules.mjs";

      const state = globalThis.tokenRoute = { calls: [] };
      const sources = {
        "@/lib/server/auth": 'export const convexAuthToken = async () => "session"; export const isUnauthenticatedError = () => false; export const unauthenticatedResponse = () => Response.error();',
        "@/lib/server/convex-http": 'export const convexHttpClient = () => ({setAuth(value) { globalThis.tokenRoute.session = value; }, async mutation(ref, args) { globalThis.tokenRoute.calls.push(args); return {label: args.label}; }}); export const convexAdminHttpClient = () => { throw Error("unexpected admin call"); };',
      };
      await withRouteModules(sources, async () => {
        delete process.env.VRDEX_API_TOKEN_PEPPER;
        const { POST } = await import("./apps/web/src/app/api/developer/tokens/route.ts");
        const create = (expiresAt) => POST(new Request("https://example.test/api/developer/tokens", {
          method: "POST", body: JSON.stringify({ label: "  Test   label ", expiresAt }),
        }));

        const expired = await create(Date.now() - 1);
        assert.equal(expired.status, 400);
        assert.match((await expired.json()).detail, /future timestamp/);
        assert.equal((await create("invalid")).status, 400);
        assert.equal((await create(undefined)).status, 500);
        assert.equal(state.calls.length, 0);

        process.env.VRDEX_API_TOKEN_PEPPER = "fixture";
        const future = Date.now() + 60_000;
        for (const value of [undefined, null, "", future, future + 0.5]) {
          const response = await create(value);
          assert.equal(response.status, 200);
          assert.equal(response.headers.get("cache-control"), "private, no-store");
          const payload = await response.json();
          assert.deepEqual(Object.keys(payload).sort(), ["token", "tokenValue"]);
          assert.deepEqual(payload.token, { label: "Test label" });
          assert.ok(typeof payload.tokenValue === "string" && payload.tokenValue.length > 0);
          const saved = state.calls.at(-1);
          assert.ok(saved.verifierHash && saved.verifierHash !== payload.tokenValue);
          assert.equal(saved.label, "Test label");
          assert.deepEqual(saved.scopes, ["public:read"]);
          assert.equal("tokenValue" in saved, false);
          assert.equal("expiresAt" in saved, typeof value === "number");
          if (typeof value === "number") assert.equal(saved.expiresAt, future);
        }
        assert.equal(state.session, "session");
        assert.equal(state.calls.length, 5);
      });
    `);
  });

  it("maps temporal token-scope eligibility failures to actionable problems", () => {
    const output = runApiProbe(`
      import assert from "node:assert/strict";
      import { temporalTokenScopeEligibilityProblem } from "./apps/web/src/lib/server/api-token-errors.ts";

      assert.deepEqual(
        temporalTokenScopeEligibilityProblem(new Error("[CONVEX] verified_email_required")),
        {
          title: "Verified email required",
          detail: "Verify the account email before creating a token with the time:parse scope.",
        },
      );
      assert.deepEqual(
        temporalTokenScopeEligibilityProblem(new Error("[CONVEX] temporal_beta_required")),
        {
          title: "Temporal beta access required",
          detail: "An active temporal parsing beta grant is required for the time:parse scope.",
        },
      );
      assert.equal(temporalTokenScopeEligibilityProblem(new Error("unrelated")), null);
      console.log("ok");
    `);

    assert.match(output, /ok/);
  });

  const client = { clientId: "vrdx_app_000000000000000000000000" };
  const routes: Array<ApiRoute & { label: string; query?: QueryCredential }> = [
    { label: "token lists", method: "GET", route: "developer/tokens" },
    { label: "OAuth app lists", method: "GET", route: "developer/oauth-apps", query: "api_token" },
    {
      label: "token creation",
      method: "POST",
      route: "developer/tokens",
      body: { label: "Local MCP" },
    },
    {
      label: "OAuth app creation",
      method: "POST",
      route: "developer/oauth-apps",
      body: { displayName: "Local MCP client", redirectUris: ["https://example.test/oauth/callback"] },
    },
    {
      label: "OAuth app secret creation",
      method: "POST",
      route: "developer/oauth-apps/[clientId]/secrets",
      params: client,
      body: { label: "Production rotation" },
    },
    {
      label: "OAuth app updates",
      method: "PATCH",
      route: "developer/oauth-apps/[clientId]",
      params: client,
      body: { displayName: "Updated MCP client" },
    },
    {
      label: "token revocation",
      method: "DELETE",
      route: "developer/tokens/[tokenId]",
      params: { tokenId: "token_123" },
    },
    {
      label: "OAuth app revocation",
      method: "DELETE",
      route: "developer/oauth-apps/[clientId]",
      params: client,
      query: "token",
    },
  ];

  for (const route of routes) {
    const { query } = route;
    if (query) {
      it(`rejects bearer-token query parameters on developer ${route.label}`, () => {
        assertQueryTokenRejected(route, query);
      });
    } else {
      it(`requires a bearer credential on developer ${route.label}`, () => {
        assertBearerRequired(route);
      });
    }
  }
});

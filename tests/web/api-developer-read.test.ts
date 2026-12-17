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

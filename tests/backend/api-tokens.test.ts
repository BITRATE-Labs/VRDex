import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { apiRouteClasses, apiScopes } from "../../packages/api-contracts/src/auth";
import type { Id } from "../../convex/_generated/dataModel";
import {
  apiRouteClassValidator,
  apiScopeValidator,
  normalizeApiTokenExpiry,
  normalizeApiTokenLabel,
  normalizeApiTokenPrefix,
  normalizeApiTokenScopes,
  normalizeApiTokenVerifierHash,
  apiTokenValidationEventMetadata,
  timingSafeEqualString,
  validateApiTokenRecord,
  type ApiScope,
} from "../../convex/_apiTokens";

const tokenId = "token123" as Id<"apiTokens">;
const ownerUserId = "user123" as Id<"users">;
const ownerCommunityProfileId = "community123" as Id<"profiles">;
type TokenRecord = NonNullable<Parameters<typeof validateApiTokenRecord>[0]>;

function tokenRecord(overrides: Partial<TokenRecord> = {}): TokenRecord {
  return {
    _id: tokenId,
    createdAt: 0,
    verifierHash: "a".repeat(64),
    ownerKind: "user" as const,
    ownerUserId,
    scopes: ["public:read", "mcp:read"] satisfies ApiScope[],
    status: "active" as const,
    trustTier: "personal" as const,
    ...overrides,
  };
}

describe("API token helpers", () => {
  it("accepts the API contract scopes and route classes in the Convex validators", () => {
    assert.deepEqual(new Set(apiScopeValidator.members.map((member) => member.value)), new Set(apiScopes));
    assert.deepEqual(apiRouteClassValidator.members.map((member) => member.value), apiRouteClasses);
  });

  it("normalizes token metadata without accepting malformed credentials", () => {
    assert.equal(normalizeApiTokenLabel("  Local   MCP token  "), "Local MCP token");
    assert.equal(normalizeApiTokenPrefix(`vrdx_${"b".repeat(24)}`), `vrdx_${"b".repeat(24)}`);
    assert.equal(normalizeApiTokenVerifierHash("c".repeat(64)), "c".repeat(64));
    assert.deepEqual(normalizeApiTokenScopes(undefined), ["public:read"]);
    assert.deepEqual(normalizeApiTokenScopes(["public:read", "mcp:read", "public:read"]), [
      "public:read",
      "mcp:read",
    ]);
    assert.equal(normalizeApiTokenExpiry(2_000, 1_000), 2_000);
    assert.equal(normalizeApiTokenExpiry(1_001, 1_000), 1_001);
    assert.equal(normalizeApiTokenExpiry(2_000.9, 1_000), 2_000);
    assert.equal(normalizeApiTokenExpiry(undefined, 1_000), undefined);
    for (const invalid of [NaN, Infinity, -Infinity, 999, 1_000.5]) {
      assert.throws(() => normalizeApiTokenExpiry(invalid, 1_000), /future/);
    }
    assert.equal(timingSafeEqualString("abc", "abc"), true);
    assert.equal(timingSafeEqualString("abc", "abd"), false);

    assert.throws(() => normalizeApiTokenLabel(""), /label/);
    assert.throws(() => normalizeApiTokenPrefix("vrdx_bad"), /prefix/);
    assert.throws(() => normalizeApiTokenVerifierHash("not-hex"), /verifier hash/);
    assert.throws(() => normalizeApiTokenScopes(["bad:scope"]), /Unsupported/);
    assert.throws(() => normalizeApiTokenExpiry(1_000, 1_000), /future/);
  });

  it("validates active API token records and rejects unsafe states", () => {
    assert.deepEqual(
      validateApiTokenRecord(tokenRecord(), {
        verifierHash: "a".repeat(64),
        requiredScopes: ["public:read"],
        now: 1_000,
      }),
      {
        ok: true,
        tokenId,
        ownerKind: "user",
        ownerUserId,
        trustTier: "personal",
        scopes: ["public:read", "mcp:read"],
      },
    );

    assert.deepEqual(
      validateApiTokenRecord(
        tokenRecord({
          ownerKind: "community",
          ownerCommunityProfileId,
          trustTier: "trusted_partner",
        }),
        {
          verifierHash: "a".repeat(64),
          requiredScopes: ["mcp:read"],
          now: 1_000,
        },
      ),
      {
        ok: true,
        tokenId,
        ownerKind: "community",
        ownerUserId,
        ownerCommunityProfileId,
        trustTier: "trusted_partner",
        scopes: ["public:read", "mcp:read"],
      },
    );

    assert.deepEqual(
      validateApiTokenRecord(tokenRecord(), {
        verifierHash: "b".repeat(64),
        requiredScopes: ["public:read"],
        now: 1_000,
      }),
      { ok: false, reason: "not_found" },
    );
    assert.deepEqual(
      validateApiTokenRecord(tokenRecord({ status: "revoked" }), {
        verifierHash: "a".repeat(64),
        requiredScopes: ["public:read"],
        now: 1_000,
      }),
      { ok: false, reason: "revoked" },
    );
    assert.deepEqual(
      validateApiTokenRecord(tokenRecord({ expiresAt: 1_000 }), {
        verifierHash: "a".repeat(64),
        requiredScopes: ["public:read"],
        now: 1_000,
      }),
      { ok: false, reason: "expired" },
    );
    assert.deepEqual(
      validateApiTokenRecord(tokenRecord(), {
        verifierHash: "a".repeat(64),
        requiredScopes: ["events:write"],
        now: 1_000,
      }),
      { ok: false, reason: "missing_scope" },
    );
  });

  it("expires unused Wardrobe connections without extending an explicit expiry", () => {
    const pending = tokenRecord({ createdAt: 100, scopes: ["wardrobe:sync"] });
    const check = (record: TokenRecord, now: number) => validateApiTokenRecord(record, {
      verifierHash: pending.verifierHash, requiredScopes: record.scopes, now,
    });
    const expired = { ok: false, reason: "expired" };
    assert.equal(check(pending, 180_099).ok, true);
    assert.deepEqual(check(pending, 180_100), expired);
    assert.deepEqual(check({ ...pending, expiresAt: 500 }, 500), expired);
    assert.equal(check({ ...pending, lastUsedAt: 200 }, 190_000).ok, true);
    assert.deepEqual(check({ ...pending, lastUsedAt: 200, expiresAt: 500 }, 190_000), expired);
    assert.equal(check(tokenRecord(), 190_000).ok, true);
  });

  it("maps revoked token validation to a rejected usage event", () => {
    assert.deepEqual(
      apiTokenValidationEventMetadata(
        validateApiTokenRecord(tokenRecord({ status: "revoked" }), {
          verifierHash: "a".repeat(64),
          requiredScopes: ["public:read"],
          now: 1_000,
        }),
      ),
      {
        eventType: "validation_rejected",
        result: "revoked",
        statusCodeClass: "4xx",
      },
    );

    assert.deepEqual(
      apiTokenValidationEventMetadata(
        validateApiTokenRecord(tokenRecord(), {
          verifierHash: "a".repeat(64),
          requiredScopes: ["public:read"],
          now: 1_000,
        }),
      ),
      {
        eventType: "validation_accepted",
        result: "accepted",
        statusCodeClass: "2xx",
      },
    );
  });
});

import assert from "node:assert/strict";
import { createPublicKey } from "node:crypto";
import { signingFixture, setOAuthTestEnv } from "./_oauthFixture";
import { describe, it } from "node:test";

import {
  createOAuthAccessTokenId,
  oauthAccessTokenSigningConfigured,
  oauthAccessTokenExpiresAt,
  oauthAccessTokenExpiresInSeconds,
  oauthApiResourceUri,
  oauthPublicJwks,
  oauthScopeString,
  parseOAuthScopeString,
  signOAuthAccessToken,
  verifyOAuthAccessToken,
} from "../../apps/web/src/lib/server/oauth-jwt";

function withSigningKey(
  kid: string,
  callback: (
    privateKey: ReturnType<typeof signingFixture>["privateKey"],
  ) => void,
) {
  const { privateKey, env } = signingFixture(kid);
  const restore = setOAuthTestEnv(env);
  try {
    callback(privateKey);
  } finally {
    restore();
  }
}

function accessTokenFor(scopes: Parameters<typeof oauthScopeString>[0]) {
  const tokenId = createOAuthAccessTokenId();
  const accessToken = signOAuthAccessToken({
    aud: "https://api.example.test",
    client_id: "vrdx_app_0123456789abcdef01234567",
    exp: Math.floor(oauthAccessTokenExpiresAt(1_800_000_000_000) / 1000),
    iat: Math.floor(1_800_000_000_000 / 1000),
    iss: "https://issuer.example.test",
    jti: tokenId,
    scope: oauthScopeString(scopes),
    sub: "vrdx_app_0123456789abcdef01234567",
  });
  return { tokenId, accessToken };
}

describe("OAuth JWT access tokens", () => {
  it("signs audience-bound access tokens and rejects wrong resources", () => {
    withSigningKey("test-key", () => {
      const { tokenId, accessToken } = accessTokenFor([
        "public:read",
        "mcp:read",
      ]);
      const claims = verifyOAuthAccessToken(accessToken, {
        audience: "https://api.example.test",
        issuer: "https://issuer.example.test",
        now: 1_800_000_001_000,
      });

      assert.equal(claims.jti, tokenId);
      assert.equal(claims.client_id, "vrdx_app_0123456789abcdef01234567");
      assert.equal(claims.scope, "public:read mcp:read");
      assert.throws(
        () =>
          verifyOAuthAccessToken(accessToken, {
            audience: "https://mcp.example.test",
            issuer: "https://issuer.example.test",
            now: 1_800_000_001_000,
          }),
        /audience/,
      );
    });
  });

  it("verifies access tokens signed by a retained previous public key", () => {
    withSigningKey("previous-key", (privateKey) => {
      const next = signingFixture("next-key");
      const { tokenId, accessToken } = accessTokenFor(["public:read"]);
      const previousPublicJwk = createPublicKey(privateKey).export({
        format: "jwk",
      });
      process.env.VRDEX_OAUTH_ACCESS_TOKEN_SIGNING_KEY =
        next.env.VRDEX_OAUTH_ACCESS_TOKEN_SIGNING_KEY;
      process.env.VRDEX_OAUTH_ACCESS_TOKEN_SIGNING_KID =
        next.env.VRDEX_OAUTH_ACCESS_TOKEN_SIGNING_KID;
      process.env.VRDEX_OAUTH_ACCESS_TOKEN_ADDITIONAL_PUBLIC_JWKS =
        JSON.stringify({
          keys: [
            {
              ...previousPublicJwk,
              alg: "RS256",
              kid: "previous-key",
              use: "sig",
            },
          ],
        });

      const claims = verifyOAuthAccessToken(accessToken, {
        audience: "https://api.example.test",
        issuer: "https://issuer.example.test",
        now: 1_800_000_001_000,
      });
      const jwks = oauthPublicJwks();

      assert.equal(claims.jti, tokenId);
      assert.deepEqual(jwks.keys.map((key) => key.kid).sort(), [
        "next-key",
        "previous-key",
      ]);
    });
  });

  it("normalizes scope strings and token lifetimes", () => {
    assert.match(createOAuthAccessTokenId(), /^vrdx_at_[0-9a-f]{32}$/);
    assert.equal(oauthAccessTokenExpiresInSeconds(), 3600);
    assert.deepEqual(
      parseOAuthScopeString("public:read mcp:read public:read", [
        "public:read",
      ]),
      ["public:read", "mcp:read"],
    );
    assert.deepEqual(parseOAuthScopeString("", ["public:read"]), [
      "public:read",
    ]);
    assert.throws(
      () => parseOAuthScopeString("bad:scope", ["public:read"]),
      /Unsupported/,
    );
  });

  it("normalizes configured API resources and signing-key availability", () => {
    const restore = setOAuthTestEnv({
      VRDEX_PUBLIC_API_BASE_URL: "https://api.example.test/api/v0",
      VRDEX_OAUTH_ACCESS_TOKEN_SIGNING_KEY: undefined,
    });

    try {
      assert.equal(
        oauthApiResourceUri(new Request("https://app.example.test/mcp")),
        "https://api.example.test",
      );
      assert.equal(oauthAccessTokenSigningConfigured(), false);
      process.env.VRDEX_OAUTH_ACCESS_TOKEN_SIGNING_KEY = "key";
      assert.equal(oauthAccessTokenSigningConfigured(), true);
    } finally {
      restore();
    }
  });
});

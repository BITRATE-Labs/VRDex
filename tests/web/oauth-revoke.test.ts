import assert from "node:assert/strict";
import {
  clientId,
  tokenId,
  refreshToken,
  oauthRouteFixture,
  unexpectedMutation,
} from "./_oauthFixture";
import { describe, it } from "node:test";

import { createOAuthClientSecretValue } from "../../packages/api-contracts/src/oauth";
import { signOAuthAccessToken } from "../../apps/web/src/lib/server/oauth-jwt";
import {
  oauthRevokeResponse,
  type OAuthRevokeMutations,
} from "../../apps/web/src/lib/server/oauth-revoke";

const { request: revokeRequest, withOAuthEnv } = oauthRouteFixture("revoke");

function defaultMutations(): OAuthRevokeMutations {
  return {
    revokeClientAccessToken: unexpectedMutation("revokeClientAccessToken"),
    revokeClientRefreshToken: unexpectedMutation("revokeClientRefreshToken"),
  };
}

function accessToken(audience = "https://app.example.test/mcp") {
  const nowSeconds = Math.floor(Date.now() / 1000);

  return signOAuthAccessToken({
    aud: audience,
    client_id: clientId,
    exp: nowSeconds + 3600,
    iat: nowSeconds,
    iss: "https://app.example.test",
    jti: tokenId,
    scope: "public:read mcp:read",
    sub: "user_0123456789abcdef",
  });
}

async function revokeAccess(hint: string) {
  let mutationInput:
    | Parameters<OAuthRevokeMutations["revokeClientAccessToken"]>[0]
    | undefined;
  const mutations = defaultMutations();

  mutations.revokeClientAccessToken = async (input) => {
    mutationInput = input;

    return { ok: true };
  };

  const response = await oauthRevokeResponse(
    revokeRequest({
      token: accessToken(),
      token_type_hint: hint,
    }),
    { mutations },
  );
  return { response, mutationInput };
}

async function revokeRefresh(
  hint: string,
  params: { client_id?: string },
  headers?: HeadersInit,
) {
  let mutationInput:
    | Parameters<OAuthRevokeMutations["revokeClientRefreshToken"]>[0]
    | undefined;
  const mutations = defaultMutations();

  mutations.revokeClientRefreshToken = async (input) => {
    mutationInput = input;

    return { ok: true };
  };

  const response = await oauthRevokeResponse(
    revokeRequest(
      { ...params, token: refreshToken, token_type_hint: hint },
      headers,
    ),
    { mutations },
  );
  return { response, mutationInput };
}

describe("OAuth revoke route helper", () => {
  it("revokes JWT access tokens without requiring client credentials", async () => {
    await withOAuthEnv(async () => {
      const { response, mutationInput } = await revokeAccess("access_token");

      assert.equal(response.status, 200);
      assert.equal(response.headers.get("cache-control"), "no-store");
      assert.equal(response.headers.get("pragma"), "no-cache");
      assert.equal(await response.text(), "");
      assert.deepEqual(mutationInput, { clientId, tokenId });
    });
  });

  it("revokes public-client refresh tokens by hash and client id", async () => {
    await withOAuthEnv(async () => {
      const { response, mutationInput } = await revokeRefresh("refresh_token", {
        client_id: clientId,
      });

      assert.equal(response.status, 200);
      assert.ok(mutationInput);
      assert.equal(mutationInput.clientId, clientId);
      assert.match(mutationInput.refreshTokenHash, /^[0-9a-f]{64}$/);
      assert.notEqual(mutationInput.refreshTokenHash, refreshToken);
      assert.equal(mutationInput.secretPrefix, undefined);
      assert.equal(mutationInput.verifierHash, undefined);
    });
  });

  it("passes confidential-client authentication metadata for refresh-token revocation", async () => {
    await withOAuthEnv(async () => {
      const secret = createOAuthClientSecretValue();
      const { response, mutationInput } = await revokeRefresh(
        "refresh_token",
        {},
        {
          authorization: `Basic ${Buffer.from(`${clientId}:${secret.secretValue}`).toString("base64")}`,
        },
      );

      assert.equal(response.status, 200);
      assert.ok(mutationInput);
      assert.equal(mutationInput.clientId, clientId);
      assert.equal(mutationInput.secretPrefix, secret.secretPrefix);
      assert.match(mutationInput.verifierHash ?? "", /^[0-9a-f]{64}$/);
      assert.notEqual(mutationInput.verifierHash, secret.secretValue);
    });
  });

  it("falls back to access-token revocation when the hint says refresh token", async () => {
    await withOAuthEnv(async () => {
      const { response, mutationInput } = await revokeAccess("refresh_token");

      assert.equal(response.status, 200);
      assert.equal(await response.text(), "");
      assert.deepEqual(mutationInput, { clientId, tokenId });
    });
  });

  it("falls back to refresh-token revocation when the hint says access token", async () => {
    await withOAuthEnv(async () => {
      const { response, mutationInput } = await revokeRefresh("access_token", {
        client_id: clientId,
      });

      assert.equal(response.status, 200);
      assert.equal(await response.text(), "");
      assert.ok(mutationInput);
      assert.equal(mutationInput.clientId, clientId);
      assert.match(mutationInput.refreshTokenHash, /^[0-9a-f]{64}$/);
      assert.notEqual(mutationInput.refreshTokenHash, refreshToken);
    });
  });

  it("keeps malformed or unknown revocation requests indistinguishable", async () => {
    await withOAuthEnv(async () => {
      const mutations = defaultMutations();
      const malformedContentType = await oauthRevokeResponse(
        new Request("https://app.example.test/oauth/revoke", {
          body: JSON.stringify({ token: accessToken() }),
          headers: { "content-type": "application/json" },
          method: "POST",
        }),
        { mutations },
      );

      assert.equal(malformedContentType.status, 200);
      assert.equal(await malformedContentType.text(), "");

      const unknownToken = await oauthRevokeResponse(
        revokeRequest({ client_id: clientId, token: "not-a-token" }),
        { mutations },
      );

      assert.equal(unknownToken.status, 200);
      assert.equal(await unknownToken.text(), "");
    });
  });
});

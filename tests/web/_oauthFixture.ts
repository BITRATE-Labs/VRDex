import { generateKeyPairSync } from "node:crypto";

export const clientId = "vrdx_app_0123456789abcdef01234567";
export const tokenId = "vrdx_at_0123456789abcdef0123456789abcdef";
export const refreshToken =
  "vrdx_rt_0123456789abcdef0123456789abcdef0123456789abcdef";

export function unexpectedMutation(name: string) {
  return async () => {
    throw new Error(`Unexpected ${name} mutation.`);
  };
}

export function setOAuthTestEnv(values: Record<string, string | undefined>) {
  const previous = Object.keys(values).map(
    (key) => [key, process.env[key]] as const,
  );
  function apply(key: string, value: string | undefined) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  for (const [key, value] of Object.entries(values)) apply(key, value);
  return () => {
    for (const [key, value] of previous) apply(key, value);
  };
}

export function signingFixture(kid: string) {
  const { privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
  return {
    privateKey,
    env: {
      VRDEX_OAUTH_ACCESS_TOKEN_SIGNING_KEY: privateKey
        .export({ format: "pem", type: "pkcs8" })
        .toString(),
      VRDEX_OAUTH_ACCESS_TOKEN_SIGNING_KID: kid,
      VRDEX_OAUTH_ACCESS_TOKEN_ADDITIONAL_PUBLIC_JWKS: undefined,
    },
  };
}

export function oauthRouteFixture(route: "token" | "revoke") {
  async function withOAuthEnv<T>(callback: () => Promise<T>) {
    const restore = setOAuthTestEnv({
      ...signingFixture(route + "-route-test").env,
      VRDEX_OAUTH_CLIENT_SECRET_PEPPER: "client-secret-pepper",
      VRDEX_OAUTH_REFRESH_TOKEN_PEPPER: "refresh-token-pepper",
      VRDEX_PUBLIC_API_BASE_URL: undefined,
      VRDEX_MCP_RESOURCE_URI: undefined,
      VRDEX_OAUTH_ISSUER_URL: undefined,
    });
    try {
      return await callback();
    } finally {
      restore();
    }
  }

  function request(params: Record<string, string>, headers: HeadersInit = {}) {
    return new Request("https://app.example.test/oauth/" + route, {
      body: new URLSearchParams(params),
      headers: {
        "content-type": "application/x-www-form-urlencoded",
        ...headers,
      },
      method: "POST",
    });
  }
  return { request, withOAuthEnv };
}

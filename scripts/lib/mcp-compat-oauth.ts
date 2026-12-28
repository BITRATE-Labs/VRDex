import assert from "node:assert/strict";
import { isExpectedOAuthAuthorizationRedirect } from "./mcp-smoke-diagnostics";
import {
  type SmokeResult,
  type HostedOAuthMetadata,
  urlForPath,
  assertHttpStatus,
  responseJson,
  stringField,
  stringArrayField,
  type SmokeOptions,
} from "./mcp-compat-http";
import { writeToolResourceScopes, ownedReadToolScopes } from "./mcp-compat-tools";

export async function smokeHostedOAuthMetadata(url: URL, results: SmokeResult[]): Promise<HostedOAuthMetadata> {
  const protectedResourceUrl = urlForPath(url.origin, "/.well-known/oauth-protected-resource/mcp");
  const protectedResource = await fetch(protectedResourceUrl, { headers: { accept: "application/json" } });

  await assertHttpStatus(protectedResource, 200, "OAuth protected-resource metadata");

  const protectedResourceBody = await responseJson(protectedResource, "OAuth protected-resource metadata");
  const resource = stringField(protectedResourceBody.resource, "protected resource");
  const authorizationServers = stringArrayField(
    protectedResourceBody.authorization_servers,
    "authorization servers",
  );
  const scopes = stringArrayField(protectedResourceBody.scopes_supported, "protected resource scopes");

  assert.equal(resource, url.toString());
  assert.equal(scopes.includes("mcp:read"), true);

  const issuer = authorizationServers[0];

  assert.notEqual(issuer, undefined);

  const authorizationServerUrl = urlForPath(issuer, "/.well-known/oauth-authorization-server");
  const authorizationServer = await fetch(authorizationServerUrl, { headers: { accept: "application/json" } });

  await assertHttpStatus(authorizationServer, 200, "OAuth authorization-server metadata");

  const authorizationServerBody = await responseJson(authorizationServer, "OAuth authorization-server metadata");
  const authorizationEndpoint = stringField(
    authorizationServerBody.authorization_endpoint,
    "authorization endpoint",
  );
  const registrationEndpoint = stringField(
    authorizationServerBody.registration_endpoint,
    "registration endpoint",
  );
  const protectedResources = stringArrayField(
    authorizationServerBody.protected_resources,
    "authorization-server protected resources",
  );

  assert.equal(stringField(authorizationServerBody.issuer, "issuer"), issuer);
  assert.equal(authorizationEndpoint, `${issuer}/oauth/authorize`);
  assert.equal(authorizationServerBody.client_id_metadata_document_supported, true);
  assert.equal(protectedResources.includes(resource), true);

  results.push({
    details: "protected-resource and authorization-server metadata passed",
    name: "Hosted OAuth metadata",
    status: "pass",
  });

  return { authorizationEndpoint, issuer, registrationEndpoint, resource, scopes };
}

function requestedHostedOAuthScopes(metadata: HostedOAuthMetadata) {
  // Every resource scope the deployment advertises, not a hardcoded pair. A
  // registration that asked only for `events:write` would pass while
  // `profile:write` was rejected, leaving the profile tools unreachable for
  // discovered clients and the smoke none the wiser.
  const resourceWrites = [...new Set(Object.values(writeToolResourceScopes))]
    .filter((scope) => metadata.scopes.includes(scope));
  const ownedReads = [...new Set(Object.values(ownedReadToolScopes).flatMap((scopes) =>
    Array.isArray(scopes) ? scopes : [scopes],
  ))].filter((scope) => metadata.scopes.includes(scope));

  return [...new Set([
    "mcp:read",
    "public:read",
    // Request every advertised scope required by a classified owned-read tool.
    ...ownedReads,
    ...(metadata.scopes.includes("mcp:write") && resourceWrites.length > 0
      ? ["mcp:write", ...resourceWrites]
      : []),
  ])];
}

export async function smokeHostedDynamicClientRegistration(
  metadata: HostedOAuthMetadata,
  options: SmokeOptions,
  results: SmokeResult[],
) {
  if (!options.dynamicRegistration) {
    results.push({
      details: "pass --dcr or set VRDEX_MCP_SMOKE_DCR=1 to register a smoke public MCP client",
      name: "Hosted Dynamic Client Registration",
      status: "skip",
    });

    return;
  }

  const requestedScopes = requestedHostedOAuthScopes(metadata);
  const registration = await fetch(metadata.registrationEndpoint, {
    body: JSON.stringify({
      client_name: "VRDex MCP Smoke Client",
      contacts: ["mailto:smoke@example.invalid"],
      grant_types: ["authorization_code", "refresh_token"],
      redirect_uris: ["http://localhost:8765/callback"],
      response_types: ["code"],
      scope: requestedScopes.join(" "),
      software_id: "vrdex-mcp-compat-smoke",
      software_version: "0.0.0",
      token_endpoint_auth_method: "none",
    }),
    headers: {
      accept: "application/json",
      "content-type": "application/json",
    },
    method: "POST",
  });

  await assertHttpStatus(registration, 201, "Dynamic Client Registration");

  const body = await responseJson(registration, "Dynamic Client Registration");

  assert.match(stringField(body.client_id, "client id"), /^vrdx_app_[0-9a-f]{24}$/);
  assert.equal(stringField(body.resource, "registered resource"), metadata.resource);
  assert.equal(stringField(body.authorization_server, "authorization server"), metadata.issuer);
  assert.equal(stringField(body.token_endpoint_auth_method, "token endpoint auth method"), "none");
  const registeredScopes = stringField(body.scope, "registered scope").split(/\s+/);

  for (const requestedScope of requestedScopes) {
    assert.equal(registeredScopes.includes(requestedScope), true);
  }

  results.push({
    details: `public MCP client registration passed for scopes=${requestedScopes.join(" ")}`,
    name: "Hosted Dynamic Client Registration",
    status: "pass",
  });
}

export async function smokeHostedClientMetadataDocument(
  metadata: HostedOAuthMetadata,
  options: SmokeOptions,
  results: SmokeResult[],
) {
  if (!options.clientMetadataDocument) {
    results.push({
      details: "pass --cimd or set VRDEX_MCP_SMOKE_CIMD=1 to probe public-client Client ID Metadata Documents",
      name: "Hosted Client ID Metadata Document",
      status: "skip",
    });

    return;
  }

  if (new URL(metadata.issuer).protocol !== "https:") {
    results.push({
      details: "Client ID Metadata Document client ids require HTTPS issuer URLs",
      name: "Hosted Client ID Metadata Document",
      status: "skip",
    });

    return;
  }

  const clientMetadataUrl = urlForPath(
    metadata.issuer,
    "/.well-known/oauth-client/vrdex-mcp-public-client",
  ).toString();
  const clientMetadata = await fetch(clientMetadataUrl, { headers: { accept: "application/json" } });
  await assertHttpStatus(clientMetadata, 200, "Client ID Metadata Document");
  const clientMetadataBody = await responseJson(clientMetadata, "Client ID Metadata Document");
  assert.equal(stringField(clientMetadataBody.client_id, "client metadata id"), clientMetadataUrl);
  const authorizationUrl = new URL(metadata.authorizationEndpoint);
  const requestedScopes = stringField(clientMetadataBody.scope, "client metadata scope").split(/\s+/);
  assert.deepEqual(requestedScopes, ["mcp:read", "public:read"]);

  authorizationUrl.searchParams.set("response_type", "code");
  authorizationUrl.searchParams.set("client_id", clientMetadataUrl);
  authorizationUrl.searchParams.set("redirect_uri", "http://localhost:8765/callback");
  authorizationUrl.searchParams.set("resource", metadata.resource);
  authorizationUrl.searchParams.set("scope", requestedScopes.join(" "));
  authorizationUrl.searchParams.set("code_challenge", "a".repeat(43));
  authorizationUrl.searchParams.set("code_challenge_method", "S256");
  authorizationUrl.searchParams.set("state", "vrdex-cimd-smoke");

  const authorization = await fetch(authorizationUrl, {
    headers: { accept: "text/html" },
    redirect: "manual",
  });

  assert.equal(
    authorization.status >= 300 && authorization.status < 400,
    true,
    `Client ID Metadata Document authorization expected a redirect, got HTTP ${authorization.status}: ${(await authorization.text()).slice(0, 300)}`,
  );

  const location = authorization.headers.get("location") ?? "";

  assert.equal(
    isExpectedOAuthAuthorizationRedirect(location, metadata.issuer),
    true,
    "Client ID Metadata Document authorization returned an unexpected authentication redirect.",
  );

  results.push({
    details: `URL-form public client id metadata was accepted for scopes=${requestedScopes.join(" ")} before the expected authentication redirect`,
    name: "Hosted Client ID Metadata Document",
    status: "pass",
  });
}

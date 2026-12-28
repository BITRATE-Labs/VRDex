import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  ApiMeCommunitiesResponseSchema,
  ApiMeEventsResponseSchema,
  ApiMeProfilesResponseSchema,
  ApiMeResponseSchema,
  ApiRateLimitUsageResponseSchema,
  createApiTokenValue,
  createBearerTokenQueryProblem,
  createOAuthClientId,
  createOAuthClientSecretValue,
  createPublicNotFoundProblem,
  DeveloperOAuthAppCreateRequestSchema,
  DeveloperOAuthAppCreateResponseSchema,
  DeveloperOAuthAppSecretCreateRequestSchema,
  DeveloperOAuthAppSecretCreateResponseSchema,
  DeveloperOAuthAppUpdateRequestSchema,
  DeveloperTokenCreateRequestSchema,
  DeveloperTokenCreateResponseSchema,
  getBearerTokenFromAuthorizationHeader,
  hasBearerTokenInUrl,
  hashApiTokenValue,
  hashOAuthClientSecretValue,
  isOAuthClientMetadataDocumentUrl,
  normalizeApiTokenLabel,
  normalizeApiTokenScopes,
  normalizeDynamicMcpClientRegistration,
  normalizeOAuthApplicationDescription,
  normalizeOAuthApplicationName,
  normalizeOAuthClientId,
  normalizeOAuthClientMetadataDocumentUrl,
  normalizeOAuthClientType,
  normalizeOAuthGrantTypes,
  normalizeOAuthOptionalUrl,
  normalizeOAuthRedirectUris,
  normalizeOAuthScopes,
  parseApiTokenValue,
  parseOAuthClientSecretValue,
  timingSafeEqualString,
} from "../src";

function confidentialAppResponse(activeSecretPrefixes: string[]) {
  return {
    clientSecretValue: "vrdx_secret_lookup.verifier",
    application: {
      id: "application123",
      clientId: "vrdx_app_0123456789abcdef01234567",
      ownerKind: "user",
      ownerUserId: "user123",
      clientType: "confidential",
      displayName: "Local MCP client",
      redirectUris: ["https://example.test/oauth/callback"],
      allowedGrants: ["authorization_code", "refresh_token", "client_credentials"],
      allowedScopes: ["public:read", "mcp:read"],
      status: "active",
      trustTier: "standard",
      createdAt: 1770000000000,
      updatedAt: 1770000000000,
      activeSecretPrefixes,
    },
  };
}

describe("@vrdex/api-contracts", () => {
  it("parses rate-limit usage responses", () => {
    ApiRateLimitUsageResponseSchema.parse({
      caller: {
        authenticated: false,
        credentialKind: "anonymous",
        quotaTier: "standard",
        routeClass: "anonymous_public_read",
      },
      currentWindow: {
        limit: 120,
        remaining: 119,
        resetAt: 1770000000000,
        retryAfterSeconds: 60,
        routeClass: "anonymous_public_read",
        windowMs: 60_000,
      },
      policies: [
        {
          limit: 120,
          routeClass: "anonymous_public_read",
          windowMs: 60_000,
        },
      ],
    });
  });

  it("parses authenticated current-caller responses", () => {
    ApiMeResponseSchema.parse({
      credential: {
        kind: "api_token",
        ownerKind: "user",
        ownerUserId: "user123",
        scopes: ["public:read"],
        tokenId: "token123",
        trustTier: "personal",
      },
      rateLimit: {
        limit: 600,
        remaining: 599,
        resetAt: 1770000000000,
        retryAfterSeconds: 60,
        routeClass: "authenticated_public_read",
        windowMs: 60_000,
      },
    });

    ApiMeResponseSchema.parse({
      credential: {
        kind: "oauth",
        clientId: "vrdx_app_0123456789abcdef01234567",
        scopes: ["public:read"],
        subjectType: "client",
        trustTier: "standard",
      },
      rateLimit: {
        limit: 600,
        remaining: 599,
        resetAt: 1770000000000,
        retryAfterSeconds: 60,
        routeClass: "authenticated_public_read",
        windowMs: 60_000,
      },
    });
  });

  it("parses authenticated current-user inventory responses", () => {
    ApiMeProfilesResponseSchema.parse({
      profiles: [
        {
          id: "profile123",
          slug: "artist-name",
          profileType: "person",
          displayName: "Artist Name",
          headline: "DJ and world hopper",
          claimState: "claimed_verified",
          publicationState: "published",
          publicSurfacingState: "public",
          creationSource: "self",
          claimedAt: 1770000000000,
          publishedAt: 1770000000000,
          updatedAt: 1770000000000,
        },
      ],
    });

    ApiMeCommunitiesResponseSchema.parse({
      communities: [
        {
          id: "profile456",
          slug: "club-name",
          profileType: "community",
          displayName: "Club Name",
          claimState: "claimed_verified",
          publicationState: "published",
          publicSurfacingState: "public",
          creationSource: "self",
          updatedAt: 1770000000000,
        },
      ],
    });

    ApiMeEventsResponseSchema.parse({
      events: [
        {
          id: "event123",
          slug: "club-night",
          title: "Club Night",
          startAt: 1770000000000,
          endAt: 1770003600000,
          timezone: "America/New_York",
          communityProfileId: "profile456",
          communitySlug: "club-name",
          communityName: "Club Name",
          sourceType: "community",
          sourceLabel: "Owner",
          publicationState: "draft_private",
          status: "scheduled",
          watchSurfaceEnabled: false,
          createdAt: 1770000000000,
          updatedAt: 1770000000000,
        },
      ],
    });
  });

  it("parses developer token creation contracts", () => {
    DeveloperTokenCreateRequestSchema.parse({
      label: "Local MCP",
      scopes: ["public:read", "developer:read"],
      expiresAt: 1770000000000,
    });

    DeveloperTokenCreateResponseSchema.parse({
      tokenValue: "vrdx_lookup.verifier",
      token: {
        id: "token123",
        tokenPrefix: "vrdx_lookup",
        ownerKind: "user",
        ownerUserId: "user123",
        label: "Local MCP",
        scopes: ["public:read", "developer:read"],
        status: "active",
        trustTier: "personal",
        createdAt: 1770000000000,
        updatedAt: 1770000000000,
      },
    });
  });

  it("parses developer OAuth app creation contracts", () => {
    DeveloperOAuthAppCreateRequestSchema.parse({
      clientType: "confidential",
      displayName: "Local MCP client",
      description: "Local development client",
      docsUrl: "https://example.test/docs",
      privacyUrl: "https://example.test/privacy",
      redirectUris: ["https://example.test/oauth/callback"],
      allowedGrants: ["authorization_code", "refresh_token", "client_credentials"],
      allowedScopes: ["public:read", "mcp:read"],
    });

    DeveloperOAuthAppCreateRequestSchema.parse({
      clientType: "public",
      displayName: "Community MCP client",
      ownerCommunitySlug: "club-example",
      redirectUris: ["https://community.example.test/oauth/callback"],
      allowedScopes: ["public:read", "mcp:read"],
    });

    DeveloperOAuthAppCreateResponseSchema.parse(confidentialAppResponse(["vrdx_secret_lookup"]));

    DeveloperOAuthAppCreateResponseSchema.parse({
      application: {
        id: "application456",
        clientId: "vrdx_app_fedcba9876543210fedcba98",
        ownerKind: "community",
        ownerUserId: "user123",
        ownerCommunityProfileId: "profile456",
        clientType: "public",
        displayName: "Community MCP client",
        redirectUris: ["https://community.example.test/oauth/callback"],
        allowedGrants: ["authorization_code", "refresh_token"],
        allowedScopes: ["public:read", "mcp:read"],
        status: "active",
        trustTier: "standard",
        createdAt: 1770000000000,
        updatedAt: 1770000000000,
        activeSecretPrefixes: [],
      },
    });

    assert.throws(() => DeveloperOAuthAppCreateRequestSchema.parse({
      displayName: "Unsupported temporal client",
      redirectUris: ["https://example.test/oauth/callback"],
      allowedScopes: ["time:parse"],
    }));
  });

  it("parses developer OAuth app secret creation contracts", () => {
    DeveloperOAuthAppSecretCreateRequestSchema.parse({
      label: "Production rotation",
    });

    DeveloperOAuthAppSecretCreateResponseSchema.parse(
      confidentialAppResponse(["vrdx_secret_lookup", "vrdx_secret_second"]),
    );
  });

  it("parses developer OAuth app update contracts", () => {
    DeveloperOAuthAppUpdateRequestSchema.parse({
      displayName: "Updated MCP client",
      description: null,
      docsUrl: "https://example.test/docs",
      redirectUris: ["http://127.0.0.1:3333/callback"],
      allowedGrants: ["authorization_code", "refresh_token"],
      allowedScopes: ["public:read", "mcp:read"],
    });
  });

  it("rejects OAuth app updates that clear every allowed grant", () => {
    assert.throws(() => DeveloperOAuthAppUpdateRequestSchema.parse({ allowedGrants: [] }));
    assert.throws(() => DeveloperOAuthAppUpdateRequestSchema.parse({ allowedScopes: [] }));
    assert.throws(() => DeveloperOAuthAppUpdateRequestSchema.parse({
      allowedScopes: ["time:parse"],
    }));
  });

  it("leaves OAuth app update grant semantics to stored client type validation", () => {
    const update = DeveloperOAuthAppUpdateRequestSchema.parse({
      allowedGrants: ["client_credentials"],
    });

    assert.deepEqual(update.allowedGrants, ["client_credentials"]);
    assert.deepEqual(normalizeOAuthGrantTypes(update.allowedGrants, "confidential"), ["client_credentials"]);
    assert.throws(
      () => normalizeOAuthGrantTypes(update.allowedGrants, "public"),
      /Public OAuth clients cannot use client credentials/,
    );
  });

  it("creates RFC 9457-compatible problem details", () => {
    assert.deepEqual(createPublicNotFoundProblem("Profile"), {
      type: "about:blank",
      title: "Profile not found",
      status: 404,
      detail: "The requested public resource was not found.",
    });

    assert.deepEqual(createBearerTokenQueryProblem(), {
      type: "about:blank",
      title: "Bearer token query parameters are not allowed",
      status: 400,
      detail: "Send bearer credentials with the Authorization header instead of URL query parameters.",
    });
  });

  it("parses bearer authorization headers conservatively", () => {
    assert.equal(getBearerTokenFromAuthorizationHeader("Bearer abc.def"), "abc.def");
    assert.equal(getBearerTokenFromAuthorizationHeader("bearer token"), "token");
    assert.equal(getBearerTokenFromAuthorizationHeader("Bearer"), null);
    assert.equal(getBearerTokenFromAuthorizationHeader("Basic token"), null);
    assert.equal(getBearerTokenFromAuthorizationHeader("Bearer token extra"), null);
  });

  it("detects bearer-token query parameters for rejection in public handlers", () => {
    assert.equal(hasBearerTokenInUrl("https://example.test/api?access_token=abc"), true);
    assert.equal(hasBearerTokenInUrl("https://example.test/api?api_token=abc"), true);
    assert.equal(hasBearerTokenInUrl("https://example.test/api?token=abc"), true);
    assert.equal(hasBearerTokenInUrl("https://example.test/api?query=abc"), false);
  });

  it("generates parseable opaque API token values and hashes them with a pepper", async () => {
    const token = createApiTokenValue();
    const parsed = parseApiTokenValue(token.tokenValue);

    assert.equal(parsed?.tokenPrefix, token.tokenPrefix);
    assert.equal(parsed?.verifier, token.verifier);
    assert.equal(parseApiTokenValue("vrdx_not-a-token"), null);
    assert.match(await hashApiTokenValue(token.tokenValue, "pepper"), /^[0-9a-f]{64}$/);
    assert.equal(timingSafeEqualString("abc", "abc"), true);
    assert.equal(timingSafeEqualString("abc", "abd"), false);
  });

  it("normalizes API token labels and scopes", () => {
    assert.equal(normalizeApiTokenLabel("  Local   MCP  "), "Local MCP");
    assert.deepEqual(normalizeApiTokenScopes(undefined), ["public:read"]);
    assert.deepEqual(normalizeApiTokenScopes(["public:read", "mcp:read", "public:read"]), [
      "public:read",
      "mcp:read",
    ]);
    assert.throws(() => normalizeApiTokenLabel(""), /label/);
    assert.throws(() => normalizeApiTokenScopes(["bad:scope"]), /Unsupported/);
  });

  it("generates and validates OAuth client credentials", async () => {
    const clientId = createOAuthClientId();
    const secret = createOAuthClientSecretValue();
    const parsedSecret = parseOAuthClientSecretValue(secret.secretValue);

    assert.equal(normalizeOAuthClientId(clientId), clientId);
    assert.equal(
      normalizeOAuthClientId("https://client.example.test/oauth/client.json?app=vrdex"),
      "https://client.example.test/oauth/client.json?app=vrdex",
    );
    assert.equal(
      normalizeOAuthClientMetadataDocumentUrl("https://client.example.test/oauth/client.json?app=vrdex"),
      "https://client.example.test/oauth/client.json?app=vrdex",
    );
    assert.equal(isOAuthClientMetadataDocumentUrl("https://client.example.test/oauth/client.json"), true);
    assert.equal(isOAuthClientMetadataDocumentUrl("vrdx_app_0123456789abcdef01234567"), false);
    assert.equal(parsedSecret?.secretPrefix, secret.secretPrefix);
    assert.equal(parsedSecret?.verifier, secret.verifier);
    assert.match(await hashOAuthClientSecretValue(secret.secretValue, "pepper"), /^[0-9a-f]{64}$/);
    assert.throws(() => normalizeOAuthClientId("bad"), /client id/);
    assert.throws(() => normalizeOAuthClientMetadataDocumentUrl("http://client.example.test/oauth/client.json"), /HTTPS/);
    assert.throws(() => normalizeOAuthClientMetadataDocumentUrl("https://client.example.test/../client.json"), /dot path/);
    assert.equal(parseOAuthClientSecretValue("bad"), null);
  });

  it("normalizes OAuth app metadata, redirects, scopes, and grants", () => {
    assert.equal(normalizeOAuthClientType("public"), "public");
    assert.equal(normalizeOAuthApplicationName("  Local   MCP  "), "Local MCP");
    assert.equal(normalizeOAuthApplicationDescription("  Agent   workflow  "), "Agent workflow");
    assert.equal(normalizeOAuthOptionalUrl("https://example.com/docs", "Docs URL"), "https://example.com/docs");
    assert.deepEqual(normalizeOAuthRedirectUris(["http://127.0.0.1:3333/callback"]), [
      "http://127.0.0.1:3333/callback",
    ]);
    assert.deepEqual(normalizeOAuthScopes(["public:read", "mcp:read", "public:read"]), [
      "public:read",
      "mcp:read",
    ]);
    assert.throws(() => normalizeOAuthScopes(["time:parse"]), /Unsupported OAuth scope/);
    assert.deepEqual(normalizeOAuthGrantTypes(undefined, "public"), [
      "authorization_code",
      "refresh_token",
    ]);
    assert.deepEqual(normalizeOAuthGrantTypes(undefined, "confidential"), [
      "authorization_code",
      "refresh_token",
      "client_credentials",
    ]);
    assert.throws(() => normalizeOAuthRedirectUris(["http://example.com/callback"]), /HTTPS/);
    assert.throws(() => normalizeOAuthRedirectUris(["https://example.com/callback#frag"]), /fragment/);
    assert.throws(() => normalizeOAuthGrantTypes(["client_credentials"], "public"), /Public OAuth clients/);
  });

  it("normalizes constrained dynamic MCP client registration metadata", () => {
    assert.deepEqual(
      normalizeDynamicMcpClientRegistration({
        client_name: "  Local   MCP  ",
        redirect_uris: ["http://localhost:3333/callback"],
        scope: "mcp:read public:read mcp:read",
        grant_types: ["authorization_code", "refresh_token"],
        response_types: ["code"],
        token_endpoint_auth_method: "none",
        contacts: ["dev@example.test", "dev@example.test"],
        software_id: "com.example.agent",
        software_version: "1.0.0",
      }),
      {
        allowedScopes: ["mcp:read", "public:read"],
        clientName: "Local MCP",
        clientType: "public",
        contacts: ["dev@example.test"],
        grantTypes: ["authorization_code", "refresh_token"],
        redirectUris: ["http://localhost:3333/callback"],
        responseTypes: ["code"],
        softwareId: "com.example.agent",
        softwareVersion: "1.0.0",
        tokenEndpointAuthMethod: "none",
      },
    );
    assert.deepEqual(
      normalizeDynamicMcpClientRegistration({
        client_name: "Write MCP",
        redirect_uris: ["http://localhost:3333/callback"],
        scope: "mcp:write events:write",
      }).allowedScopes,
      ["mcp:write", "events:write"],
    );
    // Profile writes without event writes: a set-link agent has no business
    // publishing events, and the scope pair rule must let it say so.
    assert.deepEqual(
      normalizeDynamicMcpClientRegistration({
        client_name: "Profile Write MCP",
        redirect_uris: ["http://localhost:3333/callback"],
        scope: "mcp:read mcp:write profile:write",
      }).allowedScopes,
      ["mcp:read", "mcp:write", "profile:write"],
    );
    assert.deepEqual(
      normalizeDynamicMcpClientRegistration({
        client_name: "Media Contribution MCP",
        redirect_uris: ["http://localhost:3333/callback"],
        scope: "mcp:read mcp:write assets:contribute",
      }).allowedScopes,
      ["mcp:read", "mcp:write", "assets:contribute"],
    );
    assert.deepEqual(
      normalizeDynamicMcpClientRegistration(
        {
          client_name: "Issuer Scope Catalog Client",
          redirect_uris: ["http://localhost:1455/callback"],
          scope: "public:read profile:read events:write mcp:read mcp:write time:parse",
        },
        { discardKnownNonMcpScopes: true },
      ).allowedScopes,
      // `time:parse` is discarded and `profile:read` is kept: the first is an
      // issuer-wide scope the MCP resource does not serve, the second is what
      // the owned-inventory read tool asks for.
      ["public:read", "profile:read", "events:write", "mcp:read", "mcp:write"],
    );

    assert.throws(
      () =>
        normalizeDynamicMcpClientRegistration({
          client_name: "Local MCP",
          redirect_uris: ["http://localhost:3333/callback"],
          scope: "public:read",
        }),
      /mcp:read/,
    );
    assert.throws(
      () =>
        normalizeDynamicMcpClientRegistration({
          client_name: "Write MCP",
          redirect_uris: ["http://localhost:3333/callback"],
          scope: "mcp:write",
        }),
      /at least one of assets:write, assets:review:write, assets:publish, assets:contribute, events:contribute, events:write, profile:write, profile:contribute/,
    );
    // The other half alone: a resource scope with no transport scope reaches no
    // hosted write tool, so it is refused rather than silently downgraded.
    assert.throws(
      () =>
        normalizeDynamicMcpClientRegistration({
          client_name: "Profile Write MCP",
          redirect_uris: ["http://localhost:3333/callback"],
          scope: "profile:write",
        }),
      /at least one of assets:write, assets:review:write, assets:publish, assets:contribute, events:contribute, events:write, profile:write, profile:contribute/,
    );
    assert.throws(
      () =>
        normalizeDynamicMcpClientRegistration({
          client_name: "Local MCP",
          redirect_uris: ["http://localhost:3333/callback"],
          token_endpoint_auth_method: "client_secret_basic",
        }),
      /token_endpoint_auth_method=none/,
    );
  });
});

import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  getOpenApiDocument,
  TemporalParseCompletedResponseSchema,
  TemporalParsePendingResponseSchema,
  TemporalParseRequestSchema,
} from "../src";

type OpenApiOperation = {
  description?: string;
  parameters?: Array<{ in?: string; name?: string; schema?: { maximum?: number } }>;
  requestBody?: {
    content?: Record<
      string,
      {
        schema?: {
          properties?: Record<string, { format?: string; type?: string }>;
          required?: string[];
          type?: string;
        };
      }
    >;
    required?: boolean;
  };
  responses?: Record<string, unknown>;
  security?: Array<Record<string, string[]>>;
};

type OpenApiPathItem = Record<string, OpenApiOperation>;

type OpenApiDocument = ReturnType<typeof getOpenApiDocument>;

function requireOperation(document: OpenApiDocument, path: string, method: string) {
  const pathItem = document.paths?.[path] as OpenApiPathItem | undefined;
  const operation = pathItem?.[method];
  assert.ok(operation, `Missing ${method.toUpperCase()} ${path}`);
  return operation;
}

function assertResponses(operation: OpenApiOperation, statuses: string[]) {
  for (const status of statuses) {
    assert.ok(operation.responses?.[status], `Missing HTTP ${status} response`);
  }
}

function assertTemporalOperations(document: OpenApiDocument) {
  const submit = requireOperation(document, "/api/v0/time/parse", "post");
  const continuation = requireOperation(document, "/api/v0/time/parse/{continuationToken}", "get");
  assertResponses(submit, ["200", "202"]);
  assert.ok(
    submit.parameters?.some((parameter) =>
      "in" in parameter && parameter.in === "header" && parameter.name === "idempotency-key",
    ),
  );
  assertResponses(continuation, ["400", "410"]);
  assert.deepEqual(submit.security, [{ bearerAuth: [] }]);
  assert.match(submit.description ?? "", /time:parse/);
  const oauthScheme = document.components?.securitySchemes?.oauth2 as {
    flows?: { authorizationCode?: { scopes?: Record<string, string> } };
  } | undefined;
  const oauthScopes = oauthScheme?.flows?.authorizationCode?.scopes;
  assert.equal(oauthScopes?.["time:parse"], undefined);
  assert.equal(oauthScopes?.["public:read"], "public:read");
}

describe("@vrdex/api-contracts", () => {
  it("includes the first public API paths in the generated OpenAPI document", () => {
    const document = getOpenApiDocument();

    assert.equal(document.openapi, "3.1.0");
    assert.equal(document.servers?.[0]?.url, "https://vrdex.net");
    const expectedRoutes: Array<[path: string, method?: string]> = [
      ["/api/v0/openapi.json"],
      ["/api/v0/openapi.yaml"],
      ["/api/v0/me"],
      ["/api/v0/me/profiles"],
      ["/api/v0/me/communities"],
      ["/api/v0/me/events"],
      ["/api/v0/search"],
      ["/api/v0/profiles/{slug}", "patch"],
      ["/api/v0/profiles/{slug}/assets"],
      ["/api/v0/profiles/{slug}/assets/{assetId}/file"],
      ["/api/v0/profiles/{slug}/assets/upload-intent", "post"],
      ["/api/v0/profile-assets/upload-intents/{intentId}", "post"],
      ["/api/v0/profiles/{slug}/logos"],
      ["/api/v0/profiles/{slug}/logos.zip"],
      ["/api/v0/people/{slug}"],
      ["/api/v0/people/{slug}/events"],
      ["/api/v0/communities/{slug}"],
      ["/api/v0/communities/{slug}/events"],
      ["/api/v0/events", "post"],
      ["/api/v0/events/{slug}", "patch"],
      ["/api/v0/events/upcoming"],
      ["/api/v0/worlds/{slug}"],
      ["/api/v0/worlds/{slug}/events"],
      ["/api/v0/worlds/active"],
      ["/api/v0/claims/{slug}/status"],
      ["/api/v0/usage/rate-limit"],
      ["/api/v0/developer/tokens", "post"],
      ["/api/v0/developer/tokens/{tokenId}"],
      ["/api/v0/developer/oauth-apps", "post"],
      ["/api/v0/developer/oauth-apps/{clientId}", "patch"],
      ["/api/v0/developer/oauth-apps/{clientId}/secrets", "post"],
    ];
    for (const [path, method] of expectedRoutes) {
      assert.ok(document.paths?.[path], `Missing ${path}`);
      if (method) requireOperation(document, path, method);
    }
  });

  it("documents route-specific query limits from the shared contract schemas", () => {
    const document = getOpenApiDocument();
    const queryMaximum = (path: string, method: string, name: string) => {
      const parameter = requireOperation(document, path, method).parameters?.find(
        (candidate) => candidate.in === "query" && candidate.name === name,
      );

      return parameter?.schema?.maximum;
    };

    assert.equal(queryMaximum("/api/v0/search", "get", "limit"), 50);
    assert.equal(queryMaximum("/api/v0/events/upcoming", "get", "limit"), 24);
    assert.equal(queryMaximum("/api/v0/communities/{slug}/events", "get", "limit"), 24);
    assert.equal(queryMaximum("/api/v0/worlds/active", "get", "limit"), 6);
    assert.equal(queryMaximum("/api/v0/me/profiles", "get", "limit"), 100);
    assert.equal(queryMaximum("/api/v0/developer/tokens", "get", "limit"), 100);
  });

  it("documents the profile asset upload transport and protected storage probe", () => {
    const document = getOpenApiDocument();
    const completion = requireOperation(document, "/api/v0/profile-assets/upload-intents/{intentId}", "post");
    const body = completion.requestBody;
    assert.ok(body);
    const multipartSchema = body.content?.["multipart/form-data"]?.schema;
    assert.ok(multipartSchema);
    assert.equal(body.required, false);
    assert.equal(multipartSchema.type, "object");
    assert.deepEqual(multipartSchema.required, ["file"]);
    const file = multipartSchema.properties?.file;
    assert.ok(file);
    assert.equal(file.type, "string");
    assert.equal(file.format, "binary");
    assert.equal(
      completion.parameters?.some(
        (parameter) => parameter.in === "header" && parameter.name === "x-vrdex-upload-token",
      ),
      true,
    );

    const probe = requireOperation(document, "/api/v0/profile-assets/upload-intents/probe", "get");
    assertResponses(probe, ["400", "401", "403", "429", "500"]);
    assert.deepEqual(probe.security, [
      { bearerAuth: [] },
      { oauth2: ["public:read"] },
      {},
    ]);
  });

  it("advertises the real OAuth route surface in security metadata", () => {
    const document = getOpenApiDocument();
    const securitySchemes = document.components?.securitySchemes;

    assert.ok(securitySchemes);
    const oauth2 = securitySchemes.oauth2 as {
      flows?: {
        authorizationCode?: {
          authorizationUrl?: string;
          tokenUrl?: string;
        };
      };
      type?: string;
    };

    assert.equal(oauth2?.type, "oauth2");
    assert.equal(oauth2.flows?.authorizationCode?.authorizationUrl, "/oauth/authorize");
    assert.equal(oauth2.flows?.authorizationCode?.tokenUrl, "/oauth/token");
  });

  it("validates temporal requests, canonical results, and continuation metadata", () => {
    assert.deepEqual(
      TemporalParseRequestSchema.parse({
        text: "next Friday at 8pm Eastern",
        timeZone: "America/Indianapolis",
        locale: "en-US",
        country: "us",
        subdivision: "in",
        retainInput: false,
      }),
      {
        text: "next Friday at 8pm Eastern",
        timeZone: "America/Indianapolis",
        locale: "en-US",
        country: "US",
        subdivision: "IN",
        retainInput: false,
      },
    );
    assert.throws(
      () => TemporalParseRequestSchema.parse({ text: "tomorrow", timeZone: "Eastern" }),
      /timeZone/,
    );
    assert.throws(
      () => TemporalParseRequestSchema.parse({ text: "tomorrow", timeZone: "+05:30" }),
      /timeZone/,
    );
    assert.equal(
      TemporalParseRequestSchema.parse({
        text: "tomorrow",
        timeZone: "america/new_york",
      }).timeZone,
      "America/New_York",
    );
    assert.throws(
      () => TemporalParseRequestSchema.parse({ text: "tomorrow", promptOverride: "unsafe" }),
    );

    const canonical = {
      isoInstant: "2026-07-25T00:00:00.000Z",
      zonedDateTime: "2026-07-24T20:00:00-04:00[America/New_York]",
      timeZone: "America/New_York",
      precision: "datetime" as const,
      weekday: "friday" as const,
    };
    assert.equal(TemporalParseCompletedResponseSchema.parse({
      requestId: "job-1",
      status: "resolved",
      kind: "instant",
      confidence: 0.95,
      method: "trained_plan",
      epoch: 1784937600,
      canonical,
      assumptions: [],
    }).status, "resolved");
    assert.throws(() => TemporalParseCompletedResponseSchema.parse({
      requestId: "job-invalid-instant",
      status: "resolved",
      kind: "instant",
      confidence: 0.95,
      method: "trained_plan",
      assumptions: [],
    }));
    assert.throws(() => TemporalParseCompletedResponseSchema.parse({
      requestId: "job-invalid-range",
      status: "resolved",
      kind: "time_range",
      confidence: 0.95,
      method: "trained_plan",
      assumptions: [],
    }));
    assert.equal(TemporalParsePendingResponseSchema.parse({
      requestId: "job-2",
      status: "pending",
      continuationToken: "a".repeat(43),
      retryAfterSeconds: 2,
      estimatedWaitSeconds: 30,
      expiresAt: "2026-07-22T16:15:00.000Z",
    }).status, "pending");

    assertTemporalOperations(getOpenApiDocument());
  });
});

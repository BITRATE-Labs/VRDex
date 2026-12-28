import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  McpDocumentFetchResponseSchema,
  McpDocumentSearchResponseSchema,
  mcpJsonSchemaWithoutLegacyIds,
  mcpOutputJsonSchemaForZodSchema,
  parseApiMeInventoryQueryParams,
  parseDeveloperCredentialListQueryParams,
  parsePublicActiveWorldsQueryParams,
  parsePublicEventsListQueryParams,
  parseSearchQueryParams,
  PublicActiveWorldSchema,
  PublicEventSchema,
  PublicProfileSchema,
  PublicSearchResponseSchema,
  PublicWorldEventsResponseSchema,
  PublicWorldSchema,
  z,
} from "../src";
import { hasLegacySchemaId } from "./schema-inspection";

describe("@vrdex/api-contracts", () => {
  it("accepts old profiles and validates dated canonical VRChat connections", () => {
    const profile = { displayName: "Person", id: "profile_person", profileType: "person", slug: "person", trustLabel: "claimed_unverified", updatedAt: 10 };
    assert.equal(PublicProfileSchema.parse(profile).verifiedConnections, undefined);
    const connection = { assetType: "vrchat_user", assetExternalId: "usr_11111111-1111-1111-1111-111111111111", url: "https://vrchat.com/home/user/usr_11111111-1111-1111-1111-111111111111", displayName: "Exact account", verifiedAt: 1792886400000, linkRole: "primary" };
    assert.deepEqual(PublicProfileSchema.parse({ ...profile, verifiedConnections: [connection] }).verifiedConnections, [connection]);
    assert.equal(PublicProfileSchema.safeParse({ ...profile, verifiedConnections: [{ ...connection, verifiedAt: 8_640_000_000_000_000 }] }).success, true);
    for (const invalid of [
      { ...connection, assetType: "discord_guild" },
      ...[NaN, Infinity, -1, 1.5, "25 Oct 2026", 8_640_000_000_000_001, Number.MAX_SAFE_INTEGER].map(verifiedAt => ({ ...connection, verifiedAt })),
      { ...connection, assetType: "vrchat_group" },
      { ...connection, assetType: "vrchat_group", url: connection.url.replace("/user/", "/group/") },
      { ...connection, assetExternalId: "usr_invalid", url: "https://vrchat.com/home/user/usr_invalid" },
      { ...connection, assetExternalId: "usr_other" },
      { ...connection, url: connection.url.replace("vrchat.com", "vrchat.com.evil.test") },
      { ...connection, url: connection.url + "?query=1" },
      { ...connection, url: connection.url + "#hash" },
      { ...connection, url: connection.url.replace("https:", "http:") },
      { ...connection, subject: "internal-subject" },
    ]) assert.equal(PublicProfileSchema.safeParse({ ...profile, verifiedConnections: [invalid] }).success, false, JSON.stringify(invalid));
    const group = { ...connection, assetType: "vrchat_group", assetExternalId: "grp_11111111-1111-1111-1111-111111111111", url: "https://vrchat.com/home/group/grp_11111111-1111-1111-1111-111111111111", linkRole: "secondary" };
    assert.deepEqual(PublicProfileSchema.parse({ ...profile, verifiedConnections: [group] }).verifiedConnections, [group]);
  });

  it("parses public profiles while preserving future response fields", () => {
    const profile = PublicProfileSchema.parse({
      avatarImageUrl: "/api/v0/profiles/vrdex/assets/avatar/file",
      displayName: "VRDex",
      id: "profile_vrdex",
      futureField: "kept",
      mediaKit: {
        additionalLogos: [],
        assets: [],
        logoZipUrl: "/api/v0/profiles/vrdex/logos.zip",
        logos: [],
        profileImage: {
          downloadUrl: "/api/v0/profiles/vrdex/assets/avatar/file?download=1",
          imageUrl: "/api/v0/profiles/vrdex/assets/avatar/file",
        },
      },
      profileType: "community",
      slug: "vrdex",
      telemetry: {
        schemaVersion: 1,
        rollupVersion: "community-telemetry-v1",
        freshness: "current",
        observedAt: 1784635200000,
        definitions: {
          currentPopulation: { unit: "people", grain: "latest_poll", gapPolicy: "omitted_when_stale" },
        },
        currentPopulation: { value: 42, activeInstanceCount: 2, observedAt: 1784635200000, coverage: "observed" },
      },
      trustLabel: "claimed_verified",
      updatedAt: 1784635200000,
    });

    assert.equal((profile as { futureField?: string }).futureField, "kept");
    assert.equal(profile.telemetry?.currentPopulation?.value, 42);
    // Complete apart from the protocol-relative avatar URL, so this still fails
    // for the reason it is testing rather than for a missing field.
    assert.throws(() => PublicProfileSchema.parse({
      avatarImageUrl: "//cdn.example.test/avatar.png",
      displayName: "VRDex",
      id: "profile_vrdex",
      profileType: "community",
      slug: "vrdex",
      trustLabel: "claimed_verified",
      updatedAt: 1784635200000,
    }));
  });

  it("accepts safe root-relative media URLs in public search results", () => {
    const response = PublicSearchResponseSchema.parse({
      query: "vrdex",
      results: [{
        entityType: "profile",
        imageUrl: "/api/v0/profiles/vrdex/assets/avatar/file",
        logoImageUrl: "/api/v0/profiles/vrdex/assets/logo/file",
        profileImageUrl: "/api/v0/profiles/vrdex/assets/profile/file",
        routePath: "/vrdex",
        score: 1,
        slug: "vrdex",
        title: "VRDex",
      }],
    });

    assert.equal(response.results[0]?.imageUrl, "/api/v0/profiles/vrdex/assets/avatar/file");
    assert.throws(() => PublicSearchResponseSchema.parse({
      query: "vrdex",
      results: [{
        entityType: "profile",
        imageUrl: "//cdn.example.test/avatar.png",
        routePath: "/vrdex",
        score: 1,
        slug: "vrdex",
        title: "VRDex",
      }],
    }));
  });

  it("parses representative public read payloads", () => {
    PublicSearchResponseSchema.parse({
      query: "afterglow",
      type: "community",
      results: [
        {
          avatarAppearance: {
            borderColor: "#67e8f9",
            borderEnabled: true,
            borderSoftnessPx: 12,
            borderWidthPx: 4,
            radiusPercent: 18,
          },
          entityType: "profile",
          profileType: "community",
          slug: "afterglow",
          routePath: "/afterglow",
          title: "Afterglow",
          trustLabel: "claimed_verified",
          source: { sourceType: "community", label: "Community submitted" },
          score: 42,
        },
      ],
    });

    PublicEventSchema.parse({
      id: "event_123",
      slug: "afterglow-night",
      title: "Afterglow Night",
      communityAvatarAppearance: {
        borderColor: "#67e8f9",
        borderEnabled: true,
        borderSoftnessPx: 12,
        borderWidthPx: 4,
        radiusPercent: 18,
      },
      communityImageUrl: "/api/v0/profiles/afterglow/assets/avatar/file",
      startAt: 1770000000000,
      source: { sourceType: "manual", label: "Owner-authored" },
      watchSurfaceEnabled: false,
      mediaLinks: [],
    });

    PublicWorldSchema.parse({
      slug: "neon-harbor",
      displayName: "Neon Harbor",
      tags: ["club"],
      visibilityStatus: "public",
      platformCompatibility: ["pc"],
      media: [],
      creatorAttributions: [],
      outboundLinks: [],
      eventContext: { upcoming: [], recent: [] },
    });

    PublicWorldEventsResponseSchema.parse({
      upcoming: [
        {
          title: "Afterglow Night",
          startAt: 1770000000000,
          mediaLinks: [],
          source: { sourceType: "manual", label: "Owner-authored" },
          worldAssociation: { confirmationState: "confirmed" },
        },
      ],
      recent: [],
    });

    PublicActiveWorldSchema.parse({
      slug: "neon-harbor",
      displayName: "Neon Harbor",
      tags: ["club"],
      upcomingEventCount: 1,
      activityLabel: "Hosting upcoming events",
      nextEvent: {
        title: "Afterglow Night",
        startAt: 1770000000000,
        source: { sourceType: "manual", label: "Owner-authored" },
      },
    });

    McpDocumentSearchResponseSchema.parse({
      results: [
        {
          id: "profile:community:afterglow",
          title: "Afterglow",
          url: "https://vrdex.example/c/afterglow",
        },
      ],
    });

    McpDocumentFetchResponseSchema.parse({
      id: "profile:community:afterglow",
      title: "Afterglow",
      text: "Afterglow public VRDex profile.",
      url: "https://vrdex.example/c/afterglow",
      metadata: {
        entityType: "profile",
        profileType: "community",
        slug: "afterglow",
      },
    });
  });

  it("generates MCP-safe JSON Schema from shared Zod contracts", () => {
    const jsonSchema = mcpOutputJsonSchemaForZodSchema(
      z
        .object({
          id: z.string(),
          nested: z
            .object({
              id: z.string(),
            })
            .meta({ id: "NestedSchemaWithIdField" }),
        })
        .meta({ id: "RootSchemaWithIdField" }),
    );

    assert.equal(hasLegacySchemaId(jsonSchema), false);
    assert.ok((jsonSchema.properties as Record<string, unknown>).id);
    assert.ok(
      (
        ((jsonSchema.$defs as Record<string, unknown>).NestedSchemaWithIdField as {
          properties?: Record<string, unknown>;
        }).properties ?? {}
      ).id,
    );
  });

  it("cleans input schema metadata without removing named id fields or changing references", () => {
    const source = {
      type: "object", id: "Root", properties: { id: { type: "string" }, child: { $ref: "#/$defs/Child" } },
      $defs: { Child: { type: "object", id: "Child", properties: { id: { type: "string" } } } },
    };
    assert.deepEqual(mcpJsonSchemaWithoutLegacyIds(source), {
      type: "object", properties: { id: { type: "string" }, child: { $ref: "#/$defs/Child" } },
      $defs: { Child: { type: "object", properties: { id: { type: "string" } } } },
    });
    assert.equal(source.$defs.Child.id, "Child");
  });

  it("preserves schema data values and cleans keyword-named property schemas", () => {
    const data = { id: "data-id", properties: { id: "nested-data-id" } };
    const source = {
      id: "Root", type: "object", default: data, const: data, enum: [data], examples: [data],
      properties: { properties: { id: "KeywordProperty", type: "object", properties: { id: { type: "string" } } } },
      allOf: [{ id: "Intersection", additionalProperties: { id: "Value", type: "string" } }],
    };
    assert.deepEqual(mcpJsonSchemaWithoutLegacyIds(source), {
      type: "object", default: data, const: data, enum: [data], examples: [data],
      properties: { properties: { type: "object", properties: { id: { type: "string" } } } },
      allOf: [{ additionalProperties: { type: "string" } }],
    });
  });

  it("parses public API query parameters through shared contract helpers", () => {
    assert.deepEqual(parseSearchQueryParams(new URLSearchParams("q=%20club%20&type=event&limit=999")), {
      limit: 50,
      q: "club",
      type: "event",
    });
    assert.deepEqual(parseSearchQueryParams(new URLSearchParams("type=unknown&limit=bad")), {
      limit: 24,
      q: "",
      type: "all",
    });

    assert.deepEqual(parsePublicEventsListQueryParams(new URLSearchParams("limit=999")), { limit: 24 });
    assert.deepEqual(parsePublicEventsListQueryParams(new URLSearchParams("limit=bad")), { limit: 8 });
    assert.deepEqual(parsePublicEventsListQueryParams(new URLSearchParams(), 6), { limit: 6 });

    assert.deepEqual(parsePublicActiveWorldsQueryParams(new URLSearchParams("limit=999")), { limit: 6 });
    assert.deepEqual(parsePublicActiveWorldsQueryParams(new URLSearchParams("limit=bad")), { limit: 3 });

    assert.deepEqual(parseApiMeInventoryQueryParams(new URLSearchParams("limit=999")), { limit: 100 });
    assert.deepEqual(parseApiMeInventoryQueryParams(new URLSearchParams("limit=bad")), { limit: 50 });

    assert.deepEqual(parseDeveloperCredentialListQueryParams(new URLSearchParams("includeRevoked=true&limit=999")), {
      includeRevoked: true,
      limit: 100,
    });
    assert.deepEqual(parseDeveloperCredentialListQueryParams(new URLSearchParams("includeRevoked=false&limit=bad")), {
      includeRevoked: false,
      limit: 50,
    });
  });
});

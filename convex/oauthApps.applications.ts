import { registeredClients } from "./oauthApps.clients";
import { applicationMetadataFields } from "./oauthApps.validators";
import { apiScopeValidator } from "./_apiTokens";
import type { Doc } from "./_generated/dataModel";
import { internalMutation, mutation, type MutationCtx } from "./_generated/server";
import { requireUser } from "./_identity";
import {
  normalizeOAuthApplicationDescription,
  normalizeOAuthApplicationName,
  normalizeOAuthClientId,
  normalizeOAuthClientSecretHash,
  normalizeOAuthClientSecretPrefix,
  normalizeOAuthClientType,
  normalizeOAuthGrantTypes,
  normalizeOAuthOptionalUrl,
  normalizeOAuthRedirectUris,
  normalizeOAuthScopes,
  normalizeOwnedOAuthClientId,
  oauthClientSecretHashVersion,
  oauthGrantTypeValidator,
} from "./_oauth";
import {
  activeSecretsForApplication,
  canManageApplication,
  normalizeOAuthClientSecretLabel,
  requireOwnedCommunityProfileBySlug,
  revokeManageableApplication,
  toApplicationSummary,
} from "./oauthApps.ownership";
import { recordOAuthClientEvent } from "./oauthApps.secrets";
import { v, type ObjectType } from "convex/values";

type ApplicationInput = {
  allowedGrants?: readonly string[];
  allowedScopes?: readonly string[];
  clientId: string;
  clientSecretPrefix?: string;
  clientType: string;
  description?: string;
  displayName: string;
  docsUrl?: string;
  logoUrl?: string;
  ownerCommunityProfileId?: Doc<"profiles">["_id"];
  ownerUserId: Doc<"users">["_id"];
  privacyUrl?: string;
  redirectUris: readonly string[];
  termsUrl?: string;
  verifierHash?: string;
};
function assertApplicationCredentials(clientType: string, args: ApplicationInput) {
  if (clientType === "confidential" && (args.clientSecretPrefix === undefined || args.verifierHash === undefined)) {
    throw new Error("Confidential OAuth applications require a generated client secret hash.");
  }

  if (clientType === "public" && (args.clientSecretPrefix !== undefined || args.verifierHash !== undefined)) {
    throw new Error("Public OAuth applications must not store client secrets.");
  }
}
async function createInitialSecret(
  ctx: MutationCtx,
  application: Doc<"oauthApplications">,
  args: ApplicationInput,
  now: number,
) {
  const { _id: applicationId, clientId } = application;
  const secretPrefix = normalizeOAuthClientSecretPrefix(args.clientSecretPrefix ?? "");
  const verifierHash = normalizeOAuthClientSecretHash(args.verifierHash ?? "");
  const secret = await insertSecret(ctx, applicationId, clientId, secretPrefix, verifierHash, "Initial secret", now);
  await recordOAuthClientEvent(ctx, {
    application,
    secretPrefix,
    eventType: "secret_created",
    result: "accepted",
    now,
  });
  return secret;
}
async function createOwnedApplication(ctx: MutationCtx, args: ApplicationInput) {
  const now = Date.now();
  const clientId = normalizeOwnedOAuthClientId(args.clientId);
  const clientType = normalizeOAuthClientType(args.clientType);
  const displayName = normalizeOAuthApplicationName(args.displayName);
  const description = normalizeOAuthApplicationDescription(args.description);
  const logoUrl = normalizeOAuthOptionalUrl(args.logoUrl, "Logo URL");
  const docsUrl = normalizeOAuthOptionalUrl(args.docsUrl, "Docs URL");
  const privacyUrl = normalizeOAuthOptionalUrl(args.privacyUrl, "Privacy URL");
  const termsUrl = normalizeOAuthOptionalUrl(args.termsUrl, "Terms URL");
  const redirectUris = normalizeOAuthRedirectUris(args.redirectUris);
  const allowedScopes = normalizeOAuthScopes(args.allowedScopes);
  const allowedGrants = normalizeOAuthGrantTypes(args.allowedGrants, clientType);
  const { existingApplication, existingDynamicClient } = await registeredClients(ctx, clientId);

  if (existingApplication !== null || existingDynamicClient !== null) {
    throw new Error("OAuth client id collision. Generate a new client id and retry.");
  }

  assertApplicationCredentials(clientType, args);

  const applicationId = await ctx.db.insert("oauthApplications", {
    clientId,
    ownerKind: args.ownerCommunityProfileId === undefined ? "user" : "community",
    ownerUserId: args.ownerUserId,
    ...(args.ownerCommunityProfileId === undefined ? {} : { ownerCommunityProfileId: args.ownerCommunityProfileId }),
    clientType,
    displayName,
    ...(description === undefined ? {} : { description }),
    ...(logoUrl === undefined ? {} : { logoUrl }),
    ...(docsUrl === undefined ? {} : { docsUrl }),
    ...(privacyUrl === undefined ? {} : { privacyUrl }),
    ...(termsUrl === undefined ? {} : { termsUrl }),
    redirectUris,
    allowedGrants,
    allowedScopes,
    status: "active",
    trustTier: "standard",
    createdAt: now,
    updatedAt: now,
  });
  const application = await ctx.db.get(applicationId);

  if (application === null) {
    throw new Error("OAuth application creation failed.");
  }

  await recordOAuthClientEvent(ctx, {
    application,
    eventType: "application_created",
    result: "accepted",
    now,
  });

  const activeSecrets = clientType === "confidential" ? [await createInitialSecret(ctx, application, args, now)] : [];

  return toApplicationSummary(application, activeSecrets);
}

const createApplicationArgs = {
  clientId: v.string(),
  clientType: v.string(),
  ...applicationMetadataFields,
  allowedGrants: v.optional(v.array(oauthGrantTypeValidator)),
  allowedScopes: v.optional(v.array(apiScopeValidator)),
  clientSecretPrefix: v.optional(v.string()),
  verifierHash: v.optional(v.string()),
  ownerCommunitySlug: v.optional(v.string()),
};
export const createPersonalApplication = mutation({
  args: createApplicationArgs,
  handler: async (ctx, args) => {
    const { user } = await requireUser(ctx);
    const ownerCommunity =
      args.ownerCommunitySlug === undefined
        ? undefined
        : await requireOwnedCommunityProfileBySlug(ctx, {
            ownerCommunitySlug: args.ownerCommunitySlug,
            ownerUserId: user._id,
          });

    return await createOwnedApplication(ctx, {
      ...args,
      ownerUserId: user._id,
      ...(ownerCommunity === undefined ? {} : { ownerCommunityProfileId: ownerCommunity._id }),
    });
  },
});

export const createDeveloperApplicationForApiOwner = internalMutation({
  args: {
    ownerUserId: v.id("users"),
    ...createApplicationArgs,
  },
  handler: async (ctx, args) => {
    const ownerCommunity =
      args.ownerCommunitySlug === undefined
        ? undefined
        : await requireOwnedCommunityProfileBySlug(ctx, {
            ownerCommunitySlug: args.ownerCommunitySlug,
            ownerUserId: args.ownerUserId,
          });

    return await createOwnedApplication(ctx, {
      ...args,
      ...(ownerCommunity === undefined ? {} : { ownerCommunityProfileId: ownerCommunity._id }),
    });
  },
});

export const createDeveloperApplicationSecretForApiOwner = internalMutation({
  args: {
    ownerUserId: v.id("users"),
    clientId: v.string(),
    secretPrefix: v.string(),
    verifierHash: v.string(),
    label: v.optional(v.string()),
  },
  handler: async (ctx, args) => {
    const now = Date.now();
    const clientId = normalizeOAuthClientId(args.clientId);
    const application = await manageableApplication(ctx, clientId, args.ownerUserId);
    if (!application) return { ok: false as const, reason: "not_found" as const };

    if (application.clientType !== "confidential") {
      return { ok: false as const, reason: "not_confidential" as const };
    }

    const secretPrefix = normalizeOAuthClientSecretPrefix(args.secretPrefix);
    const verifierHash = normalizeOAuthClientSecretHash(args.verifierHash);
    const label = normalizeOAuthClientSecretLabel(args.label) ?? "Rotated secret";
    await insertSecret(ctx, application._id, clientId, secretPrefix, verifierHash, label, now);

    await ctx.db.patch(application._id, { updatedAt: now });

    const updatedApplication = { ...application, updatedAt: now };

    await recordOAuthClientEvent(ctx, {
      application: updatedApplication,
      secretPrefix,
      eventType: "secret_created",
      result: "accepted",
      now,
    });

    const activeSecrets = await activeSecretsForApplication(ctx, application._id);

    return {
      ok: true as const,
      application: toApplicationSummary(updatedApplication, activeSecrets),
    };
  },
});

const updateApplicationArgs = {
  ownerUserId: v.id("users"),
  clientId: v.string(),
  displayName: v.optional(v.string()),
  description: v.optional(v.union(v.string(), v.null())),
  logoUrl: v.optional(v.union(v.string(), v.null())),
  docsUrl: v.optional(v.union(v.string(), v.null())),
  privacyUrl: v.optional(v.union(v.string(), v.null())),
  termsUrl: v.optional(v.union(v.string(), v.null())),
  redirectUris: v.optional(v.array(v.string())),
  allowedGrants: v.optional(v.array(oauthGrantTypeValidator)),
  allowedScopes: v.optional(v.array(apiScopeValidator)),
};
function applicationMetadataPatch(args: ObjectType<typeof updateApplicationArgs>, now: number) {
  const patch: {
    allowedGrants?: ReturnType<typeof normalizeOAuthGrantTypes>;
    allowedScopes?: ReturnType<typeof normalizeOAuthScopes>;
    description?: string | undefined;
    displayName?: string;
    docsUrl?: string | undefined;
    logoUrl?: string | undefined;
    privacyUrl?: string | undefined;
    redirectUris?: string[];
    termsUrl?: string | undefined;
    updatedAt: number;
  } = { updatedAt: now };
  if (args.displayName !== undefined) {
    patch.displayName = normalizeOAuthApplicationName(args.displayName);
  }

  if (args.description !== undefined) {
    patch.description = args.description === null ? undefined : normalizeOAuthApplicationDescription(args.description);
  }

  for (const [field, label] of [
    ["logoUrl", "Logo URL"],
    ["docsUrl", "Docs URL"],
    ["privacyUrl", "Privacy URL"],
    ["termsUrl", "Terms URL"],
  ] as const) {
    const value = args[field];
    if (value !== undefined) patch[field] = value === null ? undefined : normalizeOAuthOptionalUrl(value, label);
  }
  if (args.redirectUris !== undefined) {
    patch.redirectUris = normalizeOAuthRedirectUris(args.redirectUris);
  }
  return patch;
}
export const updateDeveloperApplicationForApiOwner = internalMutation({
  args: updateApplicationArgs,
  handler: async (ctx, args) => {
    const now = Date.now();
    const clientId = normalizeOAuthClientId(args.clientId);
    const application = await manageableApplication(ctx, clientId, args.ownerUserId);
    if (!application) return { ok: false as const, reason: "not_found" as const };

    const patch = applicationMetadataPatch(args, now);

    if (args.allowedScopes !== undefined) {
      if (args.allowedScopes.length === 0) {
        return {
          ok: false as const,
          reason: "invalid_update" as const,
          detail: "OAuth application updates must include at least one scope.",
        };
      }

      patch.allowedScopes = normalizeOAuthScopes(args.allowedScopes);
    }

    if (args.allowedGrants !== undefined) {
      if (args.allowedGrants.length === 0) {
        return {
          ok: false as const,
          reason: "invalid_update" as const,
          detail: "OAuth application updates must include at least one grant.",
        };
      }

      try {
        patch.allowedGrants = normalizeOAuthGrantTypes(args.allowedGrants, application.clientType);
      } catch (error) {
        return {
          ok: false as const,
          reason: "invalid_update" as const,
          detail: error instanceof Error ? error.message : "The OAuth application update is invalid.",
        };
      }
    }

    if (!Object.keys(patch).some((field) => field !== "updatedAt")) {
      throw new Error("OAuth application update must include at least one field.");
    }

    await ctx.db.patch(application._id, patch);

    const updatedApplication = { ...application, ...patch };

    await recordOAuthClientEvent(ctx, {
      application: updatedApplication,
      eventType: "application_updated",
      result: "accepted",
      now,
    });

    const activeSecrets = await activeSecretsForApplication(ctx, application._id);

    return {
      ok: true as const,
      application: toApplicationSummary(updatedApplication, activeSecrets),
    };
  },
});

export const revokeDeveloperApplicationForApiOwner = internalMutation({
  args: {
    ownerUserId: v.id("users"),
    clientId: v.string(),
    reason: v.optional(v.string()),
  },
  handler: async (ctx, args) => {
    const clientId = normalizeOAuthClientId(args.clientId);
    const application = await ctx.db
      .query("oauthApplications")
      .withIndex("by_clientId", (index) => index.eq("clientId", clientId))
      .unique();

    return await revokeManageableApplication(ctx, {
      application,
      ownerUserId: args.ownerUserId,
      reason: args.reason,
    });
  },
});

async function insertSecret(
  ctx: MutationCtx,
  applicationId: Doc<"oauthApplications">["_id"],
  clientId: string,
  secretPrefix: string,
  verifierHash: string,
  label: string,
  now: number,
) {
  const existingSecret = await ctx.db
    .query("oauthApplicationSecrets")
    .withIndex("by_secretPrefix", (index) => index.eq("secretPrefix", secretPrefix))
    .unique();

  if (existingSecret !== null) {
    throw new Error("OAuth client secret prefix collision. Generate a new secret and retry.");
  }

  const secretId = await ctx.db.insert("oauthApplicationSecrets", {
    applicationId,
    clientId,
    secretPrefix,
    verifierHash,
    hashVersion: oauthClientSecretHashVersion,
    status: "active",
    label,
    createdAt: now,
    updatedAt: now,
  });
  const secret = await ctx.db.get(secretId);

  if (secret === null) {
    throw new Error("OAuth client secret creation failed.");
  }
  return secret;
}
async function manageableApplication(ctx: MutationCtx, clientId: string, ownerUserId: Doc<"users">["_id"]) {
  const application = await ctx.db
    .query("oauthApplications")
    .withIndex("by_clientId", (index) => index.eq("clientId", clientId))
    .unique();

  if (
    application === null ||
    !(await canManageApplication(ctx, application, ownerUserId)) ||
    application.status !== "active"
  ) {
    return null;
  }
  return application;
}

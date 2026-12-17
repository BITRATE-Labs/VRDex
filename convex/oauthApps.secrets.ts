import { timingSafeEqualString } from "./_apiTokens";
import type { Doc } from "./_generated/dataModel";
import type { MutationCtx } from "./_generated/server";
import {
  normalizeOAuthClientSecretHash,
  normalizeOAuthClientSecretPrefix,
  type OAuthAccessTokenValidationResultLabel,
} from "./_oauth";

export async function validatedActiveApplicationSecret(
  ctx: MutationCtx,
  args: {
    application: Doc<"oauthApplications">;
    clientId: string;
    secretPrefix?: string;
    verifierHash?: string;
  },
) {
  if (args.secretPrefix === undefined || args.verifierHash === undefined) {
    return null;
  }

  const secretPrefix = normalizeOAuthClientSecretPrefix(args.secretPrefix);
  const verifierHash = normalizeOAuthClientSecretHash(args.verifierHash);
  const secret = await ctx.db
    .query("oauthApplicationSecrets")
    .withIndex("by_secretPrefix", (index) => index.eq("secretPrefix", secretPrefix))
    .unique();

  if (
    secret === null ||
    secret.applicationId !== args.application._id ||
    secret.clientId !== args.clientId ||
    secret.status !== "active" ||
    !timingSafeEqualString(secret.verifierHash, verifierHash)
  ) {
    return null;
  }

  return secret;
}

function applicationOwnerFields(application?: Doc<"oauthApplications">) {
  if (!application) return {};
  return {
    ownerKind: application.ownerKind,
    ownerUserId: application.ownerUserId,
    ...(application.ownerCommunityProfileId === undefined
      ? {}
      : { ownerCommunityProfileId: application.ownerCommunityProfileId }),
  };
}
export async function recordOAuthClientEvent(
  ctx: MutationCtx,
  args: {
    application?: Doc<"oauthApplications">;
    dynamicClient?: Doc<"oauthDynamicClients">;
    clientId?: string;
    accessTokenId?: string;
    secretPrefix?: string;
    eventType: Doc<"oauthClientEvents">["eventType"];
    result: Doc<"oauthClientEvents">["result"];
    routeClass?: Doc<"oauthClientEvents">["routeClass"];
    validationResult?: OAuthAccessTokenValidationResultLabel;
    now: number;
  },
) {
  const clientId = args.application?.clientId ?? args.dynamicClient?.clientId ?? args.clientId;

  await ctx.db.insert("oauthClientEvents", {
    ...(args.application === undefined ? {} : { applicationId: args.application._id }),
    ...(args.dynamicClient === undefined ? {} : { dynamicClientId: args.dynamicClient._id }),
    ...(clientId === undefined ? {} : { clientId }),
    ...(args.accessTokenId === undefined ? {} : { accessTokenId: args.accessTokenId }),
    ...(args.secretPrefix === undefined ? {} : { secretPrefix: args.secretPrefix }),
    ...applicationOwnerFields(args.application),
    routeClass: args.routeClass ?? "developer_credential_management",
    eventType: args.eventType,
    result: args.result,
    ...(args.validationResult === undefined ? {} : { validationResult: args.validationResult }),
    createdAt: args.now,
  });
}

import { actionableReceipt } from "./media-command-result";
import { internal } from "@convex-generated-api";
import type { Id } from "../../../../../convex/_generated/dataModel";
import { commandReceiptSchema, z } from "@vrdex/api-contracts";
import { McpProfileMediaImportError } from "@/lib/server/profile-media-mcp-import";
import { type HostedMcpPrincipal, type McpToolContext } from "./mcp-tool-context";
import { mcpWriteSecuritySchemes, mcpWriteUnauthorized } from "./mcp-tool-scopes";
import {
  mcpProfileMediaManageInputSchema,
  mcpProfileMediaManageResultSchema,
  mcpProfileMediaSubmitInputSchema,
  mcpProfileMediaSubmitResultSchema,
} from "./mcp-tool-schemas";
import {
  mcpJsonResult,
  mcpOutputSchema,
  canonicalJson,
  sha256,
  mcpMediaSubmissionRefusalText,
  normalizeMcpMediaSubmissionRequest,
  mcpConvexErrorCode,
} from "./mcp-tool-results";
import { recordHostedMcpWriteInvocation } from "./mcp-tool-audit";

async function submissionImportFailure(
  error: unknown,
  principal: HostedMcpPrincipal,
  idempotencyKeyHash: string,
  submissionId: Id<"profileMediaSubmissions"> | undefined,
) {
  const indeterminate = error instanceof McpProfileMediaImportError
    ? error.outcome === "indeterminate"
    : mcpConvexErrorCode(error) === null;
  const importCode = error instanceof McpProfileMediaImportError
    ? error.code
    : mcpConvexErrorCode(error);
  await recordHostedMcpWriteInvocation({
    actorKind: "contributor",
    idempotencyKeyHash,
    principal,
    result: indeterminate ? "indeterminate" : "denied",
    toolName: "vrdex_profile_media_submit",
  });
  if (
    error instanceof McpProfileMediaImportError &&
    error.code === "CONTRIBUTION_HOST_RATE"
  ) {
    return {
      ...mcpJsonResult(commandReceiptSchema, actionableReceipt({
        operationId: String(submissionId),
        operationState: "in_progress",
        code: "CONTRIBUTION_HOST_RATE",
      })),
      isError: true as const,
    };
  }
  return {
    content: [{
      type: "text" as const,
      text: indeterminate
        ? "The profile media submission outcome is uncertain. Do not retry automatically. Check your media submission status, then replay only the same idempotency key after operator review."
        : mcpMediaSubmissionRefusalText(importCode),
    }],
    isError: true as const,
  };
}

export function registerMediaSubmissionTool(context: McpToolContext) {
  const { adminConvex, completeProfileMediaSubmissionImport, verifyContributorEmail, principalFor, registerTool } = context;

  registerTool(
    "vrdex_profile_media_submit",
    {
      title: "Submit VRDex Profile Media",
      description:
        "Import one public HTTPS profile image as a private community proposal for a public unclaimed person. A different authorized reviewer must explicitly approve it before publication. This changes private review data and requires explicit approval.",
      inputSchema: mcpProfileMediaSubmitInputSchema,
      outputSchema: mcpOutputSchema(mcpProfileMediaSubmitResultSchema),
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: false,
        openWorldHint: true,
      },
      _meta: { securitySchemes: mcpWriteSecuritySchemes("vrdex_profile_media_submit") },
    },
    async ({ idempotencyKey, ...input }) => {
      const principal = principalFor("vrdex_profile_media_submit");
      if (principal === null) {
        return mcpWriteUnauthorized("vrdex_profile_media_submit");
      }
      const idempotencyKeyHash = sha256(idempotencyKey);
      const normalizedInput = normalizeMcpMediaSubmissionRequest(input);
      const requestFingerprint = sha256(canonicalJson(normalizedInput));
      let prepared;
      try {
        const prepareArgs = {
          ...normalizedInput,
          actorUserId: principal.userId,
          oauthClientId: principal.clientId,
          oauthTokenId: principal.tokenId,
          requestId: principal.requestId,
          idempotencyKeyHash,
          requestFingerprint,
        };
        prepared = await adminConvex().mutation(
          internal.profileMediaSubmissions.prepareMcpMediaSubmission,
          prepareArgs,
        );
        if (prepared.status === "verification_required") {
          // The first prepare call is a pure read, so a Clerk failure here
          // means nothing was written and the same key is safe to retry.
          const emailVerified = await verifyContributorEmail(principal.userId).catch(() => null);
          if (emailVerified === null) {
            await recordHostedMcpWriteInvocation({
              actorKind: "contributor",
              idempotencyKeyHash,
              principal,
              result: "denied",
              toolName: "vrdex_profile_media_submit",
            });
            return {
              content: [{
                type: "text" as const,
                text: "VRDex could not confirm your email verification, so nothing was submitted. Retry with the same idempotency key.",
              }],
              isError: true as const,
            };
          }
          prepared = await adminConvex().mutation(
            internal.profileMediaSubmissions.prepareMcpMediaSubmission,
            {
              ...prepareArgs,
              emailVerificationAttestedAt: Date.now(),
              emailVerified,
            },
          );
        }
      } catch (error) {
        const code = mcpConvexErrorCode(error);
        await recordHostedMcpWriteInvocation({
          actorKind: "contributor",
          idempotencyKeyHash,
          principal,
          result: code === null ? "indeterminate" : "denied",
          toolName: "vrdex_profile_media_submit",
        });
        if (code === null) {
          return {
            content: [{
              type: "text" as const,
              text: "The profile media submission may have started. Do not retry automatically. Check your media submission status, then replay only the same idempotency key after operator review.",
            }],
            isError: true as const,
          };
        }
        return {
          content: [{
            type: "text" as const,
            text: mcpMediaSubmissionRefusalText(code),
          }],
          isError: true as const,
        };
      }

      if (prepared.status === "completed") {
        await recordHostedMcpWriteInvocation({
          actorKind: "contributor",
          idempotencyKeyHash,
          principal,
          result: "accepted",
          toolName: "vrdex_profile_media_submit",
        });
        return mcpJsonResult(mcpProfileMediaSubmitResultSchema, {
          operation: "submit",
          replayed: true,
          submission: prepared.submission,
        });
      }
      if (prepared.status === "processing") {
        await recordHostedMcpWriteInvocation({
          actorKind: "contributor",
          idempotencyKeyHash,
          principal,
          result: "indeterminate",
          toolName: "vrdex_profile_media_submit",
        });
        return {
          content: [{
            type: "text" as const,
            text: "This media submission is still processing. Check your media submission status and do not retry automatically.",
          }],
          isError: true as const,
        };
      }
      if (prepared.status === "expired") {
        await recordHostedMcpWriteInvocation({
          actorKind: "contributor",
          idempotencyKeyHash,
          principal,
          result: "denied",
          toolName: "vrdex_profile_media_submit",
        });
        return {
          content: [{
            type: "text" as const,
            text: "That media submission expired before completion. Read the profile again and use a new idempotency key.",
          }],
          isError: true as const,
        };
      }
      if (prepared.status === "failed") {
        await recordHostedMcpWriteInvocation({
          actorKind: "contributor",
          idempotencyKeyHash,
          principal,
          result: "denied",
          toolName: "vrdex_profile_media_submit",
        });
        return {
          content: [{
            type: "text" as const,
            text: mcpMediaSubmissionRefusalText(prepared.errorCode),
          }],
          isError: true as const,
        };
      }

      let imported;
      try {
        imported = await completeProfileMediaSubmissionImport(
          prepared.intentId as Id<"profileAssetUploadIntents">,
        );
      } catch (error) {
        return submissionImportFailure(error, principal, idempotencyKeyHash, prepared.submissionId);
      }

      await recordHostedMcpWriteInvocation({
        actorKind: "contributor",
        idempotencyKeyHash,
        principal,
        result: "accepted",
        toolName: "vrdex_profile_media_submit",
      });
      return mcpJsonResult(mcpProfileMediaSubmitResultSchema, {
        operation: "submit",
        replayed: imported.replayed,
        submission: imported.submission,
      });
    },
  );
}

type OwnedMediaImport = Extract<z.infer<typeof mcpProfileMediaManageInputSchema>, { operation: "add_from_url" }>;

async function ownedImportFailure(error: unknown, principal: HostedMcpPrincipal, idempotencyKeyHash: string) {
  const code = mcpConvexErrorCode(error);
  const knownImportError = error instanceof McpProfileMediaImportError;
  const indeterminate = knownImportError
    ? error.outcome === "indeterminate"
    : code === null;
  await recordHostedMcpWriteInvocation({
    idempotencyKeyHash,
    principal,
    result: indeterminate ? "indeterminate" : "denied",
    toolName: "vrdex_profile_media_manage",
  });
  if (code === "MCP_MEDIA_VERSION_CONFLICT") {
    return {
      content: [{
        type: "text" as const,
        text: "Profile media changed while the image was being imported. Read the owner media inventory and retry with its new mediaVersion and a new idempotency key.",
      }],
      isError: true as const,
    };
  }
  return {
    content: [{
      type: "text" as const,
      text: indeterminate
        ? "The profile media import may have completed. Read the owner media inventory before replaying the same idempotency key."
        : "VRDex rejected the profile media import. Correct the image, source URL, metadata, or placements before retrying the same idempotency key.",
    }],
    isError: true as const,
  };
}

async function importOwnedMedia(context: McpToolContext, principal: HostedMcpPrincipal, input: OwnedMediaImport) {
  const { adminConvex, completeProfileMediaImport } = context;
  const {
    expectedMediaVersion,
    idempotencyKey,
    metadata,
    placements,
    slug,
    sourceUrl,
  } = input;
  const request = {
    expectedMediaVersion,
    placements,
    slug,
    sourceUrl,
  };
  const idempotencyKeyHash = sha256(idempotencyKey);
  const requestFingerprint = sha256(canonicalJson({
    metadata,
    operation: input.operation,
    ...request,
  }));
  let intent;

  try {
    intent = await adminConvex().mutation(
      internal.profileAssets.createImportIntentForMcpOwner,
      {
        ...request,
        ...(metadata ?? {}),
        idempotencyKeyHash,
        requestFingerprint,
        oauthClientId: principal.clientId,
        oauthTokenId: principal.tokenId,
        ownerUserId: principal.userId,
        requestId: principal.requestId,
      },
    );
  } catch (error) {
    const code = mcpConvexErrorCode(error);
    await recordHostedMcpWriteInvocation({
      idempotencyKeyHash,
      principal,
      result: code === null ? "indeterminate" : "denied",
      toolName: "vrdex_profile_media_manage",
    });
    if (code === "MCP_MEDIA_VERSION_CONFLICT") {
      return {
        content: [{
          type: "text" as const,
          text: "Profile media changed after it was read. Read the owner media inventory again and retry with its new mediaVersion and a new idempotency key.",
        }],
        isError: true as const,
      };
    }
    return code === null
      ? {
          content: [{
            type: "text" as const,
            text: "The profile media import did not complete cleanly. Read the owner media inventory before deciding whether to replay the same idempotency key.",
          }],
          isError: true as const,
        }
      : {
          content: [{
            type: "text" as const,
            text: "VRDex rejected the profile media import. Confirm ownership, mediaVersion, placements, metadata, and source URL before retrying.",
          }],
          isError: true as const,
        };
  }

  if (intent.status === "expired") {
    await recordHostedMcpWriteInvocation({
      idempotencyKeyHash,
      principal,
      result: "denied",
      toolName: "vrdex_profile_media_manage",
    });
    return {
      content: [{
        type: "text" as const,
        text: "That profile media import expired. Read the owner media inventory and retry with its current mediaVersion and a new idempotency key.",
      }],
      isError: true as const,
    };
  }

  if (intent.status === "completed") {
    await recordHostedMcpWriteInvocation({
      idempotencyKeyHash,
      principal,
      result: "accepted",
      targetProfileId: intent.media.profileId as Id<"profiles">,
      toolName: "vrdex_profile_media_manage",
    });
    return mcpJsonResult(mcpProfileMediaManageResultSchema, {
      operation: input.operation,
      assetIds: intent.assetIds,
      media: intent.media,
    });
  }

  let completed;
  try {
    completed = await completeProfileMediaImport(
      intent.intentId as Id<"profileAssetUploadIntents">,
    );
  } catch (error) {
    return ownedImportFailure(error, principal, idempotencyKeyHash);
  }

  let media;
  try {
    media = await adminConvex().query(internal.profileAssets.getOwnedMediaForMcpActor, {
      ownerUserId: principal.userId,
      slug: input.slug,
    });
  } catch {
    await recordHostedMcpWriteInvocation({
      idempotencyKeyHash,
      principal,
      result: "readback_warning",
      toolName: "vrdex_profile_media_manage",
    });
    return {
      content: [{
        type: "text" as const,
        text: "VRDex accepted the profile media import, but owner inventory readback failed. Do not retry automatically; read the profile media inventory first.",
      }],
      isError: true as const,
    };
  }
  if (media === null) {
    await recordHostedMcpWriteInvocation({
      idempotencyKeyHash,
      principal,
      result: "readback_warning",
      toolName: "vrdex_profile_media_manage",
    });
    return {
      content: [{
        type: "text" as const,
        text: "VRDex accepted the profile media import, but the owned profile is no longer readable. Do not retry automatically.",
      }],
      isError: true as const,
    };
  }

  await recordHostedMcpWriteInvocation({
    idempotencyKeyHash,
    principal,
    result: "accepted",
    targetProfileId: media.profileId as Id<"profiles">,
    toolName: "vrdex_profile_media_manage",
  });
  return mcpJsonResult(mcpProfileMediaManageResultSchema, {
    operation: input.operation,
    assetIds: completed.assetIds,
    media,
  });
}

export function registerMediaManagementTool(context: McpToolContext) {
  const { adminConvex, principalFor, registerTool } = context;

  registerTool(
    "vrdex_profile_media_manage",
    {
      title: "Manage VRDex Profile Media",
      description:
        "Import one public image URL or update media for a profile owned by the signed-in VRDex user. Read vrdex_list_my_profiles with mediaSlug first and send its mediaVersion as expectedMediaVersion. Placements and order arrays replace their complete current values. This changes public data and requires explicit approval.",
      inputSchema: mcpProfileMediaManageInputSchema,
      outputSchema: mcpOutputSchema(mcpProfileMediaManageResultSchema),
      annotations: {
        readOnlyHint: false,
        destructiveHint: true,
        idempotentHint: false,
        openWorldHint: true,
      },
      _meta: { securitySchemes: mcpWriteSecuritySchemes("vrdex_profile_media_manage") },
    },
    async (input) => {
      const principal = principalFor("vrdex_profile_media_manage");
      if (principal === null) {
        return mcpWriteUnauthorized("vrdex_profile_media_manage");
      }

      if (input.operation === "add_from_url") {
        return importOwnedMedia(context, principal, input);
      }

      let media;
      try {
        media = await adminConvex().mutation(
          internal.profileAssets.manageOwnedMediaForMcpActor,
          {
            slug: input.slug,
            expectedMediaVersion: input.expectedMediaVersion,
            ...(input.asset === undefined
              ? {}
              : {
                  asset: {
                    ...input.asset,
                    assetId: input.asset.assetId as Id<"profileAssets">,
                  },
                }),
            ...(input.galleryOrder === undefined
              ? {}
              : { galleryOrder: input.galleryOrder as Id<"profileAssets">[] }),
            ...(input.additionalLogoOrder === undefined
              ? {}
              : {
                  additionalLogoOrder:
                    input.additionalLogoOrder as Id<"profileAssets">[],
                }),
            oauthClientId: principal.clientId,
            oauthTokenId: principal.tokenId,
            ownerUserId: principal.userId,
            requestId: principal.requestId,
          },
        );
      } catch (error) {
        const code = mcpConvexErrorCode(error);
        await recordHostedMcpWriteInvocation({
          principal,
          result: code === null ? "indeterminate" : "denied",
          toolName: "vrdex_profile_media_manage",
        });
        if (code === "MCP_MEDIA_VERSION_CONFLICT") {
          return {
            content: [{
              type: "text" as const,
              text: "Profile media changed after it was read. Read the owner media inventory again and retry with its new mediaVersion.",
            }],
            isError: true as const,
          };
        }
        return code === null
          ? {
              content: [{
                type: "text" as const,
                text: "The profile media update did not complete cleanly. Read the owner media inventory before attempting another update.",
              }],
              isError: true as const,
            }
          : {
              content: [{
                type: "text" as const,
                text: "VRDex rejected the profile media update. Confirm ownership, mediaVersion, asset state, placements, metadata, and complete order arrays before retrying.",
              }],
              isError: true as const,
            };
      }

      await recordHostedMcpWriteInvocation({
        principal,
        result: "accepted",
        targetProfileId: media.profileId as Id<"profiles">,
        toolName: "vrdex_profile_media_manage",
      });
      return mcpJsonResult(mcpProfileMediaManageResultSchema, {
        operation: input.operation,
        media,
      });
    },
  );
}

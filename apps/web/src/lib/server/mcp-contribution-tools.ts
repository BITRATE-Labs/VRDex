import { actionableReceipt, safeCommandError } from "./media-command-result";
import {
  createMcpContributionHandlers,
  contributionOperations,
  type ContributionOperation,
} from "./mcp-contribution-batches";
import { createMcpMediaUploadHandlers } from "./mcp-media-upload";
import {
  localUploadRequestSchema,
  localUploadCompleteSchema,
  localUploadTargetSchema,
} from "@vrdex/api-contracts";
import { internal } from "@convex-generated-api";
import type { Id } from "../../../../../convex/_generated/dataModel";
import { commandReceiptSchema, z } from "@vrdex/api-contracts";
import { type HostedMcpPrincipal, type McpToolContext } from "./mcp-tool-context";
import {
  mcpWriteToolNames,
  mcpOwnedReadSecuritySchemes,
  mcpWriteSecuritySchemes,
  requiredHostedMcpScopesForToolNames,
  hostedMcpPrincipal,
  mcpOwnedReadUnauthorized,
  contributionScopeChallenge,
  contributionScopeError,
} from "./mcp-tool-scopes";
import {
  mcpSlugSchema,
  mcpOwnedProfilesResponseSchema,
  ownSubmissionPageInput,
  mcpMyMediaSubmissionsResultSchema,
} from "./mcp-tool-schemas";
import {
  mcpJsonResult,
  mcpOutputSchema,
  mcpNotFound,
  mcpPublicReadUnavailable,
} from "./mcp-tool-results";
import { recordHostedMcpMediaStatusInvocation } from "./mcp-tool-audit";

export function registerOwnedInventoryTools(context: McpToolContext) {
  const { adminConvex, ownedReadPrincipalFor, registerTool, options } = context;

  registerTool(
    "vrdex_list_my_profiles",
    {
      title: "List My VRDex Profiles",
      description:
        "List the profiles the signed-in VRDex user owns, including drafts and profiles kept off public pages. Pass mediaSlug to include that owned profile's complete recoverable media inventory and mediaVersion.",
      inputSchema: z.object({
        limit: z.number().int().min(1).max(100).optional(),
        mediaSlug: mcpSlugSchema.optional(),
      }),
      outputSchema: mcpOutputSchema(mcpOwnedProfilesResponseSchema),
      annotations: { readOnlyHint: true, idempotentHint: true },
      _meta: { securitySchemes: mcpOwnedReadSecuritySchemes("vrdex_list_my_profiles") },
    },
    async ({ limit, mediaSlug }) => {
      const principal = ownedReadPrincipalFor("vrdex_list_my_profiles");
      if (principal === null) {
        return mcpOwnedReadUnauthorized("vrdex_list_my_profiles");
      }

      if (mediaSlug === undefined) {
        let profiles;
        try {
          // The admin client and an owner-scoped internal query, not the public
          // one: the profiles this exists to reach are exactly those the public
          // query is right to hide.
          profiles = await adminConvex().query(internal.profiles.listProfilesForApiOwner, {
            ownerUserId: principal.userId,
            ...(limit === undefined ? {} : { limit }),
          });
        } catch {
          return mcpPublicReadUnavailable("profile inventory");
        }
        return mcpJsonResult(mcpOwnedProfilesResponseSchema, { profiles });
      }

      let profile;
      let media;
      try {
        [profile, media] = await Promise.all([
          adminConvex().query(internal.profiles.getProfileForApiOwnerBySlug, {
            ownerUserId: principal.userId,
            slug: mediaSlug,
          }),
          adminConvex().query(internal.profileAssets.getOwnedMediaForMcpActor, {
            ownerUserId: principal.userId,
            slug: mediaSlug,
          }),
        ]);
      } catch {
        return mcpPublicReadUnavailable("profile media inventory");
      }
      if (profile === null || media === null) {
        return mcpNotFound("Owned profile", mediaSlug);
      }

      return mcpJsonResult(mcpOwnedProfilesResponseSchema, {
        profiles: [profile],
        media,
      });
    },
  );

  registerTool(
    "vrdex_list_my_media_submissions",
    {
      title: "List My VRDex Media Submissions",
      description: "List the signed-in VRDex user's recent profile-image submissions and review status.",
      inputSchema: ownSubmissionPageInput,
      outputSchema: mcpOutputSchema(mcpMyMediaSubmissionsResultSchema),
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
      _meta: {
        securitySchemes: mcpOwnedReadSecuritySchemes("vrdex_list_my_media_submissions"),
      },
    },
    async (input) => {
      const principal = ownedReadPrincipalFor("vrdex_list_my_media_submissions");
      if (principal === null) {
        return mcpOwnedReadUnauthorized("vrdex_list_my_media_submissions");
      }
      try {
        const result = await adminConvex().query(
          internal.profileMediaSubmissions.listMinePageForMcpActor,
          { actorUserId: principal.userId,
            oauthClientId: principal.clientId,
            oauthTokenId: principal.tokenId,
            ...(options.authInfo?.resource
              ? { oauthResource: options.authInfo.resource.toString() }
              : {}),
            paginationOpts: { numItems: input.limit, cursor: input.cursor },
            ...(input.status ? { status: input.status } : {}),
            ...(input.batchId
              ? { batchId: input.batchId as Id<"contributionBatches"> }
              : {}),
          },
        );
        const response = mcpJsonResult(mcpMyMediaSubmissionsResultSchema, {
          submissions: result.page,
          continueCursor: result.continueCursor,
          isDone: result.isDone,
        });
        await recordHostedMcpMediaStatusInvocation({
          adminConvex: adminConvex(),
          principal,
          result: "accepted",
        });
        return response;
      } catch {
        await recordHostedMcpMediaStatusInvocation({
          adminConvex: adminConvex(),
          principal,
          result: "readback_warning",
        });
        return {
          content: [{
            type: "text" as const,
            text: "VRDex media submission status is temporarily unavailable. Try again later.",
          }],
          isError: true as const,
        };
      }
    },
  );
}

function contributionDependencies({ adminConvex, verifyContributorEmail, now }: McpToolContext, principal: HostedMcpPrincipal) {
  return {
    admin: adminConvex(),
    authority: async () => ({
      actorUserId: principal.userId,
      oauthClientId: principal.clientId,
      oauthTokenId: principal.tokenId,
      emailVerified: await verifyContributorEmail(principal.userId).catch(() => false),
      emailVerificationAttestedAt: now(),
    }),
  };
}

export function registerContributionTools(context: McpToolContext) {
  const { recordNewWrite, registerTool, options } = context;

  const collectionToolNames = {
    capacity: "vrdex_contribution_capacity",
    status: "vrdex_contribution_status",
    create: "vrdex_contribution_batch_create",
    append: "vrdex_contribution_batch_append",
    get: "vrdex_contribution_batch_get",
    items: "vrdex_contribution_batch_items",
    archive: "vrdex_contribution_batch_archive",
    submit: "vrdex_contribution_item_submit",
    revise: "vrdex_contribution_item_revise",
  } as const;
  for (const operation of Object.keys(
    contributionOperations,
  ) as ContributionOperation[]) {
    const toolName = collectionToolNames[operation];
    const read = ["get", "items", "capacity", "requests", "status"].includes(operation);
    registerTool(
      toolName,
      {
        title: operation,
        description: toolName,
        inputSchema: contributionOperations[operation],
        annotations: {
          readOnlyHint: read,
          destructiveHint: operation === "archive",
          idempotentHint: true,
          openWorldHint: operation === "submit",
        },
        _meta: {
          securitySchemes: [
            ...["profile:contribute", "assets:contribute", ...(read ? ["assets:review:read"] : [])]
              .map((scope) => ({ type: "oauth2", scopes: [read ? "mcp:read" : "mcp:write", scope] })),
            ...(operation === "append"
              ? [{ type: "oauth2", scopes: ["mcp:write", "assets:contribute", "profile:contribute"] }]
              : []),
          ],
        },
      },
      async (input: unknown) => {
        const required = requiredHostedMcpScopesForToolNames([toolName], options.authInfo?.scopes, [input]);
        const principal = hostedMcpPrincipal(options.authInfo, required);
        if (!principal)
          return contributionScopeChallenge(required);
        const run = async () => {
          try {
            const handlers = createMcpContributionHandlers(contributionDependencies(context, principal));
            const raw = await handlers(operation, input);
            const receipt = commandReceiptSchema.safeParse(raw);
            const result = receipt.success ? actionableReceipt(receipt.data) : raw;
            return { content: [{ type: "text" as const, text: JSON.stringify(result) }], structuredContent: result };
          } catch (error) {
            const challenge = contributionScopeError(error);
            if (challenge) return challenge;
            const value = input as { idempotencyKey?: string; itemKey?: string };
            return safeCommandError(error, value.idempotencyKey ?? value.itemKey ?? operation);
          }
        };
        return read ? await run() : await recordNewWrite(toolName as (typeof mcpWriteToolNames)[number], principal, input, run);
      },
    );
  }
}

export function registerMediaUploadTools(context: McpToolContext) {
  const { recordNewWrite, registerTool, options } = context;

  for (const operation of ["begin", "complete"] as const) {
    const toolName = operation === "begin" ? "vrdex_media_upload_begin" : "vrdex_media_upload_complete";
    registerTool(toolName, {
      title: operation === "begin" ? "Begin Media Upload" : "Complete Media Upload",
      description: operation === "begin" ? "Reserve a local image upload and return its multipart transfer fields." : "Finalize an uploaded image as owner media or a private contribution.",
      inputSchema: operation === "begin" ? localUploadRequestSchema : localUploadCompleteSchema,
      outputSchema: operation === "begin" ? mcpOutputSchema(z.union([localUploadTargetSchema,commandReceiptSchema])) : mcpOutputSchema(commandReceiptSchema),
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: true },
      _meta: { securitySchemes: mcpWriteSecuritySchemes(toolName) },
    }, async (input: unknown) => {
      const required = requiredHostedMcpScopesForToolNames([toolName], options.authInfo?.scopes, [input]);
      const principal = hostedMcpPrincipal(options.authInfo, required);
      if (principal === null) return contributionScopeChallenge(required);
      return await recordNewWrite(toolName, principal, input, async () => {
        try {
          const handlers = createMcpMediaUploadHandlers(contributionDependencies(context, principal));
          const raw = await handlers[operation](input);
          const result = "operationState" in raw ? actionableReceipt(raw) : raw;
          return { content: [{ type: "text" as const, text: JSON.stringify(result) }], structuredContent: result };
        } catch (error) {
          const challenge = contributionScopeError(error);
          if (challenge) return challenge;
          return safeCommandError(error, (input as { idempotencyKey: string }).idempotencyKey);
        }
      });
    },
    );
  }
}

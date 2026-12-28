import { cachedProfileLinkDestinationArtwork } from "./profile-link-destination-artwork-cache";
import { fetchProfileAssetSourceUrl } from "./profile-asset-source-import";
import { reviewRebaseSchema, selectedReviewDecisionsSchema } from "@vrdex/api-contracts";
import { internal } from "@convex-generated-api";
import type { Id } from "../../../../../convex/_generated/dataModel";
import {
  commandReceiptSchema,
  contributionCommandBaseSchema,
  contributionManageCommandSchema,
  contributionPlacementCommandSchema,
  publishedContributionDetailSchema,
  reviewDecisionSchema,
  reviewDetailSchema,
  mediaPublicationSchema,
  publicationEvidenceSchema,
  z,
} from "@vrdex/api-contracts";
import {
  createMcpMediaReviewHandlers,
  mediaReviewGetInputSchema,
  mediaReviewListOutputSchema,
  mediaReviewPageInputSchema,
  mediaReviewPreviewInputSchema,
  mediaReviewPreviewOutputSchema,
  mediaSubmissionWithdrawInputSchema,
  mediaSubmissionWithdrawOutputSchema,
} from "@/lib/server/mcp-media-review";
import { getProfileAssetObject } from "@/lib/server/profile-asset-storage";
import type { MediaReviewDependencies } from "@/lib/server/mcp-media-review";
import { type HostedMcpPrincipal, type McpToolContext } from "./mcp-tool-context";
import {
  mcpOwnedReadSecuritySchemes,
  mcpWriteSecuritySchemes,
  hostedMcpPrincipal,
  mcpWriteUnauthorized,
  mcpOwnedReadUnauthorized,
  contributionScopeChallenge,
} from "./mcp-tool-scopes";
import { ownSubmissionPageInput } from "./mcp-tool-schemas";
import { mcpOutputSchema } from "./mcp-tool-results";

function reviewQuery(name: Exclude<Parameters<MediaReviewDependencies["query"]>[0], "list">, publisher: boolean) {
  const submissions = internal.profileMediaSubmissions;
  if (name === "contributionGet") return submissions.contributionDetailForMcpActor;
  if (name === "detail") return publisher ? submissions.publisherDetailForMcpActor : submissions.reviewDetailForMcpActor;
  if (name === "current") return publisher ? submissions.publisherCurrentForMcpActor : submissions.currentForMcpActor;
  return publisher ? submissions.publisherCandidateForMcpActor : submissions.candidateForMcpActor;
}

function reviewMutation(name: Parameters<MediaReviewDependencies["mutate"]>[0]) {
  const submissions = internal.profileMediaSubmissions;
  switch (name) {
    case "contributionManage": return submissions.manageContributionForMcpActor;
    case "contributionPlace": return submissions.placeContributionForMcpActor;
    case "contributionProposePlacement": return submissions.proposePlacementForMcpActor;
    case "publish": return submissions.publishForMcpActor;
    case "declare": return submissions.declarePublicationEvidenceForMcpActor;
    case "decide": return submissions.decideForMcpActor;
    case "rebase": return submissions.rebaseForMcpActor;
    default: return submissions.withdrawWithReceiptForMcpActor;
  }
}

export function registerMediaReviewTools(context: McpToolContext) {
  const { adminConvex, recordNewWrite, verifyContributorEmail, now, principalFor, ownedReadPrincipalFor, registerTool, options } = context;

  const actor = (principal: HostedMcpPrincipal) => ({
    actorUserId: principal.userId,
    oauthTokenId: principal.tokenId,
    oauthClientId: principal.clientId,
    ...(options.authInfo?.resource
      ? { oauthResource: options.authInfo.resource.toString() }
      : {}),
  });

  const mediaReviewHandlersFor = (principal: HostedMcpPrincipal, publisher = false,
  ) =>
    createMcpMediaReviewHandlers({
      actorUserId: principal.userId,
      now,
      verifyContributorEmail,
      query: async (name, args) => {
        if (name === "list") {
          return await adminConvex().query(
            internal.profileMediaSubmissions.listForReviewForMcpActor,
            {
              ...args,
              ...(typeof args.profileId === "string"
                ? { profileId: args.profileId as Id<"profiles"> }
                : {}),
              ...actor(principal),
            } as never,
          );
        }
        const submissionId = args.submissionId as Id<"profileMediaSubmissions">;
        return await adminConvex().query(
          reviewQuery(name, publisher),
          { ...args, submissionId, ...actor(principal) } as never,
        );
      },
      mutate: async (name, args) => {
        const submissionId = args.submissionId as Id<"profileMediaSubmissions">;
        return await adminConvex().mutation(
          reviewMutation(name),
          { ...args, submissionId, ...actor(principal) } as never,
        );
      },
      readStoredObject: getProfileAssetObject,
      readRemoteImage: async (descriptor) => {
        if (descriptor.sourceKind === "automatic") {
          if (!descriptor.artworkKey || !descriptor.artworkKind) return null;
          const body = await cachedProfileLinkDestinationArtwork(
            {
              key: descriptor.artworkKey,
              kind: descriptor.artworkKind,
              artworkSourceUrl: descriptor.sourceUrl,
            },
            512,
          );
          return body ? { body, contentType: "image/webp" } : null;
        }
        const source = await fetchProfileAssetSourceUrl(descriptor.sourceUrl);
        return { body: source.body, contentType: source.mimeType };
      },
    });

  registerPublisherTools(context, mediaReviewHandlersFor);

  registerReviewAssignments(context);

  registerTool(
    "vrdex_media_review_list",
    {
      title: "List Media Reviews",
      description: "List media submissions available to the signed-in reviewer.",
      inputSchema: mediaReviewPageInputSchema,
      outputSchema: mcpOutputSchema(mediaReviewListOutputSchema),
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
      _meta: { securitySchemes: mcpOwnedReadSecuritySchemes("vrdex_media_review_list") },
    },
    async (input) => {
      const principal = ownedReadPrincipalFor("vrdex_media_review_list");
      return principal === null
        ? mcpOwnedReadUnauthorized("vrdex_media_review_list")
        : await mediaReviewHandlersFor(principal).list(input);
    },
  );

  registerTool(
    "vrdex_media_review_get",
    {
      title: "Get Media Review",
      description: "Inspect one media submission and its current placement.",
      inputSchema: mediaReviewGetInputSchema,
      outputSchema: mcpOutputSchema(reviewDetailSchema),
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
      _meta: { securitySchemes: mcpOwnedReadSecuritySchemes("vrdex_media_review_get") },
    },
    async (input) => {
      const principal = ownedReadPrincipalFor("vrdex_media_review_get");
      return principal === null
        ? mcpOwnedReadUnauthorized("vrdex_media_review_get")
        : await mediaReviewHandlersFor(principal).get(input);
    },
  );

  registerTool(
    "vrdex_media_review_preview",
    {
      title: "Preview Media Review",
      description: "Render the stored candidate for an inspected review version.",
      inputSchema: mediaReviewPreviewInputSchema,
      outputSchema: mcpOutputSchema(mediaReviewPreviewOutputSchema),
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
      _meta: { securitySchemes: mcpOwnedReadSecuritySchemes("vrdex_media_review_preview") },
    },
    async (input) => {
      const principal = ownedReadPrincipalFor("vrdex_media_review_preview");
      return principal === null
        ? mcpOwnedReadUnauthorized("vrdex_media_review_preview")
        : await mediaReviewHandlersFor(principal).preview(input);
    },
  );

  registerTool(
    "vrdex_media_review_decide",
    {
      title: "Decide Media Review",
      description: "Approve or reject one inspected media submission.",
      inputSchema: reviewDecisionSchema,
      outputSchema: mcpOutputSchema(commandReceiptSchema),
      annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false },
      _meta: { securitySchemes: mcpWriteSecuritySchemes("vrdex_media_review_decide") },
    },
    async (input) => {
      const principal = principalFor("vrdex_media_review_decide");
      return principal === null
        ? mcpWriteUnauthorized("vrdex_media_review_decide")
        : await recordNewWrite("vrdex_media_review_decide", principal, input, () => mediaReviewHandlersFor(principal).decide(input));
    },
  );

  registerTool("vrdex_media_review_rebase",{
    title:"Rebase",description:"vrdex_media_review_rebase",inputSchema:reviewRebaseSchema,
    outputSchema:mcpOutputSchema(commandReceiptSchema),
    annotations:{readOnlyHint:false,destructiveHint:false,idempotentHint:true,openWorldHint:false},
    _meta:{securitySchemes:mcpWriteSecuritySchemes("vrdex_media_review_rebase")},
  },async input=>{const principal=principalFor("vrdex_media_review_rebase");return principal===null?mcpWriteUnauthorized("vrdex_media_review_rebase"):await recordNewWrite("vrdex_media_review_rebase",principal,input,()=>mediaReviewHandlersFor(principal).rebase(input));});
  registerTool("vrdex_media_review_decide_selected",{
    title:"Decide selected",description:"vrdex_media_review_decide_selected",inputSchema:selectedReviewDecisionsSchema,
    outputSchema:mcpOutputSchema(z.strictObject({receipts:z.array(commandReceiptSchema).min(1).max(20)})),
    annotations:{readOnlyHint:false,destructiveHint:true,idempotentHint:true,openWorldHint:false},
    _meta:{securitySchemes:mcpWriteSecuritySchemes("vrdex_media_review_decide_selected")},
  },async input=>{const principal=principalFor("vrdex_media_review_decide_selected");return principal===null?mcpWriteUnauthorized("vrdex_media_review_decide_selected"):await recordNewWrite("vrdex_media_review_decide_selected",principal,input,()=>mediaReviewHandlersFor(principal).decideSelected(input));});

  registerTool(
    "vrdex_media_submission_withdraw",
    {
      title: "Withdraw Media Submission",
      description: "Withdraw one open media submission made by the signed-in user.",
      inputSchema: mediaSubmissionWithdrawInputSchema,
      outputSchema: mcpOutputSchema(mediaSubmissionWithdrawOutputSchema),
      annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false },
      _meta: { securitySchemes: mcpWriteSecuritySchemes("vrdex_media_submission_withdraw") },
    },
    async (input) => {
      const principal = principalFor("vrdex_media_submission_withdraw");
      return principal === null
        ? mcpWriteUnauthorized("vrdex_media_submission_withdraw")
        : await recordNewWrite("vrdex_media_submission_withdraw", principal, input, () => mediaReviewHandlersFor(principal).withdraw(input));
    },
  );
}

function registerReviewAssignments(context: McpToolContext) {
  const { adminConvex, registerTool, options, now, verifyContributorEmail } = context;
  for (const assigned of [false, true]) {
    const name = assigned
      ? "vrdex_media_review_assignments"
      : "vrdex_get_my_media_submission";
    registerTool(
      name,
      {
        title: assigned ? "Assigned batches" : "My contribution",
        description: name,
        inputSchema: assigned
          ? z.strictObject({
              cursor: z.string().max(8192).nullable().default(null),
              limit: z.number().int().min(1).max(40).default(20),
            })
          : mediaReviewGetInputSchema,
        annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
        _meta: {
          securitySchemes: [
            {
              type: "oauth2",
              scopes: [
                "mcp:read",
                assigned ? "assets:review:read" : "assets:contribute",
              ],
            },
          ],
        },
      },
      async (raw: unknown) => {
        const principal = hostedMcpPrincipal(options.authInfo, [
          "mcp:read",
          assigned ? "assets:review:read" : "assets:contribute",
        ]);
        if (!principal)
          return contributionScopeChallenge(["mcp:read", assigned ? "assets:review:read" : "assets:contribute"]);
        const authority = {
          actorUserId: principal.userId,
          oauthClientId: principal.clientId,
          oauthTokenId: principal.tokenId,
          ...(options.authInfo?.resource
            ? { oauthResource: options.authInfo.resource.toString() }
            : {}),
          emailVerified: await verifyContributorEmail(principal.userId).catch(() => false),
          emailVerificationAttestedAt: now(),
        };
        const page = ownSubmissionPageInput.parse(assigned ? raw : {});
        const result = assigned
          ? await adminConvex().query(
              internal.profileMediaSubmissions.assignedReviewBatchesForMcpActor,
              {
                ...authority,
                paginationOpts: { cursor: page.cursor, numItems: page.limit },
              },
            )
          : await adminConvex().query(
              internal.profileMediaSubmissions.getMineForMcpActor,
              {
                ...authority,
                submissionId: mediaReviewGetInputSchema.parse(raw)
                  .submissionId as Id<"profileMediaSubmissions">,
              },
            );
        return {
          content: [{ type: "text" as const, text: JSON.stringify(result) }],
          structuredContent: result ?? { unavailable: true },
        };
      },
    );
  }
}

function registerPublisherTools(
  context: McpToolContext,
  mediaReviewHandlersFor: (principal: HostedMcpPrincipal, publisher?: boolean) => ReturnType<typeof createMcpMediaReviewHandlers>,
) {
  const { registerTool, ownedReadPrincipalFor, principalFor, recordNewWrite } = context;

  for (const [operation, toolName, title, inputSchema] of [
    ["get", "vrdex_media_submission_get", "Contribution", mediaReviewGetInputSchema],
    ["preview", "vrdex_media_submission_preview", "Preview", mediaReviewPreviewInputSchema],
  ] as const) {
    registerTool(toolName, {
      title, description: toolName, inputSchema,
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
      _meta: { securitySchemes: mcpOwnedReadSecuritySchemes(toolName) },
    }, async (input: unknown) => {
      const principal = ownedReadPrincipalFor(toolName);
      return principal === null ? mcpOwnedReadUnauthorized(toolName) : await mediaReviewHandlersFor(principal, true)[operation](input);
    });
  }
  registerTool("vrdex_media_contribution_get", {
    title: "Contribution", description: "Inspect your published media-kit contribution and available actions.",
    inputSchema: mediaReviewGetInputSchema, outputSchema: mcpOutputSchema(publishedContributionDetailSchema),
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    _meta: { securitySchemes: mcpOwnedReadSecuritySchemes("vrdex_media_contribution_get") },
  }, async input => {
    const principal = ownedReadPrincipalFor("vrdex_media_contribution_get");
    return principal === null ? mcpOwnedReadUnauthorized("vrdex_media_contribution_get") : await mediaReviewHandlersFor(principal).contributionGet(input);
  });
  for (const operation of ["publish", "declare"] as const) {
    const toolName = operation === "publish" ? "vrdex_media_submission_publish" : "vrdex_media_submission_declare";
    registerTool(toolName, {
      title: operation === "publish" ? "Publish" : "Confirm evidence",
      description: operation === "publish" ? "Publish your contribution to the media kit." : toolName,
      inputSchema: operation === "publish" ? mediaPublicationSchema : publicationEvidenceSchema,
      outputSchema: mcpOutputSchema(commandReceiptSchema),
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
      _meta: { securitySchemes: mcpWriteSecuritySchemes(toolName) },
    }, async (input: unknown) => {
      const principal = principalFor(toolName);
      return principal === null ? mcpWriteUnauthorized(toolName)
        : await recordNewWrite(toolName, principal, input, () => mediaReviewHandlersFor(principal, true)[operation](input));
    });
  }

  for (const [toolName, operation, inputSchema, title, description] of [
    ["vrdex_media_contribution_manage", "contributionManage", contributionManageCommandSchema, "Manage contribution", "Correct metadata or remove your own kit-only contribution."],
    ["vrdex_media_contribution_place", "contributionPlace", contributionPlacementCommandSchema, "Profile picture", "Select your contribution as the profile picture, or undo your unchanged selection."],
    ["vrdex_media_contribution_propose_placement", "contributionProposePlacement", contributionCommandBaseSchema, "Request replacement", "Request independent review to replace the profile picture with your published contribution."],
  ] as const) {
    registerTool(toolName, {
      title, description, inputSchema, outputSchema: mcpOutputSchema(commandReceiptSchema),
      annotations: { readOnlyHint: false, destructiveHint: operation === "contributionManage", idempotentHint: true, openWorldHint: false },
      _meta: { securitySchemes: mcpWriteSecuritySchemes(toolName) },
    }, async (input: unknown) => {
      const principal = principalFor(toolName);
      return principal === null ? mcpWriteUnauthorized(toolName) : await recordNewWrite(toolName, principal, input, () => mediaReviewHandlersFor(principal)[operation](input));
    });
  }
}

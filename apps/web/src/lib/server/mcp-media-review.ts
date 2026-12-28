import {
  commandReceiptSchema,
  contributionCommandBaseSchema,
  contributionManageCommandSchema,
  contributionPlacementCommandSchema,
  publishedContributionDetailSchema,
  mediaPublicationSchema,
  publicationEvidenceSchema,
  reviewRebaseSchema,
  decideSelectedReviews,
  reviewDecisionSchema,
  reviewDetailSchema,
  z,
} from "@vrdex/api-contracts";
import { createHash } from "node:crypto";
import sharp from "sharp";
import { validatedProfileAssetRaster } from "./profile-asset-validation";

const MAX_STORED_CANDIDATE_BYTES = 12 * 1024 * 1024;
const MAX_PREVIEW_BYTES = 4 * 1024 * 1024;
const MAX_PREVIEW_EDGE = 2_048;

export const mediaReviewSubmissionIdSchema = z.string().min(1).max(200);
export const mediaReviewVersionSchema = z.string().min(1).max(128);
export const mediaReviewPageInputSchema = z.strictObject({
  profileId: z.string().min(1).max(200).optional(),
  batchId: z.string().min(1).max(200).optional(),
  status: z
    .enum(["submitted", "under_review", "approved", "rejected"])
    .optional(),
  cursor: z.string().max(8192).nullable().default(null),
  limit: z.number().int().min(1).max(40).default(20),
});
export const mediaReviewGetInputSchema = z.strictObject({
  submissionId: mediaReviewSubmissionIdSchema,
});
export const mediaReviewPreviewInputSchema = z.strictObject({
  submissionId: mediaReviewSubmissionIdSchema,
  expectedReviewVersion: mediaReviewVersionSchema,
  target: z.enum(["candidate", "current"]).optional(),
});
export const mediaSubmissionWithdrawInputSchema = reviewRebaseSchema;
export const mediaReviewListOutputSchema = z.object({
  page: z.array(z.unknown()),
  continueCursor: z.string(),
  isDone: z.boolean(),
});
export const mediaReviewPreviewOutputSchema = z.strictObject({
  submissionId: mediaReviewSubmissionIdSchema,
  reviewVersion: mediaReviewVersionSchema,
  profileDisplayName: z.string().max(1000),
  mimeType: z.literal("image/png"),
  byteLength: z.number().int().positive().max(MAX_PREVIEW_BYTES),
});
export const mediaSubmissionWithdrawOutputSchema = commandReceiptSchema;

export const mediaReviewToolNames = [
  "vrdex_media_review_list",
  "vrdex_media_review_get",
  "vrdex_media_review_preview",
  "vrdex_media_review_decide",
  "vrdex_media_review_rebase",
  "vrdex_media_review_decide_selected",
  "vrdex_media_submission_withdraw",
] as const;

export const mediaReviewReadToolNames = [
  "vrdex_media_review_list",
  "vrdex_media_review_get",
  "vrdex_media_review_preview",
] as const;
export const mediaReviewWriteToolNames = [
  "vrdex_media_review_decide",
  "vrdex_media_review_rebase",
  "vrdex_media_review_decide_selected",
] as const;
export const mediaSubmissionWriteToolNames = [
  "vrdex_media_submission_withdraw",
] as const;

type ReviewQueryName = "list" | "detail" | "candidate" | "current" | "contributionGet";
type ReviewMutationName =
  | "decide"
  | "withdraw"
  | "rebase"
  | "publish"
  | "declare"
  | "contributionManage"
  | "contributionPlace"
  | "contributionProposePlacement";
type StoredObject = {
  body: Uint8Array;
  contentType: string;
  contentLength?: number;
};

export type MediaReviewDependencies<TActor extends string = string> = {
  actorUserId: TActor;
  now: () => number;
  verifyContributorEmail: (actorUserId: TActor) => Promise<boolean>;
  query: (
    name: ReviewQueryName,
    args: Record<string, unknown>,
  ) => Promise<unknown>;
  mutate: (
    name: ReviewMutationName,
    args: Record<string, unknown>,
  ) => Promise<unknown>;
  readStoredObject: (storageKey: string) => Promise<StoredObject | null>;
  readRemoteImage?: (input: {
    sourceUrl: string;
    sourceKind: "legacy" | "automatic";
    artworkKind?: "vrchat_user" | "vrchat_group" | "discord_guild";
    artworkKey?: string;
  }) => Promise<StoredObject | null>;
};

type TextContent = { type: "text"; text: string };
type ImageContent = { type: "image"; data: string; mimeType: string };
type ToolResult = {
  content: Array<TextContent | ImageContent>;
  structuredContent?: Record<string, unknown>;
  isError?: true;
};

function jsonResult(value: Record<string, unknown>): ToolResult {
  return {
    content: [{ type: "text", text: JSON.stringify(value, null, 2) }],
    structuredContent: value,
  };
}

function refusal(text: string): ToolResult {
  return { content: [{ type: "text", text }], isError: true };
}

async function attestation<TActor extends string>(
  dependencies: MediaReviewDependencies<TActor>,
) {
  const emailVerified = await dependencies
    .verifyContributorEmail(dependencies.actorUserId)
    .catch(() => false);
  return {
    actorUserId: dependencies.actorUserId,
    emailVerified,
    emailVerificationAttestedAt: dependencies.now(),
  };
}

async function rasterPreview(body: Uint8Array, remote: boolean) {
  const pipeline = remote
    ? sharp(body, { limitInputPixels: 16_777_216, sequentialRead: true })
    : await validatedProfileAssetRaster(body);
  // Decode the source once; retry encodes only from the bounded raw raster.
  const raster = await pipeline.rotate().resize({
    width: MAX_PREVIEW_EDGE,
    height: MAX_PREVIEW_EDGE,
    fit: "inside",
    withoutEnlargement: true,
  }).raw().toBuffer({ resolveWithObject: true });
  for (let edge = MAX_PREVIEW_EDGE; edge >= 16; edge = Math.floor(edge / 2)) {
    const preview = await sharp(raster.data, {
      raw: { width: raster.info.width, height: raster.info.height, channels: raster.info.channels },
    })
      .resize({
        width: edge,
        height: edge,
        fit: "inside",
        withoutEnlargement: true,
      })
      .png({ compressionLevel: 9 })
      .toBuffer();
    if (preview.byteLength <= MAX_PREVIEW_BYTES) return preview;
  }
  throw new Error("Preview limit exceeded.");
}

const previewDescriptorSchema = z.strictObject({
  reviewVersion: mediaReviewVersionSchema.optional(),
  storageKey: z.string().min(1).max(4096).optional(),
  mimeType: z.string().min(1).max(100).optional(),
  sourceUrl: z.string().max(4096).optional(),
  sourceKind: z.enum(["legacy", "automatic"]).optional(),
  artworkKind: z.enum(["vrchat_user", "vrchat_group", "discord_guild"]).optional(),
  artworkKey: z.string().max(256).optional(),
  originalFileName: z.string().max(1000).optional(),
  profileDisplayName: z.string().max(1000),
});

type ReviewDetail = ReturnType<typeof reviewDetailSchema.parse>;

function hasPreviewImage(detail: ReviewDetail, current: boolean) {
  return current ? Boolean(detail.currentImage) : detail.candidate.rendition !== null;
}

function previewDigest(detail: ReviewDetail, current: boolean) {
  return current && detail.currentImage?.kind === "managed"
    ? detail.currentImage.contentSha256
    : detail.candidate.contentSha256;
}

async function readPreviewSource(
  dependencies: Pick<MediaReviewDependencies, "readRemoteImage" | "readStoredObject">,
  descriptor: ReturnType<typeof previewDescriptorSchema.parse>,
  remote: boolean,
) {
  return remote && descriptor.sourceUrl && descriptor.sourceKind && dependencies.readRemoteImage
    ? await dependencies
        .readRemoteImage({
          sourceUrl: descriptor.sourceUrl,
          sourceKind: descriptor.sourceKind,
          artworkKind: descriptor.artworkKind,
          artworkKey: descriptor.artworkKey,
        })
        .catch(() => null)
    : descriptor.storageKey
      ? await dependencies.readStoredObject(descriptor.storageKey)
      : null;
}

function matchesReviewDetails(
  stored: StoredObject | null,
  remote: boolean,
  mimeType: string | undefined,
  digest: string | null,
): stored is StoredObject {
  return !(
    stored === null ||
    stored.body.byteLength === 0 ||
    stored.body.byteLength > MAX_STORED_CANDIDATE_BYTES ||
    (stored.contentLength !== undefined && stored.contentLength !== stored.body.byteLength) ||
    (!remote &&
      (stored.contentType !== mimeType ||
        digest === null ||
        createHash("sha256").update(stored.body).digest("hex") !== digest))
  );
}

async function previewResult(
  stored: StoredObject,
  remote: boolean,
  submissionId: string,
  reviewVersion: string,
  profileDisplayName: string,
): Promise<ToolResult> {
  let preview: Buffer;
  try {
    preview = await rasterPreview(stored.body, remote);
  } catch {
    return refusal("The stored candidate could not be rendered safely.");
  }
  if (preview.byteLength > MAX_PREVIEW_BYTES)
    return refusal("The rendered preview is too large to return.");
  const structuredContent = {
    submissionId,
    reviewVersion,
    profileDisplayName,
    mimeType: "image/png",
    byteLength: preview.byteLength,
  };
  return {
    content: [
      {
        type: "image",
        data: preview.toString("base64"),
        mimeType: "image/png",
      },
    ],
    structuredContent,
  };
}

export function createMcpMediaReviewHandlers<TActor extends string>(
  dependencies: MediaReviewDependencies<TActor>,
) {
  return {
    async list(input: unknown): Promise<ToolResult> {
      const value = mediaReviewPageInputSchema.parse(input);
      const args = {
        ...(await attestation(dependencies)),
        ...(value.batchId === undefined ? {} : { batchId: value.batchId }),
        ...(value.profileId === undefined
          ? {}
          : { profileId: value.profileId }),
        ...(value.status === undefined ? {} : { status: value.status }),
        paginationOpts: { numItems: value.limit, cursor: value.cursor },
      };
      let result = mediaReviewListOutputSchema.parse(await dependencies.query("list", args));
      // Bound checkpoint traversal; a remaining continuation stays resumable.
      for (let i = 0; value.batchId && i < 40 && !result.isDone && result.page.length === 0; i++) {
        if (result.continueCursor === args.paginationOpts.cursor) {
          const response = jsonResult(result);
          response.isError = true;
          response.content.push({ type: "text", text: "PAGE_CURSOR_INVALID" });
          return response;
        }
        args.paginationOpts.cursor = result.continueCursor;
        Object.assign(args, await attestation(dependencies));
        result = mediaReviewListOutputSchema.parse(await dependencies.query("list", args));
      }
      return jsonResult(result);
    },

    async get(input: unknown): Promise<ToolResult> {
      const value = mediaReviewGetInputSchema.parse(input);
      const result = await dependencies.query("detail", {
        ...(await attestation(dependencies)),
        ...value,
      });
      if (result === null)
        return refusal("The media submission is unavailable for review.");
      return jsonResult(reviewDetailSchema.parse(result));
    },

    async preview(input: unknown): Promise<ToolResult> {
      const value = mediaReviewPreviewInputSchema.parse(input);
      const auth = await attestation(dependencies);
      const args = { ...auth, submissionId: value.submissionId };
      const before = reviewDetailSchema
        .nullable()
        .parse(await dependencies.query("detail", args));
      const current = value.target === "current";
      if (before === null || !hasPreviewImage(before, current)) {
        return refusal("The candidate is unavailable for review.");
      }
      if (before.reviewVersion !== value.expectedReviewVersion) {
        return refusal(
          "The review changed. Inspect the current detail before requesting a preview.",
        );
      }
      const descriptor = previewDescriptorSchema.nullable().parse(
        await dependencies.query(current ? "current" : "candidate", args),
      );
      if (descriptor === null)
        return refusal("The candidate is unavailable for review.");
      if (current && descriptor.reviewVersion !== before.reviewVersion)
        return refusal(
          "The review changed. Inspect the current detail before requesting a preview.",
        );
      const remote = current && before.currentImage?.kind !== "managed";
      const stored = await readPreviewSource(dependencies, descriptor, remote);
      const digest = previewDigest(before, current);
      if (!matchesReviewDetails(stored, remote, descriptor.mimeType, digest)) {
        return refusal(
          "The stored candidate no longer matches the inspected review detail.",
        );
      }
      const after = reviewDetailSchema
        .nullable()
        .parse(await dependencies.query("detail", args));
      if (
        after === null ||
        after.reviewVersion !== before.reviewVersion ||
        !hasPreviewImage(after, current)
      ) {
        return refusal(
          "The review changed while the preview was prepared. Inspect it again.",
        );
      }
      return previewResult(
        stored,
        remote,
        value.submissionId,
        before.reviewVersion,
        descriptor.profileDisplayName,
      );
    },

    async contributionGet(input: unknown): Promise<ToolResult> {
      const value = mediaReviewGetInputSchema.parse(input);
      const result = await dependencies.query("contributionGet", { ...(await attestation(dependencies)), ...value });
      if (result === null) return refusal("Contribution unavailable.");
      return jsonResult(publishedContributionDetailSchema.parse(result));
    },
    async contributionManage(input: unknown): Promise<ToolResult> {
      const value = contributionManageCommandSchema.parse(input);
      return jsonResult(commandReceiptSchema.parse(await dependencies.mutate("contributionManage", { ...(await attestation(dependencies)), ...value })));
    },
    async contributionPlace(input: unknown): Promise<ToolResult> {
      const value = contributionPlacementCommandSchema.parse(input);
      return jsonResult(commandReceiptSchema.parse(await dependencies.mutate("contributionPlace", { ...(await attestation(dependencies)), ...value })));
    },
    async contributionProposePlacement(input: unknown): Promise<ToolResult> {
      const value = contributionCommandBaseSchema.parse(input);
      return jsonResult(commandReceiptSchema.parse(await dependencies.mutate("contributionProposePlacement", { ...(await attestation(dependencies)), ...value })));
    },
    async publish(input: unknown): Promise<ToolResult> {
      return jsonResult(
        commandReceiptSchema.parse(
          await dependencies.mutate("publish", {
            ...(await attestation(dependencies)),
            ...mediaPublicationSchema.parse(input),
          }),
        ),
      );
    },
    async declare(input: unknown): Promise<ToolResult> {
      return jsonResult(
        commandReceiptSchema.parse(
          await dependencies.mutate("declare", {
            ...(await attestation(dependencies)),
            ...publicationEvidenceSchema.parse(input),
          }),
        ),
      );
    },
    async decide(input: unknown): Promise<ToolResult> {
      const value = reviewDecisionSchema.parse(input);
      const receipt = commandReceiptSchema.parse(
        await dependencies.mutate("decide", {
          ...(await attestation(dependencies)),
          ...value,
        }),
      );
      return jsonResult(receipt);
    },

    async rebase(input: unknown): Promise<ToolResult> {
      const value = reviewRebaseSchema.parse(input);
      return jsonResult(
        commandReceiptSchema.parse(
          await dependencies.mutate("rebase", {
            ...(await attestation(dependencies)),
            ...value,
          }),
        ),
      );
    },
    async decideSelected(input: unknown): Promise<ToolResult> {
      return jsonResult(
        await decideSelectedReviews(input, async (value) =>
          commandReceiptSchema.parse(
            await dependencies.mutate("decide", {
              ...(await attestation(dependencies)),
              ...value,
            }),
          ),
        ),
      );
    },
    async withdraw(input: unknown): Promise<ToolResult> {
      const value = mediaSubmissionWithdrawInputSchema.parse(input);
      return jsonResult(
        commandReceiptSchema.parse(
          await dependencies.mutate("withdraw", {
            actorUserId: dependencies.actorUserId,
            ...value,
          }),
        ),
      );
    },
  };
}

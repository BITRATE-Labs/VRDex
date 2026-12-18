import { randomUUID } from "node:crypto";

import { ConvexError } from "convex/values";

import { internal } from "@convex-generated-api";
import type { Id } from "../../../../../convex/_generated/dataModel";

import { convexAdminHttpClient } from "./convex-http";
import {
  deleteProfileAssetObjects,
  isProfileAssetStorageConfigured,
  putProfileAssetObject,
  shouldCleanupFailedProfileAssetUpload,
  shouldInspectFailedProfileAssetUpload,
} from "./profile-asset-storage";
import {
  type ProfileAssetStorageKeys,
  profileAssetStorageKeys,
  profileAssetUploadMetadata,
  storePreparedProfileAsset,
} from "./profile-asset-upload";

import { fetchProfileAssetSourceUrl } from "./profile-asset-source-import";
import {
  PROFILE_ASSET_MAX_STORED_BYTES,
  type PreparedProfileAsset,
  validateAndPrepareProfileAsset,
} from "./profile-asset-validation";

export class McpProfileMediaImportError extends Error {
  constructor(
    message: string,
    readonly outcome: "rejected" | "indeterminate",
    readonly code = "MCP_MEDIA_IMPORT_REJECTED",
  ) {
    super(message);
    this.name = "McpProfileMediaImportError";
  }
}

type McpProfileMediaImportDependencies = {
  adminConvex?: Pick<ReturnType<typeof convexAdminHttpClient>, "mutation" | "query">;
  deleteObjects?: typeof deleteProfileAssetObjects;
  fetchSource?: typeof fetchProfileAssetSourceUrl;
  isStorageConfigured?: typeof isProfileAssetStorageConfigured;
  prepareAsset?: typeof validateAndPrepareProfileAsset;
  putObject?: typeof putProfileAssetObject;
};

function assertPreparedSize(byteSize: number) {
  if (byteSize <= 0 || byteSize > PROFILE_ASSET_MAX_STORED_BYTES) {
    throw new Error("Profile media assets must be 12 MB or smaller.");
  }
}

function isConvexApplicationError(error: unknown) {
  return (
    error instanceof ConvexError ||
    (typeof error === "object" && error !== null && "data" in error)
  );
}

type ImportClient = NonNullable<McpProfileMediaImportDependencies["adminConvex"]>;

function importDependencies(dependencies: McpProfileMediaImportDependencies) {
  const adminConvex = dependencies.adminConvex ?? convexAdminHttpClient();
  const deleteObjects = dependencies.deleteObjects ?? deleteProfileAssetObjects;
  const fetchSource = dependencies.fetchSource ?? fetchProfileAssetSourceUrl;
  const isStorageConfigured = dependencies.isStorageConfigured ?? isProfileAssetStorageConfigured;
  const prepareAsset = dependencies.prepareAsset ?? validateAndPrepareProfileAsset;
  const putObject = dependencies.putObject ?? putProfileAssetObject;
  return { adminConvex, deleteObjects, fetchSource, isStorageConfigured, prepareAsset, putObject };
}

function validatePreparedSizes(prepared: PreparedProfileAsset) {
  assertPreparedSize(prepared.source.body.byteLength);
  assertPreparedSize(prepared.download.body.byteLength);
  assertPreparedSize(prepared.display.body.byteLength);
}

async function releaseFailedImport(
  adminConvex: ImportClient,
  deleteObjects: typeof deleteProfileAssetObjects,
  claim: ProfileAssetStorageKeys & { intentId: Id<"profileAssetUploadIntents"> },
  processingToken: string,
) {
  const cleanupState = await adminConvex
    .query(internal.profileAssets.getMcpImportIntentStateForStorageCleanup, {
      intentId: claim.intentId,
      processingToken,
    })
    .catch(() => null);
  if (shouldCleanupFailedProfileAssetUpload(cleanupState)) {
    await deleteObjects(profileAssetStorageKeys(claim)).catch(() => undefined);
    await adminConvex
      .mutation(internal.profileAssets.releaseMcpImportIntentStorageClaim, {
        intentId: claim.intentId,
        processingToken,
      })
      .catch(() => false);
  }
}

/**
 * Complete a hosted MCP source import without exposing the upload token.
 *
 * The caller receives only asset ids. Source URL, storage keys, processing
 * lease, and every upload credential remain inside this server-only function
 * and the internal Convex boundary.
 */
export async function completeMcpProfileMediaImport(
  intentId: Id<"profileAssetUploadIntents">,
  dependencies: McpProfileMediaImportDependencies = {},
) {
  const { adminConvex, deleteObjects, fetchSource, isStorageConfigured, prepareAsset, putObject } =
    importDependencies(dependencies);

  if (!isStorageConfigured()) {
    throw new Error("Profile asset storage is not configured.");
  }

  const processingToken = randomUUID();
  const claim = await adminConvex.mutation(
    internal.profileAssets.claimMcpImportIntentForStorage,
    { intentId, processingToken },
  );

  if (claim.status === "not_found") {
    throw new Error("Profile media import is expired or unavailable.");
  }
  if (claim.status === "in_use") {
    throw new Error("Profile media import is already processing.");
  }

  let finalizationAttempted = false;

  try {
    const upload = await fetchSource(claim.sourceUrl!);
    const prepared = await prepareAsset(upload.body, upload.mimeType);
    validatePreparedSizes(prepared);

    const duplicate = await adminConvex.query(
      internal.profileAssets.hasDuplicateAssetForMcpImport,
      {
        intentId: claim.intentId,
        processingToken,
        contentSha256: prepared.download.contentSha256,
      },
    );
    if (duplicate) {
      throw new Error("This image already exists in the profile media kit.");
    }

    await storePreparedProfileAsset(claim, prepared, putObject);

    finalizationAttempted = true;
    const completed = await adminConvex.mutation(
      internal.profileAssets.markMcpImportIntentUploaded,
      {
        intentId: claim.intentId,
        processingToken,
        ...profileAssetUploadMetadata(claim, prepared),
      },
    );

    return { assetIds: completed.assetIds };
  } catch (error) {
    const convexApplicationError = isConvexApplicationError(error);
    if (shouldInspectFailedProfileAssetUpload(finalizationAttempted, convexApplicationError)) {
      await releaseFailedImport(adminConvex, deleteObjects, claim, processingToken);
    }

    if (convexApplicationError) {
      throw error;
    }

    const message = error instanceof Error
      ? error.message
      : "Profile media import failed.";
    throw new McpProfileMediaImportError(
      message,
      finalizationAttempted ? "indeterminate" : "rejected",
    );
  }
}

const unsupportedImageErrors = [
  "supported png",
  "must be png, svg, jpeg, or webp",
  "valid, still image",
  "dimensions",
  "width and height",
  "svg root element",
  "pixels or smaller",
  "not a supported png",
  "contents do not match",
];

function contributionValidationFailureCode(error: unknown) {
  const message = error instanceof Error ? error.message.toLowerCase() : "";
  if (message.includes("already proposed") || message.includes("duplicate")) {
    return "MCP_MEDIA_IMPORT_DUPLICATE";
  }
  if (message.includes("12 mb") || message.includes("too large") || message.includes("oversized")) {
    return "MCP_MEDIA_IMPORT_OVERSIZED";
  }
  if (message.includes("scripts") || message.includes("external references") || message.includes("unsafe")) {
    return "MCP_MEDIA_IMPORT_UNSAFE";
  }
  if (unsupportedImageErrors.some((fragment) => message.includes(fragment))) {
    return "MCP_MEDIA_IMPORT_UNSUPPORTED";
  }
  return "MCP_MEDIA_IMPORT_REJECTED";
}

async function fetchContributionSource(
  fetchSource: typeof fetchProfileAssetSourceUrl,
  sourceUrl: string,
) {
  try {
    return await fetchSource(sourceUrl);
  } catch (error) {
    const message = error instanceof Error ? error.message : "Profile media source fetch failed.";
    const normalized = message.toLowerCase();
    const code = normalized.includes("12 mb") || normalized.includes("too large")
      ? "MCP_MEDIA_IMPORT_OVERSIZED"
      : normalized.includes("must be png, svg, jpeg, or webp")
        ? "MCP_MEDIA_IMPORT_UNSUPPORTED"
        : "MCP_MEDIA_IMPORT_UNREACHABLE";
    // A source can contain a temporary bearer signature. Keep transport error
    // details out of errors that callers or logging might expose.
    throw new McpProfileMediaImportError("Profile media source fetch failed.", "rejected", code);
  }
}

async function prepareContributionAsset(
  prepareAsset: typeof validateAndPrepareProfileAsset,
  body: Uint8Array,
  mimeType: string,
) {
  try {
    return await prepareAsset(body, mimeType);
  } catch (error) {
    const message = error instanceof Error ? error.message : "Profile media validation failed.";
    throw new McpProfileMediaImportError(
      message,
      "rejected",
      contributionValidationFailureCode(error),
    );
  }
}

async function claimMediaSubmission(
  adminConvex: ImportClient,
  intentId: Id<"profileAssetUploadIntents">,
  processingToken: string,
  isStorageConfigured: typeof isProfileAssetStorageConfigured,
) {
  const claim = await adminConvex.mutation(
    internal.profileMediaSubmissions.claimMcpMediaSubmissionImport,
    { intentId, processingToken },
  );
  if (claim.status === "not_found") {
    throw new McpProfileMediaImportError(
      "Profile media submission import is expired or unavailable.",
      "rejected",
    );
  }
  if (claim.status === "in_use") {
    throw new McpProfileMediaImportError(
      "Profile media submission import is already processing.",
      "indeterminate",
    );
  }
  if (claim.status === "rejected") {
    throw new McpProfileMediaImportError(claim.errorCode, "rejected", claim.errorCode);
  }

  if (!isStorageConfigured()) {
    const failureRecorded = await adminConvex
      .mutation(internal.profileMediaSubmissions.failMcpMediaSubmissionImport, {
        intentId: claim.intentId,
        processingToken,
        errorCode: "MCP_MEDIA_STORAGE_UNAVAILABLE",
      })
      .catch(() => false);
    throw new McpProfileMediaImportError(
      "Profile asset storage is not configured.",
      failureRecorded ? "rejected" : "indeterminate",
      "MCP_MEDIA_STORAGE_UNAVAILABLE",
    );
  }
  return claim;
}

async function requireSourceFetchPermit(
  adminConvex: ImportClient,
  intentId: Id<"profileAssetUploadIntents">,
  processingToken: string,
) {
  const permit = await adminConvex.mutation(internal.contributionCapacity.claimSourceFetch, {
    intentId,
  });
  if (!permit.allowed) {
    await adminConvex
      .mutation(internal.profileMediaSubmissions.retryMcpMediaSubmissionImport, {
        intentId,
        processingToken,
      })
      .catch(() => false);
    throw new McpProfileMediaImportError(
      "CONTRIBUTION_HOST_RATE",
      "indeterminate",
      "CONTRIBUTION_HOST_RATE",
    );
  }
}

function submissionFailureCode(error: unknown, convexApplicationError: boolean) {
  if (error instanceof McpProfileMediaImportError) return error.code;
  if (
    convexApplicationError &&
    typeof error === "object" &&
    error !== null &&
    "data" in error &&
    typeof error.data === "object" &&
    error.data !== null &&
    "code" in error.data &&
    typeof error.data.code === "string"
  )
    return error.data.code;
  return contributionValidationFailureCode(error);
}

async function recoverSubmissionFinalization(
  adminConvex: ImportClient,
  intentId: Id<"profileAssetUploadIntents">,
  processingToken: string,
  error: unknown,
  convexApplicationError: boolean,
) {
  const state = await adminConvex
    .query(internal.profileMediaSubmissions.getMcpMediaSubmissionImportState, {
      intentId,
      processingToken,
    })
    .catch(() => null);
  if (
    state !== null &&
    state.failureCode === undefined &&
    state.intentState === "uploaded" &&
    state.submission.status !== "upload_pending"
  ) {
    return { replayed: true as const, submission: state.submission };
  }
  if (state?.failureCode !== undefined) {
    throw new McpProfileMediaImportError(state.failureCode, "rejected", state.failureCode);
  }
  if (state === null || !state.leaseMatches || !convexApplicationError) {
    const message =
      error instanceof Error
        ? error.message
        : "Profile media submission finalization is uncertain.";
    throw new McpProfileMediaImportError(message, "indeterminate");
  }
  return null;
}

async function storeContribution(
  claim: ProfileAssetStorageKeys,
  prepared: PreparedProfileAsset,
  putObject: typeof putProfileAssetObject,
) {
  try {
    await storePreparedProfileAsset(claim, prepared, putObject);
  } catch (error) {
    const message = error instanceof Error ? error.message : "Profile media storage write failed.";
    throw new McpProfileMediaImportError(message, "rejected", "MCP_MEDIA_STORAGE_WRITE_FAILED");
  }
}

/**
 * Import one public image into the reviewed community-proposal lifecycle.
 *
 * This deliberately uses contribution-specific Convex functions. The owner
 * importer above may create a public asset during finalization; this path may
 * only move a private submission from upload_pending to submitted.
 */
export async function completeMcpProfileMediaSubmissionImport(
  intentId: Id<"profileAssetUploadIntents">,
  dependencies: McpProfileMediaImportDependencies = {},
) {
  const { adminConvex, deleteObjects, fetchSource, isStorageConfigured, prepareAsset, putObject } =
    importDependencies(dependencies);

  const processingToken = randomUUID();
  const claim = await claimMediaSubmission(
    adminConvex,
    intentId,
    processingToken,
    isStorageConfigured,
  );

  let finalizationAttempted = false;
  const storageKeys = profileAssetStorageKeys(claim);

  await requireSourceFetchPermit(adminConvex, claim.intentId, processingToken);

  try {
    const upload = await fetchContributionSource(fetchSource, claim.sourceUrl);
    const prepared = await prepareContributionAsset(prepareAsset, upload.body, upload.mimeType);
    validatePreparedSizes(prepared);

    const duplicate = await adminConvex.query(
      internal.profileMediaSubmissions.hasDuplicateMcpMediaSubmissionImport,
      {
        intentId: claim.intentId,
        processingToken,
        contentSha256: prepared.download.contentSha256,
      },
    );
    if (duplicate) {
      throw new Error("This image was already proposed for the profile.");
    }

    await storeContribution(claim, prepared, putObject);

    finalizationAttempted = true;
    const submission = await adminConvex.mutation(
      internal.profileMediaSubmissions.markMcpMediaSubmissionImported,
      {
        intentId: claim.intentId,
        processingToken,
        ...profileAssetUploadMetadata(claim, prepared),
      },
    );
    return { replayed: false as const, submission };
  } catch (error) {
    const convexApplicationError = isConvexApplicationError(error);
    if (finalizationAttempted) {
      const recovered = await recoverSubmissionFinalization(
        adminConvex,
        claim.intentId,
        processingToken,
        error,
        convexApplicationError,
      );
      if (recovered) return recovered;
    }

    const applicationCode = submissionFailureCode(error, convexApplicationError);
    const failureRecorded = await adminConvex
      .mutation(internal.profileMediaSubmissions.failMcpMediaSubmissionImport, {
        intentId: claim.intentId,
        processingToken,
        errorCode: applicationCode,
      })
      .catch(() => false);
    if (!failureRecorded) {
      const message = error instanceof Error
        ? error.message
        : "Profile media submission state is uncertain.";
      throw new McpProfileMediaImportError(message, "indeterminate");
    }
    await deleteObjects(storageKeys).catch(() => undefined);

    const message = error instanceof Error ? error.message : "Profile media import failed.";
    throw new McpProfileMediaImportError(message, "rejected", applicationCode);
  }
}

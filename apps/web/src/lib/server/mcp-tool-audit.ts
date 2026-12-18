import { safeCommandError } from "./media-command-result";
import { eventIntakeErrorResponse } from "./event-intake-api";
import { internal } from "@convex-generated-api";
import type { Id } from "../../../../../convex/_generated/dataModel";
import { commandReceiptSchema } from "@vrdex/api-contracts";
import { convexAdminHttpClient } from "@/lib/server/convex-http";
import { mediaReviewWriteToolNames, mediaSubmissionWriteToolNames } from "@/lib/server/mcp-media-review";
import {
  type VrdexMcpAdminConvexClient,
  type VrdexMcpServerOptions,
  type HostedMcpPrincipal,
} from "./mcp-tool-context";
import { mcpWriteToolNames, isRecord } from "./mcp-tool-scopes";
import { canonicalJson, sha256, mcpConvexErrorCode } from "./mcp-tool-results";

export function ownerWriteMetadata(principal: HostedMcpPrincipal, idempotencyKey: string, input: unknown) {
  return {
    idempotencyKeyHash: sha256(idempotencyKey),
    oauthClientId: principal.clientId,
    oauthTokenId: principal.tokenId,
    ownerUserId: principal.userId,
    requestFingerprint: sha256(canonicalJson(input)),
    requestId: principal.requestId,
  };
}

export async function recordHostedMcpWriteInvocation(args: {
  adminConvex?: VrdexMcpAdminConvexClient;
  actorKind?: "contributor" | "owner";
  idempotencyKeyHash?: string;
  principal: HostedMcpPrincipal;
  result: "accepted" | "denied" | "indeterminate" | "readback_warning";
  targetEventId?: Id<"events">;
  targetProfileId?: Id<"profiles">;
  toolName: (typeof mcpWriteToolNames)[number];
}) {
  try {
    await (args.adminConvex ?? convexAdminHttpClient()).mutation(internal.mcpToolEvents.recordWriteInvocation, {
      ...(args.idempotencyKeyHash === undefined
        ? {}
        : { idempotencyKeyHash: args.idempotencyKeyHash }),
      oauthClientId: args.principal.clientId,
      oauthTokenId: args.principal.tokenId,
      ...(args.actorKind === "contributor"
        ? { actorUserId: args.principal.userId }
        : { ownerUserId: args.principal.userId }),
      requestId: args.principal.requestId,
      result: args.result,
      toolName: args.toolName,
      ...(args.targetEventId === undefined ? {} : { targetEventId: args.targetEventId }),
      ...(args.targetProfileId === undefined ? {} : { targetProfileId: args.targetProfileId }),
    });
  } catch {
    // Observability must never turn an accepted or rejected write into a retry.
  }
}

function hostedMcpWriteOutcome(response: unknown): "accepted" | "denied" | "indeterminate" {
  if (!isRecord(response)) return "indeterminate";
  const content = response.structuredContent;
  const selectedReceipts = isRecord(content) && Array.isArray(content.receipts)
    ? content.receipts : null;
  const receipts: unknown[] = selectedReceipts ?? [content];
  const states = receipts.map(receipt => isRecord(receipt) ? receipt.operationState : undefined);
  if (states.includes("in_progress")) return "indeterminate";
  if (states.includes("refused") || response.isError === true) return "denied";
  if (selectedReceipts && states.some(state => state !== "committed")) return "indeterminate";
  return "accepted";
}

const mcpMediaReviewWriteToolNames = new Set<string>([
  ...mediaReviewWriteToolNames,
  ...mediaSubmissionWriteToolNames,
  "vrdex_media_submission_publish",
  "vrdex_media_contribution_manage",
  "vrdex_media_contribution_place",
  "vrdex_media_contribution_propose_placement",
  "vrdex_media_submission_declare",
]);
const definiteMediaReviewErrorCodes = new Map<string, [
  "authority" | "stale" | "unavailable",
  "restore_access" | "inspect_current" | "none",
]>([
  ["MEDIA_DELEGATION_DENIED", ["authority", "restore_access"]],
  ["MEDIA_EMAIL_UNVERIFIED", ["authority", "restore_access"]],
  ["MEDIA_CONTRIBUTIONS_DISABLED", ["unavailable", "none"]],
  ["MEDIA_REVIEW_ACCESS_REQUIRED", ["authority", "restore_access"]],
  ["MEDIA_MODERATOR_REQUIRED", ["authority", "restore_access"]],
  ["MEDIA_SELF_REVIEW", ["authority", "none"]],
  ["MEDIA_PROFILE_CHANGED", ["stale", "inspect_current"]],
  ["MEDIA_PUBLISH_ACCESS_REQUIRED", ["authority", "restore_access"]],
  ["MEDIA_RESOURCE_UNAVAILABLE", ["unavailable", "inspect_current"]],
  ["MEDIA_REVIEW_ACTOR_UNAVAILABLE", ["authority", "restore_access"]],
]);

function hostedMediaReviewDenial(toolName: string, error: unknown) {
  const code = mcpConvexErrorCode(error);
  const action = mcpMediaReviewWriteToolNames.has(toolName) && code !== null
    ? definiteMediaReviewErrorCodes.get(code)
    : undefined;
  return code !== null && action !== undefined ? { code, action } : null;
}

export async function recordHostedMcpMediaStatusInvocation(args: {
  adminConvex: VrdexMcpAdminConvexClient;
  principal: HostedMcpPrincipal;
  result: "accepted" | "denied" | "indeterminate" | "readback_warning";
}) {
  try {
    await args.adminConvex.mutation(internal.mcpToolEvents.recordOwnedReadInvocation, {
      actorUserId: args.principal.userId,
      oauthClientId: args.principal.clientId,
      oauthTokenId: args.principal.tokenId,
      requestId: args.principal.requestId,
      result: args.result,
      toolName: "vrdex_list_my_media_submissions",
    });
  } catch {
    // Observability must not make an authenticated status read fail.
  }
}

function writeDenialResult(
  toolName: string,
  input: unknown,
  idempotencyKey: string | undefined,
  denial: ReturnType<typeof hostedMediaReviewDenial>,
) {
  let result;
  if (denial !== null) {
    const receipt = commandReceiptSchema.parse({
      operationId: idempotencyKey ?? toolName,
      operationState: "refused",
      code: denial.code,
      retryable: false,
      retryCategory: denial.action[0],
      nextAction: denial.action[1],
    });
    result = {
      content: [{ type: "text" as const, text: JSON.stringify(receipt) }],
      structuredContent: receipt,
      isError: true as const,
    };
  } else {
    result = safeCommandError(null, idempotencyKey ?? toolName);
  }
  if (toolName === "vrdex_media_review_decide_selected") {
    const receipt = commandReceiptSchema.parse(result.structuredContent);
    const decisions = isRecord(input) && Array.isArray(input.decisions)
      ? input.decisions.slice(0, 20) : [];
    const receipts = (decisions.length ? decisions : [null]).map((decision, index) => ({
      ...receipt,
      operationId: isRecord(decision) && typeof decision.idempotencyKey === "string"
        ? decision.idempotencyKey.slice(0, 200) || toolName
        : `${toolName}:${index + 1}`,
    }));
    const batch = { receipts };
    return {
      content: [{ type: "text" as const, text: JSON.stringify(batch) }],
      structuredContent: batch,
      isError: true as const,
    };
  }
  return result;
}

export function createMcpWriteRecorder(options: VrdexMcpServerOptions) {
  return async <T>(
    toolName: (typeof mcpWriteToolNames)[number],
    principal: HostedMcpPrincipal,
    input: unknown,
    operation: () => Promise<T>,
  ) => {
    const idempotencyKey = isRecord(input)
      ? typeof input.idempotencyKey === "string" ? input.idempotencyKey
          : undefined
      : undefined;
    const details = {
      actorKind: "contributor" as const,
      adminConvex: options.adminConvex,
      ...(idempotencyKey === undefined ? {} : { idempotencyKeyHash: sha256(idempotencyKey) }),
      principal,
      toolName,
    };
    try {
      const response = await operation();
      await recordHostedMcpWriteInvocation({ ...details, result: hostedMcpWriteOutcome(response) });
      return response;
    } catch (error) {
      const denial = hostedMediaReviewDenial(toolName, error);
      const intakeError = toolName.startsWith("vrdex_event_intake_") ? eventIntakeErrorResponse(error) : null;
      await recordHostedMcpWriteInvocation({
        ...details,
        result: denial !== null || (intakeError !== null && intakeError.status < 500) ? "denied" : "indeterminate",
      });
      if (intakeError !== null) throw error;
      return writeDenialResult(toolName, input, idempotencyKey, denial);
    }
  };
}

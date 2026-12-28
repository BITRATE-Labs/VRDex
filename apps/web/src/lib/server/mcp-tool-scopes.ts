import { type AuthInfo } from "@modelcontextprotocol/server";
import type { Id } from "../../../../../convex/_generated/dataModel";
import { type ApiScope } from "@vrdex/api-contracts";
import { hostedMcpReadScopes } from "@/lib/server/hosted-mcp-policy";
import {
  mediaReviewReadToolNames,
  mediaReviewWriteToolNames,
  mediaSubmissionWriteToolNames,
} from "@/lib/server/mcp-media-review";
import { type HostedMcpPrincipal } from "./mcp-tool-context";

export const mcpRequiredScopes = hostedMcpReadScopes;
const mcpEventWriteToolNames = ["vrdex_event_create", "vrdex_event_update"] as const;
const mcpProfileWriteToolNames = ["vrdex_profile_update", "vrdex_profile_submit"] as const;
const mcpAssetWriteToolNames = [
  "vrdex_profile_media_manage",
  "vrdex_profile_media_submit",
] as const;
export const mcpWriteToolNames = [
  "vrdex_event_intake_draft_save", "vrdex_event_intake_extract", "vrdex_event_intake_publish",
  "vrdex_event_intake_poster_upload_begin", "vrdex_event_intake_poster_upload_complete",
  "vrdex_event_intake_artwork_select", "vrdex_event_intake_event_update", "vrdex_event_intake_event_retract",
  ...mcpEventWriteToolNames,
  ...mcpProfileWriteToolNames,
  ...mcpAssetWriteToolNames,
  ...mediaReviewWriteToolNames,
  ...mediaSubmissionWriteToolNames,
  "vrdex_media_submission_publish",
  "vrdex_media_contribution_manage",
  "vrdex_media_contribution_place",
  "vrdex_media_contribution_propose_placement",
  "vrdex_media_submission_declare",
  "vrdex_contribution_batch_create",
  "vrdex_contribution_batch_append",
  "vrdex_contribution_batch_archive",
  "vrdex_contribution_item_submit",
  "vrdex_contribution_item_revise",
  "vrdex_media_upload_begin",
  "vrdex_media_upload_complete",
] as const;
/**
 * The resource scope each write tool needs alongside `mcp:write`.
 *
 * Per tool rather than per request, so a client holding `mcp:write profile:write`
 * can set a DJ's links without also being able to publish events under their
 * name. A request calling both kinds needs both scopes.
 */
export const mcpWriteToolResourceScopes: Record<(typeof mcpWriteToolNames)[number], ApiScope> = {
  vrdex_event_intake_draft_save: "events:contribute",
  vrdex_event_intake_extract: "events:contribute",
  vrdex_event_intake_publish: "events:contribute",
  vrdex_event_intake_poster_upload_begin: "events:contribute",
  vrdex_event_intake_poster_upload_complete: "events:contribute",
  vrdex_event_intake_artwork_select: "events:contribute",
  vrdex_event_intake_event_update: "events:contribute",
  vrdex_event_intake_event_retract: "events:contribute",
  vrdex_event_create: "events:write",
  vrdex_event_update: "events:write",
  vrdex_profile_update: "profile:write",
  // Submitting is inherently a write to a profile nobody owns, so it asks for
  // the contribution grant rather than the edit-your-own-profiles one.
  vrdex_profile_submit: "profile:contribute",
  vrdex_profile_media_manage: "assets:write",
  vrdex_profile_media_submit: "assets:contribute",
  vrdex_media_review_decide: "assets:review:write",
  vrdex_media_review_rebase: "assets:review:write",
  vrdex_media_review_decide_selected: "assets:review:write",
  vrdex_media_submission_withdraw: "assets:contribute",
  vrdex_media_submission_publish: "assets:publish",
  vrdex_media_contribution_manage: "assets:contribute",
  vrdex_media_contribution_place: "assets:publish",
  vrdex_media_contribution_propose_placement: "assets:contribute",
  vrdex_media_submission_declare: "assets:publish",
  vrdex_contribution_batch_create: "assets:contribute",
  vrdex_contribution_batch_append: "assets:contribute",
  vrdex_contribution_batch_archive: "assets:contribute",
  vrdex_contribution_item_submit: "assets:contribute",
  vrdex_contribution_item_revise: "assets:contribute",
  vrdex_media_upload_begin: "assets:contribute",
  vrdex_media_upload_complete: "assets:contribute",
};
/**
 * Reads of the caller's own inventory, which no anonymous session can serve.
 *
 * Separate from the public reads because the answer depends on who is asking:
 * a draft or opted-out profile is invisible to `vrdex_get_profile` by design,
 * and its owner still has to be able to read the revision every update pins.
 */
export const mcpOwnedReadToolNames = [
  "vrdex_event_intake_draft_get",
  "vrdex_event_intake_event_get",
  "vrdex_contribution_capacity",
  "vrdex_contribution_status",
  "vrdex_contribution_batch_get",
  "vrdex_contribution_batch_items",
  "vrdex_list_my_profiles",
  "vrdex_list_my_media_submissions",
  "vrdex_get_my_media_submission",
  "vrdex_media_review_assignments",
  ...mediaReviewReadToolNames,
  "vrdex_media_submission_get",
  "vrdex_media_contribution_get",
  "vrdex_media_submission_preview",
] as const;
export const mcpOwnedReadToolScopes: Record<(typeof mcpOwnedReadToolNames)[number], ApiScope> = {
  vrdex_event_intake_draft_get: "events:contribute",
  vrdex_event_intake_event_get: "events:contribute",
  vrdex_contribution_capacity: "assets:contribute",
  vrdex_contribution_status: "assets:contribute",
  vrdex_contribution_batch_get: "assets:contribute",
  vrdex_contribution_batch_items: "assets:contribute",
  vrdex_list_my_profiles: "profile:read",
  vrdex_list_my_media_submissions: "assets:contribute",
  vrdex_get_my_media_submission: "assets:contribute",
  vrdex_media_review_assignments: "assets:review:read",
  vrdex_media_submission_get: "assets:publish",
  vrdex_media_contribution_get: "assets:contribute",
  vrdex_media_submission_preview: "assets:publish",
  vrdex_media_review_list: "assets:review:read",
  vrdex_media_review_get: "assets:review:read",
  vrdex_media_review_preview: "assets:review:read",
};
const mcpToolNames = [
  "search",
  "fetch",
  "vrdex_search",
  "vrdex_get_profile",
  "vrdex_get_profile_media",
  "vrdex_get_event",
  "vrdex_list_upcoming_events",
  "vrdex_get_world",
  "vrdex_list_active_worlds",
  ...mcpOwnedReadToolNames,
  ...mcpWriteToolNames,
] as const;
const mcpPublicReadSecuritySchemes = [
  { type: "noauth" },
  { scopes: [...mcpRequiredScopes], type: "oauth2" },
] satisfies Array<Record<string, unknown>>;
const mcpAuthenticatedReadSecuritySchemes = [
  { scopes: [...mcpRequiredScopes], type: "oauth2" },
] satisfies Array<Record<string, unknown>>;
export function mcpOwnedReadSecuritySchemes(toolName: (typeof mcpOwnedReadToolNames)[number]) {
  return [
    { scopes: ["mcp:read", mcpOwnedReadToolScopes[toolName]], type: "oauth2" },
  ] satisfies Array<Record<string, unknown>>;
}
export function mcpWriteSecuritySchemes(toolName: (typeof mcpWriteToolNames)[number]) {
  if (toolName === "vrdex_media_upload_begin" || toolName === "vrdex_media_upload_complete") {
    return ["assets:write", "assets:contribute"].map(scope => ({ scopes: ["mcp:write", scope], type: "oauth2" }));
  }
  return [
    { scopes: ["mcp:write", mcpWriteToolResourceScopes[toolName]], type: "oauth2" },
  ] satisfies Array<Record<string, unknown>>;
}

const mcpToolNameSet = new Set<string>(mcpToolNames);
export const mcpWriteToolNameSet = new Set<string>(mcpWriteToolNames);
export const mcpOwnedReadToolNameSet = new Set<string>(mcpOwnedReadToolNames);

export function mcpReadToolMeta(anonymousPublicReads: boolean) {
  return {
    securitySchemes: anonymousPublicReads
      ? mcpPublicReadSecuritySchemes
      : mcpAuthenticatedReadSecuritySchemes,
  } satisfies Record<string, unknown>;
}

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function isKnownMcpToolName(value: unknown): value is (typeof mcpToolNames)[number] {
  return typeof value === "string" && mcpToolNameSet.has(value);
}

export function mcpToolCallNamesFromPayload(payload: unknown) {
  const messages = Array.isArray(payload) ? payload : [payload];
  const toolNames: Array<(typeof mcpToolNames)[number]> = [];

  for (const message of messages) {
    if (!isRecord(message) || message.method !== "tools/call" || !isRecord(message.params)) {
      continue;
    }

    if (isKnownMcpToolName(message.params.name)) {
      toolNames.push(message.params.name);
    }
  }

  return toolNames;
}

function contributionItemScopes(toolName: string, input: unknown) {
  const items = isRecord(input)
    ? toolName === "vrdex_contribution_batch_append" && Array.isArray(input.items)
      ? input.items : toolName === "vrdex_contribution_item_revise" ? [input.item] : []
    : [];
  const scopes: ApiScope[] = [];
  for (const item of items) {
    if (!isRecord(item)) continue;
    if (item.kind === "media") scopes.push("assets:contribute");
    if (item.kind === "profile_create" || item.kind === "profile_links") scopes.push("profile:contribute");
  }
  return scopes;
}

function contributionResourceScopeOptions(toolName: string, input?: unknown): ApiScope[][] | null {
  if (toolName === "vrdex_media_upload_begin" && isRecord(input)) {
    if (input.mode === "owner") return [["assets:write"]];
    if (input.mode === "contributor") return [["assets:contribute"]];
  }
  if (toolName === "vrdex_media_upload_begin" || toolName === "vrdex_media_upload_complete")
    return [["assets:contribute"], ["assets:write"]];
  if (!toolName.startsWith("vrdex_contribution_")) return null;
  const scopes = contributionItemScopes(toolName, input);
  if (scopes.length) return [[...new Set(scopes)]];
  return [["assets:contribute"], ["profile:contribute"],
    ...(mcpOwnedReadToolNameSet.has(toolName) ? [["assets:review:read" as const]] : [])];
}
function resourceScopesForTool(toolName: string, grantedScopes: readonly string[], input?: unknown): ApiScope[] {
  const options = contributionResourceScopeOptions(toolName, input);
  if (options) return options.find(scopes => scopes.every(scope => grantedScopes.includes(scope))) ?? options[0];
  return [mcpOwnedReadToolNameSet.has(toolName)
    ? mcpOwnedReadToolScopes[toolName as (typeof mcpOwnedReadToolNames)[number]]
    : mcpWriteToolResourceScopes[toolName as (typeof mcpWriteToolNames)[number]]];
}
export function requiredHostedMcpScopesForToolNames(toolNames: readonly string[], grantedScopes: readonly string[] = [], toolArguments: readonly unknown[] = []): ApiScope[] {
  const writeToolsCalled = toolNames.filter((toolName) => mcpWriteToolNameSet.has(toolName));
  const readToolRequested = toolNames.some((toolName) => !mcpWriteToolNameSet.has(toolName));
  const ownedReadScopes = toolNames.flatMap((name, index) => mcpOwnedReadToolNameSet.has(name)
    ? resourceScopesForTool(name, grantedScopes, toolArguments[index]) : []);
  const writeScopes = writeToolsCalled.length > 0
    ? [
        "mcp:write" as const,
        ...toolNames.flatMap((name, index) => mcpWriteToolNameSet.has(name)
          ? resourceScopesForTool(name, grantedScopes, toolArguments[index]) : []),
      ]
    : [];
  return [...new Set([
    ...(readToolRequested ? mcpRequiredScopes : []),
    ...ownedReadScopes,
    ...writeScopes,
  ])];
}

/**
 * Resolved per tool against the scopes that tool needs, not once per session: a
 * token carrying `mcp:write profile:write` is a principal for the profile
 * update tool and nobody at all for the event tools.
 *
 * Takes the scope pair rather than a tool name so the owned-inventory read can
 * use the same user-delegation check as the writes. The subject conditions are
 * the part that must not be duplicated -- a read of somebody's own drafts is as
 * much a user-delegated act as a write is.
 */
export function hostedMcpPrincipal(
  authInfo: AuthInfo | undefined,
  requiredScopes: readonly ApiScope[],
): HostedMcpPrincipal | null {
  const extra = authInfo?.extra;

  if (
    authInfo === undefined
    || extra === undefined
    || extra.subjectType !== "user"
    || typeof extra.userId !== "string"
    || typeof extra.tokenId !== "string"
    || typeof extra.requestId !== "string"
    || !hasRequiredScopes(authInfo.scopes, [...requiredScopes])
  ) {
    return null;
  }

  return {
    clientId: authInfo.clientId,
    requestId: extra.requestId,
    tokenId: extra.tokenId,
    userId: extra.userId as Id<"users">,
  };
}

export function mcpWriteUnauthorized(toolName: (typeof mcpWriteToolNames)[number]) {
  return {
    content: [{
      type: "text" as const,
      text: `A user-delegated VRDex OAuth session with mcp:write and ${mcpWriteToolResourceScopes[toolName]} is required.`,
    }],
    isError: true as const,
  };
}

export function mcpOwnedReadUnauthorized(toolName: (typeof mcpOwnedReadToolNames)[number]) {
  return {
    content: [{
      type: "text" as const,
      text: `A user-delegated VRDex OAuth session with mcp:read and ${mcpOwnedReadToolScopes[toolName]} is required.`,
    }],
    isError: true as const,
  };
}
export function contributionScopeChallenge(scopes: readonly string[]) {
  return {
    content: [{ type: "text" as const, text: "CONTRIBUTION_SCOPE_REQUIRED" }],
    isError: true as const,
    _meta: { "mcp/www_authenticate": [`Bearer error="insufficient_scope", scope="${scopes.join(" ")}"`] },
  };
}
export function contributionScopeError(error: unknown) {
  if (!isRecord(error) || !isRecord(error.data) ||
    (error.data.code !== "BATCH_DELEGATION_DENIED" && error.data.code !== "UPLOAD_DELEGATION_DENIED")) return null;
  const scope = error.data.requiredScope;
  return scope === "assets:contribute" || scope === "assets:write" || scope === "profile:contribute"
    ? contributionScopeChallenge(["mcp:write", scope]) : null;
}

export function hasRequiredScopes(grantedScopes: readonly string[], requiredScopes: readonly string[]) {
  const granted = new Set(grantedScopes);

  return requiredScopes.every((scope) => granted.has(scope));
}

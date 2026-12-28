import assert from "node:assert/strict";

export type HostedToolDescriptor = {
  _meta?: unknown;
  name?: unknown;
  inputSchema?: unknown;
  outputSchema?: unknown;
};

const localReadTools = [
  "vrdex_search",
  "vrdex_get_profile_media",
  "vrdex_get_profile",
  "vrdex_get_event",
  "vrdex_list_upcoming_events",
  "vrdex_get_world",
  "vrdex_list_active_worlds",
];

export const writeToolResourceScopes: Record<string, string> = {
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
  vrdex_profile_media_manage: "assets:write",
  vrdex_profile_media_submit: "assets:contribute",
  vrdex_profile_update: "profile:write",
  vrdex_profile_submit: "profile:contribute",
  vrdex_contribution_batch_create: "assets:contribute",
  vrdex_contribution_batch_append: "assets:contribute",
  vrdex_contribution_batch_archive: "assets:contribute",
  vrdex_contribution_item_submit: "assets:contribute",
  vrdex_contribution_item_revise: "assets:contribute",
  vrdex_media_upload_begin: "assets:contribute",
  vrdex_media_upload_complete: "assets:contribute",
  vrdex_media_review_decide: "assets:review:write",
  vrdex_media_review_rebase: "assets:review:write",
  vrdex_media_review_decide_selected: "assets:review:write",
  vrdex_media_submission_withdraw: "assets:contribute",
  vrdex_media_submission_publish: "assets:publish",
  vrdex_media_contribution_manage: "assets:contribute",
  vrdex_media_contribution_place: "assets:publish",
  vrdex_media_contribution_propose_placement: "assets:contribute",
};

export const writeToolNames = Object.keys(writeToolResourceScopes);

const contributionCollectionWriteToolNames = new Set([
  "vrdex_contribution_batch_create",
  "vrdex_contribution_batch_append",
  "vrdex_contribution_batch_archive",
  "vrdex_contribution_item_submit",
  "vrdex_contribution_item_revise",
]);

const mediaUploadWriteToolNames = new Set(["vrdex_media_upload_begin", "vrdex_media_upload_complete"]);

const hostedOnlyWriteToolNames = new Set([
  "vrdex_event_intake_draft_save",
  "vrdex_event_intake_extract",
  "vrdex_event_intake_publish",
  "vrdex_event_intake_poster_upload_begin",
  "vrdex_event_intake_poster_upload_complete",
  "vrdex_event_intake_artwork_select",
  "vrdex_event_intake_event_update",
  "vrdex_event_intake_event_retract",
  "vrdex_profile_media_manage",
  "vrdex_profile_media_submit",
  ...contributionCollectionWriteToolNames,
  ...mediaUploadWriteToolNames,
  "vrdex_media_review_decide",
  "vrdex_media_review_rebase",
  "vrdex_media_review_decide_selected",
  "vrdex_media_submission_withdraw",
  "vrdex_media_submission_publish",
  "vrdex_media_contribution_manage",
  "vrdex_media_contribution_place",
  "vrdex_media_contribution_propose_placement",
]);

const localWriteToolNames = writeToolNames.filter((toolName) => !hostedOnlyWriteToolNames.has(toolName) && !toolName.startsWith("vrdex_event_intake_"));

// Reads, but of the caller's own inventory, so they advertise a scope pair the
// way the writes do rather than the anonymous public-read pair.
const contributionCollectionReadScopes = [
  "profile:contribute",
  "assets:contribute",
  "assets:review:read",
];

export const ownedReadToolScopes: Record<string, string | string[]> = {
  vrdex_event_intake_draft_get: "events:contribute",
  vrdex_event_intake_event_get: "events:contribute",
  vrdex_contribution_capacity: contributionCollectionReadScopes,
  vrdex_contribution_status: contributionCollectionReadScopes,
  vrdex_contribution_batch_get: contributionCollectionReadScopes,
  vrdex_contribution_batch_items: contributionCollectionReadScopes,
  vrdex_list_my_media_submissions: "assets:contribute",
  vrdex_list_my_profiles: "profile:read",
  vrdex_get_my_media_submission: "assets:contribute",
  vrdex_media_review_assignments: "assets:review:read",
  vrdex_media_review_list: "assets:review:read",
  vrdex_media_review_get: "assets:review:read",
  vrdex_media_review_preview: "assets:review:read",
  vrdex_media_submission_get: "assets:publish",
  vrdex_media_contribution_get: "assets:contribute",
  vrdex_media_submission_preview: "assets:publish",
};

export const ownedReadToolNames = Object.keys(ownedReadToolScopes);

const hostedOnlyOwnedReadToolNames = new Set([
  "vrdex_event_intake_draft_get",
  "vrdex_event_intake_event_get",
  "vrdex_contribution_capacity",
  "vrdex_contribution_status",
  "vrdex_contribution_batch_get",
  "vrdex_contribution_batch_items",
  "vrdex_list_my_media_submissions",
  "vrdex_get_my_media_submission",
  "vrdex_media_review_assignments",
  "vrdex_media_review_list",
  "vrdex_media_review_get",
  "vrdex_media_review_preview",
  "vrdex_media_submission_get",
  "vrdex_media_contribution_get",
  "vrdex_media_submission_preview",
]);

const localOwnedReadToolNames = ownedReadToolNames.filter(
  (toolName) => !hostedOnlyOwnedReadToolNames.has(toolName) && !toolName.startsWith("vrdex_event_intake_"),
);

export const localExpectedTools = [
  "vrdex_event_intake_draft_save", "vrdex_event_intake_draft_get", "vrdex_event_intake_extract",
  "vrdex_event_intake_publish", "vrdex_event_intake_poster_upload_begin", "vrdex_event_intake_poster_upload_complete",
  "vrdex_event_intake_artwork_select", "vrdex_event_intake_event_get", "vrdex_event_intake_event_update", "vrdex_event_intake_event_retract",
  "vrdex_event_intake_poster_upload_bytes", ...localReadTools, ...localOwnedReadToolNames, ...localWriteToolNames,
];

export const hostedExpectedTools = ["search", "fetch", ...localReadTools];

export const hostedExpectedToolNames = [
  ...hostedExpectedTools,
  ...ownedReadToolNames,
  ...writeToolNames,
];

type ContributionInput = {
  type?: string;
  required?: string[];
  additionalProperties?: boolean;
  properties?: Record<string, { enum?: string[] }>;
  oneOf?: Array<{ required?: string[]; additionalProperties?: boolean }>;
};

function assertStrictContributionVariant(name: string, variant: ContributionInput | undefined, fields: string[]) {
  assert.equal(variant?.additionalProperties, false, `${name} input must be strict.`);
  for (const field of fields) {
    assert.ok(variant?.required?.includes(field), `${name} input lacks ${field}.`);
  }
}

function assertContributionInput(name: string, input: ContributionInput | undefined) {
  assert.equal(input?.type, "object", `${name} input must be an object.`);
  const variants = input?.oneOf ?? [input];
  const required = name === "vrdex_media_contribution_get" ? ["submissionId"] : ["submissionId", "expectedContributionVersion", "idempotencyKey"];
  for (const variant of variants) {
    assertStrictContributionVariant(name, variant, required);
  }
  if (name === "vrdex_media_contribution_place") assert.deepEqual(input?.properties?.action?.enum, ["select_primary", "clear_primary"], `${name} placement actions changed.`);
  if (name === "vrdex_media_contribution_manage") {
    assert.equal(variants.length, 2, `${name} management actions changed.`);
    for (const variant of variants) assert.ok(variant?.required?.includes("action"), `${name} action is required.`);
  }
}

function assertContributionOutput(name: string, output: { required?: string[] } | undefined) {
  const outputFields = name === "vrdex_media_contribution_get" ? ["submissionId", "assetId", "contributionVersion", "metadata", "canSelectPrimary", "canClearPrimary", "canProposePlacement", "canEditMetadata", "canRemove"] : ["operationId", "operationState"];
  for (const field of outputFields) assert.ok(output?.required?.includes(field), `${name} ${name.endsWith("_get") ? "detail" : "receipt"} lacks ${field}.`);
}

export function assertHostedContributionSchemas(tool: HostedToolDescriptor) {
  const name = String(tool.name);
  if (!name.startsWith("vrdex_media_contribution_")) return;
  assertContributionInput(name, tool.inputSchema as ContributionInput | undefined);
  assertContributionOutput(name, tool.outputSchema as { required?: string[] } | undefined);
}

export function assertHostedToolSecuritySchemes(tool: HostedToolDescriptor) {
  assert.equal(typeof tool._meta, "object", `Hosted tool ${String(tool.name)} is missing _meta.`);
  assert.notEqual(tool._meta, null, `Hosted tool ${String(tool.name)} is missing _meta.`);

  const metadata = tool._meta as {
    securitySchemes?: unknown;
  };

  const resourceScope = writeToolResourceScopes[String(tool.name)];
  const ownedReadScope = ownedReadToolScopes[String(tool.name)];

  if (resourceScope !== undefined) {
    const scopes = contributionCollectionWriteToolNames.has(String(tool.name))
      ? ["profile:contribute", "assets:contribute"].map((scope) => ["mcp:write", scope])
      : mediaUploadWriteToolNames.has(String(tool.name))
        ? ["assets:write", "assets:contribute"].map((scope) => ["mcp:write", scope])
        : [["mcp:write", resourceScope]];
    if (String(tool.name) === "vrdex_contribution_batch_append") {
      scopes.push(["mcp:write", "assets:contribute", "profile:contribute"]);
    }
    assert.deepEqual(
      metadata.securitySchemes,
      scopes.map((scope) => ({ scopes: scope, type: "oauth2" })),
      `Hosted tool ${String(tool.name)} is missing write auth metadata.`,
    );
  } else if (ownedReadScope !== undefined) {
    const scopes = Array.isArray(ownedReadScope) ? ownedReadScope : [ownedReadScope];
    assert.deepEqual(
      metadata.securitySchemes,
      scopes.map((scope) => ({ scopes: ["mcp:read", scope], type: "oauth2" })),
      `Hosted tool ${String(tool.name)} is missing owned-read auth metadata.`,
    );
  } else {
    assert.ok(hostedExpectedTools.includes(String(tool.name)), `Hosted tool ${String(tool.name)} is unclassified.`);
    assert.deepEqual(
      metadata.securitySchemes,
      [
        { type: "noauth" },
        { scopes: ["mcp:read"], type: "oauth2" },
      ],
      `Hosted tool ${String(tool.name)} is missing public-read auth metadata.`,
    );
  }
}

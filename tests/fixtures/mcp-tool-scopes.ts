// Independent OAuth expectations for the hosted protocol and CLI fixtures.
export function toolsRequiring(scope: string, ...names: string[]): Record<string, string> {
  return Object.fromEntries(names.map((name) => [name, scope]));
}

export const intakeReads = toolsRequiring(
  "events:contribute",
  "vrdex_event_intake_draft_get",
  "vrdex_event_intake_event_get",
);

export const reviewReads = toolsRequiring(
  "assets:review:read",
  "vrdex_media_review_assignments",
  "vrdex_media_review_list",
  "vrdex_media_review_get",
  "vrdex_media_review_preview",
);

export const eventAndProfileWrites = {
  ...toolsRequiring("events:write", "vrdex_event_create", "vrdex_event_update"),
  vrdex_profile_media_manage: "assets:write",
  vrdex_profile_media_submit: "assets:contribute",
  vrdex_profile_update: "profile:write",
  vrdex_profile_submit: "profile:contribute",
};

export const mediaWrites = {
  ...toolsRequiring(
    "assets:review:write",
    "vrdex_media_review_decide",
    "vrdex_media_review_rebase",
    "vrdex_media_review_decide_selected",
  ),
  vrdex_media_submission_withdraw: "assets:contribute",
  vrdex_media_submission_publish: "assets:publish",
  vrdex_media_contribution_manage: "assets:contribute",
  vrdex_media_contribution_place: "assets:publish",
  vrdex_media_contribution_propose_placement: "assets:contribute",
};

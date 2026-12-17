"use strict";

const { BROWSER_JOBS, COMPARISON_JOBS, evaluateVerification, selectEvidence } = require("./visual-ci.cjs");

const REPORT_MARKER = "<!-- vrdex-pr-verification-report -->";
const LEGACY_MARKERS = [
  "<!-- vrdex-playwright-data-flow -->",
  "<!-- vrdex-playwright-hosted-data-flow -->",
  "<!-- vrdex-playwright-public-preview -->",
  "<!-- vrdex-playwright-image-diff -->",
  "<!-- vrdex-storybook-component-preview -->",
  "<!-- vrdex-storybook-image-diff -->",
  "<!-- vrdex-vercel-preview -->",
];

const REPORT_ROWS = [
  { job: "lint-web", label: "Web lint" },
  { job: "verify-docs", label: "Docs" },
  { job: "verify-api-mcp", label: "API and MCP" },
  { job: "verify-script-contracts", label: "Media and script contracts" },
  { job: "typecheck-web", label: "Web types and unit tests" },
  { job: "typecheck-backend", label: "Backend types and unit tests" },
  { job: "verify-backend-local", label: "Backend bootstrap" },
  { job: "restream-local-checks", label: "Restream checks" },
  { job: "build-web", label: "Web build" },
  { job: "build-storybook", label: "Storybook build" },
  { artifact: "playwright-public-smoke", job: "playwright-public-smoke", label: "Public route smoke" },
  {
    artifact: "playwright-data-flow",
    job: "playwright-data-flow",
    label: "Mutation data flow",
  },
  { artifact: "broadcast-native-acceptance", job: "broadcast-native-acceptance", label: "Candidate broadcast acceptance" },
  {
    artifact: "playwright-hosted-data-flow",
    job: "playwright-hosted-data-flow",
    label: "Candidate preview acceptance",
  },
  {
    artifact: "playwright-public-preview",
    job: "playwright-public-preview",
    label: "Public route screenshots",
  },
  {
    artifact: "playwright-image-diff",
    job: "playwright-image-diff",
    label: "Public route image diff",
  },
  {
    artifact: "storybook-component-preview",
    job: "storybook-component-preview",
    label: "Storybook screenshots",
  },
  {
    artifact: "storybook-image-diff",
    job: "storybook-image-diff",
    label: "Storybook image diff",
  },
];

function escapeTableCell(value) {
  return String(value).replaceAll("|", "\\|").replaceAll("\n", " ");
}

function escapeHtml(value) {
  return String(value)
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

function artifactUrl({ artifact, owner, repo, runId }) {
  return `https://github.com/${owner}/${repo}/actions/runs/${runId}/artifacts/${artifact.id}`;
}

function resultLabel(result) {
  const labels = {
    cancelled: "CANCELLED",
    failure: "FAILED",
    skipped: "SKIPPED",
    success: "PASSED",
  };
  return labels[result] || String(result || "unknown").toUpperCase();
}

function visualBaselineLinks({ files, headSha, owner, repo }) {
  return files
    .filter(({ filename, status }) => {
      if (!["added", "modified", "renamed"].includes(status)) return false;
      return /^apps\/web\/e2e\/__screenshots__\/[^/]+\/.+\.png$/.test(filename);
    })
    .map(({ filename }) => {
      const match = filename.match(
        /^apps\/web\/e2e\/__screenshots__\/([^/]+)\/(.+)\.png$/,
      );
      if (!match) return null;
      const rawPath = filename.split("/").map(encodeURIComponent).join("/");
      return {
        label: `${match[1]} / ${match[2]}`,
        url: `https://raw.githubusercontent.com/${owner}/${repo}/${headSha}/${rawPath}`,
      };
    })
    .filter(Boolean);
}

function visualBaselineGallery(baselines) {
  const rows = [];
  for (let index = 0; index < baselines.length; index += 2) {
    const cells = baselines.slice(index, index + 2).map(({ label, url }) => {
      const safeLabel = escapeHtml(label);
      const safeUrl = escapeHtml(url);
      return [
        '<td width="50%" valign="top">',
        `<strong>${safeLabel}</strong><br>`,
        `<a href="${safeUrl}"><img src="${safeUrl}" alt="${safeLabel}" width="420"></a>`,
        "</td>",
      ].join("");
    });
    rows.push(`<tr>${cells.join("")}</tr>`);
  }
  return ["<table>", ...rows, "</table>"];
}

function flowEvidence(parts, { artifactByName, owner, repo, runId }) {
  return parts.map(({ part, artifact: name }) => {
    const proof = artifactByName.get(name);
    const diagnostic = artifactByName.get(name + "-diagnostics");
    if (!proof && !diagnostic) return `Missing evidence for ${part}`;
    const text = proof ? part : `${part} diagnostics`;
    return `[${text}](${artifactUrl({ artifact: proof || diagnostic, owner, repo, runId })})`;
  }).join(" · ");
}

function reportLabel(row, evaluation) {
  let label = evaluation.visuals === false && evaluation.browsers === true
    ? row.label.replace("screenshots", "assertions only") : row.label;
  if (row.job === "playwright-data-flow" && evaluation.waivedFlowSpecs.length) {
    const count = evaluation.waivedFlowSpecs.length;
    label += ` (Luna skipped ${count} ${count === 1 ? "spec" : "specs"})`;
  }
  if (row.job === "playwright-data-flow" && evaluation.flowParts.length &&
      evaluation.flowParts.every(item => item.part === "media")) return "Media playback";
  return label;
}

function reportEvidence(row, result, context) {
  const { evaluation, artifactByName, owner, repo, runId, runUrl } = context;
  if (row.job === "playwright-data-flow" && evaluation.flowParts.length) {
    return flowEvidence(evaluation.flowParts, context);
  }
  const artifact = row.artifact ? artifactByName.get(row.artifact) : null;
  if (artifact) return `[Open artifact](${artifactUrl({ artifact, owner, repo, runId })})`;
  if (result === "skipped") return "Not generated (unexpected skip)";
  return row.artifact ? "Missing evidence" : `[Open run](${runUrl})`;
}

function reportRow(row, context) {
  const { needs, evaluation } = context;
  const job = needs[row.job] || {};
  const result = job.result || "unknown";

  const optional = COMPARISON_JOBS.has(row.job) || BROWSER_JOBS.includes(row.job) || row.job === "build-storybook";
  const expected = optional && evaluation.jobs !== null ? evaluation.jobs.includes(row.job) : null;
  if (evaluation.waived.includes(row.job) && result === "skipped") {
    return `| ${row.label} | SKIPPED BY LUNA | No evidence generated |`;
  }
  if (expected === false && job.result === "skipped") {
    return `| ${row.label.replace("screenshots", "preview")} | NOT SELECTED | Not requested |`;
  }
  const label = reportLabel(row, evaluation);
  const evidence = reportEvidence(row, result, context);
  return `| ${escapeTableCell(label)} | ${resultLabel(result)} | ${evidence} |`;
}

function recordSelection({ headSha, evaluation, needs }) {
  return {
    head: headSha,
    browsers: evaluation.browsers,
    visuals: evaluation.visuals,
    jobs: evaluation.jobs,
    full: needs["visual-selection"]?.outputs?.full === "true",
    waivedFlowSpecs: evaluation.waivedFlowSpecs,
    flowParts: evaluation.flowParts.map(item => item.part),
    waivedScriptTests: evaluation.waivedScriptTests,
    restreamWaived: evaluation.waived.includes("restream-local-checks"),
    scriptsWaived: evaluation.scriptsWaived,
  };
}

function changedBaselines({ files, headSha, owner, repo }) {
  const baselines = visualBaselineLinks({ files, headSha, owner, repo });
  return baselines.length === 0
    ? ["", "Changed visual baselines: none."]
    : [
        "",
        `<details><summary>Changed visual baselines (${baselines.length})</summary>`,
        "",
        ...visualBaselineGallery(baselines),
        "",
        "</details>",
      ];
}

function verificationSummary(evaluation) {
  if (evaluation.errors.length) return "One or more reported checks need attention.";
  if (evaluation.waived.length || evaluation.waivedFlowSpecs.length || evaluation.waivedScriptTests.length || evaluation.scriptsWaived) {
    return "All required checks and retained coverage passed. Luna skipped some coverage.";
  }
  return "All required checks and selected coverage passed.";
}

function selectionLabel(value) {
  if (value === null) return "UNKNOWN";
  return value ? "yes" : "no";
}

function selectionDetails(evaluation, outputs) {
  const analytics = evaluation.jobs?.includes("playwright-public-smoke") && outputs?.analytics === "true";
  const comparisons = evaluation.jobs?.some(job => COMPARISON_JOBS.has(job));
  const restream = outputs?.restream === "true" && !evaluation.waived.includes("restream-local-checks");
  return [
    `Browsers selected for this run: ${selectionLabel(evaluation.browsers)}.`,
    `Visuals selected for this run: ${selectionLabel(evaluation.visuals)}.`,
    `Visual comparisons selected: ${selectionLabel(evaluation.jobs === null ? null : comparisons)}.`,
    `Full suite selected: ${selectionLabel(outputs?.full === "true")}.`,
    evaluation.scriptsWaived
      ? "Broad script contracts: SKIPPED BY LUNA. Focused web source contracts selected."
      : `Broad script contracts selected: ${selectionLabel(outputs?.scripts === "true")}.`,
    `Native restream acceptance selected: ${selectionLabel(restream)}.`,
    `Synthetic analytics selected: ${selectionLabel(evaluation.jobs === null ? null : analytics)}.`,
  ];
}

function waivedCoverage(evaluation) {
  return [
    ...(evaluation.waived.length ? [`Luna skipped: ${evaluation.waived.join(", ")}.`] : []),
    ...(evaluation.waivedScriptTests.length ? [
      "",
      `<details><summary>Luna skipped ${evaluation.waivedScriptTests.length} script test ${evaluation.waivedScriptTests.length === 1 ? "file" : "files"}</summary>`,
      "",
      ...evaluation.waivedScriptTests.map(file => `- \`${file}\``),
      "",
      "</details>",
    ] : []),
    ...(evaluation.waivedFlowSpecs.length ? [
      "",
      `<details><summary>Luna skipped ${evaluation.waivedFlowSpecs.length} mutation-backed flow specs</summary>`,
      "",
      ...evaluation.waivedFlowSpecs.map(spec => `- \`${spec}\``),
      "",
      "</details>",
    ] : []),
  ];
}

function buildReport({
  artifacts,
  files = [],
  headSha,
  needs,
  owner,
  repo,
  runAttempt = 1,
  runId,
  selectionChanged = false,
}) {
  const artifactByName = new Map(
    artifacts
      .filter((artifact) => !artifact.expired)
      .map((artifact) => [artifact.name, artifact]),
  );
  const runUrl = `https://github.com/${owner}/${repo}/actions/runs/${runId}`;
  const evaluation = evaluateVerification({ needs, artifacts });
  const context = { needs, artifactByName, evaluation, owner, repo, runId, runUrl };
  const rows = REPORT_ROWS.map(row => reportRow(row, context));
  const recordedSelection = recordSelection({ headSha, evaluation, needs });
  const baselineSection = changedBaselines({ files, headSha, owner, repo });

  return [
    REPORT_MARKER,
    `<!-- vrdex-test-selection:${JSON.stringify(recordedSelection)} -->`,
    "## PR verification report",
    "",
    verificationSummary(evaluation),
    "",
    ...selectionDetails(evaluation, needs["visual-selection"]?.outputs),
    ...waivedCoverage(evaluation),
    ...(selectionChanged ? ["Test selection changed since this run. Run results below describe the original selection; request a new normal PR run for current selected coverage.", ""] : []),
    ...evaluation.errors.map(error => `- ${error}`),
    "",
    "| Check | Result | Evidence |",
    "| --- | --- | --- |",
    ...rows,
    ...baselineSection,
    "",
    `Updated from [Baseline Checks run ${runId}, attempt ${runAttempt}](${runUrl}) for \`${headSha.slice(0, 7)}\`. This comment is updated in place.`,
  ].join("\n");
}

async function updatePrVerificationReport({ core, context, github, needs }) {
  const owner = context.repo.owner;
  const repo = context.repo.repo;
  const issueNumber = context.issue.number;
  const headSha = context.payload.pull_request.head.sha;
  const { data: current } = await github.rest.pulls.get({ owner, repo, pull_number: issueNumber });
  if (current.head.sha !== headSha) {
    core.info("Ignoring verification evidence for an outdated PR head.");
    return;
  }

  let artifacts = [];
  let files = [];
  try {
    artifacts = await github.paginate(
      github.rest.actions.listWorkflowRunArtifacts,
      {
        owner,
        repo,
        run_id: context.runId,
        per_page: 100,
      },
    );
  } catch (error) {
    core.warning(`Could not list workflow artifacts: ${error.message}`);
  }
  try {
    files = await github.paginate(github.rest.pulls.listFiles, {
      owner,
      repo,
      pull_number: issueNumber,
      per_page: 100,
    });
  } catch (error) {
    core.warning(`Could not list pull request files: ${error.message}`);
  }

  const evaluation = evaluateVerification({ needs, artifacts });
  if (evaluation.errors.length > 0) core.setFailed(evaluation.errors.join("\n"));
  const comments = await github.paginate(github.rest.issues.listComments, {
    owner,
    repo,
    issue_number: issueNumber,
    per_page: 100,
  });
  const botComments = comments.filter(
    (comment) => comment.user?.type === "Bot",
  );
  const reportComments = botComments.filter((comment) =>
    comment.body?.includes(REPORT_MARKER),
  );
  const existing = reportComments[0];

  const { data: latest } = await github.rest.pulls.get({ owner, repo, pull_number: issueNumber });
  if (latest.head.sha !== headSha) {
    core.info("Ignoring verification evidence because the PR head changed during collection.");
    return;
  }
  const currentSelection = selectEvidence("pull_request", latest.labels || []);
  const selectionChanged = evaluation.browsers !== null && evaluation.visuals !== null
    && (currentSelection.browsers !== evaluation.browsers || currentSelection.visuals !== evaluation.visuals
      || latest.labels.some(label => label.name === "ci:full") !== (needs["visual-selection"]?.outputs?.full === "true"));
  const body = buildReport({
    artifacts,
    files,
    headSha,
    needs,
    owner,
    repo,
    runAttempt: context.runAttempt,
    runId: context.runId,
    selectionChanged,
  });

  if (existing) {
    await github.rest.issues.updateComment({
      owner,
      repo,
      comment_id: existing.id,
      body,
    });
  } else {
    await github.rest.issues.createComment({
      owner,
      repo,
      issue_number: issueNumber,
      body,
    });
  }

  const obsoleteComments = botComments.filter(
    (comment) =>
      reportComments.slice(1).some(({ id }) => id === comment.id) ||
      LEGACY_MARKERS.some((marker) => comment.body?.includes(marker)),
  );
  for (const comment of obsoleteComments) {
    await github.rest.issues.deleteComment({
      owner,
      repo,
      comment_id: comment.id,
    });
  }
}

module.exports = {
  LEGACY_MARKERS,
  REPORT_MARKER,
  buildReport,
  updatePrVerificationReport,
  visualBaselineGallery,
  visualBaselineLinks,
};

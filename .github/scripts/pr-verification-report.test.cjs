"use strict";
const assert = require("node:assert/strict");
const test = require("node:test");
const { LEGACY_MARKERS, REPORT_MARKER, buildReport, updatePrVerificationReport } = require("./pr-verification-report.cjs");
const { planFlowRuns } = require("./ci-scopes.cjs");
const coreJobs = ["lint-web", "verify-docs", "verify-api-mcp", "verify-script-contracts", "typecheck-web", "typecheck-backend", "verify-backend-local", "restream-local-checks", "build-web"];
const browserJobs = ["playwright-public-smoke", "playwright-data-flow", "broadcast-native-acceptance", "playwright-hosted-data-flow", "playwright-public-preview", "storybook-component-preview"];
function fixture(browsers = true, visuals = true) {
  const needs = Object.fromEntries(coreJobs.map(job => [job, { result: "success" }]));
  needs["verify-script-contracts"].outputs = { "broad-scripts-result": "success" };
  needs["visual-selection"] = { result: "success", outputs: { narrowable: "[]", full: "false", flows: String(browsers), media: String(browsers), claimAuth: String(browsers), analytics: String(browsers), scripts: "true", restream: "true", scriptsWaivable: "true", restreamWaivable: "true", flowPattern: ".*", publicPattern: ".*", browsers: String(browsers), visuals: String(visuals), jobs: JSON.stringify([...(browsers ? [...browserJobs, "build-storybook"] : []), ...(visuals ? ["playwright-image-diff", "storybook-image-diff"] : [])]) } };
  needs["browser-job-plan"] = { result: "success", outputs: { jobs: needs["visual-selection"].outputs.jobs, skips: JSON.stringify(""), "restream-waived": "false", "scripts-waived": "false" } };
  needs["build-storybook"] = { result: browsers ? "success" : "skipped" };
  for (const job of browserJobs) needs[job] = { result: browsers ? "success" : "skipped" };
  for (const job of ["playwright-image-diff", "storybook-image-diff"]) needs[job] = { result: visuals ? "success" : "skipped" };
  const flowPlan = planFlowRuns({ flowPattern: browsers ? ".*" : "", media: browsers, narrowable: [] });
  needs["browser-job-plan"].outputs["flow-plan"] = JSON.stringify(flowPlan);
  const browserArtifacts = browserJobs.flatMap(job => job === "playwright-data-flow" ? flowPlan.parts.map(p => p.artifact) : [job]);
  const artifacts = [...(browsers ? browserArtifacts : []), ...(visuals ? ["playwright-image-diff", "storybook-image-diff"] : [])].map((name, id) => ({ name, id, expired: false }));
  return { needs, artifacts, headSha: "0123456789abcdef", owner: "BASIC-BIT", repo: "VRDex", runId: 456 };
}

test("unrelated broadcast changes report NOT SELECTED without claiming native acceptance", () => {
  const input = fixture(true, false);
  input.needs["broadcast-native-acceptance"].result = "skipped";
  input.needs["visual-selection"].outputs.jobs = JSON.stringify(JSON.parse(input.needs["visual-selection"].outputs.jobs).filter(job => job !== "broadcast-native-acceptance"));
  input.needs["browser-job-plan"].outputs.jobs = input.needs["visual-selection"].outputs.jobs;
  input.artifacts = input.artifacts.filter(a => a.name !== "broadcast-native-acceptance");
  const report = buildReport(input);
  assert.match(report, /Candidate broadcast acceptance \| NOT SELECTED/);
  assert.match(report, /All required checks and selected coverage passed/);
  assert.doesNotMatch(report, /Missing evidence/);
});

test("default report marks every browser and Storybook build NOT SELECTED without claiming browser success", () => {
  const report = buildReport(fixture(false, false));
  assert.match(report, /All required checks and selected coverage passed/);
  assert.match(report, /Browsers selected for this run: no/);
  for (const label of ["Storybook build", "Public route smoke", "Mutation data flow", "Candidate preview acceptance", "Public route preview", "Storybook preview", "Public route image diff", "Storybook image diff"]) {
    assert.match(report, new RegExp(`${label} \\| NOT SELECTED \\| Not requested`));
  }
  assert.match(report, /Web build \| PASSED/);
  assert.doesNotMatch(report, /Missing evidence|Not configured|assertions only/);
});

test("browsers-only report keeps assertion success distinct from unselected captures and comparisons", () => {
  const report = buildReport(fixture(true, false));
  assert.match(report, /Browsers selected for this run: yes/);
  assert.match(report, /Visuals selected for this run: no/);
  assert.match(report, /Public route assertions only \| PASSED \| \[Open artifact\]/);
  assert.match(report, /Storybook assertions only \| PASSED/);
  assert.match(report, /Public route image diff \| NOT SELECTED/);
  assert.match(report, /Candidate preview acceptance \| PASSED \|/);
  assert.doesNotMatch(report, /need attention|screenshots \| PASSED/);
});

test("visual report collates evidence and every changed baseline with immutable mode metadata", () => {
  const input = fixture();
  const files = Array.from({ length: 14 }, (_, index) => ({ filename: `apps/web/e2e/__screenshots__/desktop-chromium/route-${index}.png`, status: "modified" }));
  const report = buildReport({ ...input, files, runAttempt: 2 });
  assert.match(report, new RegExp(REPORT_MARKER));
  assert.match(report, /Public route screenshots \| PASSED/);
  assert.match(report, /Visuals selected for this run: yes/);
  assert.match(report, /vrdex-test-selection:.*"head":"0123456789abcdef".*"browsers":true.*"visuals":true/);
  assert.equal(report.match(/<img /g)?.length, 14);
  assert.match(report, /desktop-chromium \/ route-13/);
  assert.match(report, /attempt 2/);
});

test("default core failures and selected unexpected skips remain failures", () => {
  const input = fixture(false, false); input.needs["build-web"].result = "failure";
  assert.match(buildReport(input), /One or more reported checks need attention/);
  assert.match(buildReport(input), /Web build \| FAILED/);
  const selected = fixture(); selected.needs["playwright-image-diff"].result = "skipped";
  selected.artifacts = selected.artifacts.filter(a => a.name !== "playwright-image-diff");
  assert.match(buildReport(selected), /Public route image diff \| SKIPPED \| Not generated \(unexpected skip\)/);
  const failedDefault = fixture(false, false); failedDefault.needs["playwright-data-flow"].result = "failure";
  assert.match(buildReport(failedDefault), /Mutation data flow \| FAILED/);
});

test("the report distinguishes Luna skips and reflects effective analytics selection", () => {
  const input = fixture();
  const waived = ["build-storybook", "playwright-public-smoke", "playwright-public-preview",
    "playwright-image-diff", "storybook-component-preview", "storybook-image-diff"];
  const selection = input.needs["visual-selection"].outputs;
  selection.narrowable = '["storybook","public-preview","public-smoke"]';
  input.needs["browser-job-plan"].outputs = {
    ...input.needs["browser-job-plan"].outputs,
    jobs: JSON.stringify(JSON.parse(selection.jobs).filter(job => !waived.includes(job))),
    skips: JSON.stringify(",storybook,public-preview,public-smoke,"),
    "restream-waived": "false",
    "scripts-waived": "false",
  };
  for (const job of waived) input.needs[job].result = "skipped";
  input.artifacts = input.artifacts.filter(artifact => !waived.includes(artifact.name));

  const report = buildReport(input);
  assert.match(report, /All required checks and retained coverage passed\. Luna skipped some coverage\./);
  assert.match(report, /Synthetic analytics selected: no/);
  assert.match(report, /Visual comparisons selected: no/);
  assert.match(report, /Public route smoke \| SKIPPED BY LUNA \| No evidence generated/);
  assert.match(report, /Public route image diff \| SKIPPED BY LUNA \| No evidence generated/);
  assert.match(buildReport(fixture()), /Synthetic analytics selected: yes/);
});

test("the report lists skipped flow specs while retaining the mutation data-flow job", () => {
  const input = fixture();
  input.needs["visual-selection"].outputs.narrowable = '["flow-home-discovery","flow-search"]';
  input.needs["browser-job-plan"].outputs.skips = JSON.stringify(",flow-home-discovery,");
  input.needs["browser-job-plan"].outputs["flow-plan"] = JSON.stringify(planFlowRuns({
    flowPattern: ".*", media: true, narrowable: ["flow-home-discovery", "flow-search"],
  }, ",flow-home-discovery,"));

  const report = buildReport(input);
  assert.match(report, /All required checks and retained coverage passed/);
  assert.match(report, /Mutation data flow \(Luna skipped 3 specs\) \| PASSED/);
  assert.match(report, /Luna skipped 3 mutation-backed flow specs/);
  assert.match(report, /home-timeline\.flow\.spec\.ts/);
  assert.doesNotMatch(report, /homepage-search\.flow\.spec\.ts/);
  const selection = JSON.parse(report.match(/<!-- vrdex-test-selection:(\{.*?\}) -->/)[1]);
  assert.deepEqual(selection.flowParts, ["1/3", "2/3", "3/3", "media"]);
  for (const part of selection.flowParts) assert.ok(report.includes("[" + part + "](https://github.com/"));
  assert.deepEqual(selection.waivedFlowSpecs, [
    "home-timeline-review.flow.spec.ts",
    "home-timeline-time-regressions.flow.spec.ts",
    "home-timeline.flow.spec.ts",
  ]);
});

test("the report names a whole Restream job waiver even without browser coverage", () => {
  const input = fixture(false, false);
  input.needs["browser-job-plan"].outputs.skips = '",restream-local,"';
  input.needs["browser-job-plan"].outputs["restream-waived"] = "true";
  input.needs["restream-local-checks"].result = "skipped";
  const report = buildReport(input);
  assert.match(report, /Restream checks \| SKIPPED BY LUNA/);
  assert.match(report, /Native restream acceptance selected: no/);
  assert.match(report, /"restreamWaived":true/);
  assert.match(report, /Web build \| PASSED/);
});

test("an explicit script waiver selects the focused lane and still requires Verify API and MCP", () => {
  const input = fixture(false, false);
  const plan = input.needs["browser-job-plan"];
  const areas = Object.keys(require("./ci-scopes.cjs").SCRIPT_TEST_AREAS);
  input.needs["visual-selection"].outputs.scriptNarrowable = JSON.stringify(areas);
  input.needs["verify-script-contracts"].outputs["skipped-script-tests"] = "[]";
  plan.outputs["scripts-waived"] = "true";
  plan.outputs.skips = JSON.stringify(",broad-script-contracts,scripts-broadcasting,scripts-playback-media,scripts-mcp-integrations,");
  assert.match(buildReport(input), /broad script waiver is missing, invalid or inconsistent/);
  plan.outputs.skips = JSON.stringify(`,broad-script-contracts,${areas.join(",")},`);
  input.needs["verify-script-contracts"].outputs["broad-scripts-result"] = "skipped";
  const report = buildReport(input);
  assert.match(report, /Broad script contracts: SKIPPED BY LUNA\. Focused web source contracts selected/);
  assert.match(report, /API and MCP \| PASSED/);
  assert.match(report, /Media and script contracts \| PASSED/);
  assert.match(report, /"scriptsWaived":true/);
  input.needs["verify-script-contracts"].outputs["broad-scripts-result"] = "success";
  const retained = buildReport(input);
  assert.match(retained, /All required checks and selected coverage passed/);
  assert.match(retained, /"scriptsWaived":false/);
  input.needs["verify-script-contracts"].outputs["broad-scripts-result"] = "skipped";
  input.needs["verify-api-mcp"].result = "skipped";
  assert.match(buildReport(input), /verify-api-mcp must succeed/);
  input.needs["verify-api-mcp"].result = "success";
  plan.outputs.skips = JSON.stringify("");
  assert.match(buildReport(input), /broad script waiver is missing, invalid or inconsistent/);
  plan.result = "failure";
  assert.match(buildReport(input), /Broad script contracts selected: yes/);
  assert.match(buildReport(input), /Broad script contracts must report success/);
  input.needs["verify-script-contracts"].outputs["broad-scripts-result"] = "success";
  assert.doesNotMatch(buildReport(input), /Broad script contracts must report/);
});

test("invalid selection stays UNKNOWN and never relabels skipped jobs NOT SELECTED", () => {
  const input = fixture(false, false); input.needs["visual-selection"].outputs = {};
  const report = buildReport(input);
  assert.match(report, /Browsers selected for this run: UNKNOWN/);
  assert.match(report, /Visuals selected for this run: UNKNOWN/);
  assert.doesNotMatch(report, /NOT SELECTED/);
});

async function publish({ input = fixture(), heads = ["0123456789abcdef"], labels = [[{ name: "ci:visuals" }]], comments = [] } = {}) {
  let reads = 0;
  const updates = [], creates = [], deletes = [], failures = [], methods = {};
  const github = {
    paginate: async method => method === methods.artifacts ? input.artifacts : method === methods.files ? [] : comments,
    rest: {
      pulls: { get: async () => { const index = reads++; return { data: { head: { sha: heads[Math.min(index, heads.length - 1)] }, labels: labels[Math.min(index, labels.length - 1)] } }; }, listFiles: methods.files = () => {} },
      actions: { listWorkflowRunArtifacts: methods.artifacts = () => {} },
      issues: { listComments: methods.comments = () => {}, updateComment: async value => updates.push(value), createComment: async value => creates.push(value), deleteComment: async value => deletes.push(value.comment_id) },
    },
  };
  await updatePrVerificationReport({
    context: { issue: { number: 168 }, repo: { owner: "BASIC-BIT", repo: "VRDex" }, payload: { pull_request: { head: { sha: "0123456789abcdef" } } }, runId: 456, runAttempt: 1 },
    github, core: { warning: assert.fail, info: () => {}, setFailed: message => failures.push(message) }, needs: input.needs,
  });
  return { reads, updates, creates, deletes, failures };
}

test("publisher updates one bot report, removes legacy comments and preserves human comments", async () => {
  const result = await publish({ comments: [
    { id: 1, body: REPORT_MARKER, user: { type: "Bot" } },
    { id: 2, body: LEGACY_MARKERS[0], user: { type: "Bot" } },
    { id: 3, body: LEGACY_MARKERS[1], user: { type: "User" } },
  ] });
  assert.equal(result.updates.length, 1); assert.equal(result.updates[0].comment_id, 1);
  assert.deepEqual(result.deletes, [2]); assert.deepEqual(result.creates, []); assert.deepEqual(result.failures, []);
});

test("old or changed heads never publish stale evidence", async () => {
  for (const heads of [["new-head"], ["0123456789abcdef", "new-head"]]) {
    const result = await publish({ heads });
    assert.deepEqual(result.updates, []); assert.deepEqual(result.creates, []);
  }
});

test("publisher preserves run snapshots when browser or visual selection changes during collection", async () => {
  for (const labels of [[{ name: "ci:browsers" }], [{ name: "ci:visuals" }]]) {
    const result = await publish({ input: fixture(false, false), labels: [[], labels] });
    assert.equal(result.creates.length, 1);
    assert.match(result.creates[0].body, /selection changed since this run/i);
    assert.match(result.creates[0].body, /Browsers selected for this run: no/);
    assert.match(result.creates[0].body, /Visuals selected for this run: no/);
    assert.deepEqual(result.failures, []);
  }
});

test("the PR report records actual script exclusions and rejects extra ones", () => {
  const input = fixture(false, false);
  input.needs["visual-selection"].outputs.scriptNarrowable = '["scripts-broadcasting"]';
  input.needs["browser-job-plan"].outputs.skips = '",scripts-broadcasting,"';
  const outputs = input.needs["verify-script-contracts"].outputs;
  assert.match(buildReport(input), /Script test exclusions do not match the authorized area skips/);
  outputs["skipped-script-tests"] = '["tests/scripts/event-marker-clock.test.mjs"]';
  assert.match(buildReport(input), /Luna skipped 1 script test file/);
  outputs["skipped-script-tests"] = '["tests/scripts/media-relay-proof.test.ts"]';
  assert.match(buildReport(input), /Script test exclusions do not match the authorized area skips/);
  outputs["skipped-script-tests"] = "[]";
  assert.match(buildReport(input), /All required checks and selected coverage passed/);
});

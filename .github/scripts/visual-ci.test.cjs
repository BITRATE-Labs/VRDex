"use strict";
const assert = require("node:assert/strict");
const test = require("node:test");
const { selectEvidence, evaluateVerification } = require("./visual-ci.cjs");
const { planFlowRuns } = require("./ci-scopes.cjs");
test("an unselected broadcast rehearsal needs a successful selector but no native artifact", () => {
  const input = fixture({ browsers: true });
  input.needs["broadcast-native-acceptance"].result = "skipped";
  input.needs["visual-selection"].outputs.jobs = JSON.stringify(JSON.parse(input.needs["visual-selection"].outputs.jobs).filter(job => job !== "broadcast-native-acceptance"));
  input.needs["browser-job-plan"].outputs.jobs = input.needs["visual-selection"].outputs.jobs;
  input.artifacts = input.artifacts.filter(a => a.name !== "broadcast-native-acceptance");
  assert.deepEqual(evaluateVerification(input).errors, []);
  input.needs["broadcast-native-acceptance"].result = "failure";
  assert.match(evaluateVerification(input).errors.join(" "), /broadcast-native-acceptance/);
  input.needs["broadcast-native-acceptance"].result = "success";
  input.needs["visual-selection"].outputs.jobs = JSON.stringify([...JSON.parse(input.needs["visual-selection"].outputs.jobs), "broadcast-native-acceptance"]);
  input.needs["browser-job-plan"].outputs.jobs = input.needs["visual-selection"].outputs.jobs;
  assert.match(evaluateVerification(input).errors.join(" "), /broadcast-native-acceptance.*artifact/);
});
const coreJobs = ["lint-web", "verify-docs", "verify-api-mcp", "verify-script-contracts", "typecheck-web", "typecheck-backend", "verify-backend-local", "restream-local-checks", "build-web"];
const browserJobs = ["playwright-public-smoke", "playwright-data-flow", "broadcast-native-acceptance", "playwright-hosted-data-flow", "playwright-public-preview", "storybook-component-preview"];
const comparisons = ["playwright-image-diff", "storybook-image-diff"];
function fixture({ browsers = false, visuals = false } = {}) {
  const needs = Object.fromEntries(coreJobs.map(job => [job, { result: "success" }]));
  needs["verify-script-contracts"].outputs = { "broad-scripts-result": "success" };
  needs["visual-selection"] = { result: "success", outputs: { narrowable: "[]", full: "false", flows: String(browsers), media: String(browsers), claimAuth: String(browsers), analytics: String(browsers), scripts: "true", restream: "true", scriptsWaivable: "true", restreamWaivable: "true", flowPattern: ".*", publicPattern: ".*", browsers: String(browsers), visuals: String(visuals), jobs: JSON.stringify([...(browsers ? [...browserJobs, "build-storybook"] : []), ...(visuals ? ["playwright-image-diff", "storybook-image-diff"] : [])]) } };
  needs["browser-job-plan"] = { result: "success", outputs: { jobs: needs["visual-selection"].outputs.jobs, skips: JSON.stringify(""), "restream-waived": "false", "scripts-waived": "false" } };
  needs["build-storybook"] = { result: browsers ? "success" : "skipped" };
  for (const job of browserJobs) needs[job] = { result: browsers ? "success" : "skipped" };
  for (const job of comparisons) needs[job] = { result: visuals ? "success" : "skipped" };
  const flowPlan = planFlowRuns({ flowPattern: browsers ? ".*" : "", media: browsers, narrowable: [] });
  needs["browser-job-plan"].outputs["flow-plan"] = JSON.stringify(flowPlan);
  const browserArtifacts = browserJobs.flatMap(job => job === "playwright-data-flow" ? flowPlan.parts.map(p => p.artifact) : [job]);
  const artifacts = [...(browsers ? browserArtifacts : []), ...(visuals ? comparisons : [])].map(name => ({ name, id: name, expired: false }));
  return { needs, artifacts };
}

test("PR labels select three modes, with visuals implying browsers", () => {
  assert.equal(typeof selectEvidence, "function");
  for (const [labels, expected] of [
    [[], { browsers: false, visuals: false }],
    [[{ name: "ci:browsers" }], { browsers: true, visuals: false }],
    [[{ name: "ci:visuals" }], { browsers: true, visuals: true }],
    [[{ name: "ci:browsers" }, { name: "ci:visuals" }], { browsers: true, visuals: true }],
  ]) {
    assert.deepEqual(selectEvidence("pull_request", labels), expected);
    for (const event of ["push", "workflow_dispatch", "pull_request_target"]) {
      assert.deepEqual(selectEvidence(event, labels), { browsers: false, visuals: false });
    }
  }
});

test("default runs require core checks and expect all browsers and Storybook build to skip", () => {
  assert.deepEqual(evaluateVerification(fixture()), { browsers: false, visuals: false, errors: [], jobs: [], waived: [], flowParts: [], waivedFlowSpecs: [], waivedScriptTests: [], scriptsWaived: false });
  for (const job of [...coreJobs, "visual-selection"]) {
    for (const result of ["failure", "cancelled", "skipped", ""]) {
      const input = fixture(); input.needs[job].result = result;
      assert.ok(evaluateVerification(input).errors.length > 0, `${job}:${result}`);
    }
  }
  for (const job of [...browserJobs, "playwright-hosted-data-flow", ...comparisons, "build-storybook"]) {
    for (const result of ["success", "failure", "cancelled", ""]) {
      const input = fixture(); input.needs[job].result = result;
      assert.match(evaluateVerification(input).errors.join(" "), new RegExp(job));
    }
  }
});

test("Restream can only skip on a verified matching plan", () => {
  const input = fixture();
  const plan = input.needs["browser-job-plan"];
  input.needs["restream-local-checks"].result = "skipped";
  plan.outputs.skips = '",restream-local,"';
  plan.outputs["restream-waived"] = "true";
  assert.deepEqual(evaluateVerification(input).errors, []);
  assert.deepEqual(evaluateVerification(input).waived, ["restream-local-checks"]);
  plan.outputs.skips = '""';
  assert.match(evaluateVerification(input).errors.join(" "), /Restream or broad script waiver is missing, invalid or inconsistent/);
  plan.result = "failure";
  assert.match(evaluateVerification(input).errors.join(" "), /restream-local-checks must succeed/);
  input.needs["restream-local-checks"].result = "success";
  assert.deepEqual(evaluateVerification(input).errors, []);
});

test("browsers-only requires every assertion producer and Storybook build but skips comparisons", () => {
  assert.deepEqual(evaluateVerification(fixture({ browsers: true })).errors, []);
  for (const job of [...browserJobs, "playwright-hosted-data-flow", "build-storybook"]) {
    for (const result of ["failure", "cancelled", "skipped", ""]) {
      const input = fixture({ browsers: true }); input.needs[job].result = result;
      assert.match(evaluateVerification(input).errors.join(" "), new RegExp(job));
    }
  }
  for (const job of browserJobs) {
    const input = fixture({ browsers: true }); input.artifacts = input.artifacts.filter(a => a.name !== job && !a.name.startsWith(job + "-"));
    assert.match(evaluateVerification(input).errors.join(" "), new RegExp(`${job}.*artifact`));
  }
});

test("missing, expired or failed group evidence cannot pass the matrix gate", () => {
  const expected = fixture({ browsers: true });
  const parts = JSON.parse(expected.needs["browser-job-plan"].outputs["flow-plan"]).parts;
  assert.equal(parts.length, 4);
  for (const { artifact } of parts) {
    for (const scenario of ["missing", "expired", "diagnostics"]) {
      const input = fixture({ browsers: true });
      const entry = input.artifacts.find(a => a.name === artifact);
      if (scenario === "missing") input.artifacts.splice(input.artifacts.indexOf(entry), 1);
      if (scenario === "expired") entry.expired = true;
      if (scenario === "diagnostics") entry.name += "-diagnostics";
      assert.ok(evaluateVerification(input).errors.some(e => e.includes(artifact)), scenario + " " + artifact);
    }
  }
  const altered = fixture({ browsers: true });
  altered.needs["browser-job-plan"].outputs["flow-plan"] = JSON.stringify({ parts: parts.slice(1) });
  assert.match(evaluateVerification(altered).errors.join(" "), /selection/i);
});

test("visuals requires both comparisons and their current artifacts", () => {
  assert.deepEqual(evaluateVerification(fixture({ browsers: true, visuals: true })).errors, []);
  for (const job of comparisons) {
    for (const result of ["failure", "cancelled", "skipped", ""]) {
      const input = fixture({ browsers: true, visuals: true }); input.needs[job].result = result;
      assert.match(evaluateVerification(input).errors.join(" "), new RegExp(job));
    }
    const input = fixture({ browsers: true, visuals: true }); input.artifacts = input.artifacts.filter(a => a.name !== job);
    assert.match(evaluateVerification(input).errors.join(" "), new RegExp(`${job}.*artifact`));
  }
});

test("invalid or inconsistent selection is UNKNOWN and fails closed", () => {
  for (const outputs of [{}, { browsers: "", visuals: "false" }, { browsers: "true", visuals: "" }, { browsers: "false", visuals: "true" }]) {
    const input = fixture(); input.needs["visual-selection"].outputs = outputs;
    const evaluated = evaluateVerification(input);
    assert.equal(evaluated.browsers, null); assert.equal(evaluated.visuals, null);
    assert.match(evaluated.errors.join(" "), /selection/i);
  }
  const input = fixture({ browsers: true }); input.artifacts[0].expired = true;
  assert.match(evaluateVerification(input).errors.join(" "), /playwright-public-smoke.*artifact/);
});

test("selected candidate acceptance cannot pass without its artifact", () => {
  const input = fixture({ browsers: true });
  input.artifacts = input.artifacts.filter(a => a.name !== "playwright-hosted-data-flow");
  assert.match(evaluateVerification(input).errors.join(" "), /hosted.*artifact/);
});

const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
test("preview evidence must match capture selection, including all-tests-skipped runs", () => {
  const { checkReviewCaptures } = require("./visual-ci.cjs");
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "visual-capture-"));
  try {
    assert.throws(() => checkReviewCaptures(directory, true), /No review screenshots/);
    assert.equal(checkReviewCaptures(directory, false), 0);
    fs.writeFileSync(path.join(directory, "review.png"), "image");
    assert.equal(checkReviewCaptures(directory, true), 1);
    assert.throws(() => checkReviewCaptures(directory, false), /disabled/);
  } finally { fs.rmSync(directory, { recursive: true, force: true }); }
});

test("CLI snapshots event labels into both workflow outputs", () => {
  const { execFileSync } = require("node:child_process");
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "ci-selection-"));
  try {
    for (const [names, expected] of [[[], "browsers=false\nvisuals=false\n"], [["ci:browsers"], "browsers=true\nvisuals=false\n"], [["ci:visuals"], "browsers=true\nvisuals=true\n"]]) {
      const event = path.join(directory, "event.json"), output = path.join(directory, "output");
      fs.writeFileSync(event, JSON.stringify({ pull_request: { labels: names.map(name => ({ name })) } }));
      fs.writeFileSync(output, "");
      execFileSync(process.execPath, [path.join(__dirname, "visual-ci.cjs")], { env: { ...process.env, BASE_SHA: execFileSync("git", ["rev-parse", "HEAD"], {encoding:"utf8"}).trim(), GITHUB_EVENT_NAME: "pull_request", GITHUB_EVENT_PATH: event, GITHUB_OUTPUT: output, GITHUB_STEP_SUMMARY: path.join(directory, String(names.length)) } });
      assert.ok(fs.readFileSync(output, "utf8").startsWith(expected));
    }
  } finally { fs.rmSync(directory, { recursive: true, force: true }); }
});

test("the report accepts grouped skips and rejects a missing or altered plan", () => {
  const input = fixture({ browsers: true, visuals: true });
  const selection = input.needs["visual-selection"].outputs;
  selection.narrowable = '["public-preview"]';
  const plan = input.needs["browser-job-plan"];
  plan.outputs.skips = JSON.stringify(",public-preview,");
  const waived = ["playwright-public-preview", "playwright-image-diff"];
  plan.outputs.jobs = JSON.stringify(JSON.parse(selection.jobs).filter(job => !waived.includes(job)));
  for (const job of waived) input.needs[job].result = "skipped";
  input.artifacts = input.artifacts.filter(artifact => !waived.includes(artifact.name));
  assert.deepEqual(evaluateVerification(input).errors, []);
  assert.deepEqual(evaluateVerification(input).waived, waived);

  plan.outputs.jobs = JSON.stringify(JSON.parse(plan.outputs.jobs).filter(job => job !== "playwright-data-flow"));
  assert.match(evaluateVerification(input).errors.join(" "), /selection/i);
  delete input.needs["browser-job-plan"];
  assert.match(evaluateVerification(input).errors.join(" "), /Browser job plan did not complete successfully \(missing\)/);
});

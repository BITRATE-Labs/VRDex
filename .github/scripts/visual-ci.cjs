"use strict";
const { OPTIONAL_JOBS, SELECTOR_GROUPS, FLOW_AREA_SPECS, selectBrowserJobs, selectCoverage, planFlowRuns, selectScriptTests, waiveCoreCheck, waiveScriptContracts } = require("./ci-scopes.cjs");

const CORE_JOBS = ["lint-web", "verify-docs", "verify-api-mcp", "verify-script-contracts", "typecheck-web", "typecheck-backend", "verify-backend-local", "restream-local-checks", "build-web"];
const BROWSER_JOBS = ["playwright-public-smoke", "playwright-data-flow", "broadcast-native-acceptance", "playwright-hosted-data-flow", "playwright-public-preview", "storybook-component-preview"];
const COMPARISON_JOBS = new Set(["playwright-image-diff", "storybook-image-diff"]);

function selectEvidence(eventName, labels) {
  const { browsers, visuals } = selectCoverage({ eventName, labels, files: [] });
  return { browsers, visuals };
}

function parseSelectionJobs(outputs) {
  try {
    const jobs = JSON.parse(outputs?.jobs);
    if (!Array.isArray(jobs) || !jobs.every(job => OPTIONAL_JOBS.includes(job))) return null;
    return new Set(jobs).size === jobs.length ? jobs : null;
  } catch {
    return null;
  }
}

function coreWaivers(plan, outputs, errors) {
  const none = { restreamWaived: false, scriptsWaived: false, scriptSkips: "" };
  if (plan?.result !== "success") return none;
  try {
    const skips = JSON.parse(plan.outputs.skips);
    if (typeof skips !== "string") throw new Error("Invalid core waivers");
    const full = outputs?.full !== "false";
    const restream = waiveCoreCheck("restream-local", { selected: outputs?.restream === "true", full, eligible: outputs?.restreamWaivable === "true" }, skips);
    const scriptCoverage = { selected: outputs?.scripts === "true", full, eligible: outputs?.scriptsWaivable === "true" };
    const scripts = waiveScriptContracts(scriptCoverage, JSON.parse(outputs?.scriptNarrowable || "[]"), skips);
    if (String(restream) !== plan.outputs["restream-waived"] || String(scripts) !== plan.outputs["scripts-waived"]) {
      throw new Error("Inconsistent core waivers");
    }
    return { restreamWaived: restream, scriptsWaived: scripts, scriptSkips: skips };
  } catch {
    errors.push("Restream or broad script waiver is missing, invalid or inconsistent.");
    return none;
  }
}

function validNarrowing(narrowable, outputs, jobs) {
  if (!Array.isArray(narrowable)) return false;
  if (outputs.full === "true" && narrowable.length) return false;
  return narrowable.every(group => Object.hasOwn(SELECTOR_GROUPS, group) ||
    (outputs.flowPattern === ".*" && jobs?.includes("playwright-data-flow") && Object.hasOwn(FLOW_AREA_SPECS, group)));
}

function browserPlan(plan, outputs, jobs) {
  if (outputs?.browsers !== "true") return { plannedJobs: jobs };
  if (plan?.result !== "success") return { plannedJobs: null, planUnavailable: true };
  try {
    const narrowable = JSON.parse(outputs.narrowable);
    const skips = JSON.parse(plan.outputs.skips);
    if (!validNarrowing(narrowable, outputs, jobs) || typeof skips !== "string") throw new Error("Invalid browser plan");
    const plannedJobs = selectBrowserJobs({ jobs, narrowable }, skips);
    if (JSON.stringify(plannedJobs) !== plan.outputs.jobs) throw new Error("Inconsistent browser plan");
    const flowPlan = planFlowRuns({ flowPattern: outputs.flowPattern, media: outputs.media === "true", narrowable }, skips);
    if ((outputs.flows === "true") !== Boolean(outputs.flowPattern) ||
        (outputs.claimAuth === "true" && outputs.flows !== "true") ||
        plannedJobs.includes("playwright-data-flow") !== (flowPlan.parts.length > 0) ||
        JSON.stringify(flowPlan) !== plan.outputs["flow-plan"]) throw new Error("Inconsistent flow plan");
    return { plannedJobs, flowPlan };
  } catch {
    return { plannedJobs: null };
  }
}

function hasFullCoverage(outputs, jobs) {
  return jobs.length === OPTIONAL_JOBS.length && outputs.flowPattern === ".*" && outputs.publicPattern === ".*"
    && ["browsers", "visuals", "scripts", "restream", "flows", "media", "claimAuth", "analytics"].every(flag => outputs[flag] === "true");
}

function selectionMatchesJobs(outputs, jobs) {
  if (outputs.visuals === "true" && outputs.browsers !== "true") return false;
  if (outputs.browsers !== "true" && jobs.length) return false;
  if (outputs.visuals !== "true" && jobs.some(job => COMPARISON_JOBS.has(job))) return false;
  if (outputs.flows === "true" && !outputs.flowPattern) return false;
  if (jobs.includes("playwright-public-preview") && !outputs.publicPattern) return false;
  return outputs.full !== "true" || hasFullCoverage(outputs, jobs);
}

function validateSelection(selection, jobs, plannedJobs) {
  const outputs = selection?.outputs;
  const flags = ["browsers", "visuals", "full", "flows", "media", "claimAuth", "analytics", "scripts", "restream"];
  return selection?.result === "success" && flags.every(flag => ["true", "false"].includes(outputs?.[flag]))
    && jobs !== null && plannedJobs !== null && selectionMatchesJobs(outputs, jobs);
}

function scriptExclusions(scriptOutputs, outputs, scriptSkips, errors) {
  try {
    const fallback = outputs.scriptNarrowable === undefined ? "[]" : "";
    const actual = JSON.parse(scriptOutputs["skipped-script-tests"] ?? fallback);
    const eligible = outputs.full === "false" && outputs.scripts === "true" ? JSON.parse(outputs.scriptNarrowable || "[]") : [];
    const allowed = selectScriptTests(eligible, scriptSkips);
    if (!Array.isArray(actual) || !actual.every(file => allowed.includes(file)) || new Set(actual).size !== actual.length) {
      throw new Error("Invalid script coverage");
    }
    return actual;
  } catch {
    errors.push("Script test exclusions do not match the authorized area skips.");
    return [];
  }
}

function verifyScriptCoverage(scriptJob, outputs, waivers, errors) {
  const { scriptsWaived, scriptSkips } = waivers;
  const result = scriptJob.outputs?.["broad-scripts-result"];
  if (result === "success") {
    const waivedScriptTests = scriptExclusions(scriptJob.outputs, outputs, scriptSkips, errors);
    return { scriptsWaived: false, waivedScriptTests };
  }
  const expected = outputs.scripts === "true" && !scriptsWaived ? "success" : "skipped";
  if (result !== expected) errors.push(`Broad script contracts must report ${expected} for the selected coverage.`);
  return { scriptsWaived, waivedScriptTests: [] };
}

function verificationSelection(needs, errors) {
  const selection = needs["visual-selection"];
  const outputs = selection?.outputs;
  const jobs = parseSelectionJobs(outputs);
  const plan = needs["browser-job-plan"];
  const waivers = coreWaivers(plan, outputs, errors);
  const { plannedJobs, flowPlan, planUnavailable } = browserPlan(plan, outputs, jobs);
  const validSelection = validateSelection(selection, jobs, plannedJobs);
  if (!validSelection) errors.push(planUnavailable
    ? `Browser job plan did not complete successfully (${plan?.result || "missing"}).`
    : "Browser/visual selection is missing, invalid or inconsistent.");
  return { outputs, jobs, plannedJobs, flowPlan, validSelection, waivers };
}

function verifyOptionalJobs({ plannedJobs, flowPlan }, { available, requireSuccess, requireSkip }, errors) {
  for (const job of OPTIONAL_JOBS) {
    if (!plannedJobs.includes(job)) requireSkip(job, "relevant changes");
    else if (job === "playwright-data-flow") {
      requireSuccess(job);
      for (const { artifact } of flowPlan.parts) {
        if (!available.has(artifact)) errors.push(`${job} has no current run artifact for ${artifact}.`);
      }
    } else requireSuccess(job, job !== "build-storybook");
  }
}

function verifyCoreJobs(needs, artifacts, restreamWaived, errors) {
  const available = new Set(artifacts.filter(artifact => !artifact.expired).map(artifact => artifact.name));
  function requireSuccess(job, artifactRequired = false) {
    if (needs[job]?.result !== "success") errors.push(`${job} must succeed; received ${needs[job]?.result || "unknown"}.`);
    if (artifactRequired && !available.has(job)) errors.push(`${job} has no current run artifact.`);
  }
  function requireSkip(job, coverage) {
    if (needs[job]?.result !== "skipped") errors.push(`${job} must skip when ${coverage} are not selected.`);
  }
  for (const job of CORE_JOBS) {
    if (job === "restream-local-checks" && restreamWaived) {
      if (needs[job]?.result !== "skipped") errors.push(`${job} must skip when waived by Luna.`);
    } else requireSuccess(job);
  }
  return { available, requireSuccess, requireSkip };
}

function evaluateVerification({ needs, artifacts }) {
  const errors = [];
  const selection = verificationSelection(needs, errors);
  const { outputs, jobs, plannedJobs, flowPlan, validSelection, waivers } = selection;
  const { restreamWaived } = waivers;
  const checks = verifyCoreJobs(needs, artifacts, restreamWaived, errors);
  const scriptJob = needs["verify-script-contracts"];
  const { scriptsWaived, waivedScriptTests } = validSelection && scriptJob?.result === "success"
    ? verifyScriptCoverage(scriptJob, outputs, waivers, errors)
    : { scriptsWaived: waivers.scriptsWaived, waivedScriptTests: [] };
  if (validSelection) verifyOptionalJobs(selection, checks, errors);
  const browsers = validSelection ? outputs.browsers === "true" : null;
  const visuals = validSelection ? outputs.visuals === "true" : null;
  return {
    browsers, visuals, errors,
    jobs: validSelection ? plannedJobs : null,
    waived: [
      ...(validSelection ? jobs.filter(job => !plannedJobs.includes(job)) : []),
      ...(restreamWaived ? ["restream-local-checks"] : []),
    ],
    flowParts: validSelection && flowPlan ? flowPlan.parts : [],
    waivedFlowSpecs: validSelection && flowPlan ? flowPlan.skipped : [],
    waivedScriptTests,
    scriptsWaived,
  };
}

function checkReviewCaptures(directory, selected) {
  const fs = require("node:fs");
  const count = fs.existsSync(directory)
    ? fs.readdirSync(directory, { recursive: true, withFileTypes: true }).filter(entry => entry.isFile() && entry.name.endsWith(".png")).length
    : 0;
  if (selected && count === 0) throw new Error("No review screenshots were generated for a selected capture run.");
  if (!selected && count > 0) throw new Error("Review screenshots were written while capture was disabled.");
  return count;
}

module.exports = { CORE_JOBS, BROWSER_JOBS, COMPARISON_JOBS, selectEvidence, evaluateVerification, checkReviewCaptures };

if (require.main === module) {
  const fs = require("node:fs");
  if (process.argv[2] === "--check-captures") {
    const value = process.env.PLAYWRIGHT_CAPTURE_SCREENSHOTS;
    if (!["true", "false"].includes(value)) throw new Error("Capture selection must be explicitly true or false in CI.");
    const count = checkReviewCaptures(process.argv[3], value === "true");
    console.log(`Review PNGs: ${count}; capture selected: ${value}`);
  } else {
    const event = JSON.parse(fs.readFileSync(process.env.GITHUB_EVENT_PATH, "utf8"));
    const { execFileSync } = require("node:child_process");
    const base = process.env.BASE_SHA;
    let files = [];
    if (process.env.GITHUB_EVENT_NAME === "pull_request") {
      if (!/^[a-f0-9]{40}$/.test(base || "") || /^0+$/.test(base)) throw new Error("Exact CI comparison base required.");
      files = execFileSync("git", ["diff", "--no-renames", "--name-only", "-z", base, "HEAD"], { encoding: "utf8" }).split("\0").filter(Boolean);
    }
    const coverage = selectCoverage({ eventName: process.env.GITHUB_EVENT_NAME, labels: event.pull_request?.labels || [], files });
    for (const [key, value] of Object.entries(coverage)) fs.appendFileSync(process.env.GITHUB_OUTPUT, `${key}=${Array.isArray(value) ? JSON.stringify(value) : value}\n`);
    if (process.env.GITHUB_STEP_SUMMARY) fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, [
      "## CI coverage", "",
      `Full suite: ${coverage.full ? "yes" : "no"}.`,
      `Selected optional jobs: ${coverage.jobs.join(", ") || "none"}.`,
      `Flow file pattern: \`${coverage.flowPattern || "not selected"}\`.`,
      `Script contracts: ${coverage.scripts ? "selected" : "not selected"}. Native restream: ${coverage.restream ? "selected" : "not selected"}.`, "",
    ].join("\n"));
    console.log(JSON.stringify({ ...coverage, changedFiles: files.length }));
  }
}

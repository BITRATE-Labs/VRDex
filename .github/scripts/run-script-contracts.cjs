"use strict";

const { execFileSync, spawnSync } = require("node:child_process");
const { appendFileSync, globSync } = require("node:fs");
const { SCRIPT_TEST_AREAS, selectScriptTests } = require("./ci-scopes.cjs");

let skipped = [];
try {
  skipped = selectScriptTests(JSON.parse(process.env.SCRIPT_AREAS || "[]"), JSON.parse(process.env.LUNA_SKIPS || '""'));
} catch {
  console.warn("Could not read script area decisions. Running the full suite.");
}

const patterns = ["tests/scripts/**/*.test.ts", "tests/scripts/*.test.mjs"];
const skippedFiles = new Set(skipped);
const files = globSync(patterns).map(file => file.replaceAll("\\", "/")).sort();
const selected = files.filter(file => !skippedFiles.has(file));
const omitted = files.filter(file => skippedFiles.has(file));
if (omitted.length) {
  const tracked = execFileSync("git", ["ls-files", "-z", "--", "tests/scripts"], { encoding: "utf8" })
    .split("\0").filter(file => /^tests\/scripts\/(?:.+\.test\.ts|[^/]+\.test\.mjs)$/.test(file));
  const discovered = new Set(files);
  if (!tracked.length || [...tracked, ...Object.values(SCRIPT_TEST_AREAS).flat()].some(file => !discovered.has(file))) {
    throw new Error("Script test discovery missed tracked or area-mapped files.");
  }
}
if (process.env.GITHUB_OUTPUT) {
  appendFileSync(process.env.GITHUB_OUTPUT, `skipped=${JSON.stringify(omitted)}\n`);
}
console.log(`Running ${selected.length} script test files. Luna skipped ${omitted.length}.`);
if (!selected.length) throw new Error("No script test files selected.");

const result = spawnSync(process.execPath, ["--import", "tsx", "--test", ...(omitted.length ? selected : patterns)], { stdio: "inherit" });
if (result.error) throw result.error;
process.exitCode = result.status ?? 1;

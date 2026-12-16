"use strict";

const { execFileSync } = require("node:child_process");
const { run } = require("node:test");
const { spec } = require("node:test/reporters");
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

const tracked = execFileSync("git", ["ls-files", "-z", "--", "tests/scripts"], { encoding: "utf8" })
  .split("\0").filter(file => /^tests\/scripts\/(?:.+\.test\.ts|[^/]+\.test\.mjs)$/.test(file));
const discovered = new Set(files);
if (!tracked.length || [...tracked, ...Object.values(SCRIPT_TEST_AREAS).flat()].some(file => !discovered.has(file))) {
  throw new Error("Script test discovery missed tracked or area-mapped files.");
}
if (process.env.GITHUB_OUTPUT) {
  appendFileSync(process.env.GITHUB_OUTPUT, `skipped=${JSON.stringify(omitted)}\n`);
}
console.log(`Running ${selected.length} script test files. Luna skipped ${omitted.length}.`);
if (!selected.length) throw new Error("No script test files selected.");

// The CLI sorts paths. Start the long packaging proof first, with the same
// process isolation and worker count as node --test.
const image = selected.indexOf("tests/scripts/restream-image.test.mjs");
if (image > 0) selected.unshift(...selected.splice(image, 1));

// Only the final aggregate can pass the step. Per-file summaries also fire.
process.exitCode = 1;
const results = run({ files: selected, concurrency: true, execArgv: ["--import", "tsx"] });
results.on("test:summary", ({ file, success, counts }) => {
  if (file === undefined) process.exitCode = success && counts.tests > 0 ? 0 : 1;
});
results.compose(spec).pipe(process.stdout);

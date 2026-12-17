const { spawnSync } = require("node:child_process");
const { globSync } = require("node:fs");

// These tests execute real FFmpeg processes. All other files default to Backend.
const media = new Set([
  "tests/backend/event-broadcast-output.test.ts",
  "tests/backend/event-broadcast-poster.test.ts",
  "tests/backend/event-broadcast-renderer.test.ts",
]);

function selectBackendTests(group) {
  if (group !== "unit" && group !== "media") throw new Error("Expected unit or media");
  const files = globSync("tests/backend/**/*.test.ts").map(file => file.replaceAll("\\", "/")).sort();
  for (const file of media) {
    if (!files.includes(file)) throw new Error(`Missing backend media test: ${file}`);
  }
  const selected = files.filter(file => media.has(file) === (group === "media"));
  if (!selected.length) throw new Error(`No backend tests selected for ${group}`);
  return selected;
}

if (require.main === module) {
  const files = selectBackendTests(process.argv[2]);
  const result = spawnSync(process.execPath, ["--conditions=import", "--import", "tsx", "--test", ...files], { stdio: "inherit" });
  if (result.error) throw result.error;
  process.exitCode = result.status ?? 1;
}

module.exports = { selectBackendTests };

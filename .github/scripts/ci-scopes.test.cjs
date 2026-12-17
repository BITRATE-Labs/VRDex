"use strict";
const assert = require("node:assert/strict");
const test = require("node:test");
const { OPTIONAL_JOBS, SELECTOR_GROUPS, FLOW_AREA_SPECS, SCRIPT_TEST_AREAS, selectScriptTests, selectBrowserJobs, selectCoverage, selectFlowSpecs, planFlowRuns, waiveCoreCheck, waiveScriptContracts } = require("./ci-scopes.cjs");
const select = (files, names = ["ci:browsers"]) => selectCoverage({ eventName: "pull_request", labels: names.map(name => ({ name })), files });

test("an unlabeled Restream path plan can be waived only by an explicit whole-job skip", () => {
  const files = [".github/workflows/baseline-checks.yml"];
  const plan = select(files, []);
  assert.equal(plan.restream, true);
  assert.equal(plan.browsers, false);
  const waiveRestream = (coverage, skips) => waiveCoreCheck("restream-local", { selected: coverage.restream, full: coverage.full, eligible: coverage.restreamWaivable }, skips);
  assert.equal(waiveRestream(plan, ",storybook,restream-local,"), true);
  for (const skips of ["", ",storybook,", ",restream-local-extra,", "restream-local"]) {
    assert.equal(waiveRestream(plan, skips), false, skips);
  }
  assert.equal(waiveRestream(select(files, ["ci:full"]), ",restream-local,"), false);
  assert.equal(waiveRestream(select(["docs/readme.md"], []), ",restream-local,"), false);
  for (const path of ["workers/restream/Dockerfile", ".github/scripts/restream-native.mjs", ".github/scripts/install-ffmpeg.sh", "apps/discord-gateway/src/index.ts", "packages/media-relay/package.json"]) {
    assert.equal(waiveRestream(select([path], []), ",restream-local,"), false, path);
  }
  for (const path of [
    "convex/schema.ts",
    "tests/scripts/event-rehearsal.test.mjs",
    "packages/media-relay/package.json",
    "workers/restream/Dockerfile",
    ".github/workflows/restream-image.yml",
    ".github/scripts/configure-ubuntu-mirror.mjs",
    ".github/scripts/install-ffmpeg.sh",
    "infra/terraform/restream-worker/rehearsal.tf",
    "tests/fixtures/event-encoded-continuing-train.json",
    "tests/native/event-media-timing.test.mjs",
  ]) {
    const coverage = select([...files, path], []);
    assert.equal(waiveScriptContracts({ selected: coverage.scripts, full: coverage.full, eligible: coverage.scriptsWaivable },
      coverage.scriptNarrowable, ",broad-script-contracts,scripts-broadcasting,scripts-playback-media,scripts-mcp-integrations,scripts-build-deploy,"), false, path);
  }
  const ciOnly = select([...files, "tests/scripts/workflow-definitions.test.ts"], []);
  const scriptCoverage = { selected: ciOnly.scripts, full: ciOnly.full, eligible: ciOnly.scriptsWaivable };
  const skipsWithoutDeploy = ",broad-script-contracts,scripts-broadcasting,scripts-playback-media,scripts-mcp-integrations,";
  assert.equal(waiveScriptContracts(scriptCoverage, ciOnly.scriptNarrowable, skipsWithoutDeploy), false);
  const allSkips = skipsWithoutDeploy + "scripts-build-deploy,";
  assert.equal(waiveScriptContracts(scriptCoverage, ciOnly.scriptNarrowable, allSkips), true);
  assert.equal(waiveScriptContracts(scriptCoverage, ciOnly.scriptNarrowable.filter(area => area !== "scripts-build-deploy"), allSkips), false);
  const mixed = select(["apps/web/src/components/example.tsx", ...files], []);
  const mixedScriptCoverage = { selected: mixed.scripts, full: mixed.full, eligible: mixed.scriptsWaivable };
  assert.deepEqual(mixed.scriptNarrowable, []);
  assert.equal(waiveScriptContracts(mixedScriptCoverage, mixed.scriptNarrowable, skipsWithoutDeploy), false);
  assert.equal(waiveScriptContracts(mixedScriptCoverage, mixed.scriptNarrowable, allSkips), true);
});

test("a small timeline fix selects its flows and requested images without unrelated suites", () => {
  const files = ["apps/web/src/lib/timeline/geometry.ts", "apps/web/e2e/home-timeline.flow.spec.ts", "tests/web/timeline-saved-expiry.test.ts"];
  const narrow = select(files);
  assert.deepEqual(narrow.jobs, ["playwright-data-flow", "playwright-public-preview"]);
  assert.match("home-timeline.flow.spec.ts", new RegExp(narrow.flowPattern));
  assert.doesNotMatch("profile-submission.flow.spec.ts", new RegExp(narrow.flowPattern));
  for (const key of ["scripts", "restream", "media", "claimAuth", "analytics"]) assert.equal(narrow[key], false, key);
  assert.deepEqual(select(files, ["ci:visuals"]).jobs, ["playwright-data-flow", "playwright-public-preview", "playwright-image-diff"]);
});

test("profile and event changes select their own flows; host authority keeps broad checks", () => {
  const profile = select(["apps/web/src/app/[slug]/page.tsx"]);
  assert.match("profile-submission.flow.spec.ts", new RegExp(profile.flowPattern));
  assert.doesNotMatch("home-timeline.flow.spec.ts", new RegExp(profile.flowPattern));
  assert.equal(profile.media, false);
  assert.equal(select(["apps/web/src/app/_components/profile-public-page.tsx"]).claimAuth, true);
  assert.equal(select(["apps/web/src/lib/profile-claim.ts"]).claimAuth, true);
  const event = select(["apps/web/src/app/events/event-editor.tsx", "apps/web/e2e/event-editor-end.flow.spec.ts"]);
  assert.match("event-editor-end.flow.spec.ts", new RegExp(event.flowPattern));
  assert.equal(event.claimAuth, true);
  assert.equal(select(["apps/web/src/app/_components/event-public-page.tsx"]).claimAuth, true);
  assert.equal(select(["apps/web/src/app/events/[slug]/host/page.tsx"]).claimAuth, true);
});

test("a shared fixture alone requires the complete script suite", () => {
  for (const path of ["tests/fixtures/marker-positive-program-helpers.mjs", "tests/fixtures/event-encoded-continuing-train.json"]) {
    const coverage = select([path], []);
    assert.equal(coverage.scripts, true, path);
    assert.equal(coverage.scriptsWaivable, false, path);
    assert.deepEqual(coverage.scriptNarrowable, [], path);
  }
});

test("browser setup changes protect broadcast even when Restream is waived", () => {
  const coverage = select([".github/scripts/install-browser-deps.sh"]);
  const jobs = selectBrowserJobs(coverage, ",restream-local," + Object.keys(SELECTOR_GROUPS).join(",") + ",");
  assert.ok(jobs.includes("broadcast-native-acceptance"));
});

test("player selects media while shared controls retain broad coverage", () => {
  const player = select(["apps/web/src/lib/now-playing.ts"]);
  assert.equal(player.media, true); assert.equal(player.flows, false);
  assert.equal(player.jobs.includes("playwright-hosted-data-flow"), false);
  assert.ok(player.jobs.includes("playwright-public-preview"));
  assert.match("public-routes.visual.spec.ts", new RegExp(player.publicPattern));
  assert.ok(select(["apps/web/src/components/media/player.tsx"], ["ci:visuals"]).jobs.includes("playwright-image-diff"));
  const controls = select(["apps/web/src/components/ui/button.tsx"], ["ci:visuals"]);
  assert.deepEqual(controls.jobs, OPTIONAL_JOBS);
  assert.equal(controls.claimAuth, true);
});

test("full opt-in selects every optional job and heavy core checks even for docs", () => {
  const full = select(["docs/readme.md"], ["ci:full"]);
  assert.deepEqual(full.jobs, OPTIONAL_JOBS);
  for (const key of ["browsers", "visuals", "full", "scripts", "restream", "media", "claimAuth", "analytics"]) assert.equal(full[key], true, key);
  assert.equal(full.flowPattern, ".*");
  const { CORE_JOBS, evaluateVerification } = require("./visual-ci.cjs");
  const needs = Object.fromEntries([...CORE_JOBS, ...OPTIONAL_JOBS].map(job => [job, { result: "success" }]));
  needs["verify-script-contracts"].outputs = { "broad-scripts-result": "success", "skipped-script-tests": "[]" };
  needs["visual-selection"] = { result: "success", outputs: Object.fromEntries(Object.entries(full).map(([key, value]) => [key, Array.isArray(value) ? JSON.stringify(value) : String(value)])) };
  const flowPlan = planFlowRuns(full);
  needs["browser-job-plan"] = { result: "success", outputs: { "flow-plan": JSON.stringify(flowPlan), jobs: needs["visual-selection"].outputs.jobs, skips: JSON.stringify(""), "restream-waived": "false", "scripts-waived": "false" } };
  const artifacts = [...full.jobs, ...flowPlan.parts.map(part => part.artifact)].map(name => ({ name, expired: false }));
  assert.deepEqual(evaluateVerification({ needs, artifacts }).errors, []);
  needs["visual-selection"].outputs.flowPattern = "only-one-test";
  assert.match(evaluateVerification({ needs, artifacts }).errors.join(" "), /selection/i);
});

test("shared or unknown application changes retain broad coverage and mixed surfaces union", () => {
  assert.equal(select(["apps/web/src/app/layout.tsx"]).jobs.includes("broadcast-native-acceptance"), true);
  assert.equal(select(["apps/web/src/lib/new-shared-helper.ts"]).jobs.includes("playwright-hosted-data-flow"), true);
  assert.equal(select(["tsconfig.base.json"]).jobs.includes("broadcast-native-acceptance"), true);
  assert.equal(select(["tsconfig.base.json"], []).restream, true);
  assert.equal(select(["scripts/dev-helper.mjs"], []).restream, true);
  const mixed = select(["apps/web/src/lib/timeline/plan-actions.ts", "apps/web/src/lib/now-playing.ts"]);
  assert.equal(mixed.flows, true); assert.equal(mixed.media, true);
});

test("unlabelled PRs skip browsers; shared scripts/runtime retain baseline checks", () => {
  assert.deepEqual(select(["apps/web/src/lib/timeline/plan-actions.ts"], []).jobs, []);
  assert.equal(select(["scripts/operator.mjs"], []).scripts, true);
  assert.equal(select(["workers/restream/entrypoint.mjs"], []).restream, true);
  assert.equal(select(["convex/schema.ts"], []).restream, true);
  const main = selectCoverage({ eventName: "push", labels: [], files: ["docs/readme.md"] });
  assert.deepEqual(main.jobs, []); assert.equal(main.scripts, true); assert.equal(main.restream, true);
});

test("a narrow run's report requires exactly its selected jobs and rejects malformed snapshots", () => {
  const { CORE_JOBS, evaluateVerification } = require("./visual-ci.cjs");
  const coverage = select(["apps/web/src/lib/timeline/plan-actions.ts"], ["ci:visuals"]);
  const needs = Object.fromEntries([...CORE_JOBS, ...OPTIONAL_JOBS].map(job => [job, { result: CORE_JOBS.includes(job) || coverage.jobs.includes(job) ? "success" : "skipped" }]));
  needs["verify-script-contracts"].outputs = { "broad-scripts-result": coverage.scripts ? "success" : "skipped", "skipped-script-tests": "[]" };
  needs["visual-selection"] = { result: "success", outputs: Object.fromEntries(Object.entries(coverage).map(([key, value]) => [key, Array.isArray(value) ? JSON.stringify(value) : String(value)])) };
  const flowPlan = planFlowRuns(coverage);
  needs["browser-job-plan"] = { result: "success", outputs: { "flow-plan": JSON.stringify(flowPlan), jobs: needs["visual-selection"].outputs.jobs, skips: JSON.stringify(""), "restream-waived": "false", "scripts-waived": "false" } };
  const artifacts = [...coverage.jobs, ...flowPlan.parts.map(part => part.artifact)].map(name => ({ name, expired: false }));
  assert.deepEqual(evaluateVerification({ needs, artifacts }).errors, []);
  needs["playwright-data-flow"].result = "skipped";
  assert.match(evaluateVerification({ needs, artifacts }).errors.join(" "), /playwright-data-flow/);
  for (const jobs of [undefined, "not-json", JSON.stringify(["unknown-job"]), JSON.stringify(["playwright-data-flow", "playwright-data-flow"])]) {
    needs["visual-selection"].outputs.jobs = jobs;
    assert.match(evaluateVerification({ needs, artifacts }).errors.join(" "), /selection/i);
  }
});
const { readdirSync, readFileSync, mkdtempSync, writeFileSync, rmSync, existsSync } = require('node:fs');
const { join, resolve, dirname, relative } = require('node:path');
const { tmpdir } = require('node:os');
const { spawnSync } = require('node:child_process');

test('stories inside mapped surfaces retain component coverage', () => {
  for (const file of ['apps/web/src/components/event/card.stories.tsx', 'apps/web/src/components/profile/card.stories.tsx']) {
    const coverage = select([file], ['ci:visuals']);
    for (const job of ['build-storybook', 'storybook-component-preview', 'storybook-image-diff']) assert.ok(coverage.jobs.includes(job), `${file}: ${job}`);
  }
});

test('mapped flow and public patterns select existing tagged specifications', () => {
  const directory = 'apps/web/e2e';
  const specs = readdirSync(directory).filter(file => file.endsWith('.spec.ts'));
  for (const file of ['apps/web/src/lib/timeline/plan-actions.ts', 'apps/web/src/app/[slug]/page.tsx', 'apps/web/src/app/events/event-editor.tsx']) {
    const coverage = select([file], ['ci:visuals']);
    for (const [key, tag] of [['flowPattern', '@flow'], ['publicPattern', '@visual'], ['publicPattern', '@snapshot']]) {
      assert.ok(specs.some(spec => new RegExp(coverage[key]).test(spec) && readFileSync(join(directory, spec), 'utf8').includes(tag)), `${file}: ${key}`);
    }
  }
  assert.match(readFileSync(join(directory, 'home-timeline.visual.spec.ts'), 'utf8'), /await captureRouteScreenshot\(page, test\.info\(\)/);
});

test('main selection needs no comparison base or git diff', () => {
  const directory = mkdtempSync(join(tmpdir(), 'vrdex-ci-selector-'));
  try {
    const event = join(directory, 'event.json');
    const output = join(directory, 'output');
    writeFileSync(event, '{}');
    const result = spawnSync(process.execPath, ['.github/scripts/visual-ci.cjs'], { encoding: 'utf8', env: { ...process.env, GITHUB_EVENT_NAME: 'push', GITHUB_EVENT_PATH: event, GITHUB_OUTPUT: output, BASE_SHA: '0'.repeat(40), GITHUB_STEP_SUMMARY: '' } });
    assert.equal(result.status, 0, result.stderr);
    const coverage = JSON.parse(result.stdout);
    assert.equal(coverage.scripts, true); assert.equal(coverage.restream, true);
    assert.deepEqual(coverage.jobs, []);
  } finally { rmSync(directory, { recursive: true, force: true }); }
});


test('authority-adjacent profile files and media control tests retain their checks', () => {
  for (const file of ['apps/web/src/lib/profile-ownership.ts', 'apps/web/src/app/_components/profile-role-editor.tsx', 'apps/web/src/lib/profile-permissions.ts']) {
    const coverage = select([file]);
    assert.equal(coverage.claimAuth, true, file);
    assert.ok(coverage.jobs.includes('playwright-hosted-data-flow'), file);
  }
  assert.equal(select(['tests/backend/event-media-control.test.ts'], []).restream, true);
});


test('timeline comparisons retain the full home baseline and every current story import retains Storybook', () => {
  const timeline = select(['apps/web/src/app/_components/timeline/timeline.module.css'], ['ci:visuals']);
  assert.match('public-routes.snapshots.spec.ts', new RegExp(timeline.publicPattern));
  const root = 'apps/web/src';
  const stories = readdirSync(root, { recursive: true }).filter(file => /\.stories\.tsx?$/.test(file));
  for (const file of stories) {
    const story = join(root, file);
    for (const match of readFileSync(story, 'utf8').matchAll(/from\s+["']([^"']+)["']/g)) {
      const specifier = match[1];
      if (!specifier.startsWith('@/') && !specifier.startsWith('.')) continue;
      let imported = relative(process.cwd(), specifier.startsWith('@/') ? resolve(root, specifier.slice(2)) : resolve(dirname(story), specifier)).replaceAll('\\', '/');
      if (!imported.startsWith(`${root}/`)) continue;
      imported = [imported, `${imported}.tsx`, `${imported}.ts`, `${imported}/index.tsx`, `${imported}/index.ts`].find(existsSync);
      assert.ok(imported, `${story}: unresolved ${specifier}`);
      assert.ok(select([imported], ['ci:visuals']).jobs.includes('storybook-image-diff'), `${story}: ${imported}`);
    }
  }
});

test("Luna narrows only eligible groups, keeping their dependent jobs together", () => {
  const selection = select(["workers/restream/encode.mjs"], ["ci:visuals"]);
  const skips = ",storybook,public-preview,public-smoke,";
  assert.deepEqual(selectBrowserJobs(selection, skips), [
    "playwright-data-flow", "broadcast-native-acceptance", "playwright-hosted-data-flow",
  ]);
  assert.deepEqual(selectBrowserJobs(selection, "public-preview"), selection.jobs);
  assert.deepEqual(selectBrowserJobs(selection, ""), selection.jobs);
  for (const [file, labels] of [
    ["docs/readme.md", ["ci:full"]],
    ["apps/web/src/app/auth/callback.ts", ["ci:visuals"]],
    ["apps/web/src/app/_components/new-route-card.tsx", ["ci:visuals"]],
    ["apps/web/src/lib/format-public-card.ts", ["ci:visuals"]],
    ["apps/web/src/middleware.ts", ["ci:visuals"]],
    ["apps/web/src/lib/protected-route-redirect.ts", ["ci:visuals"]],
    ["apps/web/src/app/events/loading.tsx", ["ci:visuals"]],
    ["apps/web/src/app/opengraph-image.png", ["ci:visuals"]],
    [".github/workflows/baseline-checks.yml", ["ci:visuals"]],
    [".github/scripts/install-browser-deps.sh", ["ci:browsers"]],
    ["apps/web/src/app/layout.tsx", ["ci:visuals"]],
    ["apps/web/src/app/globals.css", ["ci:visuals"]],
    ["tsconfig.base.json", ["ci:visuals"]],
    ["convex/profileClaims.ts", ["ci:visuals"]],
    ["packages/api-contracts/src/index.ts", ["ci:visuals"]],
    ["packages/media-relay/src/index.ts", ["ci:visuals"]],
    ["scripts/prepare-playwright-preview.mjs", ["ci:visuals"]],
    ["apps/web/src/lib/analytics-capture.ts", ["ci:visuals"]],
    ["infra/terraform/posthog/main.tf", ["ci:visuals"]],
    ["apps/web/e2e/public-routes.visual.spec.ts", ["ci:visuals"]],
  ]) {
    const coverage = select([file], labels);
    assert.deepEqual(coverage.narrowable.filter(group => Object.hasOwn(SELECTOR_GROUPS, group)), [], file);
    assert.deepEqual(selectBrowserJobs(coverage, skips), coverage.jobs, file);
  }

  const mixed = select(["workers/restream/encode.mjs", "apps/web/src/lib/now-playing.ts"], ["ci:visuals"]);
  assert.deepEqual(selectBrowserJobs(mixed, skips), mixed.jobs);
});

test("mutation specs skip only when every assigned area explicitly skips", () => {
  const coverage = select(["infra/terraform/example/notes.md"], ["ci:browsers"]);
  const areas = Object.keys(FLOW_AREA_SPECS);
  assert.equal(areas.length, 5);
  assert.ok(areas.every(area => coverage.narrowable.includes(area)));

  const homeOnly = selectFlowSpecs(coverage, ",flow-home-discovery,");
  assert.ok(homeOnly.skipped.includes("home-timeline.flow.spec.ts"));
  assert.ok(!homeOnly.skipped.includes("homepage-search.flow.spec.ts"));
  assert.ok(!new RegExp(homeOnly.pattern).test("/runner/vrdex/apps/web/e2e/home-timeline.flow.spec.ts"));
  assert.ok(!new RegExp(homeOnly.pattern).test("D:\\vrdex\\apps\\web\\e2e\\home-timeline.flow.spec.ts"));
  assert.ok(new RegExp(homeOnly.pattern).test("/runner/vrdex/apps/web/e2e/new-home-timeline.flow.spec.ts"));
  assert.ok(new RegExp(homeOnly.pattern).test("/runner/vrdex/apps/web/e2e/homepage-search.flow.spec.ts"));
  assert.ok(selectFlowSpecs(coverage, ",flow-home-discovery,flow-search,").skipped.includes("homepage-search.flow.spec.ts"));
  assert.ok(!selectFlowSpecs(coverage, ",flow-profiles-contributions,").skipped.includes("profile-submission.flow.spec.ts"));
  assert.ok(!selectFlowSpecs(coverage, ",flow-events-clubs,").skipped.includes("event-broadcast-setup.flow.spec.ts"));

  const all = `,${areas.join(",")},`;
  const allSkipped = selectFlowSpecs(coverage, all);
  assert.deepEqual(new Set(allSkipped.skipped), new Set(Object.values(FLOW_AREA_SPECS).flat()));
  for (const spec of allSkipped.skipped) {
    assert.match(readFileSync(join("apps/web/e2e", spec), "utf8"), /@flow/, spec);
  }
  for (const spec of ["auth-claim.flow.spec.ts", "club-invitation.flow.spec.ts", "handoff.flow.spec.ts", "new-unmapped.flow.spec.ts"]) {
    assert.ok(new RegExp(allSkipped.pattern).test(`/runner/vrdex/apps/web/e2e/${spec}`), spec);
  }
  const retainedPattern = new RegExp(allSkipped.pattern);
  const specDirectory = "apps/web/e2e";
  assert.ok(readdirSync(specDirectory).some(spec =>
    spec.endsWith(".spec.ts") && retainedPattern.test(`${specDirectory}/${spec}`) &&
    readFileSync(join(specDirectory, spec), "utf8").includes("@flow")
  ), "An all-area skip must leave at least one real mutation spec for Playwright to run");
  for (const skipList of ["", "flow-home-discovery", ",unknown,", ",flow-home-discovery,\n"]) {
    assert.deepEqual(selectFlowSpecs(coverage, skipList), { pattern: ".*", skipped: [] });
  }
  for (const protectedPlan of [
    select(["docs/readme.md"], ["ci:full"]),
    select(["apps/web/playwright.config.mjs"]),
    select(["apps/web/e2e/shared-fixture.ts"]),
    select(["pnpm-lock.yaml"]),
    select([]),
    select(["apps/web/src/lib/timeline/geometry.ts"]),
  ]) {
    assert.deepEqual(selectFlowSpecs(protectedPlan, all), { pattern: protectedPlan.flowPattern, skipped: [] });
  }
});

const skipEveryFlow = "," + Object.keys(FLOW_AREA_SPECS).join(",") + ",";

test("broad product edits retain direct coverage and allow unrelated flow areas to skip", () => {
  const scenarios = [
    {
      paths: ["apps/web/e2e/event-lineup.flow.spec.ts", "apps/web/src/app/_components/lineup-billing.tsx"],
      keep: ["event-lineup.flow.spec.ts", "event-intake-source.flow.spec.ts"],
      skip: "homepage-search.flow.spec.ts",
    },
    {
      paths: ["apps/web/e2e/world-displays.flow.spec.ts", "convex/schema.ts", "apps/web/src/app/account/communities/[slug]/world-displays.tsx"],
      keep: ["world-displays.flow.spec.ts", "club-analytics.flow.spec.ts"],
      skip: "home-discovery.flow.spec.ts",
    },
    {
      paths: ["apps/web/src/lib/timeline/geometry.ts", "infra/terraform/example/notes.md"],
      keep: ["home-timeline.flow.spec.ts", "homepage-search.flow.spec.ts"],
      skip: "event-intake-source.flow.spec.ts",
    },
    {
      paths: ["convex/profileClaims.ts", "apps/web/src/app/_components/profile-role-editor.tsx"],
      keep: ["profile-submission.flow.spec.ts", "public-media-details.flow.spec.ts"],
      skip: "home-timeline.flow.spec.ts",
    },
  ];
  for (const { paths, keep, skip } of scenarios) {
    const coverage = select(paths, ["ci:visuals"]);
    assert.equal(coverage.flowPattern, ".*");
    assert.deepEqual(selectBrowserJobs(coverage, ",storybook,public-preview,public-smoke,"), coverage.jobs);
    assert.deepEqual(selectFlowSpecs(coverage, ""), { pattern: ".*", skipped: [] });
    const plan = selectFlowSpecs(coverage, skipEveryFlow);
    assert.ok(plan.skipped.includes(skip), paths.join(", "));
    for (const name of keep) assert.match("/e2e/" + name, new RegExp(plan.pattern));
    assert.equal(coverage.media, true);
    assert.equal(coverage.claimAuth, true);
    assert.deepEqual(selectFlowSpecs(select(paths, ["ci:full"]), skipEveryFlow).skipped, []);
  }
});

test("identity and permissions keep both club and profile coverage despite unanimous skips", () => {
  for (const path of [
    "convex/_clubMembership.ts", "convex/_communityAuthority.ts", "convex/_profilePermissions.ts",
    "convex/_claimSession.ts", "convex/_profileOwnership.ts", "convex/clubInvitations.ts",
    "convex/_contributionAuth.ts", "convex/_vrchatIdentity.ts", "convex/_clubAccess.ts",
    "apps/web/src/app/_components/profile-role-editor.tsx", "apps/web/src/lib/member-invite.ts",
  ]) {
    const coverage = select([path]);
    const plan = planFlowRuns(coverage, skipEveryFlow);
    for (const area of ["flow-events-clubs", "flow-profiles-contributions"]) {
      assert.ok(!coverage.narrowable.includes(area), path);
      for (const spec of FLOW_AREA_SPECS[area]) assert.match("/e2e/" + spec, new RegExp(plan.pattern), path);
    }
    assert.ok(plan.skipped.includes("home-timeline.flow.spec.ts"), path);
    assert.equal(coverage.claimAuth, true, path);
  }
  for (const file of ["convex/_identity.ts", "convex/auth.config.ts", "convex/users.ts", "convex/_browserSessionAuthority.ts"]) {
    assert.deepEqual(planFlowRuns(select([file]), skipEveryFlow).skipped, [], file);
  }
});

test("an edited flow spec cannot be waived, including when shared across areas", () => {
  for (const spec of new Set(Object.values(FLOW_AREA_SPECS).flat())) {
    const coverage = select(["apps/web/e2e/" + spec, "convex/other.ts"]);
    assert.match("/e2e/" + spec, new RegExp(selectFlowSpecs(coverage, skipEveryFlow).pattern), spec);
  }
});

test("flow planning keeps media independent and only splits substantial selections", () => {
  const plan = (paths, skips, labels) => planFlowRuns(select(paths, labels), skips);
  const full = plan(["README.md"], skipEveryFlow, ["ci:full"]);
  assert.deepEqual(full.parts.map(p => p.part), ["1/3", "2/3", "3/3", "media"]);
  assert.equal(new Set(full.parts.map(p => p.artifact)).size, 4);
  assert.equal(full.pattern, ".*");
  assert.deepEqual(plan(["workers/restream/index.ts"], skipEveryFlow).parts.map(p => p.part), ["1/1", "media"]);
  assert.deepEqual(plan(["apps/web/src/lib/timeline/geometry.ts"]).parts.map(p => p.part), ["1/2", "2/2"]);
  assert.deepEqual(plan(["apps/web/src/app/profile/page.tsx"]).parts.map(p => p.part), ["1/1"]);
  assert.deepEqual(plan(["apps/web/src/lib/now-playing.ts"]).parts.map(p => p.part), ["media"]);
  assert.deepEqual(plan(["docs/help.md"]).parts, []);
  assert.deepEqual(plan(["convex/schema.ts"], "malformed"), full);
});

test("all four script areas run unless every assigned area is eligible and explicitly skipped", () => {
  const areas = Object.keys(SCRIPT_TEST_AREAS);
  assert.equal(areas.length, 4);
  const allSkips = `,${areas.join(",")},`;
  const combined = "tests/scripts/media-relay-proof.test.ts";
  const marker = "tests/scripts/event-marker-clock.test.mjs";
  const mcp = "tests/scripts/mcp-client-matrix.test.ts";
  const deploy = "tests/scripts/convex-target.test.ts";
  const allWaived = selectScriptTests(areas, allSkips);
  for (const file of [combined, marker, mcp, deploy]) assert.ok(allWaived.includes(file), file);
  for (const file of allWaived) assert.ok(existsSync(file), file);
  assert.ok(!allWaived.includes("tests/scripts/restream-image.test.mjs"));
  assert.ok(!allWaived.includes("tests/scripts/workflow-definitions.test.ts"));
  assert.ok(!selectScriptTests(areas, ",scripts-broadcasting,").includes(combined));
  assert.deepEqual(selectScriptTests(areas, ["scripts-broadcasting"]), []);
  assert.deepEqual(selectScriptTests(null, allSkips), []);

  const mcpPR = ["packages/vrdex-mcp/src/stdio.ts"];
  const eligible = select(mcpPR, []).scriptNarrowable;
  assert.ok(!eligible.includes("scripts-mcp-integrations"));
  assert.ok(!selectScriptTests(eligible, allSkips).includes(mcp));
  assert.ok(selectScriptTests(eligible, allSkips).includes(combined));
  assert.deepEqual(select(mcpPR, ["ci:full"]).scriptNarrowable, []);
  assert.deepEqual(select([...mcpPR, "pnpm-lock.yaml"], []).scriptNarrowable, []);
  assert.deepEqual(select([...mcpPR, ".github/scripts/script-test-areas.json"], []).scriptNarrowable, []);
  assert.ok(!select([combined], []).scriptNarrowable.includes("scripts-playback-media"));
  assert.ok(!select([combined], []).scriptNarrowable.includes("scripts-broadcasting"));
});

test("script scheduling keeps coverage, reports actual omissions and propagates failures", () => {
  const directory = mkdtempSync(join(tmpdir(), "vrdex-script-runner-"));
  const preload = join(directory, "probe.cjs");
  const output = join(directory, "output");
  const fixture = join(directory, "fixture.cjs");
  const passing = join(directory, "passing.cjs");
  const plan = join(directory, "plan.json");
  try {
    writeFileSync(passing, 'require("node:test")("passing neighbor", () => {});');
    writeFileSync(fixture, `require("node:test")("runner proof", () => {
      if (process.env.PROBE_FAIL) throw new Error("expected failure");
    });`);
    writeFileSync(preload, String.raw`
const fs = require("node:fs");
const glob = fs.globSync;
if (process.env.PROBE_MISSING) {
  fs.globSync = (...args) => glob(...args).filter(file =>
    file.replaceAll("\\", "/") !== "tests/scripts/restream-image.test.mjs");
}
// Exercise the real runner on a mix of passing and failing files.
const runner = require("node:test");
const run = runner.run;
runner.run = options => {
  fs.writeFileSync(process.env.PROBE_PLAN, JSON.stringify(options));
  const files = [process.env.PROBE_PASSING, process.env.PROBE_FIXTURE];
  const results = run({ ...options, files, execArgv: [] });
  // An earlier success with no file must not mask the real failing aggregate.
  if (process.env.PROBE_EARLY_SUCCESS) process.nextTick(() =>
    results.emit("test:summary", { success: true, counts: { tests: 1 } }));
  return results;
};
`);
    const run = extra => spawnSync(process.execPath, ["--require", preload, ".github/scripts/run-script-contracts.cjs"], {
      encoding: "utf8",
      env: { ...process.env, NODE_TEST_CONTEXT: undefined, PROBE_PLAN: plan, PROBE_FIXTURE: fixture, PROBE_PASSING: passing,
        GITHUB_OUTPUT: output, SCRIPT_AREAS: '["scripts-playback-media"]',
        LUNA_SKIPS: '",scripts-playback-media,"', ...extra },
    });
    const incomplete = run({ PROBE_MISSING: "1" });
    assert.equal(incomplete.status, 1);
    assert.match(incomplete.stderr, /Script test discovery missed tracked or area-mapped files/);
    assert.ok(!existsSync(output));

    const complete = run({ PROBE_MISSING: "" });
    assert.equal(complete.status, 0, complete.stdout + complete.stderr);
    assert.match(complete.stdout, /runner proof/);
    const { files: selected, concurrency, execArgv } = JSON.parse(readFileSync(plan, "utf8"));
    assert.equal(concurrency, true);
    assert.deepEqual(execArgv, ["--import", "tsx"]);
    assert.equal(selected[0], "tests/scripts/restream-image.test.mjs");
    assert.equal(new Set(selected).size, selected.length);
    assert.ok(selected.includes("tests/scripts/media-relay-proof.test.ts"));
    const omitted = JSON.parse(readFileSync(output, "utf8").trim().slice("skipped=".length));
    assert.deepEqual(omitted, [
      "tests/scripts/mobile-media-spike-client.test.ts",
      "tests/scripts/playwright-audio-backend.test.ts",
    ]);
    assert.ok(omitted.every(file => !selected.includes(file)));

    const failure = run({ PROBE_FAIL: "1", SCRIPT_AREAS: "[]" });
    assert.equal(failure.status, 1);
    assert.match(failure.stdout, /passing neighbor/);
    assert.match(failure.stdout, /expected failure/);
    const full = JSON.parse(readFileSync(plan, "utf8")).files;
    assert.equal(full[0], selected[0]);
    assert.deepEqual(full.sort(), [...selected, ...omitted].sort());

    const mixed = run({ PROBE_FAIL: "1", PROBE_EARLY_SUCCESS: "1" });
    assert.match(mixed.stdout, /passing neighbor/);
    assert.match(mixed.stdout, /expected failure/);
    assert.equal(mixed.status, 1, "the final failed summary must win");
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

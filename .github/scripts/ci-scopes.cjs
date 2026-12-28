"use strict";

const SCRIPT_TEST_AREAS = require("./script-test-areas.json");
const restreamPackageFiles = new Set(require("../../workers/restream/packaging-manifest.json"));
const focusedCiWiring = new Set([
  ".github/workflows/baseline-checks.yml",
  ".github/scripts/ci-scopes.cjs",
  ".github/scripts/ci-scopes.test.cjs",
  ".github/scripts/pr-verification-report.cjs",
  ".github/scripts/pr-verification-report.test.cjs",
  ".github/scripts/visual-ci.cjs",
  ".github/scripts/visual-ci.test.cjs",
]);
const focusedScriptWaiverInputs = ["tests/scripts/workflow-definitions.test.ts", "tests/scripts/ci-media-install.test.mjs"];

const OPTIONAL_JOBS = ["build-storybook", "playwright-public-smoke", "playwright-data-flow", "broadcast-native-acceptance", "playwright-hosted-data-flow", "playwright-public-preview", "storybook-component-preview", "playwright-image-diff", "storybook-image-diff"];

const SELECTOR_GROUPS = {
  storybook: ["build-storybook", "storybook-component-preview", "storybook-image-diff"],
  "public-preview": ["playwright-public-preview", "playwright-image-diff"],
  "public-smoke": ["playwright-public-smoke"],
};

const FLOW_AREA_SPECS = {
  "flow-home-discovery": [
    "home-discovery.flow.spec.ts",
    "home-timeline.flow.spec.ts",
    "home-timeline-review.flow.spec.ts",
    "home-timeline-time-regressions.flow.spec.ts",
    "homepage-search.flow.spec.ts",
  ],
  "flow-search": [
    "home-discovery.flow.spec.ts",
    "homepage-search.flow.spec.ts",
    "profile-submission.flow.spec.ts",
  ],
  "flow-profiles-contributions": [
    "event-contribution.flow.spec.ts",
    "media-history.fixture.spec.ts",
    "profile-submission.flow.spec.ts",
    "public-media-details.flow.spec.ts",
  ],
  "flow-events-clubs": [
    "club-analytics.flow.spec.ts",
    "event-broadcast-setup.flow.spec.ts",
    "event-contribution.flow.spec.ts",
    "event-editor-date-only-compat.flow.spec.ts",
    "event-editor-identities.flow.spec.ts",
    "event-editor-lineup-save.flow.spec.ts",
    "event-editor-preview-polish.flow.spec.ts",
    "event-editor-unsaved.flow.spec.ts",
    "event-held-imports.flow.spec.ts",
    "event-intake-source.flow.spec.ts",
    "event-inventory.flow.spec.ts",
    "event-lineup-editing.flow.spec.ts",
    "event-lineup.flow.spec.ts",
    "public-event-layout.flow.spec.ts",
  ],
  "flow-broadcast-playback": [
    "event-broadcast-setup.flow.spec.ts",
    "event-editor-lineup-save.flow.spec.ts",
    "event-lineup-editing.flow.spec.ts",
    "event-lineup.flow.spec.ts",
    "public-event-layout.flow.spec.ts",
    "public-media-details.flow.spec.ts",
  ],
};

const DIRECT_BROWSER_INPUT = /^(?:apps\/web\/|\.github\/|convex\/|packages\/|scripts\/|infra\/terraform\/posthog\/|tests\/web\/|pnpm-(?:lock|workspace)\.yaml$|package\.json$|tsconfig[^/]*\.json$|\.nvmrc$)/;

// Unknown application changes retain broad coverage unless the selector can narrow it.
const SURFACES = [
  { name: "timeline", path: /^(apps\/web\/(src\/(app\/(?:page\.tsx|_components\/(timeline\/|home-browse-provider\.))|lib\/timeline\/)|e2e\/(home-timeline|home-discovery|homepage-search))|tests\/web\/timeline-)/,
    flows: "(?:home-timeline|home-discovery|homepage-search).*\\.flow\\.spec\\.ts", public: "home-timeline\\.visual\\.spec\\.ts|public-routes\\.(?:visual|snapshots)\\.spec\\.ts" },
  { name: "player", path: /^apps\/web\/(src\/(components\/media\/|lib\/(?:event-playback|event-lineup|native-hls|now-playing|playback-|media-element)|app\/_components\/event-(?:compact-player|playback|watch-surface|live-watch|lineup-player))|e2e\/(mobile-hls|event-lineup-live|native-trial-routing|event-playback))/,
    media: true, storybook: true, public: "(?:public-routes|media-kit)\\.(?:visual|snapshots)\\.spec\\.ts" },
  { name: "profiles", path: /^apps\/web\/(src\/(app\/(?:(?:profiles?|people|\[slug\])\/|_components\/(?:profile-|public-profile-links))|components\/profile|lib\/profile)|e2e\/(?:profile-|public-media-details|media-contribution))/,
    claimAuth: true, storybook: true, flows: "(?:profile-|media-contribution|public-media-details).*\\.flow\\.spec\\.ts", public: "(?:public-routes|media-kit)\\.(?:visual|snapshots)\\.spec\\.ts" },
  { name: "events", path: /^apps\/web\/(src\/(app\/(?:(?:events|\[communitySlug\]\/events)\/|_components\/event-)|lib\/event-(?:editor|detail)|components\/event)|e2e\/event-(?!broadcast|host))/,
    claimAuth: true, flows: "event-.*\\.flow\\.spec\\.ts", public: "(?:public-routes|event-editor|event-held-imports)\\.(?:visual|snapshots)\\.spec\\.ts" },
  { name: "storybook", path: /^apps\/web\/(src\/(?:.*\.stories\.|lib\/timeline\/(?:plan-actions|preferences)\.ts$)|\.storybook\/|e2e\/.*storybook)/,
    storybook: true },
];

// Only the broad @flow fallback may shrink. Keep direct tests, mapped surfaces
// and shared test infrastructure independent of the model's answer.
function narrowableFlowAreas(files, flows, media) {
  const sharedInputs = [
    /^convex\/(?:_identity|auth\.config|users|accounts|_browserSessionAuthority)\.ts$/,
    /(?:^|\/)(?:package\.json|pnpm-(?:lock|workspace)\.yaml|tsconfig[^/]*\.json|\.nvmrc)$/,
    /^apps\/web\/(?:playwright\.|next\.config\.|src\/(?:middleware\.|app\/(?:layout\.|globals\.css|auth\/)))/,
    /^apps\/web\/e2e\/(?!__screenshots__\/|[^/]+\.spec\.ts$)/,
    /^\.github\/scripts\/(?:ci-scopes|visual-ci|install-browser-deps)\./,
    /^scripts\/(?:run-convex-local|run-next-with-convex-local-admin|sync-convex-local-env)\./,
  ];
  if (!files.length || files.some(file => sharedInputs.some(input => input.test(file)))) return [];
  const retained = new Set();
  const direct = flows.size ? new RegExp([...flows].join("|")) : null;
  if (media) retained.add("flow-broadcast-playback");
  for (const [area, specs] of Object.entries(FLOW_AREA_SPECS)) {
    if (specs.some(spec => direct?.test(spec) || files.includes("apps/web/e2e/" + spec))) retained.add(area);
  }
  for (const file of files) retainAffectedFlows(file, retained);
  return Object.keys(FLOW_AREA_SPECS).filter(area => !retained.has(area));
}

// These backend and account paths do not have a focused browser job.
function retainAffectedFlows(file, retained) {
  if (/^(?:convex|apps\/web\/src)\/.*(?:access|auth|claim|identity|invit|member|operator|ownership|permission|role|verification)/i.test(file)) {
    retained.add("flow-events-clubs");
    retained.add("flow-profiles-contributions");
  }
  if (/^convex\/_?(?:event|club)|^apps\/web\/src\/app\/(?:api\/)?account\/communities\//i.test(file)) retained.add("flow-events-clubs");
  if (/^convex\/_?(?:profile|contribution)/i.test(file)) retained.add("flow-profiles-contributions");
  if (/^convex\/_?(?:home|timeline|discovery)/i.test(file)) retained.add("flow-home-discovery");
  if (/^convex\/_?search/i.test(file)) retained.add("flow-search");
  if (/^convex\/_?(?:broadcast|eventMedia|playback)|^apps\/web\/.*(?:broadcast|host-view|stream-settings)/i.test(file)) retained.add("flow-broadcast-playback");
}

function narrowableScriptAreas(files) {
  if (!files.length) return [];
  const retained = new Set();
  for (const file of files) {
    if (/(?:^|\/)(?:package\.json|pnpm-(?:lock|workspace)\.yaml)$/.test(file)) return [];
    const directTestAreas = Object.keys(SCRIPT_TEST_AREAS).filter(area => SCRIPT_TEST_AREAS[area].includes(file));
    if (directTestAreas.length) {
      directTestAreas.forEach(area => retained.add(area));
    } else if (/^packages\/vrdex-mcp\//.test(file)) {
      retained.add("scripts-mcp-integrations");
    } else if (/^(?:workers\/restream\/|packages\/media-relay\/)/.test(file)) {
      retained.add("scripts-broadcasting");
      retained.add("scripts-playback-media");
      retained.add("scripts-build-deploy");
    } else if (!focusedCiWiring.has(file) && !focusedScriptWaiverInputs.includes(file) && !file.endsWith(".md")) {
      // Shared or unmapped inputs can affect any script area.
      return [];
    }
  }
  return Object.keys(SCRIPT_TEST_AREAS).filter(area => !retained.has(area));
}

function coreCoverage(files, full) {
  const tooling = file => (!file.includes("/") && !file.endsWith(".md")) || file.startsWith("scripts/");
  const nativeInputs = /^(?:workers\/restream\/|apps\/discord-gateway\/|packages\/|convex\/(?:_?eventMedia|schema|migrations)|tests\/(?:backend|scripts)\/.*(?:broadcast|restream|captured-transport|event-media)|infra\/terraform\/(?:restream-worker|media-relay)\/|\.github\/scripts\/(?:restream-native|configure-ubuntu-mirror|install-ffmpeg))/;
  const broadScriptInputs = /^(?:\.github\/|scripts\/|workers\/|packages\/|convex\/|infra\/|tests\/(?:backend|fixtures|native|scripts)\/)/;
  const hasNativeInputs = files.some(file => tooling(file) || nativeInputs.test(file) || restreamPackageFiles.has(file));
  const scripts = full || files.some(file => tooling(file) || /^(\.github\/|tests\/(?:fixtures|scripts)\/|workers\/|packages\/|convex\/)/.test(file));
  return {
    scripts,
    scriptNarrowable: scripts && !full ? narrowableScriptAreas(files) : [],
    restream: full || hasNativeInputs || files.some(file => file.startsWith(".github/")),
    restreamWaivable: !full && !hasNativeInputs,
    scriptsWaivable: !full && !files.some(file => tooling(file) ||
      (broadScriptInputs.test(file) && !focusedCiWiring.has(file) && !focusedScriptWaiverInputs.includes(file))),
  };
}

function addBrowserSurface(plan, file) {
  if (/^apps\/web\/.*(?:broadcast|host-view|\/host\/|\/account\/|\/auth|\/clerk|profile-(?:claim|private-record|link-verification)|claim|invit|member|ownership|role|permission|verification|operator|stream-settings)/.test(file)) plan.broad = true;
  const surfaces = SURFACES.filter(area => area.path.test(file));
  for (const surface of surfaces) {
    if (surface.flows) plan.flows.add(surface.flows);
    if (surface.public) plan.previews.add(surface.public);
    plan.media ||= Boolean(surface.media);
    plan.storybook ||= Boolean(surface.storybook);
    plan.claimAuth ||= Boolean(surface.claimAuth);
  }
  if (!surfaces.length && !/^(docs\/|tests\/web\/|[^/]+\.md$)/.test(file)) {
    plan.broad = true;
  }
}

function browserSurfaces(files, browsers, full) {
  const plan = {
    flows: new Set(),
    previews: new Set(),
    broad: full || (browsers && files.length === 0),
    keepPathPlan: full || files.length === 0 || files.some(file => DIRECT_BROWSER_INPUT.test(file)),
    media: false,
    storybook: false,
    claimAuth: false,
  };
  if (browsers) {
    for (const file of files) addBrowserSurface(plan, file);
  }
  return plan;
}

// Determine what can be waived before broadening the selected paths to all specs.
function broadFallbackAreas(files, full, { keepPathPlan, storybook, previews, flows, media }) {
  const narrowable = [];
  if (!keepPathPlan) {
    if (!storybook) narrowable.push("storybook");
    if (!previews.size) narrowable.push("public-preview", "public-smoke");
  }
  if (!full) narrowable.push(...narrowableFlowAreas(files, flows, media));
  return narrowable;
}

function browserJobs({ broad, media, storybook, flows, previews }, visuals) {
  const selected = new Set();
  if (broad) {
    selected.add("playwright-public-smoke");
    selected.add("playwright-hosted-data-flow");
    selected.add("broadcast-native-acceptance");
  }
  if (flows.size || media) selected.add("playwright-data-flow");
  if (storybook) { selected.add("build-storybook"); selected.add("storybook-component-preview"); }
  if (previews.size) selected.add("playwright-public-preview");
  if (visuals && previews.size) selected.add("playwright-image-diff");
  if (visuals && storybook) selected.add("storybook-image-diff");
  return OPTIONAL_JOBS.filter(job => selected.has(job));
}

function selectCoverage({ eventName, labels, files }) {
  const full = eventName === "pull_request" && labels.some(label => label.name === "ci:full");
  const visuals = eventName === "pull_request" && (full || labels.some(label => label.name === "ci:visuals"));
  const browsers = eventName === "pull_request" && (visuals || labels.some(label => label.name === "ci:browsers"));
  const core = coreCoverage(files, full || eventName !== "pull_request");
  const surfaces = browserSurfaces(files, browsers, full);
  const { flows, previews, broad, claimAuth } = surfaces;
  let narrowable = [];
  if (broad) {
    narrowable = broadFallbackAreas(files, full, surfaces);
    flows.clear();
    flows.add(".*");
    previews.clear();
    previews.add(".*");
    surfaces.media = true;
    surfaces.storybook = true;
  }
  return { browsers, visuals, full, jobs: browserJobs(surfaces, visuals), narrowable,
    flows: flows.size > 0, flowPattern: [...flows].join("|"), publicPattern: [...previews].join("|"),
    media: surfaces.media, claimAuth: browsers && (broad || claimAuth), analytics: browsers && broad, ...core };
}

function selectBrowserJobs({ jobs, narrowable }, skipList = "") {
  if (!validSkipList(skipList)) return jobs;
  const waived = new Set();
  for (const [group, groupJobs] of Object.entries(SELECTOR_GROUPS)) {
    if (narrowable.includes(group) && skipList.includes(`,${group},`)) {
      for (const job of groupJobs) waived.add(job);
    }
  }
  return jobs.filter(job => !waived.has(job));
}

function validSkipList(skipList) {
  return typeof skipList === "string" && /^,(?:[a-z][a-z0-9_-]*,)+$/.test(skipList) && skipList.trim() === skipList;
}

function waiveCoreCheck(id, { selected, full, eligible }, skipList = "") {
  return selected && !full && eligible && validSkipList(skipList) && skipList.includes(`,${id},`);
}

function waiveScriptContracts(coverage, narrowable, skipList) {
  return waiveCoreCheck("broad-script-contracts", coverage, skipList) &&
    Array.isArray(narrowable) &&
    Object.keys(SCRIPT_TEST_AREAS).every(area => (!narrowable.length || narrowable.includes(area)) &&
      skipList.includes(`,${area},`));
}

function selectSkippedFiles(areas, narrowable, skipList) {
  if (!Array.isArray(narrowable) || !narrowable.every(area => Object.hasOwn(areas, area)) || !validSkipList(skipList)) return [];
  const retained = new Set();
  const candidates = new Set();
  for (const [area, files] of Object.entries(areas)) {
    const selected = narrowable.includes(area) && skipList.includes(`,${area},`) ? candidates : retained;
    for (const file of files) selected.add(file);
  }
  return [...candidates].filter(file => !retained.has(file)).sort();
}

function selectScriptTests(narrowable, skipList) {
  return selectSkippedFiles(SCRIPT_TEST_AREAS, narrowable, skipList);
}

function selectFlowSpecs({ flowPattern, narrowable }, skipList = "") {
  const flowAreas = narrowable.filter(area => Object.hasOwn(FLOW_AREA_SPECS, area));
  const skipped = flowPattern === ".*" ? selectSkippedFiles(FLOW_AREA_SPECS, flowAreas, skipList) : [];
  // Playwright matches file filters against absolute paths. Exclude exact basenames only.
  const names = skipped.map(spec => spec.replaceAll(".", "\\.")).join("|");
  const pattern = skipped.length ? `^(?!(?:.*[/\\\\])?(?:${names})$).*` : flowPattern;
  return { pattern, skipped };
}

function planFlowRuns(coverage, skipList) {
  const { pattern, skipped } = selectFlowSpecs(coverage, skipList);
  const parts = [];
  if (pattern) {
    // Size the matrix after deduplication. Playwright partitions the actual
    // @flow tests, including unmapped files, using the same filter on every runner.
    const selected = new RegExp(pattern);
    const files = new Set(Object.values(FLOW_AREA_SPECS).flat().filter(spec => selected.test(spec)));
    const total = files.size >= 12 ? 3 : files.size >= 5 ? 2 : 1;
    for (let i = 1; i <= total; i++) {
      parts.push({ part: i + "/" + total, artifact: "playwright-data-flow-" + i + "-of-" + total });
    }
  }
  if (coverage.media) parts.push({ part: "media", artifact: "playwright-data-flow-media" });
  return { pattern, skipped, parts };
}

module.exports = { focusedCiWiring, focusedScriptWaiverInputs, OPTIONAL_JOBS, SELECTOR_GROUPS, FLOW_AREA_SPECS, SCRIPT_TEST_AREAS, selectScriptTests, selectBrowserJobs, selectCoverage, selectFlowSpecs, planFlowRuns, waiveCoreCheck, waiveScriptContracts };

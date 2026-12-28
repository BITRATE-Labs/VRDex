import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import { parse as parseYaml } from "yaml";

import {
  STAGING_BASE_ENVIRONMENT_NAMES,
  STAGING_DEVELOPER_PLATFORM_ENVIRONMENT_NAMES,
  configuredEnvironmentNames,
  missingStagingEnvironmentNames,
  parseVercelEnvironmentPayload,
} from "../../scripts/check-staging-runtime-env.mjs";

function runStagingEnvironmentCli(names: readonly string[], requireDeveloperCredentials = false) {
  const directory = mkdtempSync(join(tmpdir(), "vrdex-staging-runtime-env-"));
  const inputPath = join(directory, "vercel-env.json");
  const args = ["scripts/check-staging-runtime-env.mjs", "--input", inputPath, "--git-branch", "main"];

  if (requireDeveloperCredentials) {
    args.push("--require-developer-credentials");
  }

  writeFileSync(
    inputPath,
    JSON.stringify({
      env: names.map((key) => ({ key, value: "secret-sentinel-must-not-print" })),
    }),
  );

  try {
    return spawnSync(process.execPath, args, {
      cwd: process.cwd(),
      encoding: "utf8",
    });
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
}

test("configuredEnvironmentNames extracts names without depending on values", () => {
  const names = configuredEnvironmentNames([
    { key: "ALPHA", value: "must-not-be-used" },
    { key: " BETA ", value: "must-not-be-used" },
  ]);

  assert.deepEqual([...names].sort(), ["ALPHA", "BETA"]);
});

test("configuredEnvironmentNames accepts the pinned Vercel CLI wrapper", () => {
  const names = configuredEnvironmentNames({
    env: [{ key: "ALPHA" }, { name: "BETA" }],
  });

  assert.deepEqual([...names].sort(), ["ALPHA", "BETA"]);
});

test("configuredEnvironmentNames ignores records scoped to another branch", () => {
  const names = configuredEnvironmentNames(
    {
      envs: [
        { key: "GLOBAL", target: [] },
        { key: "MAIN_ONLY", gitBranch: "main" },
        { key: "OTHER_ONLY", gitBranch: "other" },
      ],
    },
    { gitBranch: "main" },
  );

  assert.deepEqual([...names].sort(), ["GLOBAL", "MAIN_ONLY"]);
});

test("configuredEnvironmentNames accepts legacy wrapper names", () => {
  const names = configuredEnvironmentNames({
    envs: [{ key: "ALPHA" }],
  });

  assert.deepEqual([...names], ["ALPHA"]);
});

test("parseVercelEnvironmentPayload tolerates a UTF-8 BOM", () => {
  assert.deepEqual(parseVercelEnvironmentPayload('\uFEFF{"env":[]}'), { env: [] });
});

test("configuredEnvironmentNames rejects unknown JSON shapes", () => {
  assert.throws(
    () => configuredEnvironmentNames({ environment: "staging" }),
    /must be an array or contain an environment-variable array/,
  );
});

test("base staging contract excludes optional settings and developer credentials", () => {
  const configured = new Set(STAGING_BASE_ENVIRONMENT_NAMES);

  assert.equal(STAGING_BASE_ENVIRONMENT_NAMES.includes("VRDEX_RATE_LIMIT_REDIS_PREFIX"), false);
  assert.equal(STAGING_BASE_ENVIRONMENT_NAMES.includes("VRDEX_REQUIRE_CONVEX_URL"), false);
  assert.deepEqual(missingStagingEnvironmentNames(configured), []);
  assert.deepEqual(
    missingStagingEnvironmentNames(configured, { requireDeveloperCredentials: true }),
    STAGING_DEVELOPER_PLATFORM_ENVIRONMENT_NAMES,
  );
});

test("developer credential gate requires auth helpers plus the API and OAuth contract", () => {
  assert.ok(
    STAGING_DEVELOPER_PLATFORM_ENVIRONMENT_NAMES.includes("VRDEX_ENABLE_E2E_AUTH_HELPERS"),
  );

  const configured = new Set([
    ...STAGING_BASE_ENVIRONMENT_NAMES,
    ...STAGING_DEVELOPER_PLATFORM_ENVIRONMENT_NAMES,
  ]);

  assert.deepEqual(
    missingStagingEnvironmentNames(configured, { requireDeveloperCredentials: true }),
    [],
  );
});

test("CLI accepts base and complete developer contracts without printing values", () => {
  const baseResult = runStagingEnvironmentCli(STAGING_BASE_ENVIRONMENT_NAMES);
  assert.equal(baseResult.status, 0, baseResult.stderr);
  assert.doesNotMatch(baseResult.stdout + baseResult.stderr, /secret-sentinel-must-not-print/);

  const developerResult = runStagingEnvironmentCli(
    [...STAGING_BASE_ENVIRONMENT_NAMES, ...STAGING_DEVELOPER_PLATFORM_ENVIRONMENT_NAMES],
    true,
  );
  assert.equal(developerResult.status, 0, developerResult.stderr);
  assert.doesNotMatch(
    developerResult.stdout + developerResult.stderr,
    /secret-sentinel-must-not-print/,
  );
});

test("CLI fails developer mode when a runtime prerequisite is missing", () => {
  const configured = [
    ...STAGING_BASE_ENVIRONMENT_NAMES,
    ...STAGING_DEVELOPER_PLATFORM_ENVIRONMENT_NAMES.filter(
      (name) => name !== "VRDEX_ENABLE_E2E_AUTH_HELPERS",
    ),
  ];
  const result = runStagingEnvironmentCli(configured, true);

  assert.equal(result.status, 1);
  assert.match(result.stderr, /VRDEX_ENABLE_E2E_AUTH_HELPERS/);
  assert.doesNotMatch(result.stdout + result.stderr, /secret-sentinel-must-not-print/);
});
type StagingStep = {
  if?: string;
  name?: string;
  env?: Record<string, string>;
  run?: string;
};

const command = (step: StagingStep) => step.run ?? "";
const condition = (step: StagingStep) => step.if ?? "";

test("staging deploy parses and audits main before provider mutation", () => {
  const workflow = readFileSync(".github/workflows/staging-deploy.yml", "utf8");
  const parsed = parseYaml(workflow) as {
    jobs?: { "deploy-staging"?: { steps?: StagingStep[] } };
  };
  const steps = parsed.jobs?.["deploy-staging"]?.steps;
  assert.ok(Array.isArray(steps));

  const auditIndex = steps.findIndex(
    (step) => step.name === "Audit Vercel staging runtime variable names",
  );
  const convexDeployIndex = steps.findIndex(
    (step) => step.name === "Deploy Convex development functions",
  );
  const fixtureIndex = steps.findIndex(
    (step) => step.name === "Ensure staging public smoke fixture",
  );
  const vercelDeployIndex = steps.findIndex(
    (step) => step.name === "Deploy Vercel staging",
  );
  const authSessionIndex = steps.findIndex(
    (step) => step.name === "Run recurring staging auth session contract",
  );
  const authConfigIndex = steps.findIndex(
    (step) => step.name === "Provision Convex auth configuration",
  );
  const auditStep = steps[auditIndex];

  assert.ok(auditIndex >= 0);
  assert.ok(convexDeployIndex > auditIndex);
  assert.ok(fixtureIndex > convexDeployIndex);
  assert.ok(vercelDeployIndex > fixtureIndex);
  // After the deployment it tests, not before it.
  assert.ok(authSessionIndex > vercelDeployIndex);
  assert.equal(steps[authSessionIndex].run, "pnpm test:e2e:hosted:auth-session");
  // Gated, or it reports a passing contract over assertions that never ran.
  assert.match(condition(steps[authSessionIndex]), /VRDEX_HOSTED_E2E_CLERK_AUTH == 'true'/);
  // Distinct output locations, or it deletes the first run's evidence.
  assert.equal(steps[authSessionIndex].env?.PLAYWRIGHT_OUTPUT_DIR, "test-results-auth-session");
  assert.equal(
    steps[authSessionIndex].env?.PLAYWRIGHT_HTML_REPORT_DIR,
    "playwright-report-auth-session",
  );

  // Strictly before the deploy, not merely present. `auth.config.ts` reads
  // CLERK_JWT_ISSUER_DOMAIN at push time and the CLI refuses to push while it is
  // unset, so provisioning it alongside the post-deploy fixture variables would
  // never get the chance to run. That ordering is the whole fix, so assert it
  // rather than trust it.
  assert.ok(authConfigIndex >= 0);
  assert.ok(authConfigIndex < convexDeployIndex);
  assert.match(command(steps[authConfigIndex]), /convex env set CLERK_JWT_ISSUER_DOMAIN/);
  assert.equal(
    steps[authConfigIndex].env?.CLERK_JWT_ISSUER_DOMAIN,
    "${{ vars.VRDEX_STAGING_CLERK_JWT_ISSUER_DOMAIN }}",
  );
  // Absence fails the job. Adding it to `missing` instead would write
  // `enabled=false` and exit 0, turning a frozen staging environment into a
  // green workflow — a quieter version of the outage this check exists to stop.
  assert.doesNotMatch(workflow, /missing\+=\("VRDEX_STAGING_CLERK_JWT_ISSUER_DOMAIN"\)/);
  assert.match(
    workflow,
    /VRDEX_STAGING_CLERK_JWT_ISSUER_DOMAIN is not set[\s\S]*?exit 1/,
  );

  // Convex's issuer and Vercel's publishable key are configured independently,
  // so a mismatch deploys cleanly and then rejects every signed-in request.
  const preCheckIndex = steps.findIndex(
    (step) => step.name === "Verify the staging Clerk issuer before mutating Convex",
  );
  const keyCheckIndex = steps.findIndex(
    (step) => step.name === "Verify the staging Clerk key matches the Convex issuer",
  );

  // Before the `env set`, not merely present. A check that runs after the
  // deploys reports the mismatch only once staging is already broken, because
  // the issuer has been written to the shared Convex deployment by then.
  assert.ok(preCheckIndex >= 0);
  assert.ok(preCheckIndex < authConfigIndex);
  assert.match(command(steps[preCheckIndex]), /check-clerk-issuer-match\.mjs/);
  // Format validation is its own step and is never skipped, so a rotation that
  // legitimately bypasses the comparison cannot bypass it too.
  const formatIndex = steps.findIndex(
    (step) => step.name === "Validate the staging Clerk issuer format",
  );

  assert.ok(formatIndex >= 0);
  assert.ok(formatIndex < authConfigIndex);
  assert.match(command(steps[formatIndex]), /--validate-issuer-only/);
  assert.doesNotMatch(condition(steps[formatIndex]), /rotation/);

  // The comparison reads the key the deployment serves, not Vercel's pending
  // configuration. Reading the pending config would have made a rotation an
  // ordinary run, but `vercel env pull` does not write the publishable key back
  // for this environment even though the audit confirms it is set — two staging
  // deploys failed before that premise was shown to be wrong.
  assert.match(command(steps[preCheckIndex]), /--base-url/);
  assert.doesNotMatch(command(steps[preCheckIndex]), /env pull/);
  assert.match(command(steps[preCheckIndex]), /--allow-missing-key/);
  // No rotation escape at all: instance moves are a manual sequence, so this
  // comparison and the format check above cover every path that writes the
  // issuer.
  assert.doesNotMatch(condition(steps[preCheckIndex]), /rotation/);
  assert.doesNotMatch(workflow, /clerk_instance_rotation/);

  // The authoritative pass, against what actually shipped, with no such escape.
  assert.ok(keyCheckIndex > vercelDeployIndex);
  assert.match(command(steps[keyCheckIndex]), /check-clerk-issuer-match\.mjs/);
  assert.match(command(steps[keyCheckIndex]), /--base-url/);

  // A run that changed the issuer and then failed must put it back, or Convex is
  // left trusting an instance the deployed app does not authenticate against and
  // every signed-in staging request is rejected. Last in the job so any later
  // failure still reaches it, and it re-pushes because `auth.config.ts` is read
  // at push time.
  const rollbackIndex = steps.findIndex(
    (step) => step.name === "Restore the previous Convex issuer",
  );

  assert.ok(rollbackIndex > keyCheckIndex);
  assert.ok(rollbackIndex > steps.findIndex((step) => step.name === "Run hosted staging data-flow health"));
  assert.match(condition(steps[rollbackIndex]), /failure\(\)/);
  assert.match(condition(steps[rollbackIndex]), /steps\.vercel\.outcome != 'success'/);

  // Keyed on a *confirmed* mismatch, not on the verifier step failing. A
  // transient fetch error fails the step too and proves nothing about the
  // pairing, so rolling back on one would break a pairing very likely correct.
  assert.match(condition(steps[rollbackIndex]), /steps\.verify_issuer\.outputs\.mismatch == 'true'/);
  assert.doesNotMatch(condition(steps[rollbackIndex]), /verify_issuer\.outcome/);

  // ...which requires the verifier to record it, distinguishing exit 2 from any
  // other non-zero status.
  assert.match(command(steps[keyCheckIndex]), /status" -eq 2/);
  assert.match(command(steps[keyCheckIndex]), /mismatch=true/);
  assert.match(command(steps[rollbackIndex]), /convex env set CLERK_JWT_ISSUER_DOMAIN/);
  // Re-pushes only when the Convex deploy that would have published the new
  // issuer actually succeeded. Otherwise nothing carrying it was published, so
  // restoring the variable is the whole repair — and re-pushing would publish
  // functions that just failed their typecheck.
  assert.match(command(steps[rollbackIndex]), /CONVEX_DEPLOY_OUTCOME" = "success"/);
  assert.match(command(steps[rollbackIndex]), /convex deploy --yes --typecheck=enable/);
  assert.doesNotMatch(command(steps[rollbackIndex]), /--typecheck=disable/);

  // A retrieval failure must not read as "no previous value". That conflation
  // let the mutation proceed with nothing recorded, so a later failure found an
  // empty rollback value and declined to act — leaving Convex on the new issuer
  // with no way home.
  assert.match(command(steps[authConfigIndex]), /if ! env_dump=/);
  assert.match(command(steps[authConfigIndex]), /Refusing to change it without a rollback value/);
  assert.equal(auditStep?.env?.VERCEL_TOKEN, "${{ secrets.VERCEL_TOKEN }}");
  assert.match(command(auditStep), /env ls staging --format=json/);
  assert.match(command(auditStep), /--require-developer-credentials/);
  assert.match(workflow, /VRDEX_HOSTED_E2E_DEVELOPER_CREDENTIALS/);
  assert.match(command(steps[fixtureIndex]), /VRDEX_DEPLOYMENT_ENV/);
  assert.match(command(steps[fixtureIndex]), /VRDEX_ENABLE_HOSTED_SMOKE_FIXTURE/);
  assert.match(command(steps[fixtureIndex]), /hostedSmokeFixtures:ensurePublicSearchFixture/);
});

test("staging media recovery accepts exact fixture inputs without deploying", () => {
  const workflow = parseYaml(readFileSync(".github/workflows/staging-deploy.yml", "utf8")) as {
    on?: { workflow_dispatch?: { inputs?: Record<string, { default?: string }> } };
    jobs?: Record<string, { if?: string; "timeout-minutes"?: number; steps?: Array<{ env?: Record<string, string>; run?: string }> }>;
  };
  const inputs = workflow.on?.workflow_dispatch?.inputs;
  const recovery = workflow.jobs?.["recover-media"];
  const deploy = workflow.jobs?.["deploy-staging"];
  const step = recovery?.steps?.find((item) => item.run === "pnpm exec tsx e2e/media-recovery.ts");
  assert.ok(inputs);
  assert.ok(recovery);
  assert.ok(deploy);
  assert.ok(step?.env);

  assert.equal(inputs.media_recovery_run_id?.default, "media-33990507621-1");
  assert.equal(inputs.media_recovery_profile_id?.default, "m5773mvep4dkdqc6mx9w9q9yh58dv5aj");
  assert.equal(inputs.media_recovery_expected_commit?.default, "267be4ea8526a9a5ab4e17e76a666fd490f271c3");
  assert.equal(step.env.MEDIA_RECOVERY_RUN_ID, "${{ inputs.media_recovery_run_id }}");
  assert.equal(step.env.MEDIA_RECOVERY_PROFILE_ID, "${{ inputs.media_recovery_profile_id }}");
  assert.equal(step.env.MEDIA_RECOVERY_EXPECTED_COMMIT, "${{ inputs.media_recovery_expected_commit }}");
  assert.ok((recovery["timeout-minutes"] ?? 0) >= 20, "Recovery job must outlive the signed-transfer retry window");
  assert.match(recovery.if ?? "", /inputs\.media_recovery/);
  assert.match(deploy.if ?? "", /!inputs\.media_recovery/);
});

test("web environment example inventories every required staged variable", () => {
  const example = readFileSync("apps/web/.env.example", "utf8");

  for (const name of [
    ...STAGING_BASE_ENVIRONMENT_NAMES,
    ...STAGING_DEVELOPER_PLATFORM_ENVIRONMENT_NAMES,
  ]) {
    assert.match(example, new RegExp(`^${name}=`, "m"));
  }
});

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { readFile, readdir } from "node:fs/promises";
import { createRequire } from "node:module";
import { describe, it } from "node:test";

import { parse as parseYaml } from "yaml";

/**
 * GitHub validates workflow syntax at dispatch time, not in any check we run,
 * so a malformed workflow ships green and only fails when somebody tries to use
 * it. Deleting a `workflow_dispatch` input left its `default:` line behind
 * once, which turned the staging deploy into an invalid workflow that every
 * check still passed over.
 */
describe("workflow definitions", () => {
  it("parses every workflow and defines every dispatch input as a mapping", async () => {
    const directory = ".github/workflows";
    const files = (await readdir(directory)).filter((name) => /\.ya?ml$/.test(name));

    assert.ok(files.length > 0, "No workflow files were found.");

    for (const file of files) {
      const source = await readFile(`${directory}/${file}`, "utf8");
      let document: unknown;

      try {
        document = parseYaml(source);
      } catch (error) {
        assert.fail(`${file} is not valid YAML: ${(error as Error).message}`);
      }

      // `on` is the YAML 1.1 boolean `true`, which the parser may hand back
      // under either key depending on the schema in force.
      const triggers = (document as Record<string, unknown>)?.on
        ?? (document as Record<string, unknown>)?.["true"];
      const dispatch = (triggers as Record<string, unknown> | undefined)?.workflow_dispatch;
      const inputs = (dispatch as Record<string, unknown> | undefined)?.inputs;

      if (inputs === undefined || inputs === null) {
        continue;
      }

      assert.equal(
        typeof inputs === "object" && !Array.isArray(inputs),
        true,
        `${file} declares workflow_dispatch.inputs that is not a mapping.`,
      );

      for (const [name, definition] of Object.entries(inputs as Record<string, unknown>)) {
        assert.equal(
          definition !== null && typeof definition === "object" && !Array.isArray(definition),
          true,
          `${file} input "${name}" is not an input definition mapping.`,
        );
        assert.equal(
          typeof (definition as Record<string, unknown>).type === "string",
          true,
          `${file} input "${name}" is missing a type.`,
        );
      }
    }
  });
});

type WorkflowStep = { name?: string; if?: string; env?: Record<string, string> };
type Workflow = {
  jobs: Record<
    string,
    { if?: string; outputs?: Record<string, string>; steps?: WorkflowStep[] }
  >;
};

const loadWorkflow = (path: string) => parseYaml(readFileSync(path, "utf8")) as Workflow;

/**
 * Fork heads reach these workflows only through a maintainer's `@vrdex preview`
 * comment, and even then they must build without the hosted end-to-end browser
 * token or the helper flags that unlock authenticated preview runtime secrets.
 */
describe("fork-aware preview workflows", () => {
  const commentPath = ".github/workflows/vercel-preview-comment.yml";
  const deployPath = ".github/workflows/vercel-preview-deploy.yml";
  const deploy = loadWorkflow(deployPath);
  const deploySteps = deploy.jobs["deploy-preview"].steps ?? [];
  const raw = {
    comment: readFileSync(commentPath, "utf8"),
    deploy: readFileSync(deployPath, "utf8"),
  };
  // `on` is the YAML 1.1 boolean `true` under some schemas; see the parse test.
  const deployDocument = parseYaml(raw.deploy) as Record<string, unknown>;

  it("no longer rejects fork heads", () => {
    assert.ok(!raw.comment.includes("Mirror a fork PR"));
    assert.ok(!raw.deploy.includes("Mirror a fork PR"));
  });

  it("never uses pull_request_target", () => {
    assert.ok(!raw.comment.includes("pull_request_target"));
    assert.ok(!raw.deploy.includes("pull_request_target"));
  });

  it("exposes is_fork from the resolve step", () => {
    assert.equal(
      deploy.jobs["deploy-preview"].outputs?.is_fork,
      "${{ steps.pr.outputs.is_fork }}",
    );
  });

  it("rejects explicitly requested private browser acceptance for a fork before deployment", async () => {
    const resolve = deploySteps.find(step => step.name === "Resolve pull request");
    let failure = "";
    const outputs: Record<string, unknown> = {};
    const execute = new Function("core", "github", "context", "process", `return (async () => { ${resolve?.with?.script} })()`);
    await execute(
      { notice() {}, setFailed(message: string) { failure = message; }, setOutput(name: string, value: unknown) { outputs[name] = value; } },
      { rest: { pulls: { async get() { return { data: { number: 456, state: "open", head: { sha: "a".repeat(40), ref: "fork", repo: { full_name: "fork/VRDex" } } } }; } } } },
      { repo: { owner: "BITRATE-Labs", repo: "VRDex" }, eventName: "workflow_dispatch", runId: 1 },
      { env: { INPUT_PULL_NUMBER: "456", INPUT_HEAD_SHA: "a".repeat(40), BROWSER_ACCEPTANCE: "true" } },
    );
    assert.match(failure, /fork/i);
    assert.equal(outputs.head_sha, undefined, "Do not report a successful acceptance request over skipped private coverage");
  });

  it("deploys only the trusted shared sandbox push without a PR", async () => {
    assert.deepEqual((deployDocument.on as { push: unknown }).push, { branches: ["codex/sandbox"] });
    const resolve = deploySteps.find(step => step.name === "Resolve pull request");
    const execute = new Function("core", "github", "context", "process", `return (async () => { ${resolve?.with?.script} })()`);
    for (const [ref, repositoryId, senderId, sha, accepted] of [
      ["refs/heads/codex/sandbox", 1176245711, 2165323, "a".repeat(40), true],
      ["refs/heads/main", 1176245711, 2165323, "a".repeat(40), false],
      ["refs/heads/codex/sandbox", 123, 2165323, "a".repeat(40), false],
      ["refs/heads/codex/sandbox", 1176245711, 123, "a".repeat(40), false],
      ["refs/heads/codex/sandbox", 1176245711, 2165323, "invalid", false],
    ] as const) {
      let failure = "";
      const outputs: Record<string, unknown> = {};
      await execute(
        { setFailed(message: string) { failure = message; }, setOutput(name: string, value: unknown) { outputs[name] = value; } },
        {},
        { eventName: "push", ref, sha, payload: { repository: { id: repositoryId }, sender: { id: senderId } } },
        { env: {} },
      );
      assert.equal(!failure, accepted);
      assert.equal(outputs.head_sha, accepted ? sha : undefined);
      if (accepted) {
        assert.equal(outputs.sandbox, "true");
        assert.equal(outputs.preview_name, "sandbox-shared");
        assert.equal(outputs.pr_number, "");
      }
    }
    assert.ok(String(deploy.jobs["hosted-mcp-preview-smoke"].if).includes("outputs.sandbox != 'true'"));
    for (const step of deploySteps) {
      for (const [name, value] of Object.entries(step.env ?? {})) {
        if (/^HOSTED_E2E_|^VRDEX_E2E_BROWSER_TOKEN$/.test(name)) {
          assert.ok(String(value).includes("steps.pr.outputs.sandbox != 'true'"), name);
        }
      }
    }
  });

  it("gives sandbox its own OAuth keys without enabling auth helpers", () => {
    const generate = deploySteps.find(step => step.name === "Generate sandbox OAuth runtime");
    assert.equal(generate?.if, "github.event_name == 'push' && steps.pr.outputs.sandbox == 'true'");
    assert.ok(generate?.run?.includes("generate-preview-developer-runtime-secrets.mjs --reuse-sandbox"));
    const backend = deploySteps.find(step => step.name === "Deploy Convex preview functions");
    const shared = backend?.run?.split("else")[0] ?? "";
    assert.ok(shared.includes('--url "$VRDEX_PREVIEW_BACKEND_URL" --admin-key "$VRDEX_PREVIEW_DEPLOYMENT_KEY"'));
    assert.ok(!shared.includes("--preview-create"));
    const deployScript = deploySteps.find(step => step.name === "Deploy Vercel preview output")?.run ?? "";
    const sandboxKeys = deployScript.slice(deployScript.indexOf('for setting in'), deployScript.indexOf('deployment_url='));
    for (const name of ["VRDEX_API_TOKEN_PEPPER", "VRDEX_OAUTH_ACCESS_TOKEN_SIGNING_KEY", "VRDEX_OAUTH_CLIENT_SECRET_PEPPER", "VRDEX_OAUTH_REFRESH_TOKEN_PEPPER"]) {
      assert.ok(sandboxKeys.includes(name));
    }
    assert.ok(sandboxKeys.includes('::add-mask::$value'));
    assert.ok(!sandboxKeys.includes("E2E"));
    assert.ok(deployScript.includes('--env "VRDEX_ENABLE_E2E_AUTH_HELPERS=false"'));
  });

  it("archives the prebuilt preview before uploading it to Vercel", () => {
    const upload = deploySteps.find(step => step.name === "Deploy Vercel preview output");
    assert.match(upload?.run ?? "", /deploy_args=\(deploy --prebuilt --archive=tgz --target=preview /);
    assert.match(upload?.run ?? "", /vercel@[^\s]+ "\$\{deploy_args\[@\]\}"/);
  });

  it("fails closed on the dedicated project and confines its credentials to the intended steps", () => {
    const check = deploySteps.find(step => step.name === "Check Vercel deployment secrets")?.run ?? "";
    assert.match(check, /shared sandbox push requires VERCEL_SANDBOX_PROJECT_ID/);
    assert.ok(check.includes('.type == "sensitive" and .target == ["preview"]'));
    const resolve = deploySteps.find(step => step.id === "sandbox-backend");
    assert.equal(resolve?.if, "github.event_name == 'push' && steps.pr.outputs.sandbox == 'true'");
    assert.ok(String(resolve?.env?.EXPECTED_CONVEX_PREVIEW_URL).includes("vars.VRDEX_SANDBOX_CONVEX_URL"));
    const consumers = deploySteps.filter(step => Object.values(step.env ?? {}).some(value =>
      String(value).includes("steps.sandbox-backend.outputs.deployment_key")));
    assert.deepEqual(consumers.map(step => step.id), ["convex-preview"]);
    assert.ok(deploySteps.find(step => step.name === "Build Vercel preview output")?.run?.includes("CONVEX_ADMIN_TOKEN=/d"));
    assert.ok(!deploySteps.find(step => step.id === "deploy")?.run?.includes("CONVEX_ADMIN_TOKEN="));
  });

  it("withholds hosted e2e secrets from fork heads", () => {
    const hosted = [
      "VRDEX_HOSTED_E2E_BROWSER_TOKEN",
      "VRDEX_HOSTED_E2E_AUTH_HELPERS",
      "VRDEX_HOSTED_E2E_DEVELOPER_CREDENTIALS",
    ];

    for (const step of deploySteps) {
      const gatedByIf = step.if?.includes("steps.pr.outputs.is_fork == 'false'") ?? false;

      for (const [name, value] of Object.entries(step.env ?? {})) {
        if (!hosted.some((secret) => String(value).includes(secret))) continue;

        // Either the whole step is skipped for fork heads, or the expression
        // itself resolves to an empty string there. Anything else lets a real
        // token value reach a fork build.
        const blanked = String(value).includes("is_fork == 'false' &&");
        assert.ok(
          gatedByIf || blanked,
          `${step.name ?? "(unnamed step)"} env ${name} must be gated on is_fork`,
        );
      }
    }

    const smoke = deploy.jobs["hosted-mcp-preview-smoke"];
    assert.ok(String(smoke.if).includes("needs.deploy-preview.outputs.is_fork == 'false'"));
  });

  // The maintainer reviews a commit, then comments. Without the SHA travelling
  // with the dispatch, a push landing in between is what actually gets built.
  it("pins the reviewed SHA at trigger time", () => {
    const dispatch = raw.comment.slice(raw.comment.indexOf("createWorkflowDispatch"));
    const start = dispatch.indexOf("inputs: {");
    assert.ok(start >= 0, "comment workflow does not pass dispatch inputs");
    assert.match(dispatch.slice(start, dispatch.indexOf("},", start)), /head_sha:/);

    const triggers = (deployDocument.on ?? deployDocument["true"]) as Record<
      string,
      { inputs?: Record<string, unknown> } | undefined
    >;
    for (const trigger of ["workflow_dispatch", "workflow_call"]) {
      assert.ok(
        triggers[trigger]?.inputs?.head_sha,
        `${trigger} does not declare a head_sha input`,
      );
    }
  });

  // A bare Actions-tab dispatch has no reviewed SHA, so a fork push landing
  // before the job resolves the PR would otherwise build with our secrets.
  it("refuses fork heads when the dispatch carries no head_sha", () => {
    const resolve = deploySteps.find((step) => step.name === "Resolve pull request");
    assert.ok(resolve);
    assert.ok(String(resolve.with?.script).includes("require the reviewed head_sha"));
  });

  it("names the deployed SHA in the preview comment", () => {
    const post = deploy.jobs["preview-comments"].steps?.find((step) => step.name === "Post preview comment");
    assert.ok(post);
    assert.ok(JSON.stringify(post).includes("head_sha"));
  });
});


describe("optional browser and visual evidence contract", () => {
  const workflow = parseYaml(readFileSync(".github/workflows/baseline-checks.yml", "utf8"));

  function assertSelectableBrowserJobs(selectable: Set<string>) {
    for (const name of selectable) {
      const job = workflow.jobs[name];
      assert.ok(job.if.includes("!cancelled()"), name);
      for (const prerequisite of job.needs) {
        assert.ok(job.if.includes(`needs.${prerequisite}.result == 'success'`), `${name} requires ${prerequisite}`);
      }
    }
    assert.ok(workflow.jobs["pr-verification-report"].needs.includes("browser-job-plan"));
    for (const name of ["playwright-public-smoke", "playwright-data-flow", "broadcast-native-acceptance", "playwright-hosted-data-flow", "playwright-public-preview", "storybook-component-preview", "build-storybook"]) {
      const job = workflow.jobs[name];
      const plan = selectable.has(name) ? "browser-job-plan" : "visual-selection";
      assert.ok(job.needs.includes("visual-selection"), name);
      assert.equal(job.needs.includes("browser-job-plan"), selectable.has(name), name);
      assert.ok(job.if.includes("needs.visual-selection.outputs.browsers == 'true'"), name);
      assert.ok(job.if.includes(`contains(fromJSON(needs.${plan}.outputs.jobs || '[]'), '${name}')`), name);
      assert.ok(job.if.includes("github.event_name == 'pull_request'"), name);
      assert.equal(job["continue-on-error"], undefined);
    }
    for (const name of ["playwright-public-preview", "storybook-component-preview"]) {
      assert.equal(workflow.jobs[name].env?.PLAYWRIGHT_CAPTURE_SCREENSHOTS, "${{ needs.visual-selection.outputs.visuals }}");
    }
    for (const name of ["playwright-image-diff", "storybook-image-diff"]) {
      const job = workflow.jobs[name];
      assert.ok(job.needs.includes("browser-job-plan"), name);
      assert.ok(job.if.includes("github.event_name == 'pull_request'"), name);
      assert.ok(job.if.includes("needs.visual-selection.outputs.visuals == 'true'"), name);
      assert.ok(job.if.includes(`contains(fromJSON(needs.browser-job-plan.outputs.jobs || '[]'), '${name}')`), name);
      assert.equal(job["continue-on-error"], undefined);
    }
  }

  function assertRequiredCheckDependencies() {
    for (const name of ["lint-web", "verify-docs", "verify-api-mcp", "typecheck-web", "typecheck-backend", "verify-backend-local", "restream-local-checks", "build-web", "build-storybook"]) {
      assert.ok(workflow.jobs["pr-verification-report"].needs.includes(name), name);
      if (name !== "build-storybook") {
        if (name !== "restream-local-checks" && name !== "verify-api-mcp" && name !== "build-web") {
          assert.equal(workflow.jobs[name].if, undefined, name);
        }
        assert.equal((workflow.jobs[name].needs ?? []).includes("visual-selection"), ["verify-api-mcp", "restream-local-checks"].includes(name), name);
      }
    }
  }

  function assertProductionDeployment() {
    const productionDeploy = workflow.jobs["deploy-convex-production"];
    assert.deepEqual(productionDeploy.needs, ["build-web", "verify-script-contracts"]);
    assert.equal(
      productionDeploy.if.replace(/\s+/g, " ").trim(),
      [
        "${{ !cancelled() && !failure()",
        "github.event_name == 'push' && github.ref == 'refs/heads/main'",
        ...productionDeploy.needs.map((job: string) => `needs.${job}.result == 'success'`),
      ].join(" && ") + " }}",
    );
  }

  function assertCandidatePreview() {
    const candidate = workflow.jobs["playwright-hosted-data-flow"];
    assert.deepEqual(candidate.needs, ["build-web", "visual-selection", "verify-script-contracts"]);
    assert.equal(
      candidate.if.replace(/\s+/g, " ").trim(),
      [
        "${{ !cancelled()",
        "github.event_name == 'pull_request' && github.event.pull_request.head.repo.fork == false",
        ...candidate.needs.map((job: string) => `needs.${job}.result == 'success'`),
        "needs.visual-selection.outputs.browsers == 'true'",
        "contains(fromJSON(needs.visual-selection.outputs.jobs || '[]'), 'playwright-hosted-data-flow')",
      ].join(" && ") + " }}",
      "A failed or skipped optional selector must preserve preview coverage when every direct prerequisite succeeds",
    );
    assert.equal(candidate.uses, "./.github/workflows/vercel-preview-deploy.yml");
    assert.equal(candidate.with.head_sha, "${{ github.event.pull_request.head.sha }}");
    assert.equal(candidate.with.browser_acceptance, true);
    assert.equal(candidate.with.capture_screenshots, "${{ needs.visual-selection.outputs.visuals == 'true' }}");
    const preview = parseYaml(readFileSync(".github/workflows/vercel-preview-deploy.yml", "utf8"));
    assert.notEqual(candidate.secrets, "inherit");
    const sandboxOnlySecrets = new Set([
      "VERCEL_SANDBOX_PROJECT_ID",
      "VRDEX_SANDBOX_EVENT_MEDIA_BRIDGE_TOKEN",
      "VRDEX_SANDBOX_EVENT_OUTPUT_BROKER_TOKEN",
    ]);
    assert.deepEqual(
      Object.keys(candidate.secrets).sort(),
      Object.keys(preview.on.workflow_call.secrets).filter((name) => !sandboxOnlySecrets.has(name)).sort(),
    );
    assert.ok(preview.concurrency.group.includes("inputs.browser_acceptance"));
    const resolve = preview.jobs["deploy-preview"].steps.find((step: { id?: string }) => step.id === "pr");
    assert.ok(preview.concurrency.group.includes("github.event_name"));
    assert.ok(resolve.with.script.includes('context.eventName === "pull_request" ? "ci" : "manual-accept"'));
    assert.ok(resolve.with.script.includes("${purpose}-pr-${pull.number}`"));
    assert.ok(preview.concurrency.group.includes("(inputs.sandbox || github.ref == 'refs/heads/codex/sandbox') && 'vrdex-sandbox-alias'"));
    assert.equal(preview.concurrency["cancel-in-progress"], "${{ !inputs.browser_acceptance && !inputs.sandbox && github.ref != 'refs/heads/codex/sandbox' }}");
    for (const job of [preview.jobs["deploy-preview"], preview.jobs["candidate-browser-acceptance"]]) {
      assert.deepEqual(job.permissions, { contents: "read", "pull-requests": "read" });
    }
    assert.equal(preview.jobs["preview-comments"].permissions.issues, "write");
    assert.ok(preview.jobs["preview-comments"].if.includes("!inputs.browser_acceptance"));
    assert.ok(preview.jobs["hosted-mcp-preview-smoke"].if.includes("!inputs.browser_acceptance"));
    const browser = preview.jobs["candidate-browser-acceptance"];
    assert.ok(browser.if.includes("is_fork == 'false'"));
    assert.equal(browser.env.GITHUB_SHA, undefined, "GitHub reserves its triggering merge SHA");
    assert.equal(browser.env.CANDIDATE_HEAD_SHA, "${{ needs.deploy-preview.outputs.head_sha }}");
    assert.equal(browser.env.PLAYWRIGHT_CAPTURE_SCREENSHOTS, "${{ inputs.capture_screenshots }}");
    assert.equal(browser.env.PLAYWRIGHT_BASE_URL, "${{ needs.deploy-preview.outputs.deployment_url }}");
    const steps = browser.steps;
    const evidenceUpload = steps.find((step: { name?: string }) => step.name === "Upload candidate evidence");
    assert.equal(evidenceUpload.with["retention-days"], 7);
    const prerequisites = steps.findIndex((step: { run?: string }) => step.run?.includes("bash .github/scripts/install-browser-deps.sh chromium"));
    const chromium = steps.findIndex((step: { name?: string }) => step.name === "Install Chromium");
    assert.ok(prerequisites >= 0 && chromium === prerequisites + 1, "Prepare the signed Ubuntu dependencies before installing Chromium");
    const preflight = steps.findIndex((step: { run?: string }) => step.run?.includes("candidate-preview-acceptance.mjs preflight"));
    const mutation = steps.findIndex((step: { run?: string }) => step.run?.includes("profile-submission.flow.spec.ts"));
    const report = steps.findIndex((step: { run?: string }) => step.run?.includes("candidate-preview-acceptance.mjs report"));
    assert.ok(preflight >= 0 && mutation > preflight && report > mutation);
    assert.ok(steps.some((step: { run?: string }) => step.run?.includes("auth-session.flow.spec.ts --project=desktop-chromium --project=mobile-chromium")));
    assert.ok(steps.some((step: { run?: string }) => step.run === "pnpm test:e2e:hosted:account-visual"));
    assert.ok(steps.some((step: { run?: string }) => step.run?.includes("--check-captures apps/web/playwright-artifacts/screenshots")));
    assert.equal(new Set(steps.map((step: { env?: Record<string,string> }) => step.env?.PLAYWRIGHT_JSON_REPORT_FILE).filter(Boolean)).size, 3);
  }

  it("selects browser consumers individually without changing normal triggers or deploy controls", () => {
    assert.deepEqual(workflow.on.pull_request.types, ["opened", "synchronize", "reopened", "ready_for_review"]);
    assert.equal(workflow.on.workflow_dispatch, undefined);
    assert.equal(workflow.jobs["visual-selection"].outputs.browsers, "${{ steps.selection.outputs.browsers }}");
    assert.equal(workflow.jobs["visual-selection"].outputs.visuals, "${{ steps.selection.outputs.visuals }}");
    const selectable = new Set(["playwright-data-flow", "playwright-public-smoke", "playwright-public-preview", "storybook-component-preview", "build-storybook", "playwright-image-diff", "storybook-image-diff"]);
    assert.ok(workflow.jobs["ci-selector"].if.includes("github.run_attempt == '1'"));
    assertSelectableBrowserJobs(selectable);
    assertRequiredCheckDependencies();
    assertProductionDeployment();
    assertCandidatePreview();
  });
  it("waives Restream on eligible PRs while preserving Build Web prerequisites", () => {
    const selector = workflow.jobs["ci-selector"];
    assert.ok(selector.if.includes("needs.visual-selection.outputs.restream == 'true'"));
    assert.ok(selector.if.includes("needs.visual-selection.outputs.full == 'false'"));
    assert.deepEqual(JSON.parse(selector.with["patch-paths"]), [
      ".github/workflows/baseline-checks.yml", ".github/scripts/ci-scopes.cjs", "tests/scripts/workflow-definitions.test.ts", "convex/schema.ts",
    ]);
    assert.ok(JSON.parse(selector.with.checks)["restream-local"]);
    const restream = workflow.jobs["restream-local-checks"];
    assert.ok(restream.needs.includes("browser-job-plan"));
    assert.ok(restream.if.includes("needs.browser-job-plan.result != 'success' || needs.browser-job-plan.outputs.restream-waived != 'true'"));
    const build = workflow.jobs["build-web"];
    assert.ok(build.if.includes("needs.restream-local-checks.result == 'success'"));
    assert.ok(build.if.includes("needs.restream-local-checks.result == 'skipped'"));
    assert.ok(build.if.includes("needs.browser-job-plan.result == 'success'"));
    assert.ok(build.if.includes("needs.browser-job-plan.outputs.restream-waived == 'true'"));
    for (const job of build.needs.filter((name: string) => name !== "browser-job-plan")) {
      assert.ok(build.if.includes(`needs.${job}.result == 'success'`), job);
    }
  });
  it("requires real current-branch claim coverage on a local backend without exposing keys to forks", () => {
    assert.equal(workflow.jobs["playwright-data-flow"]["timeout-minutes"], 45);
    const steps = workflow.jobs["playwright-data-flow"].steps;
    const audioPrepare = steps.findIndex((step: { name?: string }) => step.name === "Prepare local browser audio backend");
    const media = steps.findIndex((step: { name?: string }) => step.name === "Run isolated composed media acceptance");
    const audioCleanup = steps.findIndex((step: { name?: string }) => step.name === "Stop job-owned browser audio backend");
    assert.ok(audioPrepare >= 0 && audioPrepare < media && audioCleanup > media);
    assert.equal(steps[media].if, "matrix.part == 'media'");
    assert.equal(steps[audioPrepare].if, steps[media].if);
    assert.equal(steps[audioCleanup].if, "always() && matrix.part == 'media'");
    const claim = steps.find((step: { id?: string }) => step.id === "claim-auth");
    assert.ok(claim, "The current-branch signed-in claim regression must have a CI execution target");
    assert.equal(claim.if, "startsWith(matrix.part, '1/') && needs.visual-selection.outputs.claimAuth == 'true' && github.event.pull_request.head.repo.fork == false");
    assert.equal(claim.env.PLAYWRIGHT_BASE_URL, undefined, "Do not route the new contract to stale hosted staging");
    assert.equal(claim.env.VRDEX_ENABLE_E2E_CLERK_AUTH, "true");
    assert.equal(claim.env.VRDEX_ENABLE_E2E_AUTH_HELPERS, "true");
    assert.equal(claim.env.VRDEX_ENABLE_E2E_ADAPTER_HELPERS, "true");
    assert.equal(claim.env.NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY, "${{ secrets.VRDEX_HOSTED_E2E_CLERK_PUBLISHABLE_KEY }}");
    assert.equal(claim.env.CLERK_SECRET_KEY, "${{ secrets.VRDEX_HOSTED_E2E_CLERK_SECRET_KEY }}");
    assert.equal(claim.env.CLERK_JWT_ISSUER_DOMAIN, "${{ vars.VRDEX_STAGING_CLERK_JWT_ISSUER_DOMAIN }}");
    assert.ok(claim.run.includes("check-clerk-issuer-match.mjs"));
    assert.ok(claim.run.includes("auth-claim.flow.spec.ts"));
    assert.ok(steps.indexOf(claim) < steps.findIndex((step: { id?: string }) => step.id === "flow"), "Run narrow auth before the broad suite consumes the job budget");
    assert.ok(claim.run.includes("stats.expected !== 2") && claim.run.includes("stats.skipped !== 0"), "Skipped coverage must fail");
    assert.ok(claim.run.includes("club-invitation.flow.spec.ts"));
    assert.equal(claim.env.VRDEX_E2E_CLUB_INVITATIONS, "true");
    assert.equal(claim.env.VRDEX_E2E_HOST_ACCESS, "true");
    const upload = steps.find((step: { id?: string }) => step.id === "upload");
    assert.ok(upload.with.path.includes(claim.env.PLAYWRIGHT_OUTPUT_DIR));
    assert.ok(upload.with.path.includes(claim.env.PLAYWRIGHT_HTML_REPORT_DIR));
  });
  it("applies area waivers only to the selected mutation-backed Playwright invocation", () => {
    const selector = workflow.jobs["ci-selector"];
    const areas = Object.keys(JSON.parse(selector.with.checks)).filter(key => key.startsWith("flow-"));
    const { FLOW_AREA_SPECS } = createRequire(import.meta.url)("../../.github/scripts/ci-scopes.cjs");
    assert.deepEqual(areas.sort(), Object.keys(FLOW_AREA_SPECS).sort());
    const dataFlow = workflow.jobs["playwright-data-flow"];
    assert.equal(dataFlow.strategy["fail-fast"], false);
    assert.equal(dataFlow.strategy.matrix.include, "${{ fromJSON(needs.browser-job-plan.outputs.flow-plan).parts }}");
    assert.ok(dataFlow.if.includes("!cancelled()"));
    const planner = workflow.jobs["browser-job-plan"];
    assert.equal(planner.outputs["flow-plan"], "${{ steps.plan.outputs.flow-plan }}");
    const plan = planner.steps.find((step: { id?: string }) => step.id === "plan");
    assert.ok(plan.env.LUNA_SKIPS.includes("needs.ci-selector.result == 'success'"));
    assert.equal(plan.env.FLOW_PATTERN, "${{ needs.visual-selection.outputs.flowPattern }}");
    assert.equal(plan.env.MEDIA, "${{ needs.visual-selection.outputs.media }}");
    const flow = dataFlow.steps.find((step: { id?: string }) => step.id === "flow");
    assert.equal(flow.if, "matrix.part != 'media'");
    assert.equal(flow.env.CI_FLOW_PATTERN, "${{ fromJSON(needs.browser-job-plan.outputs.flow-plan).pattern }}");
    assert.equal(flow.env.CI_SHARD, "${{ matrix.part }}");
    assert.ok(flow.run.includes('--workers=1 --shard="$CI_SHARD"'));
    const upload = dataFlow.steps.find((step: { id?: string }) => step.id === "upload");
    assert.match(upload.with.name, /matrix\.artifact/);
    assert.match(upload.with.name, /steps\.evidence\.outcome/);
    assert.ok(workflow.jobs["pr-verification-report"].needs.includes("playwright-data-flow"));
  });
  it("overlaps local browser checks with the web build and still requires all results", () => {
    assert.ok(!workflow.jobs["playwright-public-smoke"].needs.includes("build-web"));
    const flow = workflow.jobs["playwright-data-flow"];
    assert.deepEqual(flow.needs, ["lint-web", "verify-api-mcp", "verify-backend-local", "visual-selection", "browser-job-plan"]);
    assert.ok(!flow.if.includes("needs.build-web"));
    for (const job of ["build-web", "playwright-public-smoke", "playwright-data-flow"]) {
      assert.ok(workflow.jobs["pr-verification-report"].needs.includes(job));
    }
  });
  it("keeps existing functional diagnostic captures independent of review selection", () => {
    for (const name of ["playwright-public-smoke", "playwright-data-flow", "broadcast-native-acceptance", "playwright-hosted-data-flow"]) {
      assert.equal(workflow.jobs[name].env?.PLAYWRIGHT_CAPTURE_SCREENSHOTS, undefined, name);
    }
  });
  it("executes removal, selection and report contracts after Linux core dependencies are installed", () => {
    const steps = workflow.jobs["verify-api-mcp"].steps;
    const install = steps.findIndex((step: { name?: string }) => step.name === "Install dependencies");
    const contracts = steps.findIndex((step: { run?: string }) => step.run?.includes("visual-label-removal.test.cjs"));
    assert.ok(install >= 0 && contracts > install, "trusted removal handler contracts must execute with yaml installed");
    for (const file of ["visual-ci.test.cjs", "pr-verification-report.test.cjs", "visual-label-removal.test.cjs"]) {
      assert.ok(steps[contracts].run.includes(file));
    }
  });
  it("keeps every web-source script contract in the cheap baseline subset", async () => {
    const scripts = JSON.parse(readFileSync("package.json", "utf8")).scripts;
    const subset = scripts["test:scripts:web"];
    const { focusedCiWiring, focusedScriptWaiverInputs } = await import("../../.github/scripts/ci-scopes.cjs");
    for (const file of focusedScriptWaiverInputs) assert.ok(subset.split(" ").includes(file), file);
    const files = (await readdir("tests/scripts", { recursive: true })).map(file => file.replaceAll("\\", "/")).filter(file => /\.test\.(?:ts|mjs)$/.test(file));
    for (const file of files) {
      const source = await readFile(`tests/scripts/${file}`, "utf8");
      if (source.includes("apps/web") || [...focusedCiWiring].some(path => source.includes(path))) {
        assert.ok(subset.split(" ").includes(`tests/scripts/${file}`), file);
      }
    }
    const api = workflow.jobs["verify-api-mcp"];
    const broad = workflow.jobs["verify-script-contracts"];
    const checks = JSON.parse(workflow.jobs["ci-selector"].with.checks);
    const { SCRIPT_TEST_AREAS } = createRequire(import.meta.url)("../../.github/scripts/ci-scopes.cjs");
    assert.ok(checks["broad-script-contracts"]);
    assert.deepEqual(Object.keys(checks).filter(id => id.startsWith("scripts-")).sort(), Object.keys(SCRIPT_TEST_AREAS).sort());
    assert.equal(api.needs, "visual-selection");
    assert.equal(api.steps.find((step: { name?: string }) => step.name === "Verify web source contracts").run, "pnpm test:scripts:web");
    assert.deepEqual(broad.needs, ["visual-selection", "browser-job-plan"]);
    assert.equal(broad.if, "${{ !cancelled() }}");
    assert.equal(broad.env.RUN_BROAD_SCRIPTS, "${{ needs.visual-selection.outputs.scripts == 'true' && (needs.browser-job-plan.result != 'success' || needs.browser-job-plan.outputs.scripts-waived != 'true') }}");
    assert.equal(broad.outputs["broad-scripts-result"], "${{ steps.broad-contracts.outcome }}");
    assert.equal(broad.steps.find((step: { id?: string }) => step.id === "broad-contracts").if, "env.RUN_BROAD_SCRIPTS == 'true'");
    assert.ok(workflow.jobs["pr-verification-report"].needs.includes("verify-script-contracts"));
    assert.ok(!workflow.jobs["build-web"].needs.includes("verify-script-contracts"));
    assert.equal(workflow.env.CONVEX_LOCAL_BACKEND_VERSION, workflow.jobs["verify-backend-local"].env.CONVEX_LOCAL_BACKEND_VERSION);
  });

  it("broadcast rehearsal uses the shared job selection and pins the compatible backend", () => {
    const job = workflow.jobs["broadcast-native-acceptance"];
    assert.equal(job.env.CONVEX_LOCAL_BACKEND_VERSION, workflow.jobs["verify-backend-local"].env.CONVEX_LOCAL_BACKEND_VERSION);
    assert.match(job.if, /contains\(fromJSON\(needs.visual-selection.outputs.jobs/);
    assert.doesNotMatch(JSON.stringify(job.steps), /--broadcast|steps\.changes/);
    assert.equal(job.steps.find((step: { name?: string }) => step.name === "Upload candidate broadcast evidence").if, "always()");
  });

  it("either selector removal uses trusted inline code and cannot launch the app pipeline", () => {
    const optOut = parseYaml(readFileSync(".github/workflows/visual-evidence-opt-out.yml", "utf8"));
    assert.deepEqual(optOut.on.pull_request_target.types, ["unlabeled"]);
    const job = optOut.jobs["invalidate-evidence"];
    assert.ok(job.if.includes("ci:browsers")); assert.ok(job.if.includes("ci:visuals"));
    assert.equal(job.steps.length, 1);
    assert.equal(job.steps[0].uses, "actions/github-script@v9");
    assert.equal(job.concurrency.group, workflow.jobs["pr-verification-report"].concurrency.group);
    assert.doesNotMatch(JSON.stringify(job), /actions\/checkout|workflow_dispatch|createWorkflowDispatch/);
  });
});

it("baseline runs credential-free relay package and Terraform mock verification", () => {
  const workflow = parseYaml(readFileSync(".github/workflows/baseline-checks.yml","utf8"));
  const steps = workflow.jobs["verify-api-mcp"].steps;
  const mediaSteps = workflow.jobs["verify-script-contracts"].steps;
  const mediaCommands = mediaSteps.map((step: {run?: string}) => step.run ?? "").join("\n");
  const commands = steps.map((step: {run?: string}) => step.run ?? "").join("\n");
  assert.match(mediaCommands,/pnpm --filter @vrdex\/media-relay typecheck/);
  assert.match(mediaCommands,/pnpm --filter @vrdex\/media-relay test/);
  assert.match(commands,/terraform -chdir=infra\/terraform\/media-relay init -backend=false/);
  assert.match(commands,/terraform -chdir=infra\/terraform\/media-relay validate/);
  assert.match(commands,/terraform -chdir=infra\/terraform\/media-relay test/);
  assert.doesNotMatch(JSON.stringify([...steps, ...mediaSteps]),/configure-aws-credentials|secrets\.|terraform[^\n]*(?: apply| plan )/);
  assert.equal(workflow.permissions.contents,"read");
  assert.match(readFileSync("infra/terraform/media-relay/tests/relay.tftest.hcl","utf8"),/mock_provider "aws"/);
});

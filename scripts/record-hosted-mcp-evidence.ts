import { nonEmpty } from "./lib/mcp-smoke-options";
import { applyEvidenceArguments, assertConcreteValue, evidenceDefaults, updateEvidence, writeMatrix } from "./lib/mcp-smoke-record";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

import {
  type HostedReadinessStatus, type SmokeMatrix,
  hostedEvidenceTargetPattern, pendingHostedEvidencePattern, sensitiveEvidencePattern, hostedDataBackedEvidenceTerms
} from "./lib/mcp-smoke-matrix";

type RecordOptions = {
  checkId: string;
  dryRun: boolean;
  environment?: string;
  evidence?: string;
  lastRunAt: string;
  matrixPath: string;
  notes?: string;
  readinessMode?: string;
  status: HostedReadinessStatus;
  targetEnvironment?: string | null;
};

const allowedStatuses = new Set<HostedReadinessStatus>(["fail", "pass", "pending"]);
const knownHostedChecks = new Set([
  "hosted-data-backed-anonymous-read",
  "hosted-dynamic-client-registration",
  "hosted-client-id-metadata-document",
]);

function assertSanitizedEvidence(value: string, label: string) {
  assertConcreteValue(value, label);
  assert.doesNotMatch(value, sensitiveEvidencePattern, `${label} appears to contain a token, secret, or authorization header.`);
}

function assertHostedDataBackedEvidence(value: string, label: string) {
  for (const term of hostedDataBackedEvidenceTerms) {
    assert.match(
      value,
      new RegExp(`\\b${term}\\b`, "i"),
      `${label} must mention ${term} evidence from the hosted data-backed smoke.`,
    );
  }
}

function parseArgs(argv: string[]): RecordOptions {
  const options: Partial<RecordOptions> = evidenceDefaults();

  applyEvidenceArguments(argv, options, allowedStatuses);

  assert.equal(typeof options.checkId, "string", "--check is required.");
  assert.equal(typeof options.status, "string", "--status is required.");

  return options as RecordOptions;
}

function validateStatusUpdate(options: RecordOptions) {
  assert.equal(knownHostedChecks.has(options.checkId), true, `Unknown hosted MCP evidence check: ${options.checkId}`);

  if (options.status === "pass" || options.status === "fail") {
    const environment = nonEmpty(options.environment);
    const evidence = nonEmpty(options.evidence);

    assert.ok(environment, "--environment is required for pass or fail.");
    assert.ok(evidence, "--evidence is required for pass or fail.");
    assertConcreteValue(environment, "--environment");
    assertSanitizedEvidence(evidence, "--evidence");
  }

  if (options.status === "pass") {
    assert.ok(
      options.targetEnvironment !== undefined,
      "--target-environment is required when recording hosted MCP evidence as pass.",
    );

    const target = nonEmpty(options.targetEnvironment ?? undefined) ?? "";

    assertConcreteValue(target, "--target-environment");
    assert.match(
      target,
      hostedEvidenceTargetPattern,
      "--target-environment for a hosted pass must name a same-branch, staging, production-like, or production target.",
    );
    assert.doesNotMatch(
      target,
      pendingHostedEvidencePattern,
      "--target-environment for a hosted pass must not describe pending, skipped, unavailable, or non-data-backed evidence.",
    );

    if (options.checkId === "hosted-data-backed-anonymous-read") {
      assertHostedDataBackedEvidence(
        options.evidence ?? "",
        "--evidence for hosted-data-backed-anonymous-read pass",
      );
    }
  }
}

function applyStatusUpdate(matrix: SmokeMatrix, options: RecordOptions) {
  validateStatusUpdate(options);

  const hostedReadiness = matrix.hostedReadiness;

  assert.ok(hostedReadiness, "Matrix is missing hostedReadiness.");
  assert.equal(Array.isArray(hostedReadiness.checks), true, "Matrix hostedReadiness.checks must be an array.");

  const check = hostedReadiness.checks.find((entry) => entry.id === options.checkId);

  assert.ok(check, `Unknown hosted MCP evidence check in matrix: ${options.checkId}`);

  check.status = options.status;

  updateEvidence(matrix, check, "evidence", options);

  return check;
}

async function main() {
  const options = parseArgs(process.argv.slice(2));
  const raw = await readFile(options.matrixPath, "utf8");
  const matrix = JSON.parse(raw) as SmokeMatrix;
  const check = applyStatusUpdate(matrix, options);
  await writeMatrix(matrix, options, `Recorded hosted MCP evidence ${check.id}: ${check.status}`);
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : error);
  process.exit(1);
});

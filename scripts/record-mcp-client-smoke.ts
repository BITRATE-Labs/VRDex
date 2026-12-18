import { nonEmpty } from "./lib/mcp-smoke-options";
import { applyEvidenceArguments, assertConcreteValue, evidenceDefaults, updateEvidence, writeMatrix } from "./lib/mcp-smoke-record";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

import {
  type ManualStatus, type SmokeCheck, type SmokeMatrix,
  hostedEvidenceTargetPattern, pendingHostedEvidencePattern, sensitiveEvidencePattern,
} from "./lib/mcp-smoke-matrix";

type RecordOptions = {
  checkId?: string;
  clientId?: string;
  dryRun: boolean;
  environment?: string;
  evidence?: string;
  evidenceFile?: string;
  lastRunAt: string;
  matrixPath: string;
  notes?: string;
  readinessMode?: string;
  status?: ManualStatus;
  targetEnvironment?: string | null;
};

type ResolvedRecordOptions = RecordOptions & {
  checkId: string;
  clientId: string;
  status: ManualStatus;
};

const allowedStatuses = new Set<ManualStatus>(["fail", "not_applicable", "pass", "pending"]);
const generatedEvidenceSummaryPattern = /^replace this paragraph\b/i;
function parseArgs(argv: string[]): RecordOptions {
  const options: Partial<RecordOptions> = evidenceDefaults();

  applyEvidenceArguments(argv, options, allowedStatuses, {
    "--client": (value) => { options.clientId = value; },
    "--evidence-file": (value) => { options.evidenceFile = value; },
  });

  return options as RecordOptions;
}

function fieldLine(raw: string, label: string) {
  const prefix = `${label}:`;
  const line = raw
    .split(/\r?\n/)
    .find((candidate) => candidate.toLowerCase().startsWith(prefix.toLowerCase()));

  return nonEmpty(line?.slice(prefix.length));
}

function normalizeEvidenceStatus(value: string | undefined, filePath: string) {
  if (value === undefined) {
    throw new Error(`${filePath} is missing a Status line.`);
  }

  if (/^pass\b/i.test(value)) {
    return "pass" as const;
  }

  if (/^fail\b/i.test(value)) {
    return "fail" as const;
  }

  if (/^pending\b/i.test(value)) {
    return "pending" as const;
  }

  if (/^not[_ -]?applicable\b/i.test(value)) {
    return "not_applicable" as const;
  }

  throw new Error(`${filePath} has unsupported Status value: ${value}`);
}

function sectionText(raw: string, heading: string) {
  const lines = raw.split(/\r?\n/);
  const headingLine = `## ${heading}`.toLowerCase();
  const start = lines.findIndex((line) => line.trim().toLowerCase() === headingLine);

  if (start === -1) {
    return undefined;
  }

  const body: string[] = [];

  for (let index = start + 1; index < lines.length; index += 1) {
    const line = lines[index];

    if (/^##\s+/.test(line)) {
      break;
    }

    body.push(line);
  }

  return nonEmpty(body.join("\n"));
}

function compactEvidenceSummary(value: string, filePath: string) {
  const summary = value
    .replaceAll(/\r?\n/g, " ")
    .replaceAll(/\s+/g, " ")
    .trim();

  assert.ok(summary, `${filePath} Sanitized Evidence Summary must not be empty.`);
  assert.doesNotMatch(
    summary,
    generatedEvidenceSummaryPattern,
    `${filePath} Sanitized Evidence Summary still contains the generated placeholder text.`,
  );
  assertConcreteValue(summary, `${filePath} Sanitized Evidence Summary`);
  assert.doesNotMatch(
    summary,
    sensitiveEvidencePattern,
    `${filePath} Sanitized Evidence Summary appears to contain a token, secret, or authorization header.`,
  );

  return summary;
}

function checkWorksheetArguments(options: RecordOptions, rowMatch: RegExpExecArray, status: ManualStatus) {
  if (options.clientId !== undefined) {
    assert.equal(options.clientId, rowMatch[1], "--client does not match evidence file Matrix row.");
  }

  if (options.checkId !== undefined) {
    assert.equal(options.checkId, rowMatch[2], "--check does not match evidence file Matrix row.");
  }

  if (options.status !== undefined) {
    assert.equal(options.status, status, "--status does not match evidence file Status.");
  }
}

function verifyWorksheetFields(
  evidenceFile: string,
  status: ManualStatus,
  environment: string | undefined,
  evidence: string | undefined,
) {
  if (status === "pending") {
    throw new Error(`${evidenceFile} is still pending; update Status after running the real client smoke.`);
  }

  if (status === "pass" || status === "fail") {
    assert.ok(environment, `${evidenceFile} is missing Environment.`);
    assert.ok(evidence, `${evidenceFile} is missing Sanitized Evidence Summary.`);
  }
}

async function applyEvidenceFile(options: RecordOptions) {
  if (options.evidenceFile === undefined) {
    return options;
  }

  const raw = await readFile(options.evidenceFile, "utf8");
  const status = normalizeEvidenceStatus(fieldLine(raw, "Status"), options.evidenceFile);
  const row = fieldLine(raw, "Matrix row");
  const environment = fieldLine(raw, "Environment");
  const targetEnvironment = fieldLine(raw, "Target environment");
  const evidence = sectionText(raw, "Sanitized Evidence Summary");

  assert.ok(row, `${options.evidenceFile} is missing Matrix row.`);

  const rowMatch = /^([^/]+)\/(.+)$/.exec(row);

  assert.ok(rowMatch, `${options.evidenceFile} Matrix row must be formatted as client/check.`);

  checkWorksheetArguments(options, rowMatch, status);
  verifyWorksheetFields(options.evidenceFile, status, environment, evidence);

  const evidenceSummary = evidence === undefined ? undefined : compactEvidenceSummary(evidence, options.evidenceFile);
  const resolved: RecordOptions = {
    ...options,
    checkId: options.checkId ?? rowMatch[2],
    clientId: options.clientId ?? rowMatch[1],
    environment: options.environment ?? environment,
    evidence: options.evidence ?? evidenceSummary,
    status: options.status ?? status,
  };

  if (
    options.targetEnvironment === undefined
    && targetEnvironment !== undefined
    && !/^not applicable\b/i.test(targetEnvironment)
  ) {
    resolved.targetEnvironment = targetEnvironment;
  }

  return resolved;
}

function resolveOptions(options: RecordOptions): ResolvedRecordOptions {
  assert.equal(typeof options.clientId, "string", "--client or --evidence-file Matrix row is required.");
  assert.equal(typeof options.checkId, "string", "--check or --evidence-file Matrix row is required.");
  assert.equal(typeof options.status, "string", "--status or --evidence-file Status is required.");

  return options as ResolvedRecordOptions;
}

function validateStatusUpdate(check: SmokeCheck, options: ResolvedRecordOptions) {
  if (check.requiredForExternalReadiness) {
    assert.notEqual(
      options.status,
      "not_applicable",
      `${options.clientId}/${options.checkId} cannot be not_applicable when required for external readiness.`,
    );
  }

  if (options.status === "pass" || options.status === "fail") {
    const environment = nonEmpty(options.environment);
    const evidence = nonEmpty(options.evidence);

    assert.ok(environment, "--environment is required for pass or fail.");
    assert.ok(evidence, "--evidence is required for pass or fail.");
    assertConcreteValue(environment, "--environment");
    assertConcreteValue(evidence, "--evidence");
  }

  if (
    options.status === "pass" &&
    check.requiredForExternalReadiness &&
    check.surface.startsWith("hosted_http")
  ) {
    assert.ok(
      options.targetEnvironment !== undefined,
      "--target-environment is required when recording a required hosted MCP row as pass.",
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
  }

  if (options.status === "not_applicable") {
    assert.ok(nonEmpty(options.notes), "--notes is required for not_applicable.");
  }
}

function applyStatusUpdate(matrix: SmokeMatrix, options: ResolvedRecordOptions) {
  const client = matrix.clients.find((entry) => entry.id === options.clientId);
  assert.ok(client, `Unknown client: ${options.clientId}`);

  const check = client.checks.find((entry) => entry.id === options.checkId);
  assert.ok(check, `Unknown check for ${options.clientId}: ${options.checkId}`);
  validateStatusUpdate(check, options);

  check.manualStatus = options.status;

  updateEvidence(matrix, check, "manualEvidence", options);

  return { check, client };
}

async function main() {
  const options = resolveOptions(await applyEvidenceFile(parseArgs(process.argv.slice(2))));
  const raw = await readFile(options.matrixPath, "utf8");
  const matrix = JSON.parse(raw) as SmokeMatrix;
  const { check, client } = applyStatusUpdate(matrix, options);
  await writeMatrix(matrix, options, `Recorded ${client.name} / ${check.id}: ${check.manualStatus}`);
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : error);
  process.exit(1);
});

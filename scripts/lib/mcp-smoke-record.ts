import assert from "node:assert/strict";
import { writeFile } from "node:fs/promises";
import type { HostedReadinessCheck, SmokeCheck, SmokeMatrix } from "./mcp-smoke-matrix";
import { applySmokeArguments, nonEmpty, requiredValue } from "./mcp-smoke-options";

const placeholderPattern = /<[^>]+>/;

export function todayUtc() {
  return new Date().toISOString().slice(0, 10);
}

export function assertConcreteValue(value: string, label: string) {
  assert.doesNotMatch(value, placeholderPattern, `${label} must be concrete and must not contain <placeholder> text.`);
}

export function evidenceDefaults() {
  return {
    dryRun: false,
    lastRunAt: todayUtc(),
    matrixPath: process.env.VRDEX_MCP_CLIENT_MATRIX_PATH?.trim()
      || "docs/developers/mcp-client-smoke-results.json",
  };
}

type EvidenceRecord<Status extends string> = {
  dryRun?: boolean;
  checkId?: string;
  environment?: string;
  evidence?: string;
  lastRunAt?: string;
  matrixPath?: string;
  notes?: string;
  readinessMode?: string;
  status?: Status;
  targetEnvironment?: string | null;
};

export function applyEvidenceArguments<Status extends string>(
  argv: string[],
  options: EvidenceRecord<Status>,
  allowedStatuses: ReadonlySet<Status>,
  additional: Record<string, (value: string) => void> = {},
) {
  applySmokeArguments(argv, {
    readValue: requiredValue,
    flags: { "--dry-run": () => { options.dryRun = true; } },
    values: {
      "--check": (value) => { options.checkId = value; },
      "--environment": (value) => { options.environment = value; },
      "--evidence": (value) => { options.evidence = value; },
      "--last-run-at": (value) => { options.lastRunAt = value; },
      "--matrix": (value) => { options.matrixPath = value; },
      "--notes": (value) => { options.notes = value; },
      "--readiness-mode": (value) => { options.readinessMode = value; },
      "--status": (status) => {
        assert.equal(allowedStatuses.has(status as Status), true, `Unsupported status: ${status}`);
        options.status = status as Status;
      },
      "--target-environment": (value) => { options.targetEnvironment = value === "null" ? null : value; },
      ...additional,
    },
  });
  assert.equal(typeof options.matrixPath, "string", "--matrix or VRDEX_MCP_CLIENT_MATRIX_PATH is required.");
  assert.equal(typeof options.lastRunAt, "string", "--last-run-at must be a string.");
}

type EvidenceRow = Pick<SmokeCheck, "environment" | "lastRunAt" | "notes" | "manualEvidence">
  & Pick<HostedReadinessCheck, "evidence">;

export function updateEvidence(
  matrix: Pick<SmokeMatrix, "lastReviewed" | "readinessMode" | "targetEnvironment">,
  check: EvidenceRow,
  evidenceField: "manualEvidence" | "evidence",
  options: EvidenceRecord<string>,
) {
  if (options.status === "pass" || options.status === "fail") {
    check.environment = nonEmpty(options.environment);
    check[evidenceField] = nonEmpty(options.evidence);
    check.lastRunAt = nonEmpty(options.lastRunAt);
  } else {
    delete check.environment;
    delete check[evidenceField];
    delete check.lastRunAt;
  }

  const notes = nonEmpty(options.notes);
  if (notes !== undefined) {
    check.notes = notes;
  }

  if (options.targetEnvironment !== undefined) {
    matrix.targetEnvironment = options.targetEnvironment === null ? null : nonEmpty(options.targetEnvironment) ?? null;
  }

  if (options.readinessMode !== undefined) {
    const readinessMode = nonEmpty(options.readinessMode);

    assert.ok(readinessMode, "--readiness-mode must not be empty.");
    matrix.readinessMode = readinessMode;
  }

  matrix.lastReviewed = todayUtc();
}

export async function writeMatrix(
  matrix: unknown,
  options: { dryRun: boolean; matrixPath: string },
  summary: string,
) {
  const output = `${JSON.stringify(matrix, null, 2)}\n`;

  if (options.dryRun) {
    process.stdout.write(output);
  } else {
    await writeFile(options.matrixPath, output, "utf8");
  }

  console.log(
    [
      summary,
      `Matrix: ${options.matrixPath}`,
      options.dryRun ? "Dry run only; no file was written." : "File updated.",
    ].join("\n"),
  );
}

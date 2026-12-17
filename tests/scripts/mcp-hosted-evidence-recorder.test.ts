import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFile } from "node:fs/promises";
import { describe, it } from "node:test";
import { matrixCopies, type SmokeMatrix } from "./_mcp-matrix";

const writeMatrixCopy = matrixCopies("vrdex-mcp-hosted-evidence-");

function runRecorder(args: string[]) {
  return spawnSync(
    process.execPath,
    ["--import", "tsx", "scripts/record-hosted-mcp-evidence.ts", ...args],
    {
      cwd: process.cwd(),
      encoding: "utf8",
    },
  );
}

function recordPass(path: string, target: string, evidence: string) {
  return runRecorder([
    "--matrix", path, "--check", "hosted-data-backed-anonymous-read", "--status", "pass",
    "--target-environment", target,
    "--environment", "GitHub Actions / hosted MCP smoke",
    "--evidence", evidence,
  ]);
}

describe("hosted MCP evidence recorder", () => {
  it("records a production-like hosted readiness pass with required evidence", async (t) => {
    const { path } = await writeMatrixCopy(t, "record-pass");

    const result = runRecorder([
      "--matrix",
      path,
      "--check",
      "hosted-data-backed-anonymous-read",
      "--status",
      "pass",
      "--target-environment",
      "production-like staging https://staging.vrdex.net/mcp",
      "--environment",
      "GitHub Actions / hosted MCP smoke",
      "--evidence",
      "https://github.com/BASIC-BIT/VRDex/actions/runs/example passed vrdex_search plus search and fetch",
      "--last-run-at",
      "2026-07-06",
    ]);

    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stdout, /Recorded hosted MCP evidence hosted-data-backed-anonymous-read: pass/);

    const matrix = JSON.parse(await readFile(path, "utf8")) as SmokeMatrix;
    const check = matrix.hostedReadiness.checks.find((entry) => entry.id === "hosted-data-backed-anonymous-read");

    assert.equal(matrix.targetEnvironment, "production-like staging https://staging.vrdex.net/mcp");
    assert.equal(check?.status, "pass");
    assert.equal(check?.environment, "GitHub Actions / hosted MCP smoke");
    assert.equal(
      check?.evidence,
      "https://github.com/BASIC-BIT/VRDex/actions/runs/example passed vrdex_search plus search and fetch",
    );
    assert.equal(check?.lastRunAt, "2026-07-06");
  });

  it("rejects hosted readiness passes that still describe unavailable backend evidence", async (t) => {
    const { path } = await writeMatrixCopy(t, "reject-pending-target", (matrix) => {
      const check = matrix.hostedReadiness.checks.find((entry) => entry.id === "hosted-dynamic-client-registration");

      assert.ok(check);
      check.status = "pending";
      delete check.environment;
      delete check.evidence;
      delete check.lastRunAt;
    });

    const result = runRecorder([
      "--matrix",
      path,
      "--check",
      "hosted-dynamic-client-registration",
      "--status",
      "pass",
      "--target-environment",
      "same-branch preview unavailable because Convex deployment was skipped",
      "--environment",
      "GitHub Actions / hosted MCP smoke",
      "--evidence",
      "https://github.com/BASIC-BIT/VRDex/actions/runs/example",
    ]);

    assert.notEqual(result.status, 0);
    assert.match(
      result.stderr,
      /target-environment for a hosted pass must not describe pending, skipped, unavailable, or non-data-backed evidence/i,
    );

    const matrix = JSON.parse(await readFile(path, "utf8")) as SmokeMatrix;
    const check = matrix.hostedReadiness.checks.find((entry) => entry.id === "hosted-dynamic-client-registration");

    assert.equal(check?.status, "pending");
  });

  it("rejects hosted data-backed passes without search and fetch evidence", async (t) => {
    const { path } = await writeMatrixCopy(t, "reject-stale-data-backed-evidence");

    const result = runRecorder([
      "--matrix",
      path,
      "--check",
      "hosted-data-backed-anonymous-read",
      "--status",
      "pass",
      "--target-environment",
      "production-like staging https://staging.vrdex.net/mcp",
      "--environment",
      "GitHub Actions / hosted MCP smoke",
      "--evidence",
      "corepack pnpm smoke:mcp-compat passed hosted data-backed anonymous vrdex_search and search only",
    ]);

    assert.notEqual(result.status, 0);
    assert.match(
      result.stderr,
      /--evidence for hosted-data-backed-anonymous-read pass must mention fetch evidence/,
    );
  });

  it("rejects placeholder evidence for hosted readiness pass rows", async (t) => {
    const { path } = await writeMatrixCopy(t, "reject-placeholder-evidence");

    const result = recordPass(
      path,
      "production-like staging https://staging.vrdex.net/mcp",
      "<sanitized workflow link or command output>",
    );

    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /--evidence must be concrete/);
  });

  it("rejects token-shaped evidence for hosted readiness pass rows", async (t) => {
    const { path } = await writeMatrixCopy(t, "reject-sensitive-evidence");

    const result = recordPass(
      path,
      "production-like staging https://staging.vrdex.net/mcp",
      "workflow included Authorization: Bearer vrdx_mcp_token_abcdefghijklmnopqrstuvwxyz",
    );

    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /--evidence appears to contain a token, secret, or authorization header/);
  });

  it("rejects placeholder target environments for hosted readiness pass rows", async (t) => {
    const { path } = await writeMatrixCopy(t, "reject-placeholder-target");

    const result = recordPass(
      path,
      "<same-branch Convex preview / staging / production-like target>",
      "https://github.com/BASIC-BIT/VRDex/actions/runs/example",
    );

    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /--target-environment must be concrete/);
  });
});

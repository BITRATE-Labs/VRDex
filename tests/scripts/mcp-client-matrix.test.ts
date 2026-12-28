import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { describe, it } from "node:test";
import { matrixCopies, type SmokeMatrix, removeLocalStdioCoverage } from "./_mcp-matrix";

const writeMatrixCopy = matrixCopies("vrdex-mcp-matrix-");

function runMatrixCheck(path: string, env: NodeJS.ProcessEnv = {}) {
  return spawnSync(
    process.execPath,
    ["--import", "tsx", "scripts/check-mcp-client-matrix.ts"],
    {
      cwd: process.cwd(),
      encoding: "utf8",
      env: {
        ...process.env,
        VRDEX_MCP_CLIENT_MATRIX_PATH: path,
        ...env,
      },
    },
  );
}

function markHostedInspectorPass(matrix: SmokeMatrix) {
  const client = matrix.clients.find((entry) => entry.id === "mcp-inspector");
  assert.ok(client, "mcp-inspector client row must exist");

  const check = client.checks.find((entry) => entry.id === "hosted-anonymous-read");
  assert.ok(check, "mcp-inspector hosted-anonymous-read row must exist");

  check.manualStatus = "pass";
  check.environment = "Windows / MCP Inspector CLI / hosted HTTP";
  check.manualEvidence = "sanitized hosted data-backed search evidence";
  check.lastRunAt = "2026-07-06";
  return check;
}

function markHostedReadinessPass(matrix: SmokeMatrix, checkId: string) {
  const check = matrix.hostedReadiness?.checks.find((entry) => entry.id === checkId);

  assert.ok(check, `${checkId} hosted readiness row must exist`);

  check.status = "pass";
  check.environment = "GitHub Actions / deployed hosted MCP smoke";
  check.evidence = "sanitized hosted smoke evidence: vrdex_search returned data, search returned an id, and fetch returned document text";
  check.lastRunAt = "2026-07-06";
  return check;
}

function resetHostedClientPasses(matrix: SmokeMatrix) {
  for (const client of matrix.clients) {
    for (const check of client.checks) {
      if (check.surface.startsWith("hosted_http") && check.manualStatus === "pass") {
        check.manualStatus = "pending";
        delete check.environment;
        delete check.manualEvidence;
        delete check.lastRunAt;
      }
    }
  }
}

describe("MCP client matrix verifier", () => {
  it("rejects hosted pass rows when the target still describes pending preview evidence", async (t) => {
    const { path } = await writeMatrixCopy(t, "pending-hosted-target", (matrix) => {
      matrix.targetEnvironment = "PR preview transport smoke; same-branch backend pending";
      markHostedInspectorPass(matrix);
    });

    const result = runMatrixCheck(path);

    assert.notEqual(result.status, 0);
    assert.match(
      result.stderr,
      /hosted pass targetEnvironment must not describe pending/i,
    );
  });

  it("accepts hosted pass rows when the target names production-like backing evidence", async (t) => {
    const { path } = await writeMatrixCopy(t, "production-like-hosted-target", (matrix) => {
      matrix.targetEnvironment = "production-like staging https://staging.vrdex.net/mcp";
      markHostedInspectorPass(matrix);
    });

    const result = runMatrixCheck(path);

    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stdout, /MCP Inspector/);
  });

  it("rejects hosted readiness pass rows when the target still describes pending preview evidence", async (t) => {
    const { path } = await writeMatrixCopy(t, "pending-hosted-readiness-target", (matrix) => {
      matrix.targetEnvironment = "same-branch preview transport smoke; Convex preview backend unavailable";
      resetHostedClientPasses(matrix);
      markHostedReadinessPass(matrix, "hosted-data-backed-anonymous-read");
    });

    const result = runMatrixCheck(path);

    assert.notEqual(result.status, 0);
    assert.match(
      result.stderr,
      /hostedReadiness\/hosted-data-backed-anonymous-read pass targetEnvironment must not describe pending/i,
    );
  });

  it("rejects placeholder client-row evidence in hand-edited matrix JSON", async (t) => {
    const { path } = await writeMatrixCopy(t, "placeholder-client-evidence", (matrix) => {
      const check = markHostedInspectorPass(matrix);
      matrix.targetEnvironment = "production-like staging https://staging.vrdex.net/mcp";

      assert.ok(check);
      check.manualEvidence = "<sanitized evidence link>";
    });

    const result = runMatrixCheck(path);

    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /mcp-inspector\/hosted-anonymous-read manualEvidence must be concrete/);
  });

  it("rejects placeholder hosted-readiness evidence in hand-edited matrix JSON", async (t) => {
    const { path } = await writeMatrixCopy(t, "placeholder-hosted-evidence", (matrix) => {
      resetHostedClientPasses(matrix);
      matrix.targetEnvironment = "production-like staging https://staging.vrdex.net/mcp";
      const check = markHostedReadinessPass(matrix, "hosted-data-backed-anonymous-read");

      assert.ok(check);
      check.evidence = "<sanitized workflow link or command output>";
    });

    const result = runMatrixCheck(path);

    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /hostedReadiness\/hosted-data-backed-anonymous-read evidence must be concrete/);
  });

  it("rejects stale hosted data-backed readiness passes without search and fetch evidence", async (t) => {
    const { path } = await writeMatrixCopy(t, "stale-hosted-data-evidence", (matrix) => {
      resetHostedClientPasses(matrix);
      matrix.targetEnvironment = "production-like staging https://staging.vrdex.net/mcp";
      const check = markHostedReadinessPass(matrix, "hosted-data-backed-anonymous-read");

      assert.ok(check);
      check.evidence = "corepack pnpm smoke:mcp-compat passed hosted data-backed anonymous vrdex_search and search only";
    });

    const result = runMatrixCheck(path);

    assert.notEqual(result.status, 0);
    assert.match(
      result.stderr,
      /hostedReadiness\/hosted-data-backed-anonymous-read evidence must mention fetch evidence/,
    );
  });

  it("rejects token-shaped client-row evidence in hand-edited matrix JSON", async (t) => {
    const { path } = await writeMatrixCopy(t, "sensitive-client-evidence", (matrix) => {
      const check = markHostedInspectorPass(matrix);
      matrix.targetEnvironment = "production-like staging https://staging.vrdex.net/mcp";

      assert.ok(check);
      check.manualEvidence = "curl output included Authorization: Bearer vrdx_mcp_token_abcdefghijklmnopqrstuvwxyz";
    });

    const result = runMatrixCheck(path);

    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /mcp-inspector\/hosted-anonymous-read manualEvidence appears to contain a token/i);
  });

  it("rejects token-shaped hosted-readiness evidence in hand-edited matrix JSON", async (t) => {
    const { path } = await writeMatrixCopy(t, "sensitive-hosted-evidence", (matrix) => {
      resetHostedClientPasses(matrix);
      matrix.targetEnvironment = "production-like staging https://staging.vrdex.net/mcp";
      const check = markHostedReadinessPass(matrix, "hosted-data-backed-anonymous-read");

      assert.ok(check);
      check.evidence = "workflow transcript included client_secret=abcdefghijklmnopqrstuvwxyz";
    });

    const result = runMatrixCheck(path);

    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /hostedReadiness\/hosted-data-backed-anonymous-read evidence appears to contain a token/i);
  });

  it("rejects a matrix that removes minimum representative transport coverage", async (t) => {
    const { path } = await writeMatrixCopy(t, "weak-client-coverage", removeLocalStdioCoverage);

    const result = runMatrixCheck(path);

    assert.notEqual(result.status, 0);
    assert.match(
      result.stderr,
      /matrix must keep at least 2 launch-gating client rows for local_stdio; found 0/,
    );
  });

  it("rejects a stale compatibility doc review date", async (t) => {
    const { directory, path } = await writeMatrixCopy(t, "stale-compatibility-doc", () => {});
    const docPath = join(directory, "mcp-client-compatibility.md");

    await writeFile(
      docPath,
      [
        "# MCP Client Compatibility Matrix",
        "",
        "Last reviewed: 2026-07-08.",
        "",
      ].join("\n"),
    );

    const result = runMatrixCheck(path, {
      VRDEX_MCP_CLIENT_COMPATIBILITY_DOC_PATH: docPath,
    });

    assert.notEqual(result.status, 0);
    assert.match(
      result.stderr,
      /MCP client compatibility doc Last reviewed date must match matrix lastReviewed \(2026-\d{2}-\d{2}\)/,
    );
  });
});

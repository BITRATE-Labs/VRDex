import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { describe, it } from "node:test";
import { matrixCopies } from "./_mcp-matrix";

const writeMatrixCopy = matrixCopies("vrdex-mcp-client-recorder-");

function runRecorder(args: string[]) {
  return spawnSync(
    process.execPath,
    ["--import", "tsx", "scripts/record-mcp-client-smoke.ts", ...args],
    {
      cwd: process.cwd(),
      encoding: "utf8",
    },
  );
}

type Worksheet = {
  title: string;
  status: string;
  row: string;
  environment: string;
  target: string;
  summary: string;
};

function writeWorksheet(path: string, fields: Worksheet) {
  return writeFile(path, [
    "# " + fields.title + " MCP Smoke Evidence",
    "",
    "Status: " + fields.status,
    "",
    "Matrix row: " + fields.row,
    "Environment: " + fields.environment,
    "Target environment: " + fields.target,
    "",
    "## Sanitized Evidence Summary",
    "",
    fields.summary,
    "",
  ].join("\n"));
}

function recordPass(path: string, target: string, evidence: string) {
  return runRecorder([
    "--matrix", path, "--client", "mcp-inspector", "--check", "hosted-anonymous-read", "--status", "pass",
    "--target-environment", target,
    "--environment", "Windows / MCP Inspector CLI / staging",
    "--evidence", evidence,
  ]);
}

describe("MCP client smoke recorder", () => {
  it("records a completed generated evidence worksheet", async (t) => {
    const { directory, path } = await writeMatrixCopy(t, "evidence-file");
    const evidencePath = join(directory, "vscode-hosted-anonymous-read.md");

    await writeWorksheet(evidencePath, {
      title: "VS Code hosted-anonymous-read",
      status: "pass",
      row: "vscode/hosted-anonymous-read",
      environment: "Windows / VS Code 1.127.0 / isolated user-data / https://staging.vrdex.net/mcp",
      target: "staging https://staging.vrdex.net/mcp",
      summary: "Sanitized screenshot artifact .tmp-gh-artifacts/vscode-hosted-anonymous.png shows tools/list and one vrdex_search query=club type=all limit=1 returning slug club-night.",
    });

    const result = runRecorder([
      "--matrix",
      path,
      "--evidence-file",
      evidencePath,
      "--dry-run",
    ]);

    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stdout, /Recorded VS Code \/ hosted-anonymous-read: pass/);
    assert.match(result.stdout, /"manualStatus": "pass"/);
    assert.match(result.stdout, /"targetEnvironment": "staging https:\/\/staging\.vrdex\.net\/mcp"/);
    assert.match(result.stdout, /vscode-hosted-anonymous\.png shows tools\/list/);
  });

  it("records a failed generated evidence worksheet", async (t) => {
    const { directory, path } = await writeMatrixCopy(t, "failed-evidence-file");
    const evidencePath = join(directory, "gemini-cli-local-stdio.md");

    await writeWorksheet(evidencePath, {
      title: "Gemini CLI local-stdio",
      status: "fail",
      row: "gemini-cli/local-stdio",
      environment: "Windows / Gemini CLI 0.50.0 / disposable package / local stdio",
      target: "not applicable for local stdio",
      summary: "Gemini CLI reached provider quota before any MCP tool call, so no tools/list or vrdex_search evidence was produced.",
    });

    const result = runRecorder([
      "--matrix",
      path,
      "--evidence-file",
      evidencePath,
      "--dry-run",
    ]);

    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stdout, /Recorded Gemini CLI \/ local-stdio: fail/);
    assert.match(result.stdout, /"manualStatus": "fail"/);
    assert.match(result.stdout, /provider quota before any MCP tool call/);
  });

  it("rejects a generated evidence worksheet that is still pending", async (t) => {
    const { directory, path } = await writeMatrixCopy(t, "pending-evidence-file");
    const evidencePath = join(directory, "vscode-local-stdio.md");

    await writeWorksheet(evidencePath, {
      title: "VS Code local-stdio",
      status: "pending until a real client session lists tools and calls `vrdex_search`.",
      row: "vscode/local-stdio",
      environment: "Windows / VS Code / isolated user-data / local stdio",
      target: "not applicable for local stdio",
      summary: "Replace this paragraph with the sanitized screenshot path, transcript path, or PR artifact URL before running the recorder command.",
    });

    const result = runRecorder([
      "--matrix",
      path,
      "--evidence-file",
      evidencePath,
    ]);

    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /is still pending/);
  });

  it("rejects a completed worksheet when its evidence summary still has placeholder text", async (t) => {
    const { directory, path } = await writeMatrixCopy(t, "placeholder-evidence-file");
    const evidencePath = join(directory, "vscode-local-stdio.md");

    await writeWorksheet(evidencePath, {
      title: "VS Code local-stdio",
      status: "pass",
      row: "vscode/local-stdio",
      environment: "Windows / VS Code / isolated user-data / local stdio",
      target: "not applicable for local stdio",
      summary: "Replace this paragraph with the sanitized screenshot path, transcript path, or PR artifact URL before running the recorder command.",
    });

    const result = runRecorder([
      "--matrix",
      path,
      "--evidence-file",
      evidencePath,
      "--evidence",
      "manual evidence override should not hide an untouched worksheet summary",
    ]);

    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /placeholder text/);
  });

  it("rejects placeholder evidence for pass rows", async (t) => {
    const { path } = await writeMatrixCopy(t, "placeholder-evidence");

    const result = recordPass(
      path,
      "staging https://staging.vrdex.net/mcp",
      "<sanitized evidence link>",
    );

    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /--evidence must be concrete/);
  });

  it("rejects placeholder hosted target environments for pass rows", async (t) => {
    const { path } = await writeMatrixCopy(t, "placeholder-target");

    const result = recordPass(
      path,
      "<same-branch Convex preview / staging / production-like target>",
      "corepack pnpm smoke:mcp-inspector passed hosted data-backed search",
    );

    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /--target-environment must be concrete/);
  });
});

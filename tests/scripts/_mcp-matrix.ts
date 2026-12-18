import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { TestContext } from "node:test";
import { createTestDirectory } from "./_mcp-smoke-cli";

type Evidence = {
  id: string;
  environment?: string;
  lastRunAt?: string;
  notes?: string;
  requiredForExternalReadiness: boolean;
};

type ClientCheck = Evidence & {
  manualEvidence?: string;
  manualStatus: "fail" | "not_applicable" | "pass" | "pending";
  repoEvidence?: string;
  surface: "hosted_http_anonymous" | "hosted_http_diagnostic" | "hosted_http_oauth" | "local_stdio";
};

type HostedCheck = Evidence & {
  evidence?: string;
  status: "fail" | "pass" | "pending";
};

// Test inputs describe the checked-in fixture independently of the CLI types.
export type SmokeMatrix = {
  clients: { checks: ClientCheck[]; id: string; name: string }[];
  hostedReadiness: { checks: HostedCheck[] };
  lastReviewed: string;
  readinessMode: string;
  schemaVersion: 1;
  targetEnvironment: string | null;
};

export function matrixCopies(prefix: string) {
  return async (t: TestContext, name: string, mutate?: (matrix: SmokeMatrix) => void) => {
    const directory = await createTestDirectory(t, prefix + name + "-");
    const raw = await readFile("docs/developers/mcp-client-smoke-results.json", "utf8");
    const matrix = JSON.parse(raw) as SmokeMatrix;
    const path = join(directory, "matrix.json");
    mutate?.(matrix);
    await writeFile(path, JSON.stringify(matrix, null, 2) + "\n");
    return { directory, path };
  };
}

export function removeLocalStdioCoverage(matrix: SmokeMatrix) {
  for (const client of matrix.clients) {
    for (const check of client.checks) {
      if (check.surface === "local_stdio") {
        check.requiredForExternalReadiness = false;
      }
    }
  }
}

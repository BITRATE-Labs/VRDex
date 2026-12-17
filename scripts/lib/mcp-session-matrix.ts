import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

export type CheckId = "hosted-anonymous-read" | "hosted-oauth" | "hosted-oauth-cli-startup" | "local-stdio";

type ManualStatus = "fail" | "not_applicable" | "pass" | "pending";

type SmokeCheck = {
  id: string;
  manualStatus: ManualStatus;
  requiredForExternalReadiness: boolean;
};

type ClientEntry = {
  checks: SmokeCheck[];
  id: string;
  name: string;
};

type SmokeMatrix = {
  clients: ClientEntry[];
  schemaVersion: 1;
};

type OpenMatrixRow = {
  checkId: string;
  clientId: string;
  clientName: string;
};

type PendingBlocker = {
  label: string;
  nextAction: string;
  rows: string[];
};

const installedAppClientIds = new Set(["cursor", "devin-windsurf", "vscode"]);

const blockerOrder = [
  "oauth-smoke-credentials",
  "missing-client-install",
  "installed-app-tool-call",
  "installed-app-oauth",
  "desktop-custom-connector",
  "hosted-product-surface",
  "manual-client-evidence",
];

export function matrixRowKey(clientId: string, checkId: string) {
  return `${clientId}/${checkId}`;
}

async function openMatrixRows(matrixPath: string) {
  const matrix = JSON.parse(await readFile(matrixPath, "utf8")) as SmokeMatrix;

  assert.equal(matrix.schemaVersion, 1, "MCP client smoke matrix schemaVersion must be 1.");
  assert.equal(Array.isArray(matrix.clients), true, "MCP client smoke matrix clients must be an array.");

  const rows: OpenMatrixRow[] = [];

  for (const client of matrix.clients) {
    assert.equal(typeof client.id, "string", "MCP client smoke matrix client id must be a string.");
    assert.equal(typeof client.name, "string", `${client.id} client name must be a string.`);
    assert.equal(Array.isArray(client.checks), true, `${client.id} checks must be an array.`);

    for (const check of client.checks) {
      assert.equal(typeof check.id, "string", `${client.id} check id must be a string.`);
      assert.equal(
        typeof check.requiredForExternalReadiness,
        "boolean",
        `${client.id}/${check.id} requiredForExternalReadiness must be a boolean.`,
      );

      if (check.manualStatus !== "pass" && check.manualStatus !== "not_applicable") {
        rows.push({
          checkId: check.id,
          clientId: client.id,
          clientName: client.name,
        });
      }
    }
  }

  return rows;
}

export function clientBlocker(clientId: string, checkId: string) {
  if (clientId === "gemini-cli") {
    if (checkId === "hosted-oauth") {
      return {
        id: "missing-client-install",
        label: "Missing client install or account setup",
        nextAction: "Run the Gemini CLI real-client smoke with Google auth and native OAuth or a reviewed-token fallback; use --gemini-package @google/gemini-cli@latest if Gemini CLI is not installed.",
      };
    }

    return {
      id: "missing-client-install",
      label: "Missing client install or account setup",
      nextAction: "Run the Gemini CLI real-client smoke with Google auth, or apply the generated settings snippet and capture an interactive /mcp tool-call session; use --gemini-package @google/gemini-cli@latest if Gemini CLI is not installed.",
    };
  }

  if (checkId === "hosted-oauth" && (clientId === "claude-code" || clientId === "mcp-inspector")) {
    return {
      id: "oauth-smoke-credentials",
      label: "OAuth smoke credentials",
      nextAction: "Provide reviewed OAuth smoke secrets or explicitly enable the temporary hosted credential-generation gate before running authenticated client smokes.",
    };
  }

  if (clientId === "claude-desktop") {
    return {
      id: "desktop-custom-connector",
      label: "Desktop or custom connector session",
      nextAction: "Run Claude Desktop or its current Custom Connector path and capture a real tools/list plus vrdex_search result.",
    };
  }

  if (clientId === "openai-chatgpt") {
    return {
      id: "hosted-product-surface",
      label: "OpenAI-compatible hosted target or product surface access",
      nextAction: "Run pnpm smoke:mcp-openai with OPENAI_API_KEY in process env or repo-root .env.local against a target that includes hosted search/fetch aliases, and separately verify ChatGPT Apps/Connectors UI plus OAuth behavior before launch snippets.",
    };
  }

  if (installedAppClientIds.has(clientId) && checkId === "hosted-oauth") {
    return {
      id: "installed-app-oauth",
      label: "Installed app OAuth session",
      nextAction: "Use the generated app setup and capture the current client's hosted OAuth behavior, falling back to a short-lived token only when documented.",
    };
  }

  if (installedAppClientIds.has(clientId)) {
    return {
      id: "installed-app-tool-call",
      label: "Installed app tool-call session",
      nextAction: "Open the installed app with the generated session pack, list VRDex tools, call vrdex_search, and record sanitized evidence.",
    };
  }
  return undefined;
}

export function manualBlocker() {
  return {
    id: "manual-client-evidence",
    label: "Manual client evidence",
    nextAction: "Run the real client session from the generated worksheet and record sanitized tools/list plus vrdex_search evidence.",
  };
}

function blockerForOpenRow(row: OpenMatrixRow): { id: string } & Omit<PendingBlocker, "rows"> {
  if (row.clientId === "cursor" && row.checkId !== "hosted-oauth") {
    return {
      id: "missing-client-install",
      label: "Missing client install or account setup",
      nextAction: "Install and authenticate the current Cursor Agent CLI, then run pnpm smoke:mcp-cursor-agent for local stdio or hosted anonymous evidence. Keep Cursor IDE evidence as the manual fallback.",
    };
  }

  return clientBlocker(row.clientId, row.checkId) ?? manualBlocker();
}

export function addPendingBlocker(
  blockers: Map<string, PendingBlocker>,
  blocker: { id: string } & Omit<PendingBlocker, "rows">,
  rowKey: string,
) {
  const existing = blockers.get(blocker.id);

  if (existing !== undefined) {
    existing.rows.push(rowKey);

    return;
  }

  blockers.set(blocker.id, {
    label: blocker.label,
    nextAction: blocker.nextAction,
    rows: [rowKey],
  });
}

function pendingBlockerSummary(openRows: OpenMatrixRow[]) {
  const blockers = new Map<string, PendingBlocker>();

  for (const row of openRows) {
    addPendingBlocker(blockers, blockerForOpenRow(row), matrixRowKey(row.clientId, row.checkId));
  }

  return blockerOrder
    .map((id) => blockers.get(id))
    .filter((blocker): blocker is PendingBlocker => blocker !== undefined);
}

export function pendingBlockerSummarySection(openRows: OpenMatrixRow[]) {
  const blockers = pendingBlockerSummary(openRows);

  if (blockers.length === 0) {
    return [
      "## Open Evidence Summary",
      "",
      "No open evidence rows remain in the source matrix.",
      "",
    ];
  }

  return [
    "## Open Evidence Summary",
    "",
    "Generated from launch-gating and nonblocking rows that are not pass in the source matrix. Use this section to choose the next compatibility smoke batch before filling individual evidence worksheets.",
    "",
    "| Prerequisite | Open rows | Next action |",
    "| --- | --- | --- |",
    ...blockers.map((blocker) =>
      `| ${blocker.label} | ${blocker.rows.map((row) => `\`${row}\``).join(", ")} | ${blocker.nextAction} |`,
    ),
    "",
  ];
}

export async function verifyOpenWorksheetCoverage(matrixPath: string, generatedKeys: Set<string>) {
  const openRows = await openMatrixRows(matrixPath);
  const missingRows = openRows.filter((row) => !generatedKeys.has(matrixRowKey(row.clientId, row.checkId)));

  assert.deepEqual(
    missingRows.map((row) => matrixRowKey(row.clientId, row.checkId)),
    [],
    "MCP client session pack is missing evidence worksheets for open matrix rows.",
  );

  return openRows;
}

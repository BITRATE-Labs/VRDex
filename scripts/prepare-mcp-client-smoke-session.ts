import { applySmokeArguments, nonEmpty } from "./lib/mcp-smoke-options";
import assert from "node:assert/strict";
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import {
  type Client,
  type Options,
  hostedMcpUrl,
  hostedOrigin,
  localStdioDefinition,
  hostedDefinition,
  installCommand,
  geminiLocalSettings,
  geminiHostedSettings,
  psSingleQuote,
  hostedDataArgs,
} from "./lib/mcp-session-config";
import {
  smokePrompt,
  recorderCommand,
  writeEvidenceTemplate,
  recorderCommandForMatrixClient,
  manualEvidenceTemplates,
} from "./lib/mcp-session-evidence";
import { matrixRowKey, verifyOpenWorksheetCoverage, pendingBlockerSummarySection } from "./lib/mcp-session-matrix";

const clients: Client[] = [
  {
    cli: "code",
    id: "vscode",
    matrixClient: "vscode",
    name: "VS Code",
  },
  {
    cli: "cursor",
    id: "cursor",
    matrixClient: "cursor",
    name: "Cursor",
  },
  {
    cli: "windsurf",
    id: "windsurf",
    matrixClient: "devin-windsurf",
    name: "Windsurf",
  },
];

function parseArgs(argv: string[]): Options {
  const options: Options = {
    hostedQuery: nonEmpty(process.env.VRDEX_MCP_SMOKE_QUERY) ?? "club",
    hostedUrl: nonEmpty(process.env.VRDEX_MCP_SMOKE_URL),
    matrixPath: process.env.VRDEX_MCP_CLIENT_MATRIX_PATH?.trim()
      || "docs/developers/mcp-client-smoke-results.json",
    outputDir: process.env.VRDEX_MCP_CLIENT_SESSION_DIR?.trim() || ".tmp-gh-artifacts/mcp-client-smoke-session",
    repoRoot: process.cwd(),
    targetEnvironment: process.env.VRDEX_MCP_TARGET_ENVIRONMENT?.trim() || "",
  };

  applySmokeArguments(argv, {
    values: {
      "--hosted-url": (value) => { options.hostedUrl = value; },
      "--hosted-query": (value) => { options.hostedQuery = value; },
      "--matrix": (value) => { options.matrixPath = value; },
      "--output-dir": (value) => { options.outputDir = value; },
      "--repo-root": (value) => { options.repoRoot = value; },
      "--target-environment": (value) => { options.targetEnvironment = value; },
    },
  });

  assert.ok(nonEmpty(options.hostedUrl), "--hosted-url or VRDEX_MCP_SMOKE_URL is required.");
  assert.ok(nonEmpty(options.hostedQuery), "--hosted-query or VRDEX_MCP_SMOKE_QUERY must not be empty.");
  assert.notEqual(options.matrixPath.trim(), "", "--matrix or VRDEX_MCP_CLIENT_MATRIX_PATH must not be empty.");
  if (!nonEmpty(options.targetEnvironment)) {
    options.targetEnvironment = `staging ${hostedMcpUrl(options.hostedUrl!)}`;
  }
  assert.notEqual(options.outputDir.trim(), "", "--output-dir must not be empty.");
  assert.notEqual(options.repoRoot.trim(), "", "--repo-root must not be empty.");
  assert.notEqual(options.targetEnvironment.trim(), "", "--target-environment must not be empty.");

  return options;
}

async function writeJson(pathname: string, value: unknown) {
  await writeFile(pathname, `${JSON.stringify(value)}\n`, "utf8");
}

async function writeSessionPack(options: Options) {
  const outputDir = path.resolve(options.outputDir);
  const repoRoot = path.resolve(options.repoRoot);
  const configsDir = path.join(outputDir, "configs");
  const evidenceDir = path.join(outputDir, "evidence");

  await mkdir(configsDir, { recursive: true });
  await mkdir(evidenceDir, { recursive: true });

  const evidenceRows: string[] = [];
  const generatedEvidenceKeys = new Set<string>();
  const rows: string[] = [];
  const readmeSections: string[] = [
    "# MCP Client Smoke Session Pack",
    "",
    "Generated disposable setup files for installed VS Code-family MCP clients and Gemini CLI, plus recordable worksheets for manual-only MCP client rows.",
    "These files are operator aids, not matrix evidence. Record a pass only after the real client lists tools and calls the expected public read tool (`vrdex_search`, or `search` plus `fetch` for OpenAI/ChatGPT surfaces); record a fail only with sanitized evidence of the exact client-side blocker.",
    "Evidence templates are pending worksheets until they are filled with sanitized real-client output or sanitized failure evidence.",
    "Each VS Code-family row uses its own isolated user-data directory so local, hosted anonymous, and hosted token-fallback configs cannot overwrite each other.",
    "",
    `Hosted MCP URL: \`${hostedMcpUrl(options.hostedUrl!)}\``,
    `Local stdio API base URL: \`${hostedOrigin(options.hostedUrl!)}\``,
    "",
    "## Shared Smoke Prompt",
    "",
    "Use this prompt after installing each config:",
    "",
    "```txt",
    smokePrompt("hosted-anonymous-read", options.hostedQuery),
    "```",
    "",
    "For hosted OAuth rows, allow the client to complete OAuth when prompted, or use the token-header fallback config only as documented fallback evidence.",
    "Before starting any hosted OAuth row, run `pnpm ops:mcp-hosted-oauth-prereqs` and keep the result with the smoke notes so missing reviewed secrets or temporary credential-generation gates are visible.",
    "",
  ];

  for (const client of clients) {
    const localConfig = path.join(configsDir, `${client.id}-local-stdio.add-mcp.json`);
    const hostedConfig = path.join(configsDir, `${client.id}-hosted-http.add-mcp.json`);
    const hostedTokenConfig = path.join(configsDir, `${client.id}-hosted-token.add-mcp.json`);

    await writeJson(localConfig, localStdioDefinition({ ...options, repoRoot }));
    await writeJson(hostedConfig, hostedDefinition(options));
    await writeJson(hostedTokenConfig, hostedDefinition(options, true));

    const localEnvironment = `Windows / ${client.name} / isolated user-data / local stdio`;
    const hostedEnvironment = `Windows / ${client.name} / isolated user-data / ${hostedMcpUrl(options.hostedUrl!)}`;
    const commands = {
      hostedAnonymous: installCommand(
        client,
        outputDir,
        hostedConfig,
        repoRoot,
        "hosted-anonymous-read",
      ),
      hostedOauthFallback: installCommand(
        client,
        outputDir,
        hostedTokenConfig,
        repoRoot,
        "hosted-oauth-token-fallback",
      ),
      local: installCommand(client, outputDir, localConfig, repoRoot, "local-stdio"),
    };
    const localRecorder = recorderCommand({
      check: "local-stdio",
      client,
      environment: localEnvironment,
      hosted: false,
      targetEnvironment: options.targetEnvironment,
    });
    const hostedAnonymousRecorder = recorderCommand({
      check: "hosted-anonymous-read",
      client,
      environment: hostedEnvironment,
      hosted: true,
      targetEnvironment: options.targetEnvironment,
    });
    const hostedOauthRecorder = recorderCommand({
      check: "hosted-oauth",
      client,
      environment: `${hostedEnvironment} / hosted OAuth`,
      hosted: true,
      targetEnvironment: options.targetEnvironment,
    });
    const evidenceTemplates = [
      {
        check: "local-stdio" as const,
        environment: localEnvironment,
        hosted: false,
        prompt: smokePrompt("local-stdio"),
        recorder: localRecorder,
        setup: commands.local,
      },
      {
        check: "hosted-anonymous-read" as const,
        environment: hostedEnvironment,
        hosted: true,
        prompt: smokePrompt("hosted-anonymous-read", options.hostedQuery),
        recorder: hostedAnonymousRecorder,
        setup: commands.hostedAnonymous,
      },
      {
        check: "hosted-oauth" as const,
        environment: `${hostedEnvironment} / hosted OAuth`,
        hosted: true,
        prompt: smokePrompt("hosted-oauth", options.hostedQuery),
        recorder: hostedOauthRecorder,
        setup: commands.hostedOauthFallback,
      },
    ];

    for (const template of evidenceTemplates) {
      const evidencePath = path.join(evidenceDir, `${client.matrixClient}-${template.check}.md`);

      await writeEvidenceTemplate(evidencePath, {
        ...template,
        clientName: client.name,
        matrixClient: client.matrixClient,
        targetEnvironment: options.targetEnvironment,
      });
      generatedEvidenceKeys.add(matrixRowKey(client.matrixClient, template.check));
      evidenceRows.push(`| ${client.name} | ${template.check} | \`${evidencePath}\` |`);
    }

    rows.push(
      `| ${client.name} | ${client.matrixClient} | \`${localConfig}\` | \`${hostedConfig}\` | \`${hostedTokenConfig}\` |`,
    );

    readmeSections.push(
      `## ${client.name}`,
      "",
      ...(client.id === "cursor"
        ? [
            "Prefer `pnpm smoke:mcp-cursor-agent` for repeatable local stdio evidence. For hosted anonymous evidence, add `-- --mode hosted-http --hosted-url <target-/mcp-url> --hosted-data --hosted-query <known-public-query>`. The command requires the standalone `agent` or `cursor-agent` CLI; the Cursor IDE launcher remains a manual evidence path.",
            "",
          ]
        : []),
      "### Local Stdio Row",
      "",
      "```powershell",
      commands.local,
      "```",
      "",
      "Prompt:",
      "",
      "```txt",
      smokePrompt("local-stdio"),
      "```",
      "",
      "Recorder:",
      "",
      "```powershell",
      localRecorder,
      "```",
      "",
      `Evidence template: \`${path.join(evidenceDir, `${client.matrixClient}-local-stdio.md`)}\``,
      "",
      "### Hosted Anonymous-Read Row",
      "",
      "```powershell",
      commands.hostedAnonymous,
      "```",
      "",
      "Prompt:",
      "",
      "```txt",
      smokePrompt("hosted-anonymous-read", options.hostedQuery),
      "```",
      "",
      "Recorder:",
      "",
      "```powershell",
      hostedAnonymousRecorder,
      "```",
      "",
      `Evidence template: \`${path.join(evidenceDir, `${client.matrixClient}-hosted-anonymous-read.md`)}\``,
      "",
      "### Hosted OAuth Row",
      "",
      "Prefer the client's native OAuth flow first. Use the token-header config only if the current client release cannot complete hosted OAuth but can prove authenticated MCP access with a short-lived MCP-resource token.",
      "",
      "Token-header fallback install:",
      "",
      "```powershell",
      commands.hostedOauthFallback,
      "```",
      "",
      "Prompt:",
      "",
      "```txt",
      smokePrompt("hosted-oauth", options.hostedQuery),
      "```",
      "",
      "Recorder:",
      "",
      "```powershell",
      hostedOauthRecorder,
      "```",
      "",
      `Evidence template: \`${path.join(evidenceDir, `${client.matrixClient}-hosted-oauth.md`)}\``,
      "",
    );
  }

  const geminiLocalConfig = path.join(configsDir, "gemini-cli-local-stdio.settings.json");
  const geminiHostedConfig = path.join(configsDir, "gemini-cli-hosted-http.settings.json");
  const geminiHostedTokenConfig = path.join(configsDir, "gemini-cli-hosted-token.settings.json");
  const geminiLocalEnvironment = "Windows / Gemini CLI / settings.json local stdio";
  const geminiHostedEnvironment = `Windows / Gemini CLI / settings.json / ${hostedMcpUrl(options.hostedUrl!)}`;

  await writeJson(geminiLocalConfig, geminiLocalSettings({ ...options, repoRoot }));
  await writeJson(geminiHostedConfig, geminiHostedSettings(options));
  await writeJson(geminiHostedTokenConfig, geminiHostedSettings(options, true));

  const geminiLocalRecorder = recorderCommandForMatrixClient({
    check: "local-stdio",
    environment: geminiLocalEnvironment,
    hosted: false,
    matrixClient: "gemini-cli",
    targetEnvironment: options.targetEnvironment,
  });
  const geminiHostedAnonymousRecorder = recorderCommandForMatrixClient({
    check: "hosted-anonymous-read",
    environment: geminiHostedEnvironment,
    hosted: true,
    matrixClient: "gemini-cli",
    targetEnvironment: options.targetEnvironment,
  });
  const geminiHostedOauthRecorder = recorderCommandForMatrixClient({
    check: "hosted-oauth",
    environment: `${geminiHostedEnvironment} / hosted OAuth`,
    hosted: true,
    matrixClient: "gemini-cli",
    targetEnvironment: options.targetEnvironment,
  });
  const geminiEvidenceTemplates = [
    {
      check: "local-stdio" as const,
      environment: geminiLocalEnvironment,
      hosted: false,
      prompt: smokePrompt("local-stdio"),
      recorder: geminiLocalRecorder,
      setup: `Prefer pnpm smoke:mcp-gemini-cli for repeatable evidence. Interactive fallback: merge settings snippet ${psSingleQuote(geminiLocalConfig)} into Gemini CLI settings.json.`,
    },
    {
      check: "hosted-anonymous-read" as const,
      environment: geminiHostedEnvironment,
      hosted: true,
      prompt: smokePrompt("hosted-anonymous-read", options.hostedQuery),
      recorder: geminiHostedAnonymousRecorder,
      setup: `Prefer pnpm smoke:mcp-gemini-cli -- --mode hosted-http --hosted-url ${hostedMcpUrl(options.hostedUrl!)} ${hostedDataArgs(options)} for repeatable evidence. Interactive fallback: merge settings snippet ${psSingleQuote(geminiHostedConfig)} into Gemini CLI settings.json.`,
    },
    {
      check: "hosted-oauth" as const,
      environment: `${geminiHostedEnvironment} / hosted OAuth`,
      hosted: true,
      prompt: smokePrompt("hosted-oauth", options.hostedQuery),
      recorder: geminiHostedOauthRecorder,
      setup: `Prefer Gemini CLI native OAuth discovery first. For repeatable fallback evidence, set VRDEX_GEMINI_CLI_OAUTH_TOKEN or reviewed OAuth client credentials, then run pnpm smoke:mcp-gemini-cli -- --mode hosted-http --hosted-url ${hostedMcpUrl(options.hostedUrl!)} ${hostedDataArgs(options)}. Interactive fallback: merge OAuth-discovery settings snippet ${psSingleQuote(geminiHostedConfig)} into Gemini CLI settings.json; use ${psSingleQuote(geminiHostedTokenConfig)} only as the token-header fallback.`,
    },
  ];

  for (const template of geminiEvidenceTemplates) {
    const evidencePath = path.join(evidenceDir, `gemini-cli-${template.check}.md`);

    await writeEvidenceTemplate(evidencePath, {
      ...template,
      clientName: "Gemini CLI",
      matrixClient: "gemini-cli",
      targetEnvironment: options.targetEnvironment,
    });
    generatedEvidenceKeys.add(matrixRowKey("gemini-cli", template.check));
    evidenceRows.push(`| Gemini CLI | ${template.check} | \`${evidencePath}\` |`);
  }

  rows.push(
    `| Gemini CLI | gemini-cli | \`${geminiLocalConfig}\` | \`${geminiHostedConfig}\` | \`${geminiHostedTokenConfig}\` |`,
  );

  readmeSections.push(
    "## Gemini CLI",
    "",
    "Prefer `pnpm smoke:mcp-gemini-cli` for repeatable headless evidence. If Gemini CLI is not installed globally, append `--gemini-package @google/gemini-cli@latest` so the smoke runs through a disposable package. Interactive fallback: merge the relevant generated settings snippet into Gemini CLI `settings.json` and keep the server key as `vrdex`; Gemini CLI policy parsing can misread server names that contain underscores.",
    "",
    "### Local Stdio Row",
    "",
    `Settings snippet: \`${geminiLocalConfig}\``,
    "",
    "Prompt:",
    "",
    "```txt",
    smokePrompt("local-stdio"),
    "```",
    "",
    "Recorder:",
    "",
    "```powershell",
    geminiLocalRecorder,
    "```",
    "",
    `Evidence template: \`${path.join(evidenceDir, "gemini-cli-local-stdio.md")}\``,
    "",
    "### Hosted Anonymous-Read Row",
    "",
    `Settings snippet: \`${geminiHostedConfig}\``,
    "",
    "Prompt:",
    "",
    "```txt",
    smokePrompt("hosted-anonymous-read", options.hostedQuery),
    "```",
    "",
    "Recorder:",
    "",
    "```powershell",
    geminiHostedAnonymousRecorder,
    "```",
    "",
    `Evidence template: \`${path.join(evidenceDir, "gemini-cli-hosted-anonymous-read.md")}\``,
    "",
    "### Hosted OAuth Row",
    "",
    "Prefer Gemini CLI's native OAuth discovery first. Run `/mcp auth vrdex` when the client reports that authentication is required for protected MCP tools. Use the token-header settings snippet only if the current release cannot complete OAuth but can prove authenticated MCP access with a short-lived MCP-resource token.",
    "",
    `OAuth-discovery settings snippet: \`${geminiHostedConfig}\``,
    `Token-header fallback settings snippet: \`${geminiHostedTokenConfig}\``,
    "",
    "Prompt:",
    "",
    "```txt",
    smokePrompt("hosted-oauth", options.hostedQuery),
    "```",
    "",
    "Recorder:",
    "",
    "```powershell",
    geminiHostedOauthRecorder,
    "```",
    "",
    `Evidence template: \`${path.join(evidenceDir, "gemini-cli-hosted-oauth.md")}\``,
    "",
  );

  const manualRows: string[] = [];

  for (const template of manualEvidenceTemplates({ ...options, repoRoot })) {
    const evidencePath = path.join(evidenceDir, `${template.matrixClient}-${template.check}.md`);

    await writeEvidenceTemplate(evidencePath, template);
    generatedEvidenceKeys.add(matrixRowKey(template.matrixClient, template.check));
    evidenceRows.push(`| ${template.clientName} | ${template.check} | \`${evidencePath}\` |`);
    manualRows.push(`| ${template.clientName} | ${template.matrixClient} | ${template.check} | \`${evidencePath}\` |`);
  }

  const openRows = await verifyOpenWorksheetCoverage(options.matrixPath, generatedEvidenceKeys);

  readmeSections.push(
    "## Manual-Only Evidence Rows",
    "",
    "These rows usually require a hosted product surface, a desktop app not present on this machine, or reviewed OAuth credentials. Fill the worksheet after the real client session and record it with the generated `--evidence-file` command.",
    "",
    "| Client | Matrix client id | Check | Evidence template |",
    "| --- | --- | --- | --- |",
    ...manualRows,
    "",
  );

  const readme = [
    ...readmeSections,
    ...pendingBlockerSummarySection(openRows),
    "## Open Matrix Worksheet Coverage",
    "",
    `Matrix: \`${options.matrixPath}\``,
    `Open evidence rows covered by generated worksheets: ${openRows.length}`,
    "",
    "## Generated Config Files",
    "",
    "| Client | Matrix client id | Local stdio | Hosted HTTP | Hosted token fallback |",
    "| --- | --- | --- | --- | --- |",
    ...rows,
    "",
    "## Generated Evidence Templates",
    "",
    "| Client | Check | Evidence template |",
    "| --- | --- | --- |",
    ...evidenceRows,
    "",
  ].join("\n");

  const readmePath = path.join(outputDir, "README.md");

  await writeFile(readmePath, readme, "utf8");

  console.log("| Artifact | Path |");
  console.log("| --- | --- |");
  console.log(`| MCP client smoke session pack | ${readmePath} |`);
  console.log(`| Config directory | ${configsDir} |`);
  console.log(`| Evidence template directory | ${evidenceDir} |`);
  console.log(`| Open worksheet coverage | ${openRows.length} rows |`);
  console.log(`| Hosted MCP URL | ${hostedMcpUrl(options.hostedUrl!)} |`);
}

async function main() {
  await writeSessionPack(parseArgs(process.argv.slice(2)));
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : error);
  process.exit(1);
});

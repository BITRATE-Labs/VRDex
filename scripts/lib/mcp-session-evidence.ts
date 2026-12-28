import assert from "node:assert/strict";
import { writeFile } from "node:fs/promises";
import path from "node:path";
import { type CheckId } from "./mcp-session-matrix";
import {
  type Client,
  type Options,
  hostedMcpUrl,
  hostedOrigin,
  localStdioDefinition,
  hostedDataArgs,
  inspectorHostedDataArgs,
  psSingleQuote,
} from "./mcp-session-config";

type EvidenceTemplate = {
  check: CheckId;
  clientName: string;
  environment: string;
  hosted: boolean;
  matrixClient: string;
  prompt: string;
  recorder: string;
  setup: string;
  setupLanguage?: "powershell" | "txt";
  targetEnvironment: string;
};

export function recorderCommand(args: {
  check: CheckId;
  client: Client;
  environment: string;
  hosted: boolean;
  targetEnvironment: string;
}) {
  return recorderCommandForMatrixClient({
    ...args,
    matrixClient: args.client.matrixClient,
  });
}

export function recorderCommandForMatrixClient(args: {
  check: CheckId;
  environment: string;
  hosted: boolean;
  matrixClient: string;
  targetEnvironment: string;
}) {
  const evidencePlaceholder =
    args.matrixClient === "codex" && args.check === "hosted-oauth-cli-startup"
      ? '<sanitized transcript showing tools/list and authenticated vrdex_list_my_profiles>'
      : args.matrixClient === "openai-chatgpt"
      ? '<sanitized screenshot or transcript showing tools/list, search, and fetch>'
      : '<sanitized screenshot or transcript showing tools/list and vrdex_search>';

  return [
    "pnpm record:mcp-client-smoke --",
    `--client ${args.matrixClient}`,
    `--check ${args.check}`,
    "--status pass",
    `--environment ${JSON.stringify(args.environment)}`,
    `--evidence ${JSON.stringify(evidencePlaceholder)}`,
    args.hosted ? `--target-environment ${JSON.stringify(args.targetEnvironment)}` : undefined,
  ].filter(Boolean).join(" ");
}

export function smokePrompt(mode: CheckId, query = "club") {
  const authPhrase =
    mode.startsWith("hosted-oauth")
      ? "If the client prompts for OAuth, complete the login before calling the tool."
      : "Do not add an Authorization header or token for this row.";

  return [
    "Use the VRDex MCP server named vrdex.",
    "List the available VRDex tools.",
    `Call vrdex_search exactly once with query ${JSON.stringify(query)}, type "all", and limit 1.`,
    authPhrase,
    "Record whether the client displayed the tool call, whether the call succeeded, and the first returned result slug.",
  ].join(" ");
}

export function manualEvidenceTemplates(options: Options): EvidenceTemplate[] {
  const hostedUrl = hostedMcpUrl(options.hostedUrl!);
  const origin = hostedOrigin(options.hostedUrl!);
  const targetEnvironment = options.targetEnvironment;
  const desktopLocal = localStdioDefinition({
    ...options,
    repoRoot: path.resolve(options.repoRoot),
  });
  const localDefinition = JSON.stringify({
    args: desktopLocal.args,
    command: desktopLocal.command,
    env: desktopLocal.env,
  });

  return [
    {
      check: "local-stdio",
      clientName: "Claude Desktop",
      environment: "Claude Desktop / local stdio / current desktop app",
      hosted: false,
      matrixClient: "claude-desktop",
      prompt: smokePrompt("local-stdio"),
      recorder: recorderCommandForMatrixClient({
        check: "local-stdio",
        environment: "Claude Desktop / local stdio / current desktop app",
        hosted: false,
        matrixClient: "claude-desktop",
        targetEnvironment,
      }),
      setup: `Add mcpServers.vrdex using this local stdio definition, then restart Claude Desktop if required: ${localDefinition}`,
      setupLanguage: "txt",
      targetEnvironment,
    },
    {
      check: "hosted-anonymous-read",
      clientName: "Claude Desktop",
      environment: `Claude Desktop / Custom Connector / ${hostedUrl}`,
      hosted: true,
      matrixClient: "claude-desktop",
      prompt: smokePrompt("hosted-anonymous-read", options.hostedQuery),
      recorder: recorderCommandForMatrixClient({
        check: "hosted-anonymous-read",
        environment: `Claude Desktop / Custom Connector / ${hostedUrl}`,
        hosted: true,
        matrixClient: "claude-desktop",
        targetEnvironment,
      }),
      setup: `Use Claude Desktop Custom Connector or the current remote MCP setup path for ${hostedUrl}. Verify anonymous public-read tools before starting OAuth.`,
      setupLanguage: "txt",
      targetEnvironment,
    },
    {
      check: "hosted-oauth",
      clientName: "Claude Desktop",
      environment: `Claude Desktop / Custom Connector / ${hostedUrl} / hosted OAuth`,
      hosted: true,
      matrixClient: "claude-desktop",
      prompt: smokePrompt("hosted-oauth", options.hostedQuery),
      recorder: recorderCommandForMatrixClient({
        check: "hosted-oauth",
        environment: `Claude Desktop / Custom Connector / ${hostedUrl} / hosted OAuth`,
        hosted: true,
        matrixClient: "claude-desktop",
        targetEnvironment,
      }),
      setup: `Use Claude Desktop Custom Connector or the current remote MCP setup path for ${hostedUrl}. Complete hosted OAuth when prompted and verify an mcp:read tool call.`,
      setupLanguage: "txt",
      targetEnvironment,
    },
    {
      check: "hosted-anonymous-read",
      clientName: "Claude Code",
      environment: `Windows / Claude Code / ${hostedUrl}`,
      hosted: true,
      matrixClient: "claude-code",
      prompt: smokePrompt("hosted-anonymous-read", options.hostedQuery),
      recorder: recorderCommandForMatrixClient({
        check: "hosted-anonymous-read",
        environment: `Windows / Claude Code / ${hostedUrl}`,
        hosted: true,
        matrixClient: "claude-code",
        targetEnvironment,
      }),
      setup: [
        `pnpm smoke:mcp-claude-code -- --mode hosted-http --hosted-url ${hostedUrl} ${hostedDataArgs(options)}`,
        "# Or use claude mcp add --transport http vrdex against the same hosted target and capture sanitized client output.",
      ].join("\n"),
      targetEnvironment,
    },
    {
      check: "hosted-oauth",
      clientName: "Claude Code",
      environment: `Windows / Claude Code / ${hostedUrl} / hosted OAuth`,
      hosted: true,
      matrixClient: "claude-code",
      prompt: smokePrompt("hosted-oauth", options.hostedQuery),
      recorder: recorderCommandForMatrixClient({
        check: "hosted-oauth",
        environment: `Windows / Claude Code / ${hostedUrl} / hosted OAuth`,
        hosted: true,
        matrixClient: "claude-code",
        targetEnvironment,
      }),
      setup: [
        "$env:VRDEX_CLAUDE_CODE_OAUTH_CLIENT_ID='<reviewed-client-id>'",
        "$env:VRDEX_CLAUDE_CODE_OAUTH_CLIENT_SECRET='<client-secret>'",
        `pnpm smoke:mcp-claude-code -- --mode hosted-http --hosted-url ${hostedUrl} ${hostedDataArgs(options)}`,
        "# Or use claude mcp login vrdex against the same hosted target and capture sanitized client output.",
      ].join("\n"),
      targetEnvironment,
    },
    {
      check: "local-stdio",
      clientName: "Codex desktop and CLI",
      environment: "Windows / Codex project workspace / local stdio",
      hosted: false,
      matrixClient: "codex",
      prompt: smokePrompt("local-stdio"),
      recorder: recorderCommandForMatrixClient({
        check: "local-stdio",
        environment: "Windows / Codex project workspace / local stdio",
        hosted: false,
        matrixClient: "codex",
        targetEnvironment,
      }),
      setup: `Add a project-scoped .codex/config.toml stdio server named vrdex using these command, args, and environment fields, then start a fresh Codex task: ${localDefinition}`,
      setupLanguage: "txt",
      targetEnvironment,
    },
    {
      check: "hosted-anonymous-read",
      clientName: "Codex desktop and CLI",
      environment: `Windows / Codex project workspace / ${hostedUrl} / anonymous`,
      hosted: true,
      matrixClient: "codex",
      prompt: smokePrompt("hosted-anonymous-read", options.hostedQuery),
      recorder: recorderCommandForMatrixClient({
        check: "hosted-anonymous-read",
        environment: `Windows / Codex project workspace / ${hostedUrl} / anonymous`,
        hosted: true,
        matrixClient: "codex",
        targetEnvironment,
      }),
      setup: `Create a new task-specific empty Codex home and auth directory, do not copy any MCP credential or token store into it, and launch Codex with that directory as its home. Add ${hostedUrl} as a project-scoped .codex/config.toml Streamable HTTP server named vrdex without forcing authentication, then verify the public read tools and vrdex_search before any MCP login.`,
      setupLanguage: "txt",
      targetEnvironment,
    },
    {
      check: "hosted-oauth-cli-startup",
      clientName: "Codex CLI",
      environment: `Windows / Codex CLI current version / ${hostedUrl} / hosted OAuth startup`,
      hosted: true,
      matrixClient: "codex",
      prompt: [
        "Use the VRDex MCP server named vrdex.",
        "List the available VRDex tools.",
        "After the scoped OAuth login, call the OAuth-only vrdex_list_my_profiles tool exactly once with no arguments.",
        "Record whether the client displayed the authenticated tool call and whether it succeeded, without retaining profile identifiers.",
      ].join(" "),
      recorder: recorderCommandForMatrixClient({
        check: "hosted-oauth-cli-startup",
        environment: `Windows / Codex CLI current version / ${hostedUrl} / hosted OAuth startup`,
        hosted: true,
        matrixClient: "codex",
        targetEnvironment,
      }),
      setup: `Configure ${hostedUrl} as the vrdex Streamable HTTP server in a task-specific Codex home, run codex mcp login vrdex with scopes mcp:read,profile:read, then start an isolated Codex CLI session in that same home. Record tools/list and call the OAuth-only vrdex_list_my_profiles tool exactly once; do not record profile identifiers.`,
      setupLanguage: "txt",
      targetEnvironment,
    },
    {
      check: "hosted-anonymous-read",
      clientName: "OpenAI Responses API and ChatGPT MCP-capable surfaces",
      environment: `OpenAI Responses API or ChatGPT hosted MCP surface / ${hostedUrl}`,
      hosted: true,
      matrixClient: "openai-chatgpt",
      prompt: [
        "Run the OpenAI Responses API smoke or configure the relevant ChatGPT MCP-capable surface for the VRDex hosted MCP endpoint.",
        "Verify the public read tools appear as anonymous/no-auth tools when the product surface exposes per-tool auth metadata.",
        `Call search with query ${JSON.stringify(options.hostedQuery)}, then call fetch for the first returned result id.`,
        "Record whether the connector forced login before a safe public read.",
      ].join(" "),
      recorder: recorderCommandForMatrixClient({
        check: "hosted-anonymous-read",
        environment: `OpenAI Responses API or ChatGPT hosted MCP surface / ${hostedUrl}`,
        hosted: true,
        matrixClient: "openai-chatgpt",
        targetEnvironment,
      }),
      setup: [
        "# If OPENAI_API_KEY is present in repo-root .env.local, no shell export is required.",
        "# Optional one-off override: $env:OPENAI_API_KEY='<api-key>'",
        `pnpm smoke:mcp-openai -- --hosted-url ${hostedUrl} ${hostedDataArgs(options)}`,
        `# For ChatGPT Apps/Connectors UI evidence, configure the current product surface for ${hostedUrl}. Use ${origin} only when the product asks for an origin separate from the MCP endpoint.`,
      ].join("\n"),
      targetEnvironment,
    },
    {
      check: "hosted-oauth",
      clientName: "OpenAI and ChatGPT MCP-capable surfaces",
      environment: `OpenAI or ChatGPT hosted MCP surface / ${hostedUrl} / hosted OAuth`,
      hosted: true,
      matrixClient: "openai-chatgpt",
      prompt: [
        "Configure the relevant OpenAI or ChatGPT MCP-capable surface for hosted VRDex OAuth.",
        "Record whether the surface accepts public-client Client ID Metadata Documents, uses Dynamic Client Registration, or requires an app review path.",
        `Complete an mcp:read OAuth session if the surface allows it, call search with query ${JSON.stringify(options.hostedQuery)}, then call fetch for the first returned result id.`,
      ].join(" "),
      recorder: recorderCommandForMatrixClient({
        check: "hosted-oauth",
        environment: `OpenAI or ChatGPT hosted MCP surface / ${hostedUrl} / hosted OAuth`,
        hosted: true,
        matrixClient: "openai-chatgpt",
        targetEnvironment,
      }),
      setup: `Configure the current OpenAI or ChatGPT connector surface for ${hostedUrl}. Prefer the public-client Client ID Metadata Document flow when the surface supports it; record any product review requirement instead of marking pass if setup cannot complete.`,
      setupLanguage: "txt",
      targetEnvironment,
    },
    {
      check: "hosted-anonymous-read",
      clientName: "MCP Inspector",
      environment: `Windows / MCP Inspector CLI / ${hostedUrl}`,
      hosted: true,
      matrixClient: "mcp-inspector",
      prompt: smokePrompt("hosted-anonymous-read", options.hostedQuery),
      recorder: recorderCommandForMatrixClient({
        check: "hosted-anonymous-read",
        environment: `Windows / MCP Inspector CLI / ${hostedUrl}`,
        hosted: true,
        matrixClient: "mcp-inspector",
        targetEnvironment,
      }),
      setup: `pnpm smoke:mcp-inspector -- --hosted-url ${hostedUrl} ${inspectorHostedDataArgs(options)}`,
      targetEnvironment,
    },
    {
      check: "hosted-oauth",
      clientName: "MCP Inspector",
      environment: `Windows / MCP Inspector CLI / ${hostedUrl} / hosted OAuth`,
      hosted: true,
      matrixClient: "mcp-inspector",
      prompt: smokePrompt("hosted-oauth", options.hostedQuery),
      recorder: recorderCommandForMatrixClient({
        check: "hosted-oauth",
        environment: `Windows / MCP Inspector CLI / ${hostedUrl} / hosted OAuth`,
        hosted: true,
        matrixClient: "mcp-inspector",
        targetEnvironment,
      }),
      setup: [
        "$env:VRDEX_MCP_INSPECTOR_OAUTH_CLIENT_ID='<reviewed-client-id>'",
        "$env:VRDEX_MCP_INSPECTOR_OAUTH_CLIENT_SECRET='<client-secret>'",
        `pnpm smoke:mcp-inspector -- --hosted-url ${hostedUrl} ${inspectorHostedDataArgs(options)}`,
      ].join("\n"),
      targetEnvironment,
    },
  ];
}

function evidenceStatusLine(template: EvidenceTemplate) {
  if (template.matrixClient === "codex" && template.check === "hosted-oauth-cli-startup") {
    return "Status: pending until Codex CLI lists tools and calls the OAuth-only `vrdex_list_my_profiles` tool after scoped login.";
  }

  return template.matrixClient === "openai-chatgpt"
    ? "Status: pending until a real client session lists tools and calls `search` plus `fetch`."
    : "Status: pending until a real client session lists tools and calls `vrdex_search`.";
}

function evidenceQuery(template: EvidenceTemplate) {
  const searchMatch = /call search with query "([^"]+)"/i.exec(template.prompt);
  const vrdexSearchMatch = /call vrdex_search exactly once with query "([^"]+)"/i.exec(template.prompt);
  const query = searchMatch?.[1] ?? vrdexSearchMatch?.[1];

  assert.equal(
    typeof query,
    "string",
    `${template.matrixClient}/${template.check} prompt must include a quoted query.`,
  );

  return query;
}

function evidenceToolChecklist(template: EvidenceTemplate) {
  if (template.matrixClient === "codex" && template.check === "hosted-oauth-cli-startup") {
    return [
      "- [ ] Client calls the OAuth-only `vrdex_list_my_profiles` tool exactly once with no arguments.",
      "- [ ] Client returns a non-error authenticated result without retaining profile identifiers.",
    ];
  }

  const query = evidenceQuery(template);

  return template.matrixClient === "openai-chatgpt"
    ? [
        `- [ ] Client calls \`search\` with query \`${query}\`.`,
        "- [ ] Client calls `fetch` with the first returned result id.",
        "- [ ] Client returns a non-error structured result and the first result id is recorded.",
      ]
    : [
        `- [ ] Client calls \`vrdex_search\` exactly once with query \`${query}\`, type \`all\`, and limit \`1\`.`,
        "- [ ] Client returns a non-error structured result and the first result slug is recorded.",
      ];
}

function evidencePassGuidance(template: EvidenceTemplate) {
  if (template.matrixClient === "codex" && template.check === "hosted-oauth-cli-startup") {
    return "For `pass`, include the tool list and the authenticated `vrdex_list_my_profiles` call without profile identifiers. For `fail`, include the exact failed step, client-visible error, client version, auth mode, and any upstream issue link without credentials.";
  }

  return template.matrixClient === "openai-chatgpt"
    ? "For `pass`, include the tool list, the `search` and `fetch` calls, and the first returned id. For `fail`, include the exact failed step, client-visible error, client version, auth mode, and any upstream issue link without including credentials."
    : "For `pass`, include the tool list, the `vrdex_search` call, and the first returned slug. For `fail`, include the exact failed step, client-visible error, client version, auth mode, and any upstream issue link without including credentials.";
}

export async function writeEvidenceTemplate(outputPath: string, template: EvidenceTemplate) {
  const targetLine = template.hosted
    ? `Target environment: ${template.targetEnvironment}`
    : "Target environment: not applicable for local stdio";
  const evidenceFileRecorder = `pnpm record:mcp-client-smoke -- --evidence-file ${psSingleQuote(outputPath)}`;
  const hostedOAuthPrereqSection = template.check.startsWith("hosted-oauth")
    ? [
        "## Hosted OAuth Prerequisite Audit",
        "",
        "Run this before attempting the hosted OAuth session:",
        "",
        "```powershell",
        "pnpm ops:mcp-hosted-oauth-prereqs",
        "```",
        "",
        "Use `pnpm ops:mcp-hosted-oauth-prereqs -- --require-ready` when this row must fail closed until reviewed OAuth secrets or temporary credential generation are configured.",
        "",
      ]
    : [];
  const content = [
    `# ${template.clientName} ${template.check} MCP Smoke Evidence`,
    "",
    evidenceStatusLine(template),
    "",
    `Matrix row: ${template.matrixClient}/${template.check}`,
    `Environment: ${template.environment}`,
    targetLine,
    "",
    ...hostedOAuthPrereqSection,
    "## Setup",
    "",
    `\`\`\`${template.setupLanguage ?? "powershell"}`,
    template.setup,
    "```",
    "",
    "## Smoke Prompt",
    "",
    "```txt",
    template.prompt,
    "```",
    "",
    "## Evidence Checklist",
    "",
    "- [ ] Client session shows the VRDex MCP server named `vrdex`.",
    "- [ ] Client lists the expected VRDex tools.",
    ...evidenceToolChecklist(template),
    template.check === "hosted-oauth"
      ? "- [ ] Hosted OAuth prerequisites are ready, or the exact reviewed-secret / temporary-credential blocker is recorded."
      : undefined,
    template.check === "hosted-anonymous-read"
      ? "- [ ] The client does not force login before the anonymous public-read call, or that login requirement is recorded as the failure."
      : undefined,
    "- [ ] Screenshot or transcript is sanitized before the row is recorded.",
    "- [ ] No bearer tokens, OAuth client secrets, full authorization headers, or private account details are captured.",
    "",
    evidencePassGuidance(template),
    "",
    "## Sanitized Evidence Summary",
    "",
    "Replace this paragraph with the sanitized screenshot path, transcript path, PR artifact URL, or failure summary before running the recorder command. Keep tokens, OAuth client secrets, full authorization headers, and private account details out of this section.",
    "",
    "## Recorder Command",
    "",
    "After the client session is complete, change the `Status:` line above to `pass` or `fail`, replace the sanitized evidence summary, then run:",
    "",
    "```powershell",
    evidenceFileRecorder,
    "```",
    "",
    "Expanded recorder command, for reference:",
    "",
    "```powershell",
    template.recorder,
    "```",
    "",
  ].filter((line) => line !== undefined).join("\n");

  await writeFile(outputPath, content, "utf8");
}

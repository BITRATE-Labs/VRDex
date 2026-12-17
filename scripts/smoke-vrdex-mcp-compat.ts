import { applySmokeArguments, envFlag, hostedDataFlags, requiredValue } from "./lib/mcp-smoke-options";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { resolve } from "node:path";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";
import { startVrdexMcpApiFixture } from "../packages/vrdex-mcp/tests/api-fixture";
import { type SmokeOptions, type JsonRpcMessage, type SmokeResult } from "./lib/mcp-compat-http";
import { localExpectedTools } from "./lib/mcp-compat-tools";
import { smokeHostedHttp } from "./lib/mcp-compat-hosted";

export {
  hostedExpectedToolNames,
  assertHostedContributionSchemas,
  assertHostedToolSecuritySchemes,
} from "./lib/mcp-compat-tools";
export { smokeHostedClientMetadataDocument } from "./lib/mcp-compat-oauth";

function markdownCell(value: string) {
  return value
    .replaceAll("\r", " ")
    .replaceAll("\n", " ")
    .replaceAll("|", "\\|")
    .trim();
}

function parseArgs(argv: string[]): SmokeOptions {
  const options: SmokeOptions = {
    clientMetadataDocument: envFlag("VRDEX_MCP_SMOKE_CIMD"),
    continueOnFailure: envFlag("VRDEX_MCP_SMOKE_CONTINUE_ON_FAILURE"),
    dynamicRegistration: envFlag("VRDEX_MCP_SMOKE_DCR"),
    hostedOnly: envFlag("VRDEX_MCP_SMOKE_HOSTED_ONLY"),
    hostedDataPublicReads: envFlag("VRDEX_MCP_SMOKE_DATA"),
    hostedSearchQuery: process.env.VRDEX_MCP_SMOKE_QUERY?.trim() || "club",
  };

  const hostedUrl = process.env.VRDEX_MCP_SMOKE_URL?.trim();

  if (hostedUrl) {
    options.hostedUrl = hostedUrl;
  }

  applySmokeArguments(argv, {
    readValue: requiredValue,
    flags: {
      ...hostedDataFlags(options),
      "--cimd": () => { options.clientMetadataDocument = true; },
      "--client-metadata-document": () => { options.clientMetadataDocument = true; },
      "--dcr": () => { options.dynamicRegistration = true; },
      "--dynamic-client-registration": () => { options.dynamicRegistration = true; },
      "--continue-on-failure": () => { options.continueOnFailure = true; },
      "--hosted-only": () => { options.hostedOnly = true; },
    },
    values: {
      "--hosted-url": (value) => { options.hostedUrl = value.trim(); },
      "--hosted-query": (value) => { options.hostedSearchQuery = value.trim(); },
    },
  });

  return options;
}

async function callTool(args: {
  id: number;
  messages: JsonRpcMessage[];
  name: string;
  onMessage: (listener: () => void) => void;
  send: (message: JsonRpcMessage) => void;
  stderr: string[];
  toolArgs: Record<string, unknown>;
}) {
  args.send({
    jsonrpc: "2.0",
    id: args.id,
    method: "tools/call",
    params: {
      arguments: args.toolArgs,
      name: args.name,
    },
  });

  const call = await waitForMessage(args.messages, args.onMessage, args.id, args.stderr, args.name);

  assert.equal(Boolean(call.error), false, `${args.name} returned a JSON-RPC error`);

  return call;
}

function stdioCommand() {
  return { command: process.execPath, args: ["--import", "tsx", "packages/vrdex-mcp/src/stdio.ts"] };
}

function waitForMessage(
  messages: JsonRpcMessage[],
  onMessage: (listener: () => void) => void,
  id: number,
  stderr: string[],
  label: string,
) {
  return new Promise<JsonRpcMessage>((resolve, reject) => {
    const timeout = setTimeout(() => {
      reject(new Error(`Timed out waiting for ${label} JSON-RPC response ${id}. stderr: ${stderr.join("")}`));
    }, 10_000);

    function check() {
      const message = messages.find((item) => item.id === id);

      if (message !== undefined) {
        clearTimeout(timeout);
        resolve(message);
      }
    }

    onMessage(check);
    check();
  });
}

async function smokeLocalStdioProtocol() {
  const fixture = await startVrdexMcpApiFixture();
  const messages: JsonRpcMessage[] = [];
  const stderr: string[] = [];
  const messageListeners = new Set<() => void>();
  const command = stdioCommand();
  const child = spawn(command.command, command.args, {
    cwd: process.cwd(),
    env: {
      ...process.env,
      VRDEX_API_BASE_URL: fixture.origin,
      VRDEX_API_TOKEN: "vrdx_mcp_smoke_token",
    },
    stdio: ["pipe", "pipe", "pipe"],
  });
  const lines = createInterface({ input: child.stdout });

  function onMessage(listener: () => void) {
    messageListeners.add(listener);
  }

  function send(message: JsonRpcMessage) {
    child.stdin.write(`${JSON.stringify(message)}\n`);
  }

  lines.on("line", (line) => {
    messages.push(JSON.parse(line) as JsonRpcMessage);

    for (const listener of messageListeners) {
      listener();
    }
  });

  child.stderr.on("data", (chunk: Buffer) => {
    stderr.push(chunk.toString("utf8"));
  });

  try {
    send({
      jsonrpc: "2.0",
      id: 1,
      method: "initialize",
      params: {
        capabilities: {},
        clientInfo: { name: "vrdex-mcp-stdio-smoke", version: "smoke" },
        protocolVersion: "2025-06-18",
      },
    });

    const initialized = await waitForMessage(messages, onMessage, 1, stderr, "Local stdio MCP protocol");

    assert.equal(Boolean(initialized.error), false);

    send({ jsonrpc: "2.0", method: "notifications/initialized", params: {} });
    send({ jsonrpc: "2.0", id: 2, method: "tools/list", params: {} });

    const tools = await waitForMessage(messages, onMessage, 2, stderr, "Local stdio MCP protocol");
    const toolNames = ((tools.result as { tools: Array<{ name: string }> }).tools).map((tool) => tool.name);

    assert.deepEqual(toolNames, localExpectedTools);

    await callTool({
      id: 3,
      messages,
      name: "vrdex_search",
      onMessage,
      send,
      stderr,
      toolArgs: { limit: 2, query: "club", type: "event" },
    });
    await callTool({
      id: 4,
      messages,
      name: "vrdex_get_profile",
      onMessage,
      send,
      stderr,
      toolArgs: { profileType: "community", slug: "basic-bit" },
    });
    await callTool({
      id: 5,
      messages,
      name: "vrdex_get_event",
      onMessage,
      send,
      stderr,
      toolArgs: { slug: "club-night" },
    });
    await callTool({
      id: 6,
      messages,
      name: "vrdex_list_upcoming_events",
      onMessage,
      send,
      stderr,
      toolArgs: { limit: 1 },
    });
    await callTool({
      id: 7,
      messages,
      name: "vrdex_get_world",
      onMessage,
      send,
      stderr,
      toolArgs: { slug: "club-world" },
    });
    await callTool({
      id: 8,
      messages,
      name: "vrdex_list_active_worlds",
      onMessage,
      send,
      stderr,
      toolArgs: { limit: 1 },
    });

    assert.equal(fixture.captured.length, 6);
    assert.deepEqual(
      fixture.captured.map((request) => request.pathname),
      [
        "/api/v0/search",
        "/api/v0/communities/basic-bit",
        "/api/v0/events/club-night",
        "/api/v0/events/upcoming",
        "/api/v0/worlds/club-world",
        "/api/v0/worlds/active",
      ],
    );
    const expectedQueries = [
      [0, "q", "club"],
      [0, "type", "event"],
      [0, "limit", "2"],
      [3, "limit", "1"],
      [5, "limit", "1"],
    ] as const;
    for (const [index, key, expected] of expectedQueries) {
      assert.equal(fixture.captured[index]?.searchParams.get(key), expected, `request ${index}: ${key}`);
    }
    await callTool({ id: 103, messages, name: "vrdex_get_profile_media", onMessage, send, stderr,
      toolArgs: { slug: "target", assetId: "asset" } });
    assert.equal(fixture.captured.at(-1)?.pathname, "/api/v0/profiles/target/assets/asset");
  } finally {
    child.stdin.end();
    child.kill();
    lines.close();
    await fixture.close();
  }
}

async function main() {
  const options = parseArgs(process.argv.slice(2));
  const results: SmokeResult[] = [];

  if (!options.hostedOnly) {
    await smokeLocalStdioProtocol();
    results.push({
      details: "stdio initialize, tool list, and all curated read tool calls passed",
      name: "Local stdio MCP protocol",
      status: "pass",
    });
  }

  await smokeHostedHttp(results, options);

  console.log("| Smoke target | Status | Details |");
  console.log("| --- | --- | --- |");

  for (const result of results) {
    console.log(`| ${markdownCell(result.name)} | ${result.status} | ${markdownCell(result.details)} |`);
  }

  const failed = results.filter((result) => result.status === "fail");
  if (failed.length > 0) {
    throw new Error(`Hosted MCP smoke failed: ${failed.map((result) => result.name).join(", ")}`);
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((error: unknown) => {
    console.error(error instanceof Error ? error.message : error);
    process.exitCode = 1;
  });
}

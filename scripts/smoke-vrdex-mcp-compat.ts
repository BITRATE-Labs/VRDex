import { applySmokeArguments, envFlag, hostedDataFlags, requiredValue } from "./lib/mcp-smoke-options";
import assert from "node:assert/strict";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { startVrdexMcpApiFixture } from "../packages/vrdex-mcp/tests/api-fixture";
import { startStdio } from "../packages/vrdex-mcp/tests/stdio-client";
import { type SmokeOptions, type SmokeResult } from "./lib/mcp-compat-http";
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

async function smokeLocalStdioProtocol() {
  const fixture = await startVrdexMcpApiFixture();
  const client = startStdio({
    cwd: process.cwd(),
    env: {
      ...process.env,
      VRDEX_API_BASE_URL: fixture.origin,
      VRDEX_API_TOKEN: "vrdx_mcp_smoke_token",
    },
    protocolLabel: "Local stdio MCP protocol",
  });

  try {
    const initialized = await client.initialize({ name: "vrdex-mcp-stdio-smoke", version: "smoke" });
    assert.equal(Boolean(initialized.error), false);

    const tools = await client.listTools();
    const toolNames = ((tools.result as { tools: Array<{ name: string }> }).tools).map((tool) => tool.name);

    assert.deepEqual(toolNames, localExpectedTools);

    await client.call(3, "vrdex_search", { limit: 2, query: "club", type: "event" });
    await client.call(4, "vrdex_get_profile", { profileType: "community", slug: "basic-bit" });
    await client.call(5, "vrdex_get_event", { slug: "club-night" });
    await client.call(6, "vrdex_list_upcoming_events", { limit: 1 });
    await client.call(7, "vrdex_get_world", { slug: "club-world" });
    await client.call(8, "vrdex_list_active_worlds", { limit: 1 });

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
    await client.call(103, "vrdex_get_profile_media", { slug: "target", assetId: "asset" });
    assert.equal(fixture.captured.at(-1)?.pathname, "/api/v0/profiles/target/assets/asset");
  } finally {
    client.close();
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

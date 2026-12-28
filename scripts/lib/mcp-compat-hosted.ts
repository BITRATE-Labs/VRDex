import assert from "node:assert/strict";
import {
  type HostedOAuthMetadata,
  type SmokeOptions,
  type SmokeResult,
  postMcpJsonRpc,
  assertHttpStatus,
  parseMcpHttpResponse,
  assertMcpToolSuccess,
  assertNonEmptyResults,
  hostedSmokeUrl,
  runHostedDiagnosticStep,
} from "./mcp-compat-http";
import {
  type HostedToolDescriptor,
  hostedExpectedTools,
  assertHostedToolSecuritySchemes,
  assertHostedContributionSchemas,
  writeToolNames,
  ownedReadToolNames,
  writeToolResourceScopes,
  ownedReadToolScopes,
} from "./mcp-compat-tools";
import {
  smokeHostedOAuthMetadata,
  smokeHostedDynamicClientRegistration,
  smokeHostedClientMetadataDocument,
} from "./mcp-compat-oauth";

async function smokeHostedDataBackedPublicRead(url: URL, options: SmokeOptions, results: SmokeResult[]) {
  if (!options.hostedDataPublicReads) {
    results.push({
      details: "pass --hosted-data or set VRDEX_MCP_SMOKE_DATA=1 to exercise non-empty search against a production-like Convex backend",
      name: "Hosted data-backed public read tool call",
      status: "skip",
    });

    return;
  }

  assert.notEqual(options.hostedSearchQuery, "", "--hosted-data requires a non-empty hosted search query.");

  const dataBackedSearch = await postMcpJsonRpc(url, {
    jsonrpc: "2.0",
    id: 4,
    method: "tools/call",
    params: {
      arguments: { limit: 1, query: options.hostedSearchQuery, type: "all" },
      name: "vrdex_search",
    },
  });

  await assertHttpStatus(dataBackedSearch, 200, "Hosted data-backed vrdex_search");

  const dataSearchBody = (await parseMcpHttpResponse(dataBackedSearch)) as {
    error?: unknown;
    result?: {
      isError?: unknown;
      structuredContent?: {
        query?: unknown;
        results?: unknown;
        type?: unknown;
      };
    };
  };

  assertMcpToolSuccess(dataSearchBody, "Hosted data-backed vrdex_search");
  assert.equal(dataSearchBody.result?.structuredContent?.query, options.hostedSearchQuery);
  assert.equal(dataSearchBody.result?.structuredContent?.type, "all");
  assertNonEmptyResults(dataSearchBody.result?.structuredContent?.results, "Hosted data-backed vrdex_search");

  results.push({
    details: `anonymous vrdex_search returned at least one public result for query=${JSON.stringify(options.hostedSearchQuery)}`,
    name: "Hosted data-backed public read tool call",
    status: "pass",
  });
}

async function smokeHostedOpenAiCompatibleSearchFetch(url: URL, options: SmokeOptions, results: SmokeResult[]) {
  if (!options.hostedDataPublicReads) {
    results.push({
      details: "pass --hosted-data or set VRDEX_MCP_SMOKE_DATA=1 to require data-backed search plus fetch aliases",
      name: "Hosted OpenAI-compatible search/fetch",
      status: "skip",
    });

    return;
  }

  assert.notEqual(options.hostedSearchQuery, "", "--hosted-data requires a non-empty hosted search query.");

  const search = await postMcpJsonRpc(url, {
    jsonrpc: "2.0",
    id: 6,
    method: "tools/call",
    params: {
      arguments: { query: options.hostedSearchQuery },
      name: "search",
    },
  });

  await assertHttpStatus(search, 200, "Hosted OpenAI-compatible search");

  const searchBody = (await parseMcpHttpResponse(search)) as {
    error?: unknown;
    result?: {
      isError?: unknown;
      structuredContent?: {
        results?: unknown;
      };
    };
  };

  assertMcpToolSuccess(searchBody, "Hosted OpenAI-compatible search");

  const searchResults = assertNonEmptyResults(
    searchBody.result?.structuredContent?.results,
    "Hosted OpenAI-compatible search",
  );
  const firstResult = searchResults[0] as { id?: unknown };

  if (typeof firstResult.id !== "string") {
    assert.fail("Hosted OpenAI-compatible search first result did not include an id.");
  }

  const firstResultId = firstResult.id;

  const fetchResult = await postMcpJsonRpc(url, {
    jsonrpc: "2.0",
    id: 7,
    method: "tools/call",
    params: {
      arguments: { id: firstResultId },
      name: "fetch",
    },
  });

  await assertHttpStatus(fetchResult, 200, "Hosted OpenAI-compatible fetch");

  const fetchBody = (await parseMcpHttpResponse(fetchResult)) as {
    error?: unknown;
    result?: {
      isError?: unknown;
      structuredContent?: {
        text?: unknown;
      };
    };
  };

  assertMcpToolSuccess(fetchBody, "Hosted OpenAI-compatible fetch");
  const fetchText = fetchBody.result?.structuredContent?.text;

  if (typeof fetchText !== "string") {
    assert.fail("Hosted OpenAI-compatible fetch did not return document text.");
  }

  assert.notEqual(fetchText.trim(), "");

  results.push({
    details: `search returned id=${firstResultId} and fetch returned non-empty document text for query=${JSON.stringify(options.hostedSearchQuery)}`,
    name: "Hosted OpenAI-compatible search/fetch",
    status: "pass",
  });
}

async function initializeServer(url: URL) {
  const initialized = await postMcpJsonRpc(url, {
    jsonrpc: "2.0",
    id: 1,
    method: "initialize",
    params: {
      capabilities: {},
      clientInfo: { name: "vrdex-mcp-hosted-smoke", version: "0.0.0" },
      protocolVersion: "2025-06-18",
    },
  });

  await assertHttpStatus(initialized, 200, "Hosted initialize");
  assert.match(JSON.stringify(await parseMcpHttpResponse(initialized)), /"name":"vrdex"/);
}

async function verifyHostedCatalog(url: URL) {
  const listed = await postMcpJsonRpc(url, {
    jsonrpc: "2.0",
    id: 2,
    method: "tools/list",
    params: {},
  });

  await assertHttpStatus(listed, 200, "Hosted tools/list");
  const toolsResponse = (await parseMcpHttpResponse(listed)) as {
    result?: {
      tools?: HostedToolDescriptor[];
    };
  };
  const listedTools = toolsResponse.result?.tools;

  assert.equal(Array.isArray(listedTools), true, "Hosted tools/list did not return a tools array.");

  const toolsBody = JSON.stringify(toolsResponse);

  for (const toolName of hostedExpectedTools) {
    assert.match(toolsBody, new RegExp(`"name":"${toolName}"`));
  }

  for (const tool of listedTools ?? []) {
    assertHostedToolSecuritySchemes(tool);
    assertHostedContributionSchemas(tool);
  }

  const listedToolNames = new Set((listedTools ?? []).map((tool) => String(tool.name)));
  // Asserted, not merely observed. Reading this as a flag meant a deployment
  // that failed to register one write tool made the flag false, skipped every
  // scope assertion below, and passed: the read-only `hostedExpectedTools`
  // list was the only thing actually required.
  for (const toolName of writeToolNames) {
    assert.equal(
      listedToolNames.has(toolName),
      true,
      `Hosted MCP did not list the ${toolName} write tool.`,
    );
  }

  // Same rule for the owned-inventory reads. Without one of these an owner
  // cannot read the revision every update has to pin, so a deployment missing
  // it can still write nothing.
  for (const toolName of ownedReadToolNames) {
    assert.equal(
      listedToolNames.has(toolName),
      true,
      `Hosted MCP did not list the ${toolName} owned-read tool.`,
    );
  }
}

async function verifyAnonymousSearch(url: URL, results: SmokeResult[]) {
  const anonymousSearch = await postMcpJsonRpc(url, {
    jsonrpc: "2.0",
    id: 3,
    method: "tools/call",
    params: {
      arguments: { limit: 1, query: "", type: "all" },
      name: "vrdex_search",
    },
  });

  await assertHttpStatus(anonymousSearch, 200, "Hosted anonymous vrdex_search");

  const searchBody = (await parseMcpHttpResponse(anonymousSearch)) as {
    error?: unknown;
    result?: {
      structuredContent?: {
        query?: unknown;
        results?: unknown;
        type?: unknown;
      };
    };
  };

  assert.equal(searchBody.error, undefined);
  assert.equal(searchBody.result?.structuredContent?.query, "");
  assert.equal(searchBody.result?.structuredContent?.type, "all");
  assert.equal(Array.isArray(searchBody.result?.structuredContent?.results), true);

  results.push({
    details: "anonymous vrdex_search invocation returned structured public-read content",
    name: "Hosted anonymous read tool call",
    status: "pass",
  });
}

async function verifyInvalidBearerChallenge(url: URL) {
  const invalidBearer = await postMcpJsonRpc(
    url,
    {
      jsonrpc: "2.0",
      id: 5,
      method: "tools/list",
      params: {},
    },
    "Bearer not-a-jwt",
  );

  await assertHttpStatus(invalidBearer, 401, "Hosted invalid bearer challenge");
  assert.match(invalidBearer.headers.get("www-authenticate") ?? "", /resource_metadata=/);
  assert.match(invalidBearer.headers.get("www-authenticate") ?? "", /scope="mcp:read"/);
}

function assertResourceScopes(metadata: HostedOAuthMetadata) {
  assert.equal(metadata.scopes.includes("mcp:write"), true);

  // Every resource scope a listed write tool needs. Asserting only the event
  // pair let a deployment advertise the profile tools while omitting
  // `profile:write` from its protected-resource metadata, which is exactly
  // the shape that leaves a discovered client unable to call them.
  for (const toolName of writeToolNames) {
    const resourceScope = writeToolResourceScopes[toolName];

    assert.equal(
      metadata.scopes.includes(resourceScope),
      true,
      `Hosted protected-resource metadata omits ${resourceScope}, required by ${toolName}.`,
    );
  }

  for (const toolName of ownedReadToolNames) {
    const resourceScopes = ownedReadToolScopes[toolName];

    for (const resourceScope of Array.isArray(resourceScopes) ? resourceScopes : [resourceScopes]) {
      assert.equal(
        metadata.scopes.includes(resourceScope),
        true,
        `Hosted protected-resource metadata omits ${resourceScope}, required by ${toolName}.`,
      );
    }
  }
}

export async function smokeHostedHttp(results: SmokeResult[], options: SmokeOptions) {
  const url = hostedSmokeUrl(options);

  if (url === undefined) {
    results.push({
      details: "pass --hosted-url or set VRDEX_MCP_SMOKE_URL to test a deployed Streamable HTTP endpoint",
      name: "Hosted Streamable HTTP MCP",
      status: "skip",
    });

    return;
  }

  await initializeServer(url);
  await verifyHostedCatalog(url);
  await verifyAnonymousSearch(url, results);

  await runHostedDiagnosticStep(results, options, "Hosted data-backed public read tool call", () =>
    smokeHostedDataBackedPublicRead(url, options, results),
  );
  await runHostedDiagnosticStep(results, options, "Hosted OpenAI-compatible search/fetch", () =>
    smokeHostedOpenAiCompatibleSearchFetch(url, options, results),
  );

  await verifyInvalidBearerChallenge(url);
  const metadata = await smokeHostedOAuthMetadata(url, results);
  assertResourceScopes(metadata);

  await runHostedDiagnosticStep(results, options, "Hosted Dynamic Client Registration", () =>
    smokeHostedDynamicClientRegistration(metadata, options, results),
  );
  await runHostedDiagnosticStep(results, options, "Hosted Client ID Metadata Document", () =>
    smokeHostedClientMetadataDocument(metadata, options, results),
  );

  const token = process.env.VRDEX_MCP_SMOKE_TOKEN?.trim();

  if (token) {
    const authenticated = await postMcpJsonRpc(
      url,
      {
        jsonrpc: "2.0",
        id: 8,
        method: "tools/list",
        params: {},
      },
      `Bearer ${token}`,
    );

    await assertHttpStatus(authenticated, 200, "Hosted authenticated tools/list");
    assert.match(JSON.stringify(await parseMcpHttpResponse(authenticated)), /"tools"/);
  }

  results.push({
    details: token
      ? "anonymous, read tool, OAuth challenge, and supplied bearer token passed"
      : "anonymous, read tool, and OAuth challenge passed",
    name: "Hosted Streamable HTTP MCP",
    status: "pass",
  });
}

import { PublicProfileMediaDetailsSchema } from "@vrdex/api-contracts";
import { publicMediaDetails, lineupRoster, startVrdexMcpApiFixture } from "./api-fixture";
import assert from "node:assert/strict";
import { createInterface } from "node:readline";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import test from "node:test";
import { hasLegacySchemaId } from "../../api-contracts/tests/schema-inspection";

type JsonRpcMessage = {
  error?: unknown;
  id?: number | string | null;
  jsonrpc: "2.0";
  method?: string;
  params?: unknown;
  result?: unknown;
};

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

  const call = await waitForMessage(args.messages, args.onMessage, args.id, args.stderr);

  assert.equal(Boolean(call.error), false, `${args.name} returned a JSON-RPC error`);

  return call;
}

function waitForMessage(
  messages: JsonRpcMessage[],
  onMessage: (listener: () => void) => void,
  id: number,
  stderr: string[],
) {
  return new Promise<JsonRpcMessage>((resolve, reject) => {
    const timeout = setTimeout(() => {
      reject(new Error(`Timed out waiting for JSON-RPC response ${id}. stderr: ${stderr.join("")}`));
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

function stdioCommand() {
  return { command: process.execPath, args: ["--import", "tsx", "packages/vrdex-mcp/src/stdio.ts"] };
}

function startStdio(env: NodeJS.ProcessEnv) {
  const messages: JsonRpcMessage[] = [];
  const stderr: string[] = [];
  const messageListeners = new Set<() => void>();
  const repoRoot = fileURLToPath(new URL("../../../", import.meta.url));
  const command = stdioCommand();
  const child = spawn(command.command, command.args, {
    cwd: repoRoot,
    env,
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

  async function initialize(name: string) {
    send({
      jsonrpc: "2.0",
      id: 1,
      method: "initialize",
      params: {
        capabilities: {},
        clientInfo: { name: name, version: "0.0.0" },
        protocolVersion: "2025-06-18",
      },
    });

    return waitForMessage(messages, onMessage, 1, stderr);
  }

  async function listTools() {
    send({ jsonrpc: "2.0", method: "notifications/initialized", params: {} });
    send({ jsonrpc: "2.0", id: 2, method: "tools/list", params: {} });

    return waitForMessage(messages, onMessage, 2, stderr);
  }

  function call(id: number, name: string, toolArgs: Record<string, unknown>) {
    return callTool({ id, messages, name, onMessage, send, stderr, toolArgs });
  }

  async function expectCleanExit() {
    const exited = new Promise<number | null>((resolve, reject) => {
      const timeout = setTimeout(() => reject(new Error("stdio did not exit on EOF")), 5_000);
      child.once("exit", (code) => { clearTimeout(timeout); resolve(code); });
    });
    child.stdin.end();
    assert.equal(await exited, 0);
  }

  function close() {
    child.stdin.end();
    child.kill();
    lines.close();
  }

  return { initialize, listTools, call, expectCleanExit, close };
}

type Call = ReturnType<typeof startStdio>["call"];

function assertToolCatalog(tools: JsonRpcMessage) {
  const listedTools = (tools.result as { tools: ListedTool[] }).tools;
  assert.deepEqual(
    listedTools.map((tool) => tool.name),
    [
      "vrdex_event_intake_draft_save", "vrdex_event_intake_draft_get",
      "vrdex_event_intake_extract", "vrdex_event_intake_publish",
      "vrdex_event_intake_poster_upload_begin", "vrdex_event_intake_poster_upload_complete",
      "vrdex_event_intake_artwork_select", "vrdex_event_intake_event_get", "vrdex_event_intake_event_update",
      "vrdex_event_intake_event_retract", "vrdex_event_intake_poster_upload_bytes",
      "vrdex_search",
      "vrdex_get_profile_media",
      "vrdex_get_profile",
      "vrdex_get_event",
      "vrdex_list_upcoming_events",
      "vrdex_get_world",
      "vrdex_list_active_worlds",
      "vrdex_list_my_profiles",
      "vrdex_event_create",
      "vrdex_event_update",
      "vrdex_profile_update",
      "vrdex_profile_submit",
    ],
  );
  assertToolMetadata(listedTools);
}

type ListedTool = {
  name: string;
  annotations?: unknown;
  outputSchema?: unknown;
};

function assertToolMetadata(listedTools: ListedTool[]) {
  // A read, but credentialed, so it belongs to this list rather than the
  // anonymous one the next test asserts.
  assert.deepEqual(listedTools.find((tool) => tool.name === "vrdex_list_my_profiles")?.annotations, {
    idempotentHint: true,
    readOnlyHint: true,
  });
  assert.equal(listedTools.every((tool) => !hasLegacySchemaId(tool.outputSchema)), true);
  const eventOutputSchema = JSON.stringify(listedTools.find((tool) => tool.name === "vrdex_get_event")?.outputSchema);
  for (const field of ["playbackKey", "streamId", "outboundLinks", "watchMode"]) {
    assert.ok(eventOutputSchema.includes(field), `Event output schema declares ${field}`);
  }
  for (const [name, destructiveHint] of [
    ["vrdex_profile_update", true],
    ["vrdex_profile_submit", false],
    ["vrdex_event_create", false],
    ["vrdex_event_update", true],
  ] as const) {
    assert.deepEqual(listedTools.find((tool) => tool.name === name)?.annotations, {
      destructiveHint,
      idempotentHint: false,
      openWorldHint: true,
      readOnlyHint: false,
    });
  }
}

async function verifyPublicReads(call: Call) {
  const search = await call(3, "vrdex_search", { limit: 2, query: "club", type: "event" });

  assert.deepEqual((search.result as { structuredContent: unknown }).structuredContent, {
    query: "club",
    type: "event",
    results: [
      {
        entityType: "event",
        routePath: "/events/club-night",
        score: 1,
        slug: "club-night",
        title: "Club Night",
      },
    ],
  });
  const profile = await call(4, "vrdex_get_profile", { profileType: "community", slug: "basic-bit" });
  assert.equal(
    (profile.result as { structuredContent?: { telemetry?: { currentPopulation?: { value?: number } } } }).structuredContent?.telemetry?.currentPopulation?.value,
    42,
  );
  const eventRead = await call(5, "vrdex_get_event", { slug: "club-night" });
  const eventResult = eventRead.result as { structuredContent: typeof lineupRoster; content: Array<{ text: string }> };
  assert.deepEqual(eventResult.structuredContent.slots, lineupRoster.slots);
  assert.equal(eventResult.structuredContent.watchMode, "performer_sequence");
  assert.deepEqual(JSON.parse(eventResult.content[0]!.text).slots, lineupRoster.slots);
  await call(6, "vrdex_list_upcoming_events", { limit: 1 });
  await call(7, "vrdex_get_world", { slug: "club-world" });
  await call(8, "vrdex_list_active_worlds", { limit: 1 });
}

async function verifyEventWrites(call: Call, origin: string) {
  const create = await call(9, "vrdex_event_create", {
      communitySlug: "basic-bit",
      startAt: 1_798_761_600_000,
      title: "Created Club Night",
    });
  assert.deepEqual((create.result as { structuredContent: unknown }).structuredContent, {
    canonicalUrl: `${origin}/events/created-club-night`,
    event: {
      id: "event_created",
      slug: "created-club-night",
      source: { label: "VRDex", sourceType: "manual" },
      startAt: 1_798_761_600_000,
      title: "Club Night",
      watchSurfaceEnabled: false,
      ...lineupRoster,
    },
    eventId: "event_created",
    eventPath: "/events/created-club-night",
    slug: "created-club-night",
  });
  const update = await call(10, "vrdex_event_update", {
      slug: "club-night",
      update: { summary: null },
    });
  assert.equal(
    (update.result as { structuredContent?: { canonicalUrl?: string } }).structuredContent?.canonicalUrl,
    `${origin}/events/club-night`,
  );
}

function createEventArgs(title: string) {
  return { communitySlug: "basic-bit", startAt: 1_798_761_600_000, title };
}

function updateEventArgs(summary: string) {
  return { slug: "club-night", update: { summary } };
}

async function verifyWriteErrors(call: Call) {
  const uncertain = /may already have accepted the mutation/;
  const create = "vrdex_event_create";
  const update = "vrdex_event_update";
  const scenarios = [
    [11, create, createEventArgs("Readback Failure"), /write for slug "missing-readback"/, true],
    [12, create, createEventArgs("Indeterminate Create"), uncertain, true],
    [13, update, updateEventArgs("Indeterminate Update"), uncertain, true],
    [14, create, createEventArgs("Thrown Readback"), /write for slug "invalid-readback"/, true],
    [15, create, createEventArgs("Server Error After Create"), uncertain, false],
    [16, update, updateEventArgs("Server Error After Update"), uncertain, false],
  ] as const;

  for (const [id, tool, args, message, checkRetryGuidance] of scenarios) {
    const response = await call(id, tool, args);
    const result = response.result as { content?: Array<{ text?: string }>; isError?: boolean };
    const text = result.content?.[0]?.text ?? "";
    assert.equal(result.isError, true);
    assert.match(text, message);
    if (checkRetryGuidance) assert.match(text, /Do not retry the mutation automatically/);
  }
}

function assertRequests(fixture: Awaited<ReturnType<typeof startVrdexMcpApiFixture>>) {
  assert.equal(fixture.captured.length, 18);
  assert.deepEqual(
    fixture.captured.map((request) => request.pathname),
    [
      "/api/v0/search",
      "/api/v0/communities/basic-bit",
      "/api/v0/events/club-night",
      "/api/v0/events/upcoming",
      "/api/v0/worlds/club-world",
      "/api/v0/worlds/active",
      "/api/v0/events",
      "/api/v0/events/created-club-night",
      "/api/v0/events/club-night",
      "/api/v0/events/club-night",
      "/api/v0/events",
      "/api/v0/events/missing-readback",
      "/api/v0/events",
      "/api/v0/events/club-night",
      "/api/v0/events",
      "/api/v0/events/invalid-readback",
      "/api/v0/events",
      "/api/v0/events/club-night",
    ],
  );
  assert.equal(fixture.captured[0]?.searchParams.get("q"), "club");
  assert.equal(fixture.captured[0]?.searchParams.get("type"), "event");
  assert.equal(fixture.captured[0]?.searchParams.get("limit"), "2");
  assert.equal(fixture.captured[3]?.searchParams.get("limit"), "1");
  assert.equal(fixture.captured[5]?.searchParams.get("limit"), "1");
  const authenticatedMutationIndexes = new Set([6, 8, 10, 12, 13, 14, 16, 17]);
  fixture.captured.forEach((request, index) => {
    assert.equal(
      request.authorization,
      authenticatedMutationIndexes.has(index) ? "Bearer vrdx_stdio_token" : undefined,
    );
  });
  assert.equal(fixture.captured[6]?.method, "POST");
  assert.deepEqual(fixture.captured[6]?.body, {
    communitySlug: "basic-bit",
    startAt: 1_798_761_600_000,
    title: "Created Club Night",
  });
  assert.equal(fixture.captured[8]?.method, "PATCH");
  assert.deepEqual(fixture.captured[8]?.body, { summary: null });
}

async function verifyMediaAndIntake(call: Call) {
  const media = await call(101, "vrdex_get_profile_media", { slug: "target", assetId: "asset" });
  assert.deepEqual(PublicProfileMediaDetailsSchema.parse((media.result as { structuredContent: unknown }).structuredContent), publicMediaDetails);
  const hiddenMedia = await call(102, "vrdex_get_profile_media", { slug: "target", assetId: "hidden" });
  assert.equal((hiddenMedia.result as { isError?: boolean }).isError, true);
  const saved = await call(30, "vrdex_event_intake_draft_save", { patch: { title: "Night" } });
  assert.deepEqual((saved.result as { structuredContent: unknown }).structuredContent, { draftId: "intake-fixture", version: 1 });
  const intake = await call(31, "vrdex_event_intake_draft_get", { draftId: "intake-fixture" });
  assert.deepEqual((intake.result as { structuredContent: unknown }).structuredContent, { draftId: "intake-fixture", version: 1, fields: { title: "Night" } });
  const published = await call(32, "vrdex_event_intake_publish", { draftId: "intake-fixture", expectedVersion: 1, idempotencyKey: "fixture-key" });
  assert.deepEqual((published.result as { structuredContent: unknown }).structuredContent, { eventId: "event-fixture", eventPath: "/events/fixture", receiptId: "receipt-fixture" });
}

test("serves VRDex tools over stdio and calls the configured API base URL", async () => {
  const fixture = await startVrdexMcpApiFixture();
  const client = startStdio({
    ...process.env,
    VRDEX_API_BASE_URL: fixture.origin,
    VRDEX_API_TOKEN: "vrdx_stdio_token",
  });
  try {
    const initialized = await client.initialize("vrdex-mcp-test");
    assert.equal(Boolean(initialized.error), false);
    assertToolCatalog(await client.listTools());
    await verifyPublicReads(client.call);
    await verifyEventWrites(client.call, fixture.origin);
    await verifyWriteErrors(client.call);
    assertRequests(fixture);
    await verifyMediaAndIntake(client.call);
    await client.expectCleanExit();
  } finally {
    client.close();
    await fixture.close();
  }
});

test("keeps event write tools hidden when local stdio has no bearer credential", async () => {
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    VRDEX_API_BASE_URL: "http://127.0.0.1:1",
  };

  delete env.VRDEX_API_TOKEN;
  delete env.VRDEX_BEARER_TOKEN;
  delete env.VRDEX_OAUTH_ACCESS_TOKEN;
  delete env.VRDEX_OAUTH_TOKEN_FILE;

  const client = startStdio(env);
  try {
    await client.initialize("vrdex-mcp-anonymous-test");
    const tools = await client.listTools();
    const names = (tools.result as { tools: Array<{ name: string }> }).tools.map((tool) => tool.name);

    assert.deepEqual(names, [
      "vrdex_search",
      "vrdex_get_profile_media",
        "vrdex_get_profile",
      "vrdex_get_event",
      "vrdex_list_upcoming_events",
      "vrdex_get_world",
      "vrdex_list_active_worlds",
    ]);
    await client.expectCleanExit();
  } finally {
    client.close();
  }
});

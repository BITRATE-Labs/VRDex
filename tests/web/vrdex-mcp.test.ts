import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { eventAndProfileWrites, intakeReads, mediaWrites, reviewReads } from "../fixtures/mcp-tool-scopes";
import { jsonBodyFromProbe, runMcpProbe } from "./_vrdexMcpFixture";
import { hasLegacySchemaId } from "../../packages/api-contracts/tests/schema-inspection";

it("advertised profile input schemas omit legacy schema IDs while runtime validation stays strict", () => {
  runMcpProbe(`
    import assert from "node:assert/strict";
    import { createVrdexMcpHandler } from "./apps/web/src/lib/server/vrdex-mcp.ts";
    const handler = createVrdexMcpHandler();
    async function rpc(method, params) {
      const response = await handler.fetch(new Request("https://app.example.test/mcp", {
        method: "POST", headers: { accept: "application/json, text/event-stream", "content-type": "application/json" },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
      }));
      const body = await response.text();
      return JSON.parse(body.split(/\\r?\\n/).find(line => line.startsWith("data: "))?.slice(6) ?? body);
    }
    const tools = (await rpc("tools/list", {})).result.tools;
    for (const name of ["vrdex_profile_submit", "vrdex_profile_update"]) {
      const schema = tools.find(tool => tool.name === name).inputSchema;
      assert.equal(schema.$defs.ApiProfileLinkInput.id, undefined, name);
      assert.equal(schema.$defs.ProfileLinkType.id, undefined, name);
      assert.equal(schema.$defs.ApiProfileLinkInput.properties.type.$ref, "#/$defs/ProfileLinkType");
      if (name.endsWith("update")) assert.equal(schema.$defs.ApiProfileUpdateRequest.id, undefined);
    }
    for (const [name, input, field] of [
      ["vrdex_profile_submit", { profileType: "invalid", displayName: "Probe", idempotencyKey: "schema-probe" }, "profileType"],
      ["vrdex_profile_submit", { profileType: "community", displayName: "Probe" }, "idempotencyKey"],
      ["vrdex_profile_update", { slug: "probe", idempotencyKey: "schema-probe", update: {} }, "expectedUpdatedAt"],
      ["vrdex_profile_update", { slug: "probe", idempotencyKey: "schema-probe", update: { expectedUpdatedAt: 1, outboundLinks: [{ type: "invalid", url: "https://example.com" }] } }, "outboundLinks"],
    ]) {
      const result = await rpc("tools/call", { name, arguments: input });
      assert.equal(result.result?.isError, true, JSON.stringify(result));
      assert.match(result.result.content[0].text, /Input validation error/);
      assert.ok(result.result.content[0].text.includes(field), JSON.stringify(result));
    }
    await handler.close();
  `);
});
it("hosted profile reads preserve dated connections and name them in fetched documents", () => {
  const output = runMcpProbe(`
    import assert from "node:assert/strict";
    import { getFunctionName } from "convex/server";
    import { createVrdexMcpHandler } from "./apps/web/src/lib/server/vrdex-mcp.ts";
    const connection = { assetType: "vrchat_user", assetExternalId: "usr_11111111-1111-1111-1111-111111111111", url: "https://vrchat.com/home/user/usr_11111111-1111-1111-1111-111111111111", displayName: "Exact account", verifiedAt: 1792886400000, linkRole: "primary" };
    const handler = createVrdexMcpHandler({convex:{query:async(ref,args)=>{
      assert.equal(getFunctionName(ref), "profiles:getPublicBySlug");
      assert.equal(args.slug, "person");
      return { id:"profile_person", displayName:"Person", profileType:"person", slug:"person", trustLabel:"claimed_unverified", updatedAt:10, verifiedConnections:[connection] };
    }}});
    async function call(name,args){const r=await handler.fetch(new Request("https://app.example.test/mcp",{method:"POST",headers:{accept:"application/json, text/event-stream","content-type":"application/json"},body:JSON.stringify({jsonrpc:"2.0",id:1,method:"tools/call",params:{name,arguments:args}})}));const body=await r.text();return JSON.parse(body.split(/\\r?\\n/).find(l=>l.startsWith("data: "))?.slice(6)??body).result;}
    const result = await call("vrdex_get_profile", {slug:"person",profileType:"person"});
    assert.notEqual(result.isError,true);
    assert.deepEqual(result.structuredContent.verifiedConnections,[connection]);
    const fetched = await call("fetch", {id:"profile:person:person"});
    assert.notEqual(fetched.isError,true);
    const text = JSON.parse(fetched.content[0].text).text;
    assert.ok(text.includes("Verified VRChat account: Exact account (usr_11111111-1111-1111-1111-111111111111), https://vrchat.com/home/user/usr_11111111-1111-1111-1111-111111111111, verified 25 Oct 2026"),text);
    assert.equal(result.structuredContent.trustLabel,"claimed_unverified");
    await handler.close(); console.log("dated connections passed");
  `);
  assert.match(output, /dated connections passed/);
});
it("public media protocol lists a strict anonymous read and refuses revoked visibility", () => {
  const output = runMcpProbe(`
    import assert from "node:assert/strict";
    import { getFunctionName } from "convex/server";
    import { PublicProfileMediaDetailsSchema } from "./packages/api-contracts/src/public-media-details.ts";
    import { createVrdexMcpHandler } from "./apps/web/src/lib/server/vrdex-mcp.ts";
    const uploader={displayName:"Uploader A",profileSlug:"a",profileUrl:"/a"};
    const publisher={displayName:"Publisher B",profileSlug:"b",profileUrl:"/b"};
    const details={profileSlug:"target",asset:{assetId:"asset"},referenceUrl:null,credit:null,uploadedBy:uploader,history:[{kind:"uploaded",at:10,actor:uploader},{kind:"published",at:20,actor:publisher}]};
    let visible=true;
    const handler=createVrdexMcpHandler({convex:{query:async(ref,args)=>{assert.equal(getFunctionName(ref),"profileAssets:getPublicAssetDetails");assert.deepEqual(args,{slug:"target",assetId:"asset"});return visible?details:null;}}});
    async function rpc(method,params,authInfo){const r=await handler.fetch(new Request("https://app.example.test/mcp",{method:"POST",headers:{accept:"application/json, text/event-stream","content-type":"application/json"},body:JSON.stringify({jsonrpc:"2.0",id:1,method,params})}),{authInfo});const body=await r.text();return JSON.parse(body.split(/\\r?\\n/).find(l=>l.startsWith("data: "))?.slice(6)??body).result;}
    const catalog=await rpc("tools/list",{});
    const tool=catalog.tools.find(t=>t.name==="vrdex_get_profile_media");
    assert.ok(tool);assert.equal(tool.description,"Read an image's public details, uploader attribution and publication history.");
    assert.deepEqual(tool.annotations,{readOnlyHint:true,idempotentHint:true});
    assert.ok(tool._meta.securitySchemes.some(s=>s.type==="noauth"));
    assert.equal(tool.outputSchema.additionalProperties,false);
    const args={name:tool.name,arguments:{slug:"target",assetId:"asset"}};
    const result=await rpc("tools/call",args);assert.deepEqual(PublicProfileMediaDetailsSchema.parse(result.structuredContent),details);
    assert.doesNotMatch(JSON.stringify(result),/tokenIdentifier|privateReason|sourceUrl|email|clerk/);
    visible=false;assert.equal((await rpc("tools/call",args)).isError,true);
    const authInfo={token:"test",clientId:"client",scopes:["mcp:read"],resource:new URL("https://app.example.test/mcp"),extra:{subjectType:"user",userId:"user",tokenId:"token",requestId:"request"}};
    assert.equal((await rpc("tools/call",args,authInfo)).isError,true);
    await handler.close();console.log("public media protocol passed");
  `);
  assert.match(output, /public media protocol passed/);
});

function assertPublicReadSecuritySchemes(value: unknown) {
  assert.equal(typeof value, "object");
  assert.notEqual(value, null);

  const metadata = value as {
    securitySchemes?: Array<{
      scopes?: unknown;
      type?: unknown;
    }>;
  };

  assert.deepEqual(metadata.securitySchemes, [
    { type: "noauth" },
    { scopes: ["mcp:read"], type: "oauth2" },
  ]);
}

function assertAuthenticatedReadSecuritySchemes(value: unknown) {
  assert.equal(typeof value, "object");
  assert.notEqual(value, null);

  const metadata = value as {
    securitySchemes?: Array<{
      scopes?: unknown;
      type?: unknown;
    }>;
  };

  assert.deepEqual(metadata.securitySchemes, [
    { scopes: ["mcp:read"], type: "oauth2" },
  ]);
}

const mediaWriteTools = new Set([
  "vrdex_media_submission_publish",
  "vrdex_media_submission_declare",
  "vrdex_media_submission_withdraw",
  "vrdex_media_upload_begin",
  "vrdex_media_upload_complete",
  "vrdex_profile_media_manage",
  "vrdex_profile_media_submit",
  "vrdex_media_review_decide",
  "vrdex_media_review_rebase",
  "vrdex_media_review_decide_selected",
]);

const ownedReadTools = new Set([
  "vrdex_event_intake_draft_get",
  "vrdex_event_intake_event_get",
  "vrdex_media_contribution_get",
  "vrdex_media_submission_get",
  "vrdex_media_submission_preview",
  "vrdex_get_my_media_submission",
  "vrdex_media_review_assignments",
  "vrdex_list_my_profiles",
  "vrdex_list_my_media_submissions",
  "vrdex_media_review_list",
  "vrdex_media_review_get",
  "vrdex_media_review_preview",
]);

function isOwnedReadToolName(name: string | undefined) {
  return name !== undefined && ownedReadTools.has(name);
}

function isWriteToolName(name: string | undefined) {
  if (name === undefined || isOwnedReadToolName(name)) return false;
  return (
    name.startsWith("vrdex_event_intake_") ||
    name.startsWith("vrdex_media_contribution_") ||
    mediaWriteTools.has(name) ||
    /^vrdex_(event|profile)_(create|update|submit)$/.test(name)
  );
}

function assertWriteSecuritySchemes(value: unknown, resourceScope: string) {
  assert.equal(typeof value, "object");
  assert.notEqual(value, null);

  const metadata = value as {
    securitySchemes?: Array<{
      scopes?: unknown;
      type?: unknown;
    }>;
  };

  assert.deepEqual(metadata.securitySchemes, [
    { scopes: ["mcp:write", resourceScope], type: "oauth2" },
  ]);
}

describe("VRDex MCP server", () => {
  it("serves MCP initialization without requiring Convex for tool listing", () => {
    const output = runMcpProbe(`
      import { createVrdexMcpHandler } from "./apps/web/src/lib/server/vrdex-mcp.ts";

      const handler = createVrdexMcpHandler();
      const request = new Request("http://localhost:3000/mcp", {
        method: "POST",
        headers: {
          accept: "application/json, text/event-stream",
          "content-type": "application/json",
        },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 1,
          method: "initialize",
          params: {
            protocolVersion: "2025-06-18",
            capabilities: {},
            clientInfo: { name: "vrdex-test", version: "0.0.0" },
          },
        }),
      });
      const response = await handler.fetch(request);

      console.log(response.status);
      console.log(await response.text());
    `);

    assert.match(output, /^200/m);
    assert.match(output, /"name":"vrdex"/);
    assert.match(output, /"tools":/);
  });

  it("advertises the curated anonymous public read tools", () => {
    const output = runMcpProbe(`
      import { createVrdexMcpHandler } from "./apps/web/src/lib/server/vrdex-mcp.ts";

      const handler = createVrdexMcpHandler();
      const request = new Request("http://localhost:3000/mcp", {
        method: "POST",
        headers: {
          accept: "application/json, text/event-stream",
          "content-type": "application/json",
        },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 2,
          method: "tools/list",
          params: {},
        }),
      });
      const response = await handler.fetch(request);

      console.log(response.status);
      console.log(await response.text());
    `);

    assert.match(output, /^200/m);
    assert.match(output, /"name":"search"/);
    assert.match(output, /"name":"fetch"/);
    assert.match(output, /"name":"vrdex_search"/);
    assert.match(output, /"name":"vrdex_get_profile"/);
    assert.match(output, /"name":"vrdex_get_event"/);
    assert.match(output, /"name":"vrdex_get_world"/);
    assert.match(output, /"name":"vrdex_list_upcoming_events"/);
    assert.match(output, /"name":"vrdex_list_active_worlds"/);
    assert.match(output, /"readOnlyHint":true/);

    const body = jsonBodyFromProbe(output);
    const tools = body.result?.tools ?? [];

    assert.equal(tools.every((tool) => !hasLegacySchemaId(tool.outputSchema)), true);

    for (
      const tool of tools.filter((candidate) =>
        !candidate.name?.startsWith("vrdex_contribution_") && !isWriteToolName(candidate.name) && !isOwnedReadToolName(candidate.name)
      )
    ) {
      assertPublicReadSecuritySchemes(tool._meta);
    }

    // The owned-inventory read is listed anonymously like every other tool, but
    // it must never advertise `noauth`: a session with no user behind it has no
    // inventory to read.
    const ownedReadScopes = {
      ...intakeReads,
      vrdex_list_my_profiles: "profile:read",
      vrdex_list_my_media_submissions: "assets:contribute",
      vrdex_get_my_media_submission: "assets:contribute",
      ...reviewReads,
    } as const;
    for (const [name, resourceScope] of Object.entries(ownedReadScopes)) {
      const ownedRead = tools.find((candidate) => candidate.name === name);
      assert.notEqual(ownedRead, undefined);
      assert.deepEqual((ownedRead?._meta as { securitySchemes?: unknown }).securitySchemes, [
        { scopes: ["mcp:read", resourceScope], type: "oauth2" }],
      );
    }

    // A status read of rows VRDex already holds: nothing is written, repeating
    // it changes nothing, and it reaches no third-party host.
    assert.deepEqual(
      tools.find((candidate) => candidate.name === "vrdex_list_my_media_submissions")?.annotations,
      {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
    );
  });

  it("advertises every write tool, scoped to the resource it writes", () => {
    const output = runMcpProbe(`
      import { createVrdexMcpHandler } from "./apps/web/src/lib/server/vrdex-mcp.ts";

      const handler = createVrdexMcpHandler();
      const response = await handler.fetch(new Request("http://localhost:3000/mcp", {
        method: "POST",
        headers: {
          accept: "application/json, text/event-stream",
          "content-type": "application/json",
        },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 4,
          method: "tools/list",
          params: {},
        }),
      }));

      console.log(response.status);
      console.log(await response.text());
    `);
    const tools=jsonBodyFromProbe(output).result?.tools??[];
    const writeTools = tools.filter((tool) => isWriteToolName(tool.name));

    // No deployment switch: the write tools are always listed, and the harness
    // connecting decides which of them it exposes.
    assert.deepEqual(writeTools.map((tool) => tool.name), [
      "vrdex_event_intake_draft_save", "vrdex_event_intake_extract", "vrdex_event_intake_publish",
      "vrdex_event_intake_poster_upload_begin", "vrdex_event_intake_poster_upload_complete",
      "vrdex_event_intake_artwork_select", "vrdex_event_intake_event_update", "vrdex_event_intake_event_retract",
      "vrdex_media_upload_begin",
      "vrdex_media_upload_complete",
      "vrdex_media_submission_publish",
      "vrdex_media_contribution_manage",
      "vrdex_media_contribution_place",
      "vrdex_media_contribution_propose_placement",
      "vrdex_media_review_decide",
      "vrdex_media_review_rebase",
      "vrdex_media_review_decide_selected",
      "vrdex_media_submission_withdraw",
      "vrdex_event_create",
      "vrdex_event_update",
      "vrdex_profile_update",
      "vrdex_profile_submit",
      "vrdex_profile_media_submit",
      "vrdex_profile_media_manage",
    ]);

    // Per resource, not one blanket write scope: a token that may set a DJ's
    // links must not thereby be able to publish events under their name.
    // Submitting is the outlier: it writes a profile nobody owns, so it asks for
    // the contribution grant rather than the edit-your-own-profiles one.
    const expectedResourceScope: Record<string, string> = {
      ...eventAndProfileWrites,
      ...mediaWrites,
    };

    for (const tool of writeTools) {
      if (tool.name?.startsWith("vrdex_event_intake_")) {
        assertWriteSecuritySchemes(tool._meta, "events:contribute");
        continue;
      }
      if (tool.name === "vrdex_media_upload_begin" || tool.name === "vrdex_media_upload_complete") {
        assert.deepEqual((tool._meta as { securitySchemes: unknown }).securitySchemes, [
          { scopes: ["mcp:write", "assets:write"], type: "oauth2" },
          { scopes: ["mcp:write", "assets:contribute"], type: "oauth2" },
        ]);
        continue;
      }
      assertWriteSecuritySchemes(tool._meta, expectedResourceScope[tool.name ?? ""] ?? "");
    }

    // Not idempotent even though it takes an idempotency key: a second key over
    // the same image is a second proposal a reviewer has to dispose of. And it
    // fetches a caller-supplied public URL, so it reaches the open world.
    assert.deepEqual(
      tools.find((tool) => tool.name === "vrdex_profile_media_submit")?.annotations,
      {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: false,
        openWorldHint: true,
      },
    );
  });

  it("advertises OAuth-only tools when anonymous hosted reads are disabled", () => {
    const output = runMcpProbe(`
      import { createVrdexMcpHandler } from "./apps/web/src/lib/server/vrdex-mcp.ts";

      const handler = createVrdexMcpHandler({ anonymousPublicReads: false });
      const response = await handler.fetch(new Request("http://localhost:3000/mcp", {
        method: "POST",
        headers: {
          accept: "application/json, text/event-stream",
          "content-type": "application/json",
        },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 3,
          method: "tools/list",
          params: {},
        }),
      }));

      console.log(response.status);
      console.log(await response.text());
    `);
    const body = jsonBodyFromProbe(output);
    const tools = body.result?.tools ?? [];
    const readTools = tools.filter((tool) => !tool.name?.startsWith("vrdex_contribution_") && !isWriteToolName(tool.name) && !isOwnedReadToolName(tool.name));

    assert.match(output, /^200/m);
    assert.equal(readTools.length, 9);

    for (const tool of readTools) {
      assertAuthenticatedReadSecuritySchemes(tool._meta);
    }
  });

  it("serves OpenAI-compatible search and fetch over public records", () => {
    const output = runMcpProbe(`
      import { createVrdexMcpHandler } from "./apps/web/src/lib/server/vrdex-mcp.ts";

      process.env.VRDEX_OAUTH_ISSUER_URL = "https://app.example.test";

      const handler = createVrdexMcpHandler({
        convex: {
          query: async (query, args) => {
            if ("query" in args) {
              return [
                {
                  entityType: "profile",
                  profileType: "community",
                  routePath: "/afterglow",
                  score: 42,
                  slug: "afterglow",
                  summary: "A warm VRChat club night.",
                  title: "Afterglow",
                },
              ];
            }

            if ("profileType" in args) {
              return {
                bio: "A warm VRChat club night.",
                displayName: "Afterglow",
                outboundLinks: [{ label: "Website", url: "https://afterglow.example" }],
                profileType: args.profileType,
                slug: args.slug,
                tags: ["club", "vrchat"],
                trustLabel: "claimed_verified",
              };
            }

            throw new Error("unexpected query");
          },
        },
      });
      const searchResponse = await handler.fetch(new Request("http://localhost:3000/mcp", {
        method: "POST",
        headers: {
          accept: "application/json, text/event-stream",
          "content-type": "application/json",
        },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 4,
          method: "tools/call",
          params: {
            arguments: { query: "club" },
            name: "search",
          },
        }),
      }));
      const fetchResponse = await handler.fetch(new Request("http://localhost:3000/mcp", {
        method: "POST",
        headers: {
          accept: "application/json, text/event-stream",
          "content-type": "application/json",
        },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 5,
          method: "tools/call",
          params: {
            arguments: { id: "profile:community:afterglow" },
            name: "fetch",
          },
        }),
      }));

      console.log(searchResponse.status);
      console.log(await searchResponse.text());
      console.log(fetchResponse.status);
      console.log(await fetchResponse.text());
    `);

    assert.match(output, /^200/m);
    assert.match(output, /"id":"profile:community:afterglow"/);
    assert.match(output, /"url":"https:\/\/app\.example\.test\/afterglow"/);
    assert.match(output, /"text":"Title: Afterglow\\nEntity type: profile/);
    assert.match(output, /"metadata":\{"entityType":"profile","profileType":"community","slug":"afterglow"/);
  });

  it("does not fabricate a root URL for an event without a public community", () => {
    const output = runMcpProbe(`
      import { createVrdexMcpHandler } from "./apps/web/src/lib/server/vrdex-mcp.ts";

      const handler = createVrdexMcpHandler({
        convex: {
          query: async () => ({
            id: "event_123",
            slug: "hidden-host-night",
            title: "Hidden Host Night",
            startAt: 1780000000000,
            source: { label: "Community submitted", sourceType: "community" },
            watchSurfaceEnabled: false,
            mediaLinks: [],
            participantLinks: [],
            slotLinks: [],
            worlds: [],
          }),
        },
      });
      const response = await handler.fetch(new Request("http://localhost:3000/mcp", {
        method: "POST",
        headers: {
          accept: "application/json, text/event-stream",
          "content-type": "application/json",
        },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 5,
          method: "tools/call",
          params: {
            arguments: { id: "event:hidden-host-night" },
            name: "fetch",
          },
        }),
      }));

      console.log(await response.text());
    `);

    assert.match(output, /Search result was not found/);
    assert.doesNotMatch(output, /\/events\/hidden-host-night/);
  });

  it("returns a public-safe tool error when hosted public data is unavailable", () => {
    const output = runMcpProbe(`
      import { createVrdexMcpHandler } from "./apps/web/src/lib/server/vrdex-mcp.ts";

      const handler = createVrdexMcpHandler({
        convex: {
          query: async () => {
            throw new Error("secret backend failure");
          },
        },
      });
      const request = new Request("http://localhost:3000/mcp", {
        method: "POST",
        headers: {
          accept: "application/json, text/event-stream",
          "content-type": "application/json",
        },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 3,
          method: "tools/call",
          params: {
            arguments: { query: "club", type: "all", limit: 1 },
            name: "vrdex_search",
          },
        }),
      });
      const response = await handler.fetch(request);

      console.log(response.status);
      console.log(await response.text());
    `);
    const body = jsonBodyFromProbe(output) as {
      result?: {
        content?: Array<{ text?: string; type?: string }>;
        isError?: boolean;
      };
    };
    const errorText = body.result?.content?.find((entry) => entry.type === "text")?.text ?? "";

    assert.match(output, /^200/m);
    assert.equal(body.result?.isError, true);
    assert.match(errorText, /VRDex public data is temporarily unavailable for search/);
    assert.doesNotMatch(errorText, /secret backend failure/);
  });
});

it("serializes typed event roster links and playable slots through hosted MCP", () => {
  const output = runMcpProbe(`
    import { createVrdexMcpHandler } from "./apps/web/src/lib/server/vrdex-mcp.ts";
    import { lineupRoster } from "./packages/vrdex-mcp/tests/api-fixture.ts";
    const handler = createVrdexMcpHandler({ convex: { query: async () => ({
      id: "event", slug: "lineup", title: "Lineup", startAt: 1798761600000,
      source: { label: "VRDex", sourceType: "manual" }, watchSurfaceEnabled: true, ...lineupRoster,
    }) } });
    const response = await handler.fetch(new Request("http://localhost:3000/mcp", {
      method: "POST", headers: { accept: "application/json, text/event-stream", "content-type": "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "vrdex_get_event", arguments: { slug: "lineup" } } }),
    }));
    console.log(await response.text());
  `);
  assert.match(output, /"watchMode":"performer_sequence"/);
  assert.match(output, /"playbackKey":"slot_alpha"/);
  assert.match(output, /"streamId":"alpha"/);
  assert.match(output, /"outboundLinks":\[/);
});

it("filtered catalog preserves every descriptor emitted by the installed SDK", () => {
  const output=runMcpProbe(`
    import assert from "node:assert/strict";
    import {McpServer,createMcpHandler} from "./apps/web/node_modules/@modelcontextprotocol/server/dist/index.mjs";
    import {buildVrdexMcpServer,createVrdexMcpHandler} from "./apps/web/src/lib/server/vrdex-mcp.ts";
    const app=buildVrdexMcpServer(),sdk=new McpServer({name:"parity",version:"1"});
    // Use the SDK's original catalog generator as the independent transport oracle.
    for(const [name,tool] of Object.entries(app._registeredTools))sdk.registerTool(name,{title:tool.title,description:tool.description,inputSchema:tool.inputSchema,outputSchema:tool.outputSchema,annotations:tool.annotations,icons:tool.icons,execution:tool.execution,_meta:tool._meta},async()=>({content:[]}));
    const reference=createMcpHandler(()=>sdk,{legacy:"stateless"}),actual=createVrdexMcpHandler();
    async function list(handler){const response=await handler.fetch(new Request("https://app.example.test/mcp",{method:"POST",headers:{accept:"application/json, text/event-stream","content-type":"application/json"},body:JSON.stringify({jsonrpc:"2.0",id:1,method:"tools/list",params:{}})}));const body=await response.text();return JSON.parse(body.split(/\\r?\\n/).find(line=>line.startsWith("data: "))?.slice(6)??body).result.tools;}
    // Independent JSON Schema positions: the production cleaner is not the comparison oracle.
    const maps = new Set(["$defs", "definitions", "dependentSchemas", "dependencies", "patternProperties", "properties"]);
    const schemas = new Set(["additionalProperties", "unevaluatedProperties", "propertyNames", "contains", "items", "additionalItems", "unevaluatedItems", "not", "if", "then", "else", "contentSchema", "allOf", "anyOf", "oneOf", "prefixItems"]);
    function assertInputSchema(observed, original, position = "schema") {
      if (position === "data" || original === null || typeof original !== "object") {
        assert.deepEqual(observed, original); return;
      }
      if (Array.isArray(original)) {
        assert.ok(Array.isArray(observed)); assert.equal(observed.length, original.length);
        original.forEach((value, index) => assertInputSchema(observed[index], value, position)); return;
      }
      const keys = Object.keys(original).filter(key => position !== "schema" || key !== "id");
      assert.deepEqual(Object.keys(observed).sort(), [...keys].sort());
      for (const key of keys) {
        const next = position === "map" ? "schema" : maps.has(key) ? "map" : schemas.has(key) ? "schema" : "data";
        assertInputSchema(observed[key], original[key], next);
      }
    }
    // The oracle must reject constraint loss and data changes, not just leftover IDs.
    assert.throws(() => assertInputSchema({type:"object"}, {type:"object",required:["id"]}));
    assert.throws(() => assertInputSchema({default:{}}, {default:{id:"data"}}));
    const observed = await list(actual), original = (await list(reference)).filter(tool => tool.name !== "vrdex_media_submission_declare");
    assert.equal(observed.length, original.length);
    original.forEach((tool, index) => {
      const {inputSchema, ...metadata} = tool, {inputSchema: actualInput, ...actualMetadata} = observed[index];
      assert.deepEqual(actualMetadata, metadata);
      assertInputSchema(actualInput, inputSchema);
    });
    await actual.close();await reference.close();await app.close();console.log("SDK descriptor parity passed");
  `);
  assert.match(output,/SDK descriptor parity passed/);
});

it("profile statistics range reaches hosted MCP unchanged and rejects partial or person ranges", () => {
  runMcpProbe(`
    import assert from "node:assert/strict";
    import { createVrdexMcpHandler } from "./apps/web/src/lib/server/vrdex-mcp.ts";
    const calls=[];
    const handler=createVrdexMcpHandler({now:()=>1000,convex:{query:async(ref,args)=>{calls.push(args);return null;}}});
    async function rpc(arguments_){const r=await handler.fetch(new Request("https://app.example.test/mcp",{method:"POST",headers:{accept:"application/json, text/event-stream","content-type":"application/json"},body:JSON.stringify({jsonrpc:"2.0",id:1,method:"tools/call",params:{name:"vrdex_get_profile",arguments:arguments_}})}));const body=await r.text();return JSON.parse(body.split(/\\r?\\n/).find(l=>l.startsWith("data: "))?.slice(6)??body);}
    await rpc({slug:"range",statisticsStartAt:100,statisticsEndAt:200});
    assert.deepEqual(calls,[{slug:"range",statisticsStartAt:100,statisticsEndAt:200,now:1000}]);
    for(const input of [{slug:"range",statisticsStartAt:100},{slug:"range",profileType:"person",statisticsStartAt:100,statisticsEndAt:200}]) { const r=await rpc(input);assert.ok(r.error||r.result?.isError); }
    assert.equal(calls.length,1);
  `);
});

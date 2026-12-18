import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { describe, it } from "node:test";
import { localUploadRequestSchema } from "../../packages/api-contracts/src/media-upload";
import { jsonBodyFromProbe, runMcpProbe } from "./_vrdexMcpFixture";

it("hosted review writes return safe refusals and preserve uncertain outcomes", () => {
  const output = runMcpProbe(`
    import assert from "node:assert/strict";
    import { getFunctionName } from "convex/server";
    import { createVrdexMcpHandler } from "./apps/web/src/lib/server/vrdex-mcp.ts";
    const events=[];
    let failure=new Error('[Request ID: hosted] Server Error Uncaught ConvexError: {"code":"MEDIA_REVIEW_ACCESS_REQUIRED","message":"Profile media review access is required."}\\n at private-review.ts:42');
    const handler=createVrdexMcpHandler({verifyContributorEmail:async()=>true,adminConvex:{
      query:async()=>null,
      mutation:async(ref,args)=>{if(getFunctionName(ref)==="mcpToolEvents:recordWriteInvocation"){events.push(args);return null;}throw failure;},
    }});
    const authInfo={token:"secret",clientId:"client",scopes:["mcp:write","assets:review:write"],resource:new URL("https://app.example.test/mcp"),extra:{subjectType:"user",userId:"user",tokenId:"token",requestId:"request"}};
    async function call(id){const response=await handler.fetch(new Request("https://app.example.test/mcp",{method:"POST",headers:{accept:"application/json, text/event-stream","content-type":"application/json"},body:JSON.stringify({jsonrpc:"2.0",id,method:"tools/call",params:{name:"vrdex_media_review_decide",arguments:{submissionId:"submission",expectedReviewVersion:"version",decision:"reject",privateReason:"Reviewed",idempotencyKey:"key"}}})}),{authInfo});const body=await response.text();return JSON.parse(body.split(/\\r?\\n/).find(line=>line.startsWith("data: "))?.slice(6)??body).result;}
    const denied=await call(1);
    assert.equal(denied.isError,true);
    assert.equal(denied.structuredContent.operationState,"refused");
    assert.equal(denied.structuredContent.code,"MEDIA_REVIEW_ACCESS_REQUIRED");
    assert.equal(denied.structuredContent.nextAction,"restore_access");
    assert.doesNotMatch(JSON.stringify(denied),/private-review|Request ID|secret/);
    assert.equal(events.at(-1).result,"denied");
    failure=new Error('[Request ID: hosted] Server Error\\nUncaught ConvexError: {"code":"MEDIA_SELF_REVIEW","message":"private detail"}\\n at private-review.ts:42');
    const self=await call(2);
    assert.equal(self.structuredContent.code,"MEDIA_SELF_REVIEW");
    assert.equal(self.structuredContent.retryCategory,"authority");
    assert.equal(self.structuredContent.nextAction,"none");
    assert.doesNotMatch(JSON.stringify(self),/private detail|private-review|Request ID/);
    failure=new Error('[Request ID: hosted] Server Error Uncaught ConvexError: {"code":"MEDIA_PROFILE_CHANGED","message":"private detail"}\\n at private-review.ts:42');
    const stale=await call(3);
    assert.equal(stale.structuredContent.code,"MEDIA_PROFILE_CHANGED");
    assert.equal(stale.structuredContent.nextAction,"inspect_current");
    assert.doesNotMatch(JSON.stringify(stale),/private detail|private-review|Request ID/);
    failure=new Error('[Request ID: hosted] Server Error Uncaught ConvexError: {"code":"MEDIA_UNKNOWN","message":"private detail"}\\n at private-review.ts:42');
    const unknownCode=await call(4);
    assert.equal(unknownCode.structuredContent.operationState,"in_progress");
    assert.equal(events.at(-1).result,"indeterminate");
    assert.doesNotMatch(JSON.stringify(unknownCode),/MEDIA_UNKNOWN|private detail|private-review|Request ID/);
    failure=new Error("transport lost after possible commit\\n at private-transport.ts:19");
    const uncertain=await call(5);
    assert.equal(uncertain.isError,true);
    assert.equal(uncertain.structuredContent.operationState,"in_progress");
    assert.equal(events.at(-1).result,"indeterminate");
    assert.doesNotMatch(JSON.stringify(uncertain),/private-transport|transport lost|secret/);
    await handler.close();console.log("safe hosted review errors passed");
  `);
  assert.match(output, /safe hosted review errors passed/);
});
it("selected review outer errors keep the batch receipt schema", () => {
  const output = runMcpProbe(`
    import assert from "node:assert/strict";
    import { buildVrdexMcpServer } from "./apps/web/src/lib/server/vrdex-mcp.ts";
    import { commandReceiptSchema } from "./packages/api-contracts/src/media-review.ts";
    const authInfo={token:"secret",clientId:"client",scopes:["mcp:write","assets:review:write"],resource:new URL("https://app.example.test/mcp"),extra:{subjectType:"user",userId:"user",tokenId:"token",requestId:"request"}};
    const server=buildVrdexMcpServer({authInfo,adminConvex:{query:async()=>null,mutation:async()=>null}});
    const result=await server._registeredTools.vrdex_media_review_decide_selected.handler({decisions:[{submissionId:"submission",expectedReviewVersion:"version",decision:"reject",privateReason:"Reviewed",idempotencyKey:"decision-key",unexpected:"force outer parse error"}]});
    assert.equal(result.isError,true);
    assert.deepEqual(Object.keys(result.structuredContent),["receipts"]);
    assert.deepEqual(result.structuredContent.receipts.map(receipt=>receipt.operationId),["decision-key"]);
    commandReceiptSchema.parse(result.structuredContent.receipts[0]);
    assert.equal(result.structuredContent.receipts[0].operationState,"in_progress");
    assert.equal(result.structuredContent.receipts[0].code,"COMMAND_OUTCOME_UNKNOWN");
    assert.doesNotMatch(JSON.stringify(result),/force outer parse error|secret/);
    await server.close();console.log("batch outer error schema passed");
  `);
  assert.match(output, /batch outer error schema passed/);
});
it("registered upload tools preserve actionable uncertainty, validation, capacity and stale state without secrets", () => {
  const output = runMcpProbe(`
    import assert from "node:assert/strict";
    import { ConvexError } from "convex/values";
    import {createVrdexMcpHandler} from "./apps/web/src/lib/server/vrdex-mcp.ts";
    let failure="UPLOAD_COMPLETION_UNCERTAIN";
    const handler=createVrdexMcpHandler({verifyContributorEmail:async()=>true,adminConvex:{mutation:async()=>{throw new ConvexError({code:failure})},query:async()=>null}});
    const authInfo={token:"test",clientId:"client",scopes:["mcp:read","mcp:write","assets:contribute"],resource:new URL("https://app.example.test/mcp"),extra:{subjectType:"user",userId:"user",tokenId:"token",requestId:"request"}};
    async function call(code){failure=code;const response=await handler.fetch(new Request("https://app.example.test/mcp",{method:"POST",headers:{accept:"application/json, text/event-stream","content-type":"application/json"},body:JSON.stringify({jsonrpc:"2.0",id:1,method:"tools/call",params:{name:"vrdex_media_upload_complete",arguments:{intentId:"intent",idempotencyKey:"same"}}})}),{authInfo});const text=await response.text();const result=JSON.parse(text.split(/\\r?\\n/).find(l=>l.startsWith("data: "))?.slice(6)??text);return result.result;}
    const uncertain=await call("UPLOAD_COMPLETION_UNCERTAIN");assert.equal(uncertain.structuredContent.operationState,"in_progress");assert.equal(uncertain.structuredContent.nextAction,"retry_same_key");
    const validation=await call("UPLOAD_VALIDATION_FAILED");assert.equal(validation.structuredContent.operationState,"refused");assert.equal(validation.structuredContent.nextAction,"correct_input");
    const signing=await call("UPLOAD_TARGET_UNAVAILABLE");assert.equal(signing.structuredContent.operationState,"refused");assert.equal(signing.structuredContent.code,"UPLOAD_TARGET_UNAVAILABLE");
    const capacity=await call("CONTRIBUTION_ACTOR_OPEN_LIMIT");assert.equal(capacity.structuredContent.retryCategory,"capacity");
    const stale=await call("UPLOAD_TARGET_CHANGED");assert.equal(stale.structuredContent.nextAction,"inspect_current");
    const unknown=await call("private secret https://host/?token=secret");assert.equal(unknown.structuredContent.operationState,"in_progress");assert.doesNotMatch(JSON.stringify(unknown),/private|secret|host/);
    assert.deepEqual(await call("UPLOAD_COMPLETION_UNCERTAIN"),uncertain);
    await handler.close();console.log("structured outcomes passed");
  `);
  assert.match(output, /structured outcomes passed/);
});
it("registered selected review stops at live backend OAuth revocation and denies receipt replay", () => {
  const output = runMcpProbe(`
 import assert from "node:assert/strict";
 import {convexTest} from "convex-test";
 import {ConvexHttpClient} from "convex/browser";
 import {getFunctionName} from "convex/server";
 import {schema,modules,seed,createAndUpload} from "./tests/backend/_mediaReviewFixture.ts";
 import {internal} from "./convex/_generated/api.js";
 import {createVrdexMcpHandler} from "./apps/web/src/lib/server/vrdex-mcp.ts";
 process.env.VRDEX_PROFILE_MEDIA_SUBMISSIONS_ENABLED="true";process.env.VRDEX_PROFILE_MEDIA_DIRECT_UPLOAD_ENABLED="true";process.env.VRDEX_PROFILE_MEDIA_KIT_ENABLED="true";
 const t=convexTest({schema,modules}),s=await seed(t);const {intent}=await createAndUpload(t,s);
 const second=await t.run(async ctx=>{const {_id,_creationTime,...row}=await ctx.db.get(intent.submissionId);return ctx.db.insert("profileMediaSubmissions",{...row,uploadIntentId:undefined});});
 const token=await t.run(ctx=>ctx.db.insert("oauthAccessTokens",{tokenId:"review",clientId:"client",userId:s.moderatorUserId,subjectType:"user",resource:"https://app.example.test/mcp",scopes:["mcp:read","mcp:write","assets:review:read","assets:review:write"],status:"active",issuedAt:Date.now(),expiresAt:Date.now()+600000}));
 const authority={actorUserId:s.moderatorUserId,emailVerified:true,emailVerificationAttestedAt:Date.now(),oauthTokenId:"review",oauthClientId:"client",oauthResource:"https://app.example.test/mcp"};
 const decisions=[];for(const submissionId of [intent.submissionId,second]){const d=await t.query(internal.profileMediaSubmissions.reviewDetailForMcpActor,{...authority,submissionId});decisions.push({submissionId,expectedReviewVersion:d.reviewVersion,decision:"reject",privateReason:"Examined",publicReason:"Declined",idempotencyKey:String(submissionId)});}
 const forwardedCodes=[];async function throughHttp(ref,args){try{return await t.mutation(ref,args);}catch(error){if(!error?.data?.code)throw error;forwardedCodes.push(error.data.code);const client=new ConvexHttpClient("https://test.convex.cloud",{fetch:async()=>new Response(JSON.stringify({status:"error",errorMessage:"[Request ID: test] Server Error",errorData:error.data}),{status:560})});return client.mutation(ref,args);}}
 let writes=0;const handler=createVrdexMcpHandler({verifyContributorEmail:async()=>true,adminConvex:{query:(ref,args)=>t.query(ref,args),mutation:async(ref,args)=>{const result=await throughHttp(ref,args);if(getFunctionName(ref)==="profileMediaSubmissions:decideForMcpActor"&&++writes===1)await t.run(ctx=>ctx.db.patch(token,{status:"revoked"}));return result;}}});
 const authInfo={token:"test",clientId:"client",scopes:["mcp:read","mcp:write","assets:review:read","assets:review:write"],resource:new URL("https://app.example.test/mcp"),extra:{subjectType:"user",userId:s.moderatorUserId,tokenId:"review",requestId:"request"}};
 async function call(name,args,target=handler,tokenInfo=authInfo){const r=await target.fetch(new Request("https://app.example.test/mcp",{method:"POST",headers:{accept:"application/json, text/event-stream","content-type":"application/json"},body:JSON.stringify({jsonrpc:"2.0",id:1,method:"tools/call",params:{name,arguments:args}})}),{authInfo:tokenInfo});const text=await r.text();return JSON.parse(text.split(/\\r?\\n/).find(l=>l.startsWith("data: "))?.slice(6)??text).result;}
 const result=await call("vrdex_media_review_decide_selected",{decisions});assert.equal(result.structuredContent.receipts[0].operationState,"committed");assert.notEqual(result.structuredContent.receipts[1].operationState,"committed");assert.equal((await t.run(ctx=>ctx.db.get(second))).status,"submitted");assert.equal(writes,1);
 const events=await t.run(ctx=>ctx.db.query("mcpToolEvents").collect());const event=events.find(row=>row.toolName==="vrdex_media_review_decide_selected");assert.equal(event?.result,"indeterminate");assert.equal(event?.actorUserId,s.moderatorUserId);assert.equal(event?.oauthClientId,"client");assert.equal(event?.oauthTokenId,"review");assert.equal(event?.requestId,"request");
 const revoked=await call("vrdex_media_review_decide",decisions[0]);assert.equal(revoked.isError,true);assert.equal(forwardedCodes.at(-1),"MEDIA_DELEGATION_DENIED");
 assert.equal(revoked.structuredContent.code,"MEDIA_DELEGATION_DENIED");
 let decideEvents=(await t.run(ctx=>ctx.db.query("mcpToolEvents").collect())).filter(row=>row.toolName==="vrdex_media_review_decide");assert.equal(decideEvents.at(-1)?.result,"denied");assert.equal(decideEvents.at(-1)?.actorUserId,s.moderatorUserId);
 await t.run(ctx=>ctx.db.insert("oauthAccessTokens",{tokenId:"contributor-review",clientId:"client",userId:s.contributorUserId,subjectType:"user",resource:"https://app.example.test/mcp",scopes:["mcp:write","assets:review:write"],status:"active",issuedAt:Date.now(),expiresAt:Date.now()+600000}));
 const contributorAuth={...authInfo,scopes:["mcp:write","assets:review:write"],extra:{...authInfo.extra,userId:s.contributorUserId,tokenId:"contributor-review"}};
 const noAccess=await call("vrdex_media_review_decide",decisions[0],handler,contributorAuth);assert.equal(noAccess.isError,true);assert.equal(forwardedCodes.at(-1),"MEDIA_REVIEW_ACCESS_REQUIRED");
 assert.equal(noAccess.structuredContent.code,"MEDIA_REVIEW_ACCESS_REQUIRED");
 decideEvents=(await t.run(ctx=>ctx.db.query("mcpToolEvents").collect())).filter(row=>row.toolName==="vrdex_media_review_decide");assert.equal(decideEvents.at(-1)?.result,"denied");assert.equal(decideEvents.at(-1)?.actorUserId,s.contributorUserId);
 await t.run(ctx=>ctx.db.patch(token,{status:"active"}));
 const unverifiedHandler=createVrdexMcpHandler({verifyContributorEmail:async()=>false,adminConvex:{query:(ref,args)=>t.query(ref,args),mutation:throughHttp}});
 const unverified=await call("vrdex_media_review_decide",decisions[0],unverifiedHandler);assert.equal(unverified.isError,true);assert.equal(forwardedCodes.at(-1),"MEDIA_EMAIL_UNVERIFIED");
 assert.equal(unverified.structuredContent.code,"MEDIA_EMAIL_UNVERIFIED");
 decideEvents=(await t.run(ctx=>ctx.db.query("mcpToolEvents").collect())).filter(row=>row.toolName==="vrdex_media_review_decide");assert.equal(decideEvents.at(-1)?.result,"denied");
 const transportHandler=createVrdexMcpHandler({verifyContributorEmail:async()=>true,adminConvex:{query:(ref,args)=>t.query(ref,args),mutation:(ref,args)=>getFunctionName(ref)==="profileMediaSubmissions:decideForMcpActor"?Promise.reject(new Error("transport lost")):t.mutation(ref,args)}});
 const transport=await call("vrdex_media_review_decide",decisions[0],transportHandler);assert.equal(transport.isError,true);
 decideEvents=(await t.run(ctx=>ctx.db.query("mcpToolEvents").collect())).filter(row=>row.toolName==="vrdex_media_review_decide");assert.equal(decideEvents.at(-1)?.result,"indeterminate");
 const malformedHandler=createVrdexMcpHandler({verifyContributorEmail:async()=>true,adminConvex:{query:(ref,args)=>t.query(ref,args),mutation:(ref,args)=>getFunctionName(ref)==="profileMediaSubmissions:decideForMcpActor"?Promise.resolve({invalid:"receipt"}):t.mutation(ref,args)}});
 const malformed=await call("vrdex_media_review_decide",decisions[0],malformedHandler);assert.equal(malformed.isError,true);
 decideEvents=(await t.run(ctx=>ctx.db.query("mcpToolEvents").collect())).filter(row=>row.toolName==="vrdex_media_review_decide");assert.equal(decideEvents.at(-1)?.result,"indeterminate");
 await transportHandler.close();
 await malformedHandler.close();
 await unverifiedHandler.close();
 await handler.close();console.log("live selected revocation passed");
 `);
  assert.match(output, /live selected revocation passed/);
});

it("registered lifecycle and assignment tools page actual backend records with separate contributor authority", () => {
  const output = runMcpProbe(`
    import assert from "node:assert/strict";
    import { convexTest } from "convex-test";
    import { schema, modules, seed, createAndUpload } from "./tests/backend/_mediaReviewFixture.ts";
    import { createVrdexMcpHandler } from "./apps/web/src/lib/server/vrdex-mcp.ts";
    process.env.VRDEX_PROFILE_MEDIA_SUBMISSIONS_ENABLED="true";process.env.VRDEX_PROFILE_MEDIA_DIRECT_UPLOAD_ENABLED="true";process.env.VRDEX_PROFILE_MEDIA_KIT_ENABLED="true";
    const t=convexTest({schema,modules}),s=await seed(t);const {intent}=await createAndUpload(t,s);
    const ids=await t.run(async ctx=>{
      const {_id,_creationTime,...row}=await ctx.db.get(intent.submissionId);
      for(let i=0;i<45;i++)await ctx.db.insert("profileMediaSubmissions",{...row,uploadIntentId:undefined,status:i%2?"rejected":"approved",createdAt:Date.now()+i,publicDisposition:"Outcome "+i});
      for(const [tokenId,userId,scope] of [["own",s.contributorUserId,"assets:contribute"],["review",s.moderatorUserId,"assets:review:read"]])await ctx.db.insert("oauthAccessTokens",{tokenId,clientId:"client",subjectType:"user",userId,resource:"https://app.example.test/mcp",scopes:["mcp:read",scope],status:"active",issuedAt:Date.now(),expiresAt:Date.now()+600000});
      const grant=await ctx.db.query("accountFeatureGrants").first();await ctx.db.patch(grant._id,{feature:"media_reviewer"});
      const batchId=await ctx.db.insert("contributionBatches",{actorUserId:s.contributorUserId,idempotencyKey:"batch",label:"Assigned collection",archived:false,rowCount:0,createdAt:Date.now()});
      const assignmentId=await ctx.db.insert("contributionBatchReviewers",{batchId,reviewerUserId:s.moderatorUserId,active:true,expiresAt:Date.now()+600000});return {batchId,assignmentId};
    });
    const handler=createVrdexMcpHandler({verifyContributorEmail:async()=>true,adminConvex:{query:(ref,args)=>t.query(ref,args),mutation:(ref,args)=>t.mutation(ref,args)}});
    async function call(name,args,review=false){const scope=review?"assets:review:read":"assets:contribute";const authInfo={token:"test",clientId:"client",scopes:["mcp:read",scope],resource:new URL("https://app.example.test/mcp"),extra:{subjectType:"user",userId:review?s.moderatorUserId:s.contributorUserId,tokenId:review?"review":"own",requestId:"request"}};
      const r=await handler.fetch(new Request("https://app.example.test/mcp",{method:"POST",headers:{accept:"application/json, text/event-stream","content-type":"application/json"},body:JSON.stringify({jsonrpc:"2.0",id:1,method:"tools/call",params:{name,arguments:args}})}),{authInfo});const text=await r.text();return JSON.parse(text.split(String.fromCharCode(10)).find(l=>l.startsWith("data: "))?.slice(6)??text).result;}
    const first=(await call("vrdex_list_my_media_submissions",{limit:40})).structuredContent;
    assert.equal(first.submissions.length,40);assert.equal(first.isDone,false);
    const next=(await call("vrdex_list_my_media_submissions",{limit:40,cursor:first.continueCursor})).structuredContent;assert.equal(next.submissions.length,6);assert.ok(next.submissions.some(row=>row.submissionId===intent.submissionId));
    const exact=await call("vrdex_get_my_media_submission",{submissionId:intent.submissionId});assert.notEqual(exact.isError,true);assert.match(JSON.stringify(exact),/reviewVersion/);
    const filtered=(await call("vrdex_list_my_media_submissions",{status:"rejected",limit:40})).structuredContent;assert.equal(filtered.submissions.length,22);assert.ok(filtered.submissions.every(row=>row.status==="rejected"));
    const discovery=(await call("vrdex_media_review_assignments",{},true)).structuredContent;assert.equal(discovery.page[0].batchId,ids.batchId);
    await t.run(ctx=>ctx.db.patch(ids.assignmentId,{active:false}));assert.equal((await call("vrdex_media_review_assignments",{},true)).structuredContent.page.length,0);
    await handler.close();console.log("actual lifecycle discovery passed");
  `);
  assert.match(output, /actual lifecycle discovery passed/);
});

describe("VRDex MCP server", () => {
  it("requires meaningful upload provenance while retaining description-only input", () => {
    const input = { mode: "contributor", profileId: "profile", expectedUpdatedAt: 1,
      placement: "profile_image", contentType: "image/png", byteLength: 1,
      sha256: "a".repeat(64), credit: "Artist", idempotencyKey: "begin" };
    assert.equal(localUploadRequestSchema.safeParse(input).success, false);
    assert.equal(localUploadRequestSchema.safeParse({ ...input, sourceUrl: "  " }).success, false);
    assert.equal(localUploadRequestSchema.safeParse({ ...input, sourceDescription: "Artist original" }).success, true);
    assert.equal(localUploadRequestSchema.safeParse({ ...input, sourceUrl: "", sourceDescription: "Artist original" }).success, true);
  });
  it("advertises mixed append grants, destructive archival, and upload provenance in tools/list", async () => {
    const output = runMcpProbe(`
      import { createVrdexMcpHandler } from "./apps/web/src/lib/server/vrdex-mcp.ts";
      const handler=createVrdexMcpHandler();
      const response=await handler.fetch(new Request("http://localhost:3000/mcp",{method:"POST",headers:{accept:"application/json, text/event-stream","content-type":"application/json"},body:JSON.stringify({jsonrpc:"2.0",id:1,method:"tools/list",params:{}})}));
      console.log(response.status);console.log(await response.text());await handler.close();
    `);
    const tools = jsonBodyFromProbe(output).result?.tools ?? [];
    const append = tools.find(tool => tool.name === "vrdex_contribution_batch_append");
    const archive = tools.find(tool => tool.name === "vrdex_contribution_batch_archive");
    const upload = tools.find(tool => tool.name === "vrdex_media_upload_begin") as { inputSchema?: { anyOf?: unknown[] } } | undefined;
    assert.deepEqual((append?._meta as { securitySchemes?: unknown }).securitySchemes, [
      { type: "oauth2", scopes: ["mcp:write", "profile:contribute"] },
      { type: "oauth2", scopes: ["mcp:write", "assets:contribute"] },
      { type: "oauth2", scopes: ["mcp:write", "assets:contribute", "profile:contribute"] },
    ]);
    assert.equal((archive?.annotations as { destructiveHint?: boolean }).destructiveHint, true);
    assert.deepEqual(upload?.inputSchema?.anyOf, [
      { required: ["sourceUrl"], properties: { sourceUrl: { pattern: "\\S" } } },
      { required: ["sourceDescription"], properties: { sourceDescription: { pattern: "\\S" } } },
    ]);
    const webRequire = createRequire(new URL("../../apps/web/package.json", import.meta.url));
    const { fromJsonSchema } = webRequire("@modelcontextprotocol/server") as {
      fromJsonSchema: (schema: unknown) => {
        "~standard": { validate: (value: unknown) => Promise<{ issues?: unknown[] }> | { issues?: unknown[] } };
      };
    };
    const advertised = fromJsonSchema(upload?.inputSchema);
    const request = { mode: "contributor", profileId: "profile", expectedUpdatedAt: 1,
      placement: "profile_image", contentType: "image/png", byteLength: 1,
      sha256: "a".repeat(64), credit: "Artist", idempotencyKey: "begin" };
    for (const input of [request, { ...request, sourceDescription: "  " }, { ...request, sourceUrl: "  " }]) {
      assert.ok((await advertised["~standard"].validate(input)).issues?.length);
    }
    assert.equal((await advertised["~standard"].validate({ ...request, sourceDescription: "Artist original" })).issues, undefined);
    assert.equal((await advertised["~standard"].validate({ ...request, sourceUrl: "https://artist.example/source" })).issues, undefined);
    assert.equal((await advertised["~standard"].validate({ ...request, sourceUrl: "", sourceDescription: "Artist original" })).issues, undefined);
  });
  it("advertises media review and withdrawal tools with their exact scope pairs", () => {
    const output = runMcpProbe(`
      import { createVrdexMcpHandler } from "./apps/web/src/lib/server/vrdex-mcp.ts";
      const handler = createVrdexMcpHandler();
      const response = await handler.fetch(new Request("http://localhost:3000/mcp", {
        method: "POST",
        headers: { accept: "application/json, text/event-stream", "content-type": "application/json" },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list", params: {} }),
      }));
      console.log(response.status);
      console.log(await response.text());
    `);
    const tools=jsonBodyFromProbe(output).result?.tools??[];
    const expected = {
      vrdex_media_contribution_get: ["mcp:read", "assets:contribute"],
      vrdex_media_contribution_manage: ["mcp:write", "assets:contribute"],
      vrdex_media_contribution_place: ["mcp:write", "assets:publish"],
      vrdex_media_contribution_propose_placement: ["mcp:write", "assets:contribute"],
      vrdex_media_submission_get: ["mcp:read", "assets:publish"],
      vrdex_media_submission_preview: ["mcp:read", "assets:publish"],
      vrdex_media_submission_publish: ["mcp:write", "assets:publish"],
      vrdex_media_review_list: ["mcp:read", "assets:review:read"],
      vrdex_media_review_get: ["mcp:read", "assets:review:read"],
      vrdex_media_review_preview: ["mcp:read", "assets:review:read"],
      vrdex_media_review_decide: ["mcp:write", "assets:review:write"],
      vrdex_media_review_rebase: ["mcp:write", "assets:review:write"],
      vrdex_media_review_decide_selected: ["mcp:write", "assets:review:write"],
      vrdex_media_submission_withdraw: ["mcp:write", "assets:contribute"],
    } as const;
    for (const [name, scopes] of Object.entries(expected)) {
      const tool = tools.find((candidate) => candidate.name === name);
      assert.notEqual(tool, undefined, name);
      assert.deepEqual((tool?._meta as { securitySchemes?: unknown }).securitySchemes, [
        { scopes, type: "oauth2" }],
      );
    }
  });

  it("classifies media review reads and writes before dispatch, including mixed batches", () => {
    const output = runMcpProbe(`
      import assert from "node:assert/strict";
      import { requiredHostedMcpScopesForToolNames } from "./apps/web/src/lib/server/vrdex-mcp.ts";
      assert.deepEqual(requiredHostedMcpScopesForToolNames(["vrdex_media_review_get"]), ["mcp:read", "assets:review:read"]);
      assert.deepEqual(requiredHostedMcpScopesForToolNames(["vrdex_media_review_decide"]), ["mcp:write", "assets:review:write"]);
      assert.deepEqual(requiredHostedMcpScopesForToolNames(["vrdex_media_submission_withdraw"]), ["mcp:write", "assets:contribute"]);
      assert.deepEqual(requiredHostedMcpScopesForToolNames(["vrdex_get_profile", "vrdex_media_review_decide"]), ["mcp:read", "mcp:write", "assets:review:write"]);
      assert.deepEqual(requiredHostedMcpScopesForToolNames(["vrdex_media_review_preview", "vrdex_media_submission_withdraw"]), ["mcp:read", "assets:review:read", "mcp:write", "assets:contribute"]);
      assert.deepEqual(requiredHostedMcpScopesForToolNames(["vrdex_media_submission_publish"]), ["mcp:write", "assets:publish"]);
      assert.deepEqual(requiredHostedMcpScopesForToolNames(["vrdex_media_submission_get"]), ["mcp:read", "assets:publish"]);
      console.log("review scope classification verified");
    `);
    assert.match(output, /review scope classification verified/);
  });

  it("enforces media review scope pairs and mixed unions through hosted authorization", () => {
    const output = runMcpProbe(`
      import { generateKeyPairSync } from "node:crypto";
      import { createOAuthAccessTokenId, signOAuthAccessToken } from "./apps/web/src/lib/server/oauth-jwt.ts";
      import { authorizeHostedMcpRequest, createVrdexMcpHandler } from "./apps/web/src/lib/server/vrdex-mcp.ts";

      const { privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
      process.env.VRDEX_OAUTH_ACCESS_TOKEN_SIGNING_KEY =
        privateKey.export({ format: "pem", type: "pkcs8" }).toString();
      process.env.VRDEX_OAUTH_ACCESS_TOKEN_SIGNING_KID = "test-key";
      process.env.VRDEX_RATE_LIMIT_STORE = "memory";
      const clientId = "vrdx_app_0123456789abcdef01234567";
      const resource = "https://app.example.test/mcp";

      async function attempt(scope, calls, subjectType = "user") {
        const now = Math.floor(Date.now() / 1000);
        const tokenId = createOAuthAccessTokenId();
        const accessToken = signOAuthAccessToken({
          aud: resource, client_id: clientId, exp: now + 60, iat: now,
          iss: "https://app.example.test", jti: tokenId, scope,
          sub: subjectType === "user" ? "user_123" : "client_123",
        });
        const payload = calls.map((name, index) => ({
          jsonrpc: "2.0", id: index + 1, method: "tools/call",
          params: { name, arguments: name === "vrdex_media_review_decide"
            ? { submissionId: "submission_1", expectedReviewVersion: "a".repeat(64), decision: "approve", privateReason: "Verified", idempotencyKey: "key-12345678" }
            : { submissionId: "submission_1" } },
        }));
        const authorization = await authorizeHostedMcpRequest(new Request(resource, {
          method: "POST",
          headers: { authorization: \`Bearer \${accessToken}\`, "content-type": "application/json" },
          body: JSON.stringify(payload.length === 1 ? payload[0] : payload),
        }), {
          validateAccessTokenRecord: async () => ({
            ok: true, accessTokenRecordId: "token_record_123", clientId,
            dynamicClientId: "dynamic_client_123", resource,
            scopes: scope.split(" "), subjectType, tokenId, trustTier: "standard",
            ...(subjectType === "user" ? { userId: "user_123" } : {}),
          }),
        });
        return {
          challenge: authorization.response?.headers.get("www-authenticate"),
          passed: authorization.response === undefined,
          status: authorization.response?.status,
        };
      }

      async function invokeAsClient() {
        let queryCalled = false;
        const handler = createVrdexMcpHandler({
          authInfo: {
            token: "client-token", clientId,
            scopes: ["mcp:read", "assets:review:read"],
            extra: { requestId: "request-123", subjectType: "client", tokenId: "token-123" },
          },
          adminConvex: {
            mutation: async () => null,
            query: async () => { queryCalled = true; return null; },
          },
        });
        const response = await handler.fetch(new Request(resource, {
          method: "POST",
          headers: { accept: "application/json, text/event-stream", "content-type": "application/json" },
          body: JSON.stringify({ jsonrpc: "2.0", id: 7, method: "tools/call", params: {
            name: "vrdex_media_review_get", arguments: { submissionId: "submission_1" },
          } }),
        }));
        return { body: await response.text(), queryCalled };
      }

      console.log(JSON.stringify({
        readWithoutMcp: await attempt("assets:review:read", ["vrdex_media_review_get"]),
        readWithoutReview: await attempt("mcp:read", ["vrdex_media_review_preview"]),
        writeWithoutMcp: await attempt("assets:review:write", ["vrdex_media_review_decide"]),
        writeWithoutReview: await attempt("mcp:write", ["vrdex_media_review_decide"]),
        mixedWithoutWriteReview: await attempt(
          "mcp:read assets:review:read mcp:write",
          ["vrdex_media_review_get", "vrdex_media_review_decide"],
        ),
        publishWithoutMcp: await attempt("assets:publish", ["vrdex_media_submission_publish"]),
        publishWithoutGrantScope: await attempt("mcp:write assets:review:write", ["vrdex_media_submission_publish"]),
        clientDelegation: await invokeAsClient(),
      }));
    `);
    const result = JSON.parse(output) as Record<string, {
      challenge: string | null;
      passed: boolean;
      status?: number;
      body?: string;
      queryCalled?: boolean;
    }>;

    const readScope = /scope="mcp:read assets:review:read"/;
    const writeScope = /scope="mcp:write assets:review:write"/;
    const failedChallenges = [
      ["readWithoutMcp", readScope],
      ["readWithoutReview", readScope],
      ["writeWithoutMcp", writeScope],
      ["writeWithoutReview", writeScope],
      ["mixedWithoutWriteReview", /scope="mcp:read assets:review:read mcp:write assets:review:write"/],
      ["publishWithoutMcp", null],
      ["publishWithoutGrantScope", null],
    ] as const;
    for (const [key, scope] of failedChallenges) {
      const refusal = result[key];
      assert.ok(refusal, key);
      assert.equal(refusal.passed, false, key);
      assert.equal(refusal.status, 403, key);
      assert.match(refusal.challenge ?? "", /error="insufficient_scope"/, key);
      if (scope) assert.match(refusal.challenge ?? "", scope, key);
    }
    assert.equal(result.clientDelegation?.queryCalled, false);
    assert.match(result.clientDelegation?.body ?? "", /user-delegated VRDex OAuth session/);
  });
});
it("registered publication and withdrawal record definite backend refusals", () => {
  const output = runMcpProbe(`
    import assert from "node:assert/strict";
    import { convexTest } from "convex-test";
    import { ConvexHttpClient } from "convex/browser";
    import { schema, modules, seed, createAndUpload } from "./tests/backend/_mediaReviewFixture.ts";
    import { createVrdexMcpHandler } from "./apps/web/src/lib/server/vrdex-mcp.ts";
    process.env.VRDEX_PROFILE_MEDIA_SUBMISSIONS_ENABLED="true";
    process.env.VRDEX_PROFILE_MEDIA_DIRECT_UPLOAD_ENABLED="true";
    process.env.VRDEX_PROFILE_MEDIA_KIT_ENABLED="true";
    const t=convexTest({schema,modules}),s=await seed(t);
    const {intent}=await createAndUpload(t,s);
    const grantId=await t.run(ctx=>ctx.db.insert("accountFeatureGrants",{
      userId:s.contributorUserId,feature:"trusted_publisher",state:"active",
      grantedBy:{tokenIdentifier:"test:operator",issuer:"test",subject:"operator"},
      grantedAt:Date.now(),updatedAt:Date.now(),
    }));
    await t.run(async ctx=>{
      for(const [tokenId,userId,scope] of [["publisher",s.contributorUserId,"assets:publish"],["other",s.moderatorUserId,"assets:contribute"]])
        await ctx.db.insert("oauthAccessTokens",{tokenId,clientId:"client",userId,subjectType:"user",resource:"https://app.example.test/mcp",scopes:["mcp:write",scope],status:"active",issuedAt:Date.now(),expiresAt:Date.now()+600000});
      await ctx.db.patch(grantId,{state:"revoked"});
    });
    const forwarded=[];
    async function throughHttp(ref,args){
      try{return await t.mutation(ref,args)}catch(error){
        if(!error?.data?.code)throw error;
        forwarded.push({code:error.data.code,message:error.data.message});
        const client=new ConvexHttpClient("https://test.convex.cloud",{fetch:async()=>new Response(JSON.stringify({status:"error",errorMessage:"[Request ID: test] Server Error",errorData:error.data}),{status:560})});
        return client.mutation(ref,args);
      }
    }
    const handler=createVrdexMcpHandler({verifyContributorEmail:async()=>true,adminConvex:{query:(ref,args)=>t.query(ref,args),mutation:throughHttp}});
    const auth=(userId,tokenId,scope)=>({token:"test",clientId:"client",scopes:["mcp:write",scope],resource:new URL("https://app.example.test/mcp"),extra:{subjectType:"user",userId,tokenId,requestId:"request"}});
    async function call(name,args,authInfo){
      const response=await handler.fetch(new Request("https://app.example.test/mcp",{method:"POST",headers:{accept:"application/json, text/event-stream","content-type":"application/json"},body:JSON.stringify({jsonrpc:"2.0",id:1,method:"tools/call",params:{name,arguments:args}})}),{authInfo});
      const body=await response.text();
      return JSON.parse(body.split(/\\r?\\n/).find(line=>line.startsWith("data: "))?.slice(6)??body).result;
    }
    const publisher=auth(s.contributorUserId,"publisher","assets:publish");
    const other=auth(s.moderatorUserId,"other","assets:contribute");
    const args={submissionId:intent.submissionId,expectedReviewVersion:"stale",idempotencyKey:"attempt"};
    const cases=[
      ["vrdex_media_submission_publish",args,publisher,"MEDIA_PUBLISH_ACCESS_REQUIRED","Trusted publication access is required."],
      ["vrdex_media_submission_declare",{...args,identityConfirmed:true,attributionConfirmed:true,publicationPermitted:true,noKnownRestrictions:true},publisher,"MEDIA_PUBLISH_ACCESS_REQUIRED","Trusted publication access is required."],
      ["vrdex_media_submission_withdraw",args,other,"MEDIA_RESOURCE_UNAVAILABLE","SUBMISSION_UNAVAILABLE"],
    ];
    for(const [name,input,who,code,message] of cases){
      if(name==="vrdex_media_submission_declare")await t.run(ctx=>ctx.db.delete(grantId));
      const result=await call(name,input,who);assert.equal(result.isError,true,name);
      assert.deepEqual(forwarded.at(-1),{code,message},name);
      assert.equal(result.structuredContent.operationState,"refused",name);
      assert.equal(result.structuredContent.code,code,name);
      assert.equal(result.structuredContent.nextAction,code==="MEDIA_RESOURCE_UNAVAILABLE"?"inspect_current":"restore_access",name);
      const events=(await t.run(ctx=>ctx.db.query("mcpToolEvents").collect())).filter(row=>row.toolName===name);
      assert.equal(events.at(-1)?.result,"denied",name);
    }
    await t.run(ctx=>ctx.db.delete(intent.submissionId));
    const missing=await call("vrdex_media_submission_publish",{...args,idempotencyKey:"missing"},publisher);
    assert.equal(missing.isError,true);
    assert.deepEqual(forwarded.at(-1),{code:"MEDIA_RESOURCE_UNAVAILABLE",message:"Media contribution unavailable."});
    assert.equal(missing.structuredContent.code,"MEDIA_RESOURCE_UNAVAILABLE");
    const events=(await t.run(ctx=>ctx.db.query("mcpToolEvents").collect())).filter(row=>row.toolName==="vrdex_media_submission_publish");
    assert.equal(events.at(-1)?.result,"denied");
    await handler.close();console.log("publication and withdrawal refusals passed");
  `);
  assert.match(output, /publication and withdrawal refusals passed/);
});

it("registered upload and review callbacks persist outcomes without fabricating a refusal operation", () => {
  const output = runMcpProbe(`
    import assert from "node:assert/strict";
    import { ConvexError } from "convex/values";
    import { convexTest } from "convex-test";
    import { getFunctionName } from "convex/server";
    import { schema,modules,seed } from "./tests/backend/_mediaReviewFixture.ts";
    import { createVrdexMcpHandler } from "./apps/web/src/lib/server/vrdex-mcp.ts";
    const t=convexTest({schema,modules}),s=await seed(t);
    const adminConvex={query:(ref,args)=>t.query(ref,args),mutation:(ref,args)=>{
      const name=getFunctionName(ref);
      if(name==="contributionUploads:claim")throw new ConvexError({code:"UPLOAD_REFUSAL_RECEIPT_LIMIT"});
      return t.mutation(ref,args);
    }};
    const handler=createVrdexMcpHandler({verifyContributorEmail:async()=>true,adminConvex});
    const authInfo={token:"test",clientId:"client",scopes:["mcp:write","assets:contribute"],resource:new URL("https://app.example.test/mcp"),extra:{subjectType:"user",userId:s.contributorUserId,tokenId:"token",requestId:"request"}};
    async function call(name,args,target=handler,tokenInfo=authInfo){const response=await target.fetch(new Request("https://app.example.test/mcp",{method:"POST",headers:{accept:"application/json, text/event-stream","content-type":"application/json"},body:JSON.stringify({jsonrpc:"2.0",id:1,method:"tools/call",params:{name,arguments:args}})}),{authInfo:tokenInfo});const body=await response.text();return JSON.parse(body.split(/\\r?\\n/).find(line=>line.startsWith("data: "))?.slice(6)??body).result;}
    const upload=await call("vrdex_media_upload_complete",{intentId:"intent",idempotencyKey:"same"});
    assert.equal(upload.isError,true);assert.match(upload.content[0].text,/UPLOAD_REFUSAL_RECEIPT_LIMIT/);assert.doesNotMatch(JSON.stringify(upload),/operationId/);
    const events=await t.run(ctx=>ctx.db.query("mcpToolEvents").collect());
    const event=events.find(row=>row.toolName==="vrdex_media_upload_complete");assert.equal(event?.result,"denied");assert.equal(event?.actorUserId,s.contributorUserId);assert.equal(event?.oauthClientId,"client");assert.equal(event?.oauthTokenId,"token");assert.equal(event?.requestId,"request");
    let decisions=0;
    const reviewer=createVrdexMcpHandler({verifyContributorEmail:async()=>true,adminConvex:{query:adminConvex.query,mutation:(ref,args)=>getFunctionName(ref)==="profileMediaSubmissions:decideForMcpActor"?Promise.resolve({operationId:"decision-"+(++decisions),operationState:decisions===1?"committed":"refused",code:decisions===1?undefined:"review_changed"}):t.mutation(ref,args)}});
    const reviewerAuth={...authInfo,scopes:["mcp:write","assets:review:write"],extra:{...authInfo.extra,userId:s.moderatorUserId}};
    const mixed=await call("vrdex_media_review_decide_selected",{decisions:[1,2].map(n=>({submissionId:"submission-"+n,expectedReviewVersion:"version",decision:"reject",privateReason:"Reviewed",idempotencyKey:"decision-"+n}))},reviewer,reviewerAuth);
    assert.deepEqual(mixed.structuredContent.receipts.map(row=>row.operationState),["committed","refused"]);
    const mixedEvent=(await t.run(ctx=>ctx.db.query("mcpToolEvents").collect())).find(row=>row.toolName==="vrdex_media_review_decide_selected");
    assert.equal(mixedEvent?.result,"denied");assert.equal(mixedEvent?.actorUserId,s.moderatorUserId);
    await reviewer.close();
    const failedLogger=createVrdexMcpHandler({verifyContributorEmail:async()=>true,adminConvex:{query:adminConvex.query,mutation:(ref,args)=>getFunctionName(ref)==="mcpToolEvents:recordWriteInvocation"?Promise.reject(new Error("logger unavailable")):adminConvex.mutation(ref,args)}});
    assert.deepEqual(await call("vrdex_media_upload_complete",{intentId:"intent",idempotencyKey:"same"},failedLogger),upload);
    await failedLogger.close();
    await handler.close();console.log("persisted outcomes passed");
  `);
  assert.match(output, /persisted outcomes passed/);
});

it("contribution protocol tools dispatch exact attested wrappers, reject missing scopes and hide legacy declaration", () => {
  const output = runMcpProbe(`
    import assert from "node:assert/strict";
    import { getFunctionName } from "convex/server";
    import { assertHostedContributionSchemas } from "./scripts/smoke-vrdex-mcp-compat.ts";
    import { createVrdexMcpHandler } from "./apps/web/src/lib/server/vrdex-mcp.ts";
    const calls=[]; const receipt={operationId:"key",operationState:"committed"};
    const detail={submissionId:"submission",assetId:"asset",profileId:"profile",profileSlug:"fixture",contributionVersion:"version",metadata:{label:"Image",credit:"Creator"},canSelectPrimary:true,canClearPrimary:false,canProposePlacement:false,canEditMetadata:true,canRemove:true};
    const handler=createVrdexMcpHandler({now:()=>2000,verifyContributorEmail:async()=>true,adminConvex:{
      query:async(ref,args)=>{calls.push({name:getFunctionName(ref),args});return detail},
      mutation:async(ref,args)=>{const name=getFunctionName(ref);if(name==="mcpToolEvents:recordWriteInvocation")return null;calls.push({name,args});return name.includes("declarePublicationEvidence")?{operationId:"key",operationState:"refused",code:"legacy_declaration_retired"}:receipt},
    }});
    const auth=scopes=>({token:"test",clientId:"client",scopes,resource:new URL("https://app.example.test/mcp"),extra:{subjectType:"user",userId:"user",tokenId:"token",requestId:"request"}});
    async function request(method,params,scopes){const response=await handler.fetch(new Request("https://app.example.test/mcp",{method:"POST",headers:{accept:"application/json, text/event-stream","content-type":"application/json"},body:JSON.stringify({jsonrpc:"2.0",id:1,method,params})}),{authInfo:auth(scopes)});const body=await response.text();return JSON.parse(body.split(/\\r?\\n/).find(line=>line.startsWith("data: "))?.slice(6)??body).result;}
    const tools=(await request("tools/list",{},["mcp:read"])).tools;
    assert.equal(tools.some(tool=>tool.name==="vrdex_media_submission_declare"),false);
    for(const tool of tools)assertHostedContributionSchemas(tool);
    const descriptions={
      vrdex_media_submission_publish:"Publish your contribution to the media kit.",
      vrdex_media_contribution_get:"Inspect your published media-kit contribution and available actions.",
      vrdex_media_contribution_manage:"Correct metadata or remove your own kit-only contribution.",
      vrdex_media_contribution_place:"Select your contribution as the profile picture, or undo your unchanged selection.",
      vrdex_media_contribution_propose_placement:"Request independent review to replace the profile picture with your published contribution.",
    };
    for(const [name,description] of Object.entries(descriptions))assert.equal(tools.find(tool=>tool.name===name)?.description,description,name);

    const manageTool=tools.find(tool=>tool.name==="vrdex_media_contribution_manage");
    assert.ok(manageTool);
    const findCreditSchema=value=>{if(!value||typeof value!=="object")return undefined;if(value.creditUrl)return value.creditUrl;for(const child of Object.values(value)){const found=findCreditSchema(child);if(found)return found}};
    const creditSchema=findCreditSchema(manageTool.inputSchema);
    const creditStringSchema=creditSchema.anyOf?.find(schema=>schema.type==="string")??creditSchema;
    assert.equal(creditStringSchema.maxLength,2048);
    const prefix="https://credit.example/";
    const creditBase={submissionId:"submission",expectedContributionVersion:"version",idempotencyKey:"credit-boundary",action:"update_metadata",metadata:{creditUrl:prefix+"a".repeat(2048-prefix.length)}};
    assert.equal((await request("tools/call",{name:"vrdex_media_contribution_manage",arguments:creditBase},["mcp:write","assets:contribute"])).isError,undefined);
    const count=calls.length;
    assert.equal((await request("tools/call",{name:"vrdex_media_contribution_manage",arguments:{...creditBase,metadata:{creditUrl:creditBase.metadata.creditUrl+"a"}}},["mcp:write","assets:contribute"])).isError,true);
    assert.equal(calls.length,count);
    const base={submissionId:"submission",expectedContributionVersion:"version",idempotencyKey:"key"};
    const operations=[
      ["vrdex_media_contribution_get","contributionDetailForMcpActor",{submissionId:"submission"},"mcp:read","assets:contribute",detail],
      ["vrdex_media_contribution_manage","manageContributionForMcpActor",{...base,action:"update_metadata",metadata:{credit:"Creator"}},"mcp:write","assets:contribute",receipt],
      ["vrdex_media_contribution_place","placeContributionForMcpActor",{...base,action:"select_primary"},"mcp:write","assets:publish",receipt],
      ["vrdex_media_contribution_propose_placement","proposePlacementForMcpActor",base,"mcp:write","assets:contribute",receipt],
      ["vrdex_media_submission_publish","publishForMcpActor",{submissionId:"submission",expectedReviewVersion:"review",idempotencyKey:"key"},"mcp:write","assets:publish",receipt],
    ];
    for(const [name,wrapper,input,mcp,scope,expected] of operations){
      const descriptor=tools.find(tool=>tool.name===name);assert.ok(descriptor);assert.ok(descriptor.outputSchema);
      assert.deepEqual(descriptor._meta.securitySchemes,[{scopes:[mcp,scope],type:"oauth2"}]);
      for(const scopes of [[mcp],[scope]]){const count=calls.length;const result=await request("tools/call",{name,arguments:input},scopes);assert.equal(result.isError,true);assert.equal(calls.length,count);}
      const result=await request("tools/call",{name,arguments:input},[mcp,scope]);assert.deepEqual(result.structuredContent,expected);
      assert.deepEqual(calls.at(-1),{name:"profileMediaSubmissions:"+wrapper,args:{actorUserId:"user",emailVerified:true,emailVerificationAttestedAt:2000,...input,oauthTokenId:"token",oauthClientId:"client",oauthResource:"https://app.example.test/mcp"}});
    }
    for(const action of ["select_primary","clear_primary"]){const count=calls.length;const result=await request("tools/call",{name:"vrdex_media_contribution_place",arguments:{...base,action}},["mcp:write","assets:contribute"]);assert.equal(result.isError,true);assert.equal(calls.length,count);}
    const legacyInput={submissionId:"submission",expectedReviewVersion:"review",idempotencyKey:"key",identityConfirmed:true,attributionConfirmed:true,publicationPermitted:true,noKnownRestrictions:true};
    const legacy=await request("tools/call",{name:"vrdex_media_submission_declare",arguments:legacyInput},["mcp:write","assets:publish"]);
    assert.equal(legacy.structuredContent.code,"legacy_declaration_retired");assert.equal(calls.at(-1).name,"profileMediaSubmissions:declarePublicationEvidenceForMcpActor");
    await handler.close();console.log("contribution protocol parity passed");
  `);
  assert.match(output, /contribution protocol parity passed/);
});

it("contribution transport uses actual backend privacy, grant separation and terminal declaration", () => {
  const output=runMcpProbe(`
    import assert from "node:assert/strict";
    import {convexTest} from "convex-test";
    import {api,internal} from "./convex/_generated/api.js";
    import {schema,modules,seed,createAndUpload} from "./tests/backend/_mediaReviewFixture.ts";
    import {createVrdexMcpHandler} from "./apps/web/src/lib/server/vrdex-mcp.ts";
    process.env.VRDEX_PROFILE_MEDIA_SUBMISSIONS_ENABLED="true";process.env.VRDEX_PROFILE_MEDIA_DIRECT_UPLOAD_ENABLED="true";process.env.VRDEX_PROFILE_MEDIA_KIT_ENABLED="true";
    const t=convexTest({schema,modules}),s=await seed(t),{intent}=await createAndUpload(t,s);
    await t.run(async ctx=>{
      await ctx.db.insert("accountFeatureGrants",{userId:s.contributorUserId,feature:"trusted_publisher",state:"active",grantedBy:{tokenIdentifier:"test:operator",issuer:"test",subject:"operator"},grantedAt:Date.now(),updatedAt:Date.now()});
      for(const [tokenId,scopes] of [["publisher",["mcp:read","mcp:write","assets:publish","assets:contribute"]],["contributor",["mcp:read","mcp:write","assets:contribute"]]])await ctx.db.insert("oauthAccessTokens",{tokenId,clientId:"client",userId:s.contributorUserId,subjectType:"user",resource:"https://app.example.test/mcp",scopes,status:"active",issuedAt:Date.now(),expiresAt:Date.now()+600000});
    });
    const handler=createVrdexMcpHandler({verifyContributorEmail:async()=>true,adminConvex:{query:(ref,args)=>t.query(ref,args),mutation:(ref,args)=>t.mutation(ref,args)}});
    async function call(name,args,publisher=false){const scopes=publisher?["mcp:read","mcp:write","assets:publish","assets:contribute"]:["mcp:read","mcp:write","assets:contribute"];const authInfo={token:"test",clientId:"client",scopes,resource:new URL("https://app.example.test/mcp"),extra:{subjectType:"user",userId:s.contributorUserId,tokenId:publisher?"publisher":"contributor",requestId:"request"}};const response=await handler.fetch(new Request("https://app.example.test/mcp",{method:"POST",headers:{accept:"application/json, text/event-stream","content-type":"application/json"},body:JSON.stringify({jsonrpc:"2.0",id:1,method:"tools/call",params:{name,arguments:args}})}),{authInfo});const body=await response.text();return JSON.parse(body.split(/\\r?\\n/).find(line=>line.startsWith("data: "))?.slice(6)??body).result;}
    const pending=await t.withIdentity(s.contributorIdentity).query(api.profileMediaSubmissions.publisherDetail,{submissionId:intent.submissionId});
    const pubArgs={submissionId:intent.submissionId,expectedReviewVersion:pending.reviewVersion,idempotencyKey:"publish"};
    const published=await call("vrdex_media_submission_publish",pubArgs,true);assert.equal(published.structuredContent.operationState,"committed");
    await t.run(ctx=>ctx.db.patch(intent.submissionId,{privateReason:"private reviewer reason",reviewer:{tokenIdentifier:"private reviewer identity",issuer:"test",subject:"reviewer"}}));
    const detail=(await call("vrdex_media_contribution_get",{submissionId:intent.submissionId})).structuredContent;assert.ok(detail);assert.equal(detail.canSelectPrimary,true);assert.doesNotMatch(JSON.stringify(detail),/private reviewer|reviewerTokenIdentifier|privateReason|storageKey|ownerAssets/);
    const base={submissionId:intent.submissionId,expectedContributionVersion:detail.contributionVersion,idempotencyKey:"place"};
    for(const action of ["select_primary","clear_primary"]){const denied=await call("vrdex_media_contribution_place",{...base,action});assert.equal(denied.isError,true);}
    assert.equal((await t.run(ctx=>ctx.db.query("profileAssetPlacements").filter(q=>q.eq(q.field("placement"),"profile_image")).collect())).length,0);
    const legacy=await call("vrdex_media_submission_declare",{...pubArgs,idempotencyKey:"legacy",identityConfirmed:true,attributionConfirmed:true,publicationPermitted:true,noKnownRestrictions:true},true);assert.equal(legacy.structuredContent.code,"declaration_retired");assert.equal(legacy.structuredContent.operationState,"refused");
    await handler.close();console.log("actual contribution privacy and scopes passed");
  `);
  assert.match(output,/actual contribution privacy and scopes passed/);
});

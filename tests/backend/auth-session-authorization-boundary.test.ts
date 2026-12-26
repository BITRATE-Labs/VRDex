import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { describe, it } from "node:test";

const root = process.cwd();
const convexRoot = path.join(root, "convex");
const webAppRoot = path.join(root, "apps", "web", "src", "app");

function source(relativePath: string) {
  return fs.readFileSync(path.join(root, relativePath), "utf8");
}

function filesBelow(
  directory: string,
  suffixes: readonly string[] = [".ts"],
): string[] {
  return fs.readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const absolute = path.join(directory, entry.name);

    if (entry.isDirectory()) {
      return filesBelow(absolute, suffixes);
    }

    return entry.isFile() && suffixes.some((suffix) => entry.name.endsWith(suffix))
      ? [absolute]
      : [];
  });
}

function relative(absolutePath: string) {
  return path.relative(root, absolutePath).replaceAll("\\", "/");
}

function assertMediaControlAccess(file: string) {
  const page = source(file);
  assert.match(page, /\{ token \}/);
  assert.match(page, /if \(status\.eventPath !==/);
  assert.ok(page.indexOf("api.events.getEventMediaControlStatus") < page.indexOf("if (status.eventPath"));
  if (file.endsWith("/page.tsx")) {
    assert.match(page, /if \(!token\) redirect\(signInPath/);
    assert.ok(page.indexOf("if (status.eventPath") < page.indexOf("const result = await fetchPublicEventBySlug"));
    assert.ok(page.indexOf("if (status.eventPath") < page.indexOf("<EventOperatorView"));
  } else {
    assert.match(page, /if \(!token\) return Response\.json\(\{\}, \{ status: 401, headers \}\)/);
    assert.match(page, /"Cache-Control": "private, no-store"/);
    assert.match(page, /if \(status\.eventPath !== `\/\$\{slug\}\/events\/\$\{eventSlug\}`\)\s*return Response\.json\(\{\}, \{ status: 404, headers \}\)/);
    assert.match(page, /const source = status\.sources\.find\(\(row\) => row\.sourceId === id\)/);
    assert.match(page, /const target = eventDjTarget\(source\.publicUrl\)/);
    assert.match(page, /await getEventSourceStatuses\(sources\)/);
    assert.ok(page.indexOf("if (!token)") < page.indexOf("status = await fetchQuery("));
    assert.ok(page.indexOf("if (status.eventPath") < page.indexOf("const source = status.sources.find("));
    assert.ok(page.indexOf("const target = eventDjTarget(") < page.indexOf("await getEventSourceStatuses(sources)"));
  }
}


function assertGuardedClaimQuery(file: string, name: string, actionFile: string, action: string) {
  const handler = source(actionFile).split(`export const ${action} = action({`)[1];
  assert.ok(handler, `Missing public action ${action} in ${actionFile}`);
  const firstStatement = handler.split("handler: async (ctx, args)")[1]?.split("=> {")[1]?.trimStart().split(";")[0];
  assert.ok(firstStatement?.includes(`await ctx.runQuery(internal.profileClaims.${name},`));

  const query = source(file).split(`export const ${name} = internalQuery({`)[1];
  assert.ok(query, `Missing internal query ${name} in ${file}`);
  assert.match(
    query.split("\n});")[0],
    /handler: async \(ctx, args\) => \{\s*const \{ user \} = await requireVerifiedActiveBrowserSession\(ctx\);/,
    `${name} must verify the session before reading proof data`,
  );
}

describe("browser auth-session authorization boundary", () => {
  it("centralizes raw Convex browser identity access in reviewed auth modules", () => {
    const approvedIdentityReads = new Set([
      "convex/_identity.ts",
      "convex/_browserSessionAuthority.ts",
    ]);

    for (const file of filesBelow(convexRoot)) {
      const name = relative(file);
      const contents = fs.readFileSync(file, "utf8");

      assert.doesNotMatch(
        contents,
        /\bgetAuthUserId\s*\(/,
        `${name} must use requireActiveAuthSession instead of getAuthUserId`,
      );

      if (/ctx\.auth\.getUserIdentity\s*\(/.test(contents)) {
        assert.ok(
          approvedIdentityReads.has(name),
          `${name} must use _browserSessionAuthority instead of reading the browser identity directly`,
        );
      }
    }
  });

  it("prevents eligible modules from bypassing the active-session guard through account helpers", () => {
    const approvedLegacyAccountAuthority = new Set([
      "convex/accounts.ts",
      "convex/apiTokens.ts",
      "convex/oauthApps.ownership.ts",
    ]);

    for (const file of filesBelow(convexRoot)) {
      const name = relative(file);
      const contents = fs.readFileSync(file, "utf8");

      if (
        /\b(?:getCurrentUser|requireCurrentUser|requireVerifiedEmailUser)\s*\(/.test(
          contents,
        )
      ) {
        assert.ok(
          approvedLegacyAccountAuthority.has(name),
          `${name} must authorize browser work through requireUser`,
        );
      }
    }
  });

  it("guards every browser-authenticated Convex action before external work", () => {
    const actionInventory = new Map<string, string[]>([
      [
        "convex/clubStaff.ts",
        [
          "internal.clubStaff.reserveInvitationAttempt",
          "internal.clubStaff.previewInvitation",
          "internal.clubStaff.acceptInvitation",
          "activeBrowserSessionSubjectOrNull(ctx)",
          "requireVerifiedActiveBrowserSession(ctx)",
        ],
      ],
      [
        // Board channel picker: the guarded internalQuery checks the session,
        // connector authority, and guild control proof before the Discord GET.
        "convex/eventSyncKinds/discordBoard.ts",
        [
          "internal.eventSyncKinds.discordBoard.authorizeBoardTarget",
          "requireActiveBrowserSessionSubject(ctx)",
        ],
      ],
      [
        // Discord events server picker: the guarded internalQuery checks the
        // session and connector authority before the Discord GET.
        "convex/eventSyncKinds/discordScheduledEvents.ts",
        [
          "internal.eventSyncKinds.discordScheduledEvents.provedGuildIds",
          "requireActiveBrowserSessionSubject(ctx)",
        ],
      ],
      [
        // Only live is anonymous. Choices and attach must check the credited
        // owner or event manager before reading Selecta. Save checks again.
        "convex/eventSetRooms.ts",
        ["internal.eventSetRooms.prepare", "requireVerifiedActiveBrowserSession(ctx)",
          "internal.eventSetRooms.save", "internal.eventSetRooms.linked"],
      ],
      [
        "convex/eventIntake.ts",
        ["internal.eventIntake.currentIntakeActor", "requireUser(ctx)"],
      ],
      [
        // Purpose-scoped Discord OAuth round-trip: every action here reads the
        // browser session before it exchanges a code or touches Discord.
        "convex/discordVerification.ts",
        [
          // Name the guarded mutations the actions call, not just the guard
          // helper: the helper appears in this file's internalMutations, so a
          // marker on it alone would be satisfied by a string that is not on
          // the path an action takes before it reaches Discord.
          "internal.discordVerification.consumeVerificationState",
          "internal.discordVerification.createVerificationState",
          "requireVerifiedActiveBrowserSession(ctx)",
        ],
      ],
      [
        // Site connect flow: both public actions run this guarded query, which
        // reads the browser session, before their first Discord GET.
        "convex/discordIntake.ts",
        ["internal.discordIntake.authorizeSiteConnect", "requireActiveBrowserSessionSubject(ctx)"],
      ],
      [
        // Lists the owner's calendars; the owner check reads the browser session before Google is called.
        "convex/googleCalendarConnector.ts",
        ["internal.googleCalendarConnector.ownCredential", "requireActiveBrowserSessionSubject(ctx)"],
      ],
      [
        "convex/profileClaims.adapter.ts",
        ["ctx.runQuery(internal.profileClaims.getVerificationAttemptForAdapter,"],
      ],
      [
        "convex/profileClaims.discordVerification.ts",
        ["ctx.runQuery(internal.profileClaims.getDiscordCommunityClaimForAdapter,"],
      ],
    ]);
    const publicActionFiles = filesBelow(convexRoot)
      .filter((file) => /\baction\s*\(\s*\{/.test(fs.readFileSync(file, "utf8")))
      .map(relative)
      .sort();

    assert.deepEqual(publicActionFiles, [...actionInventory.keys()].sort());

    // The VRChat action and its guarded query live in separate modules.
    assertGuardedClaimQuery(
      "convex/profileClaims.vrchat.ts", "getVerificationAttemptForAdapter",
      "convex/profileClaims.adapter.ts", "verifyVrchatProofViaAdapter",
    );
    assertGuardedClaimQuery(
      "convex/profileClaims.discordVerification.ts", "getDiscordCommunityClaimForAdapter",
      "convex/profileClaims.discordVerification.ts", "verifyDiscordCommunityAdminClaim",
    );

    for (const [file, requiredMarkers] of actionInventory) {
      const contents = source(file);

      for (const marker of requiredMarkers) {
        assert.match(contents, new RegExp(marker.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")));
      }
    }
  });

  it("keeps the Convex HTTP router free of browser-session authority", () => {
    const contents = source("convex/http.ts");

    assert.doesNotMatch(
      contents,
      /getAuthUserId|ctx\.auth\.getUserIdentity|requireUser|convexAuthToken/,
    );
  });

  it("inventories every Next route or server page that forwards a browser JWT to Convex", () => {
    const inventory = new Map<string, string>([
      ["apps/web/src/app/api/media-relay/trial/route.ts", "api.mediaRelayPlayback.getNativeTrialConfiguration"],
      ["apps/web/src/app/[slug]/events/[eventSlug]/operate/setup/page.tsx", "api.events.getEventMediaControlStatus"],
      ["apps/web/src/app/api/event-broadcast/connections/route.ts", "eventBroadcastConnections:prepareConnection"],
      ["apps/web/src/app/api/account/concierge-ownership/route.ts", "api.conciergeOwnership.prepareAssignment"],
      ["apps/web/src/app/[slug]/events/[eventSlug]/operate/page.tsx", "api.events.getEventMediaControlStatus"],
      ["apps/web/src/app/[slug]/events/[eventSlug]/operate/status/route.ts", "api.events.getEventMediaControlStatus"],
      ["apps/web/src/app/api/account/media-contributions/submissions/[submissionId]/file/route.ts", "api.profileMediaSubmissions.publisherDetail"],
      [
        "apps/web/src/app/api/account/media-kit/[profileId]/accessibility-description/route.ts",
        "api.profileAssets.claimOwnedAccessibilityGeneration",
      ],
      [
        "apps/web/src/app/api/account/media-kit/[profileId]/assets/[assetId]/file/route.ts",
        "api.profileAssets.getOwnedAssetForStorage",
      ],
      [
        // The guarded call is the reservation, not the activation: the route
        // has to know the caller controls the guild *before* it writes their
        // pasted key, and the reservation is what authorizes and names it.
        "apps/web/src/app/api/account/vrclinking-delegation/route.ts",
        "api.vrclinkingCredentials.reserveCredential",
      ],
      [
        "apps/web/src/app/api/account/media-review/cleanup/route.ts",
        "api.profileMediaSubmissions.prepareDueBlobCleanup",
      ],
      [
        "apps/web/src/app/api/account/media-review/submissions/[submissionId]/file/route.ts",
        "api.profileMediaSubmissions.getCandidateForStorage",
      ],
      [
        "apps/web/src/app/api/developer/oauth-apps/route.ts",
        "api.oauthApps.createPersonalApplication",
      ],
      [
        "apps/web/src/app/api/developer/tokens/route.ts",
        "api.apiTokens.createPersonalToken",
      ],
      [
        // The session only names the actor; authority over the community is checked in Convex.
        "apps/web/src/app/api/connectors/google/callback/route.ts",
        "internal.googleCalendarConnector.storeCredential",
      ],
      [
        "apps/web/src/app/api/connectors/google/start/route.ts",
        "internal.googleCalendarConnector.authorizeConnect",
      ],
      [
        "apps/web/src/app/api/discord/verify/callback/route.ts",
        "api.discordVerification.completeGuildVerification",
      ],
      [
        "apps/web/src/app/api/discord/verify/start/route.ts",
        "api.discordVerification.startGuildVerification",
      ],
      [
        "apps/web/src/app/api/time/parse/[continuationToken]/route.ts",
        "viewerQuery",
      ],
      ["apps/web/src/app/api/time/parse/route.ts", "viewerQuery"],
      ["apps/web/src/app/api/time/prewarm/route.ts", "viewerQuery"],
      ["apps/web/src/app/oauth/authorize/consent/route.ts", "viewerQuery"],
      [
        "apps/web/src/app/oauth/authorize/review/page.tsx",
        "api.oauthConsentTransactions.get",
      ],
      ["apps/web/src/app/oauth/authorize/route.ts", "ensureViewer"],
    ]);
    const browserJwtFiles = filesBelow(webAppRoot, [".ts", ".tsx"])
      .filter((file) =>
        fs.readFileSync(file, "utf8").includes("convexAuthToken"),
      )
      .map(relative)
      .sort();

    assert.deepEqual(browserJwtFiles, [...inventory.keys()].sort());

    for (const [file, guardedCall] of inventory) {
      assert.match(source(file), new RegExp(guardedCall.replaceAll(".", "\\.")));
      if(file.endsWith("/operate/setup/page.tsx")){
        const page=source(file);
        assert.match(page,/if \(!token\) redirect\(signInPath/);
        assert.match(page,/fetchQuery\(api\.events\.getEventMediaControlStatus,.*\{token\}/);
        assert.match(page,/if \(status\.eventPath!==path \|\| !status\.canControl\) notFound\(\)/);
        assert.ok(page.indexOf("api.events.getEventMediaControlStatus")<page.indexOf("if (status.eventPath"));
        assert.ok(page.indexOf("if (status.eventPath")<page.indexOf("return <EventBroadcastSetup"));
        continue;
      }
      if(file.endsWith("/api/event-broadcast/connections/route.ts")){
        const route=source(file);
        assert.match(route,/client\.setAuth\(token\)/);
        assert.ok(route.indexOf("if (!token)")<route.indexOf("await provisionConnection("));
        assert.ok(route.indexOf('request.headers.get("origin")')<route.indexOf("await provisionConnection("));
      }
      if (guardedCall === "api.conciergeOwnership.prepareAssignment") {
        const route = source(file);
        const prepare = route.indexOf("await fetchQuery(api.conciergeOwnership.prepareAssignment");
        const lookup = route.indexOf("users.getUser(target.recipientClerkId)");
        const assign = route.indexOf("mutation(internal.conciergeOwnership.assignProfile");
        assert.match(route, /fetchQuery\(api\.conciergeOwnership\.prepareAssignment,.*\{ token \}/);
        assert.ok(route.indexOf("if (!token)") < prepare);
        assert.ok(route.indexOf('request.headers.get("origin")') < prepare);
        assert.ok(prepare < lookup && lookup < assign);
        assert.ok(route.indexOf('primaryEmail.verification?.status !== "verified"') < assign);
        assert.match(source("convex/conciergeOwnership.ts"), /assignProfile = internalMutation/);
      }
      if (guardedCall === "api.events.getEventMediaControlStatus") {
        assertMediaControlAccess(file);
      }
      if (guardedCall === "viewerQuery" || guardedCall === "ensureViewer") {
        assert.match(source(file), /if \(viewer === null\)/);
      }
    }
  });
});

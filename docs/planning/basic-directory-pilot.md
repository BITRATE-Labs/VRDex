# BASIC directory pilot

The sandbox pilot covers Search, Home and Discovery. It keeps the existing routes, public visibility rules and private DJ lookup. The source audit began at `dcade636b`.

## Boundary and preview

Standard `/search` imports `ItemGroup` from `@bitrate-labs/design-system/ui/item-group`. The web app follows the public GitHub repository's `0.x` tags for routine minor and patch updates. Frozen installs use the exact revision in `pnpm-lock.yaml`. The public archive requires no GitHub credentials. If the archive is unavailable, retry the frozen install or use a store with that exact revision cached. Leave the lockfile intact.

Tailwind scans only `dist/ui/item-group.js` from the package. On dependency refresh, review the resolved commit and lockfile, confirm the list still wraps the result items directly, check for extra client requests in the production build and compare the rows in both themes.

The item group imports `cn` directly. Keep it installed even though the library lists it as an optional peer. The library's ESLint preset depends on `eslint-plugin-better-tailwindcss`. It adds install dependencies but stays out of the Search client bundle.

The CSS module adapts `tokens/css/ruled-list.css` and maps the primary, card, border and ring roles from `brands/vrdex.tokens.json` to VRDex colors. VRDex owns the theme switch, link targets, disclosure state, analytics, trust labels and local times. The pilot also covers the header, buttons, fields, cards, notices, metadata and tables.

From `apps/web` after a frozen workspace install, run in Bash:

```sh
NEXT_PUBLIC_CONVEX_URL=http://127.0.0.1:3210 VRDEX_ENABLE_PLAYWRIGHT_FIXTURES=true SITE_URL=http://127.0.0.1:3476 node node_modules/next/dist/bin/next dev --hostname 127.0.0.1 --port 3476
```

Use the local fixtures to check the following behavior in light and dark themes.

- Open /handoff/playwright-no-details in a dark theme. The invitation keeps its own light colors, including the message when it has no optional details.
- On /search?q=VRDJ, open Genres and Links independently. Activate a title with Enter, then use Back. The title should regain focus and the expanded details should stay open.
- On /search?q=Afterglow, compare the event and the community in one list. Check that Clear has a 44 by 44 CSS pixel target and returns focus to the input.
- Search for Sparse Import. Its suggestion and result should say `Unverified`. Only profiles with a community submission should say `Community submitted`. Open a profile to claim it.
- For /discovery, check the directory with and without a schedule. Visitors can use Home → Browse → a community → Back, or open /discovery → Search → a result. With no upcoming events, show the communities before the empty schedule and keep Add event available. With a schedule, events and featured worlds lead. Use the public search projection for artwork and descriptions. When a preview shows fewer sets than the published slot count, View all shows the published count and opens the full lineup. Check Back from the host link and the club’s directory row separately. Both should return focus to the link that opened the profile.
- On Home and /discovery, use Clear, submit a search, then open a result below the fold on Discovery with Enter and use Back. The same row should be focused and in view. Check at 320 pixels with enlarged text and at tablet width with touch.
- With only clubs on Home, tab from the Clubs heading through Browse and the arrow controls to the visible club. At 200% text on a narrow phone, check that each event has room for its title, time, host and Interested button. Try Next and Previous.
- On a busy day, scroll down inside Schedule, then pan sideways. The time scale stays visible and the chart keeps its height. Now and explicit date jumps return to the top so saved sets are visible. A pending My night request must leave the public events readable.

The loopback configuration supports synthetic Search and Discovery data. Run the browser suite with local Convex for populated Home cards. Hosted sandbox results depend on public sandbox records.

## Remaining work, in order

1. **Search and discovery.** Preserve the separate DJ lookup and private-result boundary. Compare the Home preview, header, Discovery schedule, live player and favorites against home-discovery and preference stories. Resolve inline look-ahead (#221) and discovery scope (#6) before changing navigation. Do not imply liveness from a link (#304).
2. **Public identities.** Reuse entity image, trust and metadata layouts across people, clubs, worlds, event detail and series. Resolve contribution attribution (#357), legacy URLs (#326) and claim transitions (#17). Check public profiles against signed-out, owner and hidden states.
3. **Account and contribution.** Align sign-in, onboarding (#229), claims, submission, editor, connections, media kit, contribution/review, appearance and privacy around field/error/action patterns. Preserve permissions, evidence and recovery paths.
4. **Club workspace.** Reconcile membership, recovery and people-flow design stories with current staff, members, invites, visibility, integrations, scheduled posts, telemetry, instances and analytics. Keep dense tables and charts separate from the public list pattern.
5. **Events and operations.** Align inventory, editor, lineup, reports and hosting; consider world selection (#279). Verify playback, setup and operator controls separately with keyboard, narrow windows and live state changes. Do not merge experimental broadcast controls into discovery.
6. **Shared shell and utilities.** Check navigation, footer, support, suppression, time, developer API/apps/tokens, OAuth review and handoff/redirect states. Audit docs and visual baselines before a global theme switch.

## Decisions before wider adoption

- Coordinate the scoped brand token mapping with #164.
- Test a shared mixed-row example with a primary link, independent inline disclosures/actions, late artwork, long names and an inset focus outline. Keep search routing, eligibility and analytics in VRDex.
- Keep result titles underlined for pointer, keyboard and touch. Review both themes and forced colors, then run affected browser and visual checks.

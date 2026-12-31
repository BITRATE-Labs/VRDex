import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import path from "node:path";
import test from "node:test";

test("static discovery cards preserve attribution, sparse evidence and canonical links", () => {
  const result = spawnSync(
    process.execPath,
    [
      "--import",
      "tsx",
      "--input-type=module",
      "-e",
      `
    import assert from 'node:assert/strict';
    import { createRequire } from 'node:module';
    const require = createRequire(import.meta.url);
    require.extensions['.css'] = module => { module.exports = { __esModule: true, default: new Proxy({}, { get: (_, key) => String(key) }) }; };
    const React = require('react');
    const { renderToStaticMarkup } = require('react-dom/server');
    const { HomeDiscoveryView } = require('./src/app/_components/discovery/home-discovery.tsx');
    const { DiscoveryEventCard } = require('./src/app/_components/discovery/discovery-event-card.tsx');
    const { DiscoveryClubCard } = require('./src/app/_components/discovery/discovery-club-card.tsx');
    const preferences = { version: 1, plan: [], favoriteProfileIds: ['favorite'] };
    const event = { id: 'event', slug: 'event', href: '/club/events/event', title: 'ORBIT', host: { id: 'club', slug: 'club', displayName: 'Prism' }, schedule: { kind: 'date_only', eventDate: '2026-12-05' } };
    const person = (id, name, genres = []) => ({ id, slug: id, displayName: name, profileType: 'person', genres });
    const genre = { slug: 'liquid', displayName: 'Liquid DnB', displayLabel: '  Deep liquid  ' };
    const signal = { eventId: 'event', performers: [person('first', 'First'), person('favorite', 'Aurora', [genre]), person('third', 'Third'), person('fourth', 'Fourth')], manualLabels: ['Manual'], coverage: 'partial' };
    const matchingPeople = Array.from({ length: 12 }, (_, i) => person('favorite-' + i, 'Favorite ' + i));
    const props = { event, matchingPeople, preferences, timeZone: 'Pacific/Honolulu', hour12: true, onSelect() {}, onSave() {} };
    const markup = renderToStaticMarkup(React.createElement(DiscoveryEventCard, props));
    assert.match(markup, /href="\\/club\\/events\\/event"/);
    assert.ok(markup.includes('dateTime="2026-12-05">Dec 5, 2026</time>'));
    const invalidDate = { ...event, schedule: { ...event.schedule, eventDate: '2026-02-30' } };
    const invalidMarkup = renderToStaticMarkup(React.createElement(DiscoveryEventCard, { ...props, event: invalidDate }));
    assert.ok(invalidMarkup.includes('<a class="host" href="/club">Prism</a>'));
    assert.doesNotMatch(invalidMarkup, /<time\\b/);
    assert.doesNotMatch(invalidMarkup, /2026-02-30/);
    for (let i = 0; i < 12; i++) assert.ok(markup.includes('>Favorite ' + i + '<'));
    assert.ok(!/First|Third|Fourth|Deep liquid|Liquid DnB|Manual/.test(markup));
    assert.doesNotMatch(markup, /Full lineup/);
    const absent = renderToStaticMarkup(React.createElement(DiscoveryEventCard, { ...props, matchingPeople: undefined }));
    assert.ok(!absent.includes('Favorite 0'));
    const club = { id: 'club', slug: 'club', displayName: 'Prism', profileType: 'community', genres: [], logoImageUrl: 'https://example.invalid/logo.png', bannerImageUrl: 'https://example.invalid/banner.png' };
    const clubMarkup = renderToStaticMarkup(React.createElement(DiscoveryClubCard, { club, preferences, onFavorite() {} }));
    assert.match(clubMarkup, /href="\\/club"/);
    assert.match(clubMarkup, /logo.png/);
    assert.doesNotMatch(clubMarkup, /banner\\.png/);
    assert.match(clubMarkup, /contained/);
    assert.ok(!clubMarkup.includes('Liquid DnB'));
    assert.ok(!/upcoming|next event/i.test(clubMarkup));
    const fallback = renderToStaticMarkup(React.createElement(DiscoveryClubCard, { club: { ...club, logoImageUrl: undefined, displayName: 'Long / punctuation-heavy: Club Collective' }, preferences, onFavorite() {} }));
    assert.ok(fallback.includes('clubArtworkFallback')); assert.ok(fallback.includes('>Long / punctuation-heavy: Club Collective<'));
    const customClub = renderToStaticMarkup(React.createElement(DiscoveryClubCard, { club: { ...club, genres: [genre] }, preferences, onFavorite() {} }));
    assert.match(customClub, /Deep liquid/);
    assert.ok(!customClub.includes('Liquid DnB'));
    const coverage = { events: [{ complete: false }], clubs: [{ complete: false }], signals: [], candidateCount: 0, favoriteCount: 0 };
    const base = { snapshot: { kind: 'available', events: [], clubs: [], eventSignals: [], favoriteProfiles: [], eligibleEventIds: [], eligibleClubIds: [], coverage, refreshing: false }, preferences, timeZone: 'UTC', hour12: false, onSelect() {}, onSave() {}, onFavorite() {}, retry() {} };
    const partial = renderToStaticMarkup(React.createElement(HomeDiscoveryView, base));
    assert.match(partial, /href="\\/discovery"/);
    assert.ok(!/No events|No clubs/.test(partial));
    const renderGroups = (events, clubs, complete) => renderToStaticMarkup(React.createElement(HomeDiscoveryView, {
      ...base, snapshot: { ...base.snapshot, events, clubs, coverage: { ...coverage, events: [{ complete }], clubs: [{ complete }] } },
    }));
    for (const [events, clubs, empty] of [[[event], [], "clubs"], [[], [club], "events"]]) {
      const active = empty === "events" ? "clubs" : "events";
      const single = renderGroups(events, clubs, true);
      const group = name => 'role="group" aria-labelledby="discovery-' + name + '-heading"';
      assert.ok(single.includes(group(active)) && single.includes(group(empty)));
      assert.ok(single.indexOf(group(active)) < single.indexOf(group(empty)), active + " must come first");
      assert.equal(single.split("No " + empty).length, 2);
      assert.equal(single.split('href="/discovery"').length, 2);
      const pending = renderGroups(events, clubs, false);
      assert.doesNotMatch(pending, /No events|No clubs|data-empty-group/);
      assert.ok(pending.indexOf(group("events")) < pending.indexOf(group("clubs")));
      assert.equal(pending.split('href="/discovery"').length, 2, "one Browse link even with partial groups");
    }
    const complete = renderToStaticMarkup(React.createElement(HomeDiscoveryView, { ...base, snapshot: { ...base.snapshot, coverage: { ...coverage, events: [{ complete: true }], clubs: [{ complete: true }] } } }));
    assert.match(complete, /No events/); assert.match(complete, /No clubs/);
    for (const snapshot of [{ kind: 'loading' }, { kind: 'error', error: Error('secret') }]) {
      const state = renderToStaticMarkup(React.createElement(HomeDiscoveryView, { ...base, snapshot }));
      assert.match(state, /href="\\/discovery"/);
      assert.equal(state.split('href="/discovery"').length, 2);
      assert.doesNotMatch(state.slice(state.indexOf('data-testid="discovery-placeholder"')), /<a\\b|<button\\b/);
      assert.ok(!/No events|No clubs|secret/.test(state));
      if (snapshot.kind === 'loading') { assert.match(state, /aria-busy="true"/); assert.equal((state.match(/data-testid="discovery-placeholder"/g) ?? []).length, 4); }
    }

    const { AppRouterContext } = require('next/dist/shared/lib/app-router-context.shared-runtime');
    const { DiscoveryLandingPage } = require('./src/app/_components/discovery-public-page.tsx');
    const community = {
      entityType: 'profile', profileType: 'community', slug: 'prism', routePath: '/prism',
      title: 'Prism', summary: 'Public headline', imageUrl: 'https://example.org/avatar.png',
      logoImageUrl: 'https://example.org/club.png',
    };
    const directory = {
      communities: [community], featured: [], worlds: [], upcomingEvents: [], terms: [],
      people: [{ entityType: 'profile', profileType: 'person', slug: 'dj', routePath: '/dj', title: 'DJ' }],
    };
    const landing = (status, data) => renderToStaticMarkup(React.createElement(
      AppRouterContext.Provider, { value: {} },
      React.createElement(DiscoveryLandingPage, { activeWorldStatus: 'live', activeWorlds: [], data, now: 0, status }),
    ));
    const fallbackEvents = ['prism-1', 'prism-2'].map(slug => ({
      entityType: 'event', slug, routePath: '/prism/events/' + slug, title: slug, startsAt: 5000,
    }));
    const fallbackList = landing('live', { ...directory, eventSchedule: [], upcomingEvents: fallbackEvents });
    assert.ok(fallbackList.includes('href="/prism/events/prism-1"') && fallbackList.includes('href="/prism/events/prism-2"'));
    assert.match(fallbackList, /class="[^"]*gap-y-4 lg:grid-cols-2[^"]*"/);
    const sparse = landing('live', directory);
    assert.ok(sparse.includes('href="/prism"'));
    assert.ok(sparse.includes(community.logoImageUrl) && !sparse.includes(community.imageUrl));
    assert.match(sparse, /Public headline/);
    assert.ok(sparse.indexOf('href="/prism"') < sparse.indexOf('href="/dj"'));
    assert.ok(sparse.indexOf('href="/dj"') < sparse.indexOf('No events'));
    assert.equal(sparse.split('href="/events/new"').length - 1, 1);
    const upcoming = {
      communityName: 'Prism', communitySlug: 'prism', communityImageUrl: '/club.png', title: 'ORBIT',
      slug: 'orbit', scheduleKind: 'timed', startAt: 5000, endAt: 9000, slotCount: 2, worlds: [],
      source: { sourceType: 'manual', label: 'Listing' },
      nextSlots: [{ startAt: 5000, roleLabel: 'DJ', displayLabel: 'Lumen' }],
    };
    const schedule = (...events) => landing('live', { ...directory, eventSchedule: events }).match(/<article[\\s\\S]*?<\\/article>/g);
    const [preview] = schedule(upcoming);
    assert.ok(preview.includes('src="/club.png"'));
    assert.ok(preview.includes('Hosted by</span>') && preview.includes('href="/prism"'));
    assert.ok(preview.includes('View all 2'));
    assert.ok(preview.includes('href="/prism/events/orbit#event-lineup"'));
    assert.ok(preview.includes('>Lumen<') && !preview.includes('>DJ<'));
    const [elapsed] = schedule({ ...upcoming, nextSlots: [] });
    assert.ok(elapsed.includes('href="/prism/events/orbit#event-lineup"') && elapsed.includes('View all 2'));
    assert.doesNotMatch(elapsed, /<ul/);
    const [shared] = schedule({
      ...upcoming, slotCount: 1,
      nextSlots: [{ startAt: 5000, roleLabel: 'DJ', displayLabel: 'Lumen b2b Sky' }],
    });
    assert.equal(shared.split('>Lumen b2b Sky<').length - 1, 1);
    assert.doesNotMatch(shared, /#event-lineup|:slot:/);
    const [fullCard] = schedule({
      ...upcoming, thumbnailImageUrl: '/thumb.png', posterImageUrl: '/poster.png',
      nextSlots: [...upcoming.nextSlots, { startAt: 7000, roleLabel: 'VJ', displayLabel: 'Sky', performer: { slug: 'sky', displayName: 'Sky' } }],
    });
    assert.ok(fullCard.includes('src="/thumb.png"') && !fullCard.includes('poster.png'));
    assert.ok(fullCard.includes('>DJ<') && fullCard.includes('>VJ<'));
    assert.ok(fullCard.includes('href="/sky"') && !fullCard.includes('#event-lineup'));
    const [poster] = schedule({ ...upcoming, thumbnailImageUrl: 'javascript:void(0)', posterImageUrl: '/poster.png' });
    assert.ok(poster.includes('src="/poster.png"'));
    const [undetailed] = schedule({
      ...upcoming, slug: undefined, startAt: undefined, endAt: undefined, scheduleKind: 'date_only', eventDate: '2026-12-17',
      communitySlug: undefined, communityImageUrl: undefined, nextSlots: [], slotCount: 0,
    });
    assert.ok(undetailed.includes('dateTime="2026-12-17"') && undetailed.includes('Hosted by') && undetailed.includes('Prism'));
    assert.doesNotMatch(undetailed, /<img|href=|Lineup|>Now</);
    const noPath = { ...upcoming, slug: undefined, nextSlots: [] };
    assert.doesNotMatch(schedule(noPath)[0], /Lineup|View all/);
    const multiple = schedule(
      upcoming, { ...upcoming, slug: 'orbit-2' }, noPath, { ...noPath, communitySlug: 'other' },
    ).join('');
    const keys = [...multiple.matchAll(/data-discovery-result="([^"]+)"/g)].map(match => match[1]);
    assert.equal(keys.length, 8);
    assert.equal(new Set(keys).size, keys.length);

    const unavailable = landing('error', { ...directory, communities: [], people: [] });
    assert.match(unavailable, /Retry/);
    assert.doesNotMatch(unavailable, /No events/);
  `,
    ],
    { cwd: path.resolve("apps/web"), encoding: "utf8" },
  );
  assert.equal(result.status, 0, result.stderr || result.stdout);
});

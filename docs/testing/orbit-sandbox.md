# Orbit event board sandbox check

An organizer can change the [test event](https://sandbox.vrdex.net/orbit-board-test/events/bf2x9fa) in the VRDex editor. The next successful Orbit refresh should show the new title, published billing and set times. The test uses the direct sandbox connection. Keep the saved world and the public mirror unchanged.

## Run a check

1. Confirm that [the deployed revision](https://sandbox.vrdex.net/api/deployment) matches the sandbox branch, reports `preview` and uses the same sandbox backend for the website and server.
2. With the fixture owner's session, publish a future time and fictional lineup. Use the existing test event. If it has ended, reschedule it. Keep the community, slug and record ID unchanged.
3. Read [the directory](https://sandbox.vrdex.net/api/v0/world-displays/orbit-spawn/display.json) anonymously. Choose `BITR8` in Orbit with its direct URL bank set temporarily to this directory. Record the first image and its revision.
4. Save a different title or set in the editor. Keep the viewer in place for the next poll. Check the new title, the times and the QR destination. Repeat once to exercise a reused image address. The regular refresh interval is 300 to 330 seconds plus image download time.
5. To check removal on a disposable event, cancel or withdraw it. The next successful directory contains no groups. Both image requests return 404. Confirm that the wall clears.

## What the route serves

The Node handler responds only on `sandbox.vrdex.net` in a preview deployment. Its only source is the [public event](https://sandbox.vrdex.net/api/v0/events/bf2x9fa) selected in `apps/web/src/lib/server/orbit/schedule.ts`. It uses the same anonymous Convex query and schema as the public event route. It never reads an owner's session, requests media, or selects an event from query parameters. Times appear in Indianapolis local time with a zone label.

The version 1 directory names one 1088 × 1530 PNG in `featured-01.png` or `featured-02.png`, relative to the directory. The other twelve positions are empty. Workers derive the revision and address from the rendered bytes. Two revisions can share an address. Both responses require revalidation. The client compares the revision even when the file name repeats.

Every image and directory request rechecks public visibility, identity and time before reusing the last print. An unpublished, cancelled, expired or replaced event leaves the wall empty. A service failure returns 503. If an edit changes the active image between requests, the superseded address may return 404 until the viewer reads the new directory.

This test does not authorize a production connection, credential sharing, website role changes or publication to GitHub Pages.

## Local checks

Run `node --import tsx --test tests/web/orbit-display.test.ts tests/web/event-api-lineup.test.ts` at the workspace root. The tests simulate the public query, verify repeat downloads with ETags and check that a withdrawal prevents reuse. The web build needs its usual public Convex URL. Confirm the route's Next.js trace includes the two TTF files and the native canvas binary.

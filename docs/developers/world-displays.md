# World displays

An enrolled club can put its public lineup and its selected posters on a VRChat
world's display. The instance host selects a club and an event in the world.
A club manager controls what is available under **Club workspace → Integrations →
World displays**. Saving there leaves the event, broadcast and other displays
alone.

## Artwork in Orbit

Choose a position to upload a still image, reuse a print or select artwork from
a published event the club hosts. The picker checks 12 events at a time, newest
first. If a page has no eligible artwork, it checks up to two more pages on
open. **Load more** continues through older events.

The layout follows the view facing each wall.
Move a print to an empty position or swap two occupied positions with **Move**
or by dragging. **Save display** publishes the layout on VRDex. **Cancel**
discards unsaved edits. Event choices in the world do not change the walls.

| Wall | Positions from left to right |
| --- | --- |
| Front | 2, Featured |
| Right | 3, 6, 12 |
| Back | 1, 10, 5, 8, 4, 7 |
| Left | 9, 11 |

Featured is position zero on the website. The gallery uses positions 1 to 12
in numerical order on the wire. Leaving print 2 empty gives the featured poster
more horizontal space in Orbit.

The editor accepts still PNG, JPEG and WebP files up to 32 MiB and 8192 pixels
per side. It reduces files over 4 MiB in the browser. The server checks the
image, applies its orientation and stores a private WebP up to 1536 pixels
on the longer side. Only the resulting featured image and gallery sheet are public.

Under **GitHub Pages**, the lineup and the whole poster layout have separate
checkboxes. The poster choice starts off and adding new artwork clears it.
Moving a print or clearing and reusing it before saving preserves that choice.
Checking **Posters** again approves only the prints currently on the wall.
Clearing **Posters** and saving withdraws the image files from the approved
export while leaving the direct display alone. Clearing the positions and saving
withdraws them from both. An existing mirror or client cache can take longer to clear.
**Saved** confirms the VRDex change. On vrdex.net, **Pages status** opens the
publisher's run history after an Orbit edit that affects the mirror, including
a withdrawal. Confirm the mirrored file separately.

## Reading a display

Use fixed HTTPS URLs. For Orbit, the base is
`https://vrdex.net/api/v0/world-displays/orbit-spawn/`. The anonymous endpoints
support GET and HEAD and count toward [public read limits](./api-rate-limits.md).

| File under the base | Contents |
| --- | --- |
| `display.json` | Version 1 directory of channels with current material. |
| `lineup-NN.json` | One club's public events and sets for native UI. |
| `observed-NN.json` | Direct current set for one lineup channel. NN is its slot (01 through 08). |
| `featured-NN.png` | One selected organizer poster, up to 1536 pixels on the longer side. |
| `gallery-NN.png` | A sheet of up to 12 prints within 2048 by 2048 pixels. |
| `pages/display.json`, `pages/lineup-NN.json` | Directory and schedules approved for mirroring. |
| `pages/featured-NN.png`, `pages/gallery-NN.png` | Only the poster layouts approved for mirroring. |

Preconfigure 01 through 16 for lineups and images. Channel slot *s* owns bank
*2s − 1* and *2s*. For example, slot 1 can use 01 or 02. Choose a URL by the
bank in the directory. Never use an old bank as a substitute. Multiple edits may
reuse a URL, so check the revision even if the bank stays the same.

### Showing the current DJ

Request `observed-01.json` through `observed-08.json` only on the direct
origin when `groups[i].lineup.observed` is true and the selected event is
eligible. The flag means the origin offers current-set reads. It stays the
same across handoffs, even when nobody is on air. Older deployments and the
mirror omit it. Treat a missing or false flag as disabled. The file number
is the group's permanent slot. This optional read uses
the same club permission as the public lineup. The static mirror carries no
current set. It can still display a schedule.

Each response contains `version: 1`, `display`, `code`, `slot`, `communitySlug`
and `current`. A null current means there is no single confirmed public
program for the club. A missing or withdrawn channel returns 404.

1. Match the display, group, slot, community and chosen event. Ignore a late response after a change.
2. Read `current.eventId`, `current.setId` and the ordered public `current.labels`.
   Keep a B2B together. The two IDs refer to the [event sets API](./public-api.md#dj-sets-and-recordings).
3. Check `observedAt <= now < expiresAt` using UTC milliseconds. The older
   program or output observation can be at most 15 seconds old. A lease or
   event end can shorten that time.
4. Clear the indicator on expiry, read failure, mismatch, withdrawal or null.
   Leave the schedule in place. Never infer a live performer from scheduled time.

Responses are at most 8 KiB and contain up to eight labels of 128 UTF-16
units each. Render plain text. Keep an expiry timer even for a manual refresh.
An observation read neither starts a broadcast nor contacts a stream provider.

### Directory and lineup

A directory contains `version`, `display` and up to eight `groups`. Each group has
a public `code`, the club’s `name` (up to 48 UTF-16 units), a permanent `slot`, artwork `revision`, `featured`, `gallery`
and `prints`. Each image header is a three-element array of bank, width and
height. Three zeroes mean no image. The 48 numbers in `prints` describe 12
rectangles, each with x, y, width and height in pixels from the bottom left.
Four zeroes mean an unoccupied mount. Display posters at their own aspect ratio.
Large PNGs use indexed colour to stay within the
[function response limit](https://vercel.com/docs/functions/limitations#response-body-size).

A group can have just a schedule, just posters, or both. If `lineup` is present,
its `bank`, `communitySlug` and `revision` identify the schedule separately. Read
the corresponding lineup file. Before painting it, check `version`, `display`,
`code`, `slot`, `communitySlug` and `displayRevision` against the directory.

- The `events` array contains up to 32 scheduled public events. VRDex considers
  the 16 most recently started and 32 next listings, with active entries first,
  then upcoming entries, then up to three recent ones for manual selection.
  Time alone can move the selection window each minute. Each event includes
  the club name (up to 160 UTF-16 units). Titles and set labels allow 256 units
  each. The display replaces control characters and line breaks with spaces
  and keeps whole Unicode characters at the limit. Club names also replace
  angle brackets with spaces. The original event and profile stay unchanged.
  The file ends at a complete event within 256 KiB.
- Use `id` to remember a selection through title or set changes. Clear a removed
  selection. For Auto, use a current or upcoming timed event. An archive is
  available for manual viewing only.
- Timed entries carry Unix milliseconds in `startAt` and an optional `endAt`.
  Date-only entries carry an `eventDate` in YYYY-MM-DD. Keep those calendar dates
  intact. A set without a public time has no time to display.
- Render `lineup` in order as plain text. Keep a shared set's `displayLabel` on
  one row. An event outside 2000 through 2099, with an unsupported set time or
  more than 64 rows is omitted as a unit.

See the [OpenAPI document](https://vrdex.net/api/v0/openapi.json) for the field types. Direct
responses use `private, no-store`. The approved Pages source must revalidate.
JSON responses and all Pages files use a strong ETag for the exact bytes. A direct PNG has a weak ETag
derived from the current approved sources, layout and renderer version.
A matching `If-None-Match` returns 304. The server checks the current connection
and poster selection before reusing an image validator. An unchanged direct gallery
requires no image downloads or rendering. Direct file reads query only the
owning club. A directory request checks all eligible clubs. Overlapping
requests for the same directory can share a lookup on one server. The next
directory request after it finishes checks again, including after a withdrawal.

Each Pages response identifies the directory snapshot used to select the file.
When requesting a Pages PNG, the publisher can send the directory digest in
`X-VRDex-Release`. The server can reuse that exact snapshot label within the
same schedule minute after checking the club's current sharing choice and
matching the sheet fingerprint. A missing or mismatched hint, including one
from another server with a newer directory, triggers a full lookup. Always
compare the returned release with the directory.

A Pages image request checks its owning club first. An inactive bank or a
withdrawn print needs no directory lookup. For active images, overlapping
requests on one server can share a PNG encode. Each request still verifies
its sources. The directory index keeps fingerprints, strong ETags and lengths
for up to 16 displays. A separate, per-process cache holds at most two rendered
public Pages PNGs for 30 seconds (8.6 MB total). It contains no uploads.
A repeat GET can reuse the rendered bytes after checking the exact sheet
and every source digest. HEAD and matching conditional requests can reuse
the validator across schedule changes even after the PNG expires. After the
read, the server rechecks the owning club's sharing choice and the exact
artwork for that bank before returning bytes, metadata or a Pages 304.
The publisher checks the full directory again before releasing the snapshot.

An existing display with no available material returns 200 with an empty
group list. An unknown display, a missing file or an image too large to serve
even after palette conversion returns 404. Clear unavailable material. Retry a
503, or respect `Retry-After` on a 429.

## Mirror

Read only the `pages/` subdirectory. Require
`X-VRDex-Public-Mirror: approved` and a common `X-VRDex-Release` equal to the
lowercase SHA-256 of the directory bytes. Check the strong ETag against each
file's SHA-256 on identity-encoded responses. Fetch the directory again before
publishing, retry a changed release and replace the previous selection in full,
including when the new directory is empty. Avoid copying files from the direct
display. Caches and a failed refresh can delay withdrawals on a mirror.

### Automatic refresh for Orbit

With the [production connection](../deployment/convex-environments.md#orbit-pages-refresh)
enabled, VRDex requests a [publisher run](https://github.com/BITRATE-Labs/vrdex-displays/actions/workflows/pages.yml)
when a club changes its mirror choices, moves a shared print or disconnects.
Changes to a public club’s name or slug also refresh its display, as do
archiving, restoring or suppressing the club.
Public event changes request a refresh for participating clubs. An event
can supply lineup data or artwork. A private draft edit alone triggers neither.

The first change queues a request for 15 seconds later. Further edits by the
same club share that request until it starts. Across clubs the [publisher workflow](https://github.com/BITRATE-Labs/vrdex-displays/blob/de611e13db171e06d323d29e7564a92a124c7e10/.github/workflows/pages.yml)
uses one concurrency group, `public-displays`. GitHub keeps the current run
and at most one pending run. Each reads the current approved export after
acquiring the lock and skips an unchanged site.

A failed request leaves the saved display intact. Convex retries a connection
failure, timeout, rate limit or server error once after a minute, or later
if GitHub asks it to wait. The scheduled check and **Run workflow** can
also pick up changes.
A successful run can precede the update in Orbit because Pages caches files
and the world checks for changes periodically.

## Provisioning and withdrawal

Operators use the [named Convex target](../deployment/convex-environments.md#targeting-a-deployment-from-the-cli).
Check the intended deployment and the public club's ID and slug first. Use the
internal mutation `worldDisplays:configure` with these inputs.

| Inputs | Meaning |
| --- | --- |
| `display`, `name`, `slot`, `code` | Display key, venue name, number 1 through 8 and a unique code of 4 to 10 uppercase letters or digits. The code is public. |
| `communityProfileId`, `expectedCommunitySlug` | The exact published community. A reserved code and slot never transfer to another club. |
| `enabled` | **Setting this to false permanently clears all 13 positions and retires the uploaded display copies for deletion.** Re-enabling starts with an empty wall. |
| `mirrorApproved` | Permission to offer GitHub Pages. Set this to false to withdraw only the mirror and keep the direct layout. Restoring approval requires a fresh opt-in. |
| `initialLineups`, `initialPages` | Record the club's choices at first enrollment. The optional Pages choice defaults to off and requires both direct publishing and venue approval. |
| `grants` | Use an empty array for self-service uploads and event artwork. Existing native grants stay scoped to a specific public asset, digest and venue. |
| `expectedVersion` | Zero for a new slot. On subsequent changes use the current connection version. Reconcile a conflicting edit before retrying. |

The venue name appears in the editor. The public directory shows the club's
own display name. A club owner or staff member with `manage_integrations` can
choose artwork and switch public lineups on or off. Turning off lineups clears
lineup mirroring. Revoking mirror approval clears both choices. Restoring it
does not opt the club back in. A save checks the current role, version,
ownership of each print and publication of its source in one mutation.

The editor lists public scheduled events of the connected club, including past
events. On selection, the server resolves the native poster or imports the exact
current HTTPS image through the bounded profile asset importer. A linked print
is a snapshot. The public reads recheck the event, URL and native digest. Making
the event private, replacing the source or cancelling the event withdraws that
linked print. Saving while its source is unavailable clears the position.
Reselect it when the event is public again. To refresh a poster at the same
external address, select it again.

Hiding or unpublishing the whole club suspends the editor and both feeds.
The server rejects saves from open tabs and preserves the saved wall, uploads
and sharing choices. When the club is public again, eligible content resumes.

The authenticated web route accepts up to 4 MiB and the server import keeps the
existing 12 MiB source limit. The channel can reserve up to 52 images per hour.
Only the uploader can preview a staged image. Its reservation expires after
24 hours if unsaved. Failed attempts also count towards the hourly limit.
A temporary fetch or storage failure returns 503 so the manager can try again.
Missing or withdrawn event art returns 409, an invalid upload returns 422,
and the hourly limit returns 429. A changed layout returns 412. Losing access
to the display returns 403. The existing media cleanup job deletes expired, failed
and removed derivatives under `profile-assets/world-displays/`. Removing a
print revokes access immediately. Cleanup keeps the reservation until the
hourly window ends. A failed deletion stays pending for retry while other
deletions are confirmed. A print can occupy several positions until its last
reference is removed.

To end a connection, reconfigure the same binding with `enabled` and
`mirrorApproved` false and empty `grants`. Its slot stays reserved. Verify the
directory, the old files and the next successful mirror refresh separately.
The route uses the existing web runtime, Convex and artwork storage. The direct
feed works without the optional publisher connection.

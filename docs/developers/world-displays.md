# World displays

An enrolled club can put its public lineup and approved posters on a VRChat
world's display. The instance host selects a club and an event in the world.
A club manager controls what is available under **Club workspace → Integrations →
World displays**. Saving there leaves the event, broadcast and other displays
alone.

## Reading a display

Use fixed HTTPS URLs. For Orbit, the base is
`https://vrdex.net/api/v0/world-displays/orbit-spawn/`. The anonymous endpoints
support GET and HEAD and count toward [public read limits](./api-rate-limits.md).

| File under the base | Contents |
| --- | --- |
| `display.json` | Version 1 directory of channels with current material. |
| `lineup-NN.json` | One club's public events and sets for native UI. |
| `featured-NN.png` | One selected organizer poster, up to 1536 pixels on the longer side. |
| `gallery-NN.png` | A sheet of up to 12 prints within 2048 by 2048 pixels. |
| `pages/display.json` and `pages/lineup-NN.json` | Public schedules separately approved for the Pages publisher. No image files. |

Preconfigure 01 through 16 for each file type. Channel slot *s* owns bank
*2s − 1* and *2s*. For example, slot 1 can use 01 or 02. Choose a URL by the
bank in the directory. Never use an old bank as a substitute. Multiple edits may
reuse a URL, so check the revision even if the bank stays the same.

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
JSON responses use a strong ETag for the exact bytes. A PNG has a weak ETag
derived from the current approved sources, layout and renderer version.
A matching `If-None-Match` returns 304. The server checks the current connection
and poster grants before reusing an image validator. An unchanged gallery
requires no image downloads or rendering. Direct file reads query only the
owning club. A directory or Pages release still checks all eligible clubs.
Overlapping requests for the same directory can share a lookup on one server.
The next request after it finishes checks again, including after a withdrawal.

An existing display with no available material returns 200 with an empty
group list. An unknown display or a missing file returns 404. Clear withdrawn
material. Retry a 503, or respect `Retry-After` on a 429.

## Mirror

Read only the `pages/` subdirectory. Require
`X-VRDex-Public-Mirror: approved` and a common `X-VRDex-Release` equal to the
lowercase SHA-256 of the directory bytes. Check the strong ETag against each
file's SHA-256 on identity-encoded responses. Fetch the directory again before
publishing, retry a changed release and replace the previous selection in full,
including when the new directory is empty. Avoid copying files from the direct
display. Caches and a failed refresh can delay withdrawals on a mirror.

## Provisioning and withdrawal

Operators use the [named Convex target](../deployment/convex-environments.md#targeting-a-deployment-from-the-cli).
Check the intended deployment and the public club's ID and slug first. Use the
internal mutation `worldDisplays:configure` with these inputs.

| Inputs | Meaning |
| --- | --- |
| `display`, `name`, `slot`, `code` | Display key, venue name, number 1 through 8 and a unique code of 4 to 10 uppercase letters or digits. The code is public. |
| `communityProfileId`, `expectedCommunitySlug` | The exact published community. A reserved code and slot never transfer to another club. |
| `enabled`, `mirrorApproved` | Venue enrollment and permission to offer GitHub Pages. Neither can opt an existing club into the mirror. |
| `initialLineups`, `initialPages` | Record the club's choices at first enrollment. The optional Pages choice defaults to off and requires both direct publishing and venue approval. |
| `grants` | Empty by default. Each approved print names the selected native event `artworkId`, lowercase `sha256`, `width` and `height` of its public WebP. Approve each version for the specific venue. |
| `expectedVersion` | Zero for a new slot. On subsequent changes use the current connection version. Reconcile a conflicting edit before retrying. |

The venue name appears in the editor. The public directory shows the club's
own display name. A club owner or staff member with `manage_integrations` can
switch public lineups on or off, share them on GitHub Pages separately, choose
the featured poster and arrange the gallery. Turning off direct publishing or
revoking mirror approval clears the club's Pages choice. Restoring either
requires the club to select GitHub Pages again before the mirror receives data.
A save checks current authority and grants. It replaces the channel's selection
in a single mutation. Replacing a poster, making its event private, cancelling
it, or hiding the club removes that material from subsequent reads.

To end a connection, reconfigure the same binding with `enabled` and
`mirrorApproved` false and empty `grants`. Its slot stays reserved. Verify the
directory, the old files and the next successful mirror refresh separately.
The route uses the existing web runtime, Convex and artwork storage. It requires
no new recurring job or additional deployment variable in VRDex.

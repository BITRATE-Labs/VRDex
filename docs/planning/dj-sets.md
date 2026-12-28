# DJ sets on VRDex

A performer can share a recording without asking the organizer to edit the event. On a shared set, each artist controls a separate link and tracklist. The lineup keeps one time range and playback source.

## How does a DJ share a recording?

```mermaid
flowchart TD
  A[DJ Studio, profile or lineup] --> B[Open the timed set]
  B --> C{Signed in?}
  C -->|No| D[Sign in and return]
  D --> E{Own a credited profile?}
  C -->|Yes| E
  E -->|No| V[View recordings]
  E -->|Yes| R[Review the link and optional tracklist]
  R -->|Publish| V
  R -->|Cancel| B
  V -->|Owner withdraws| B
```

DJ Studio checks the [event, set and artist IDs](../developers/public-api.md#dj-sets-and-recordings) before opening VRDex. Only the website authorizes a save. The DJ chooses public track labels in Studio. File and paste accept the same JSON with times relative to that recording. Audio, hidden titles, private cues and project data stay local.

## Sandbox rehearsal

Use a synthetic shared set followed by a solo DJ.

- Open the same row from both profiles. Publish and withdraw each recording independently. Try cancel, a stale save, an unrelated account and a hidden credit.
- Move the set, replace an artist and [copy the lineup](../engineering/event-contribution-browser.md) into an empty draft. Check the recordings and playback selections after each change.
- Check favorites, signed-out links and Back with touch, keyboard, enlarged text and both themes.
- Switch late. The pinned display and event should follow the [observed output](../developers/world-displays.md) until slate, withdrawal or expiry. The Pages mirror keeps the schedule.

Record desktop, browser, Unity simulation and in-world results separately. Use local media without paid workers, notifications or production edits. Check whether DJs can finish unaided before considering desktop authorization, automatic publishing or [hosted audio](./product-direction.md#sets-and-performance-artifacts).

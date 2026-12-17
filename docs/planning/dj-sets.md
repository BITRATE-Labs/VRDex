# DJ sets on VRDex

A DJ can find the exact set they played, share a recording already hosted elsewhere and choose which track names listeners can see. A DJ app can tell which set VRDex is broadcasting even when a switch runs late.

## Current behavior

DJ Studio already looks up public profiles and events. A timed lineup row has a key that survives a move in the schedule. A shared set has one row and one playback selection. Today, a client reading only the schedule cannot tell which performer made it to the program output.

## First release candidate

Keep ordinary playback and recording local. Offer two optional actions.

- **Follow the program.** Read confirmed timed rows and linked public profiles for the selected event. Show the observed set only while VRDex has fresh evidence of that source and a publishing public output. Drop the indicator when the evidence expires. Opening someone's profile picture remains optional.
- **Share a recording.** A credited performer signs in to VRDex, reviews a public listening link and optionally a tracklist, then publishes under their own profile. Each performer in a shared set can link a different recording. Each recording has its own clock. Withdrawal removes the link and tracklist together.

### How does a performer share a set?

```mermaid
flowchart TD
  A[DJ app or event page] --> B[Find a timed set]
  B --> C[Sign in to VRDex]
  C --> D{Own a credited profile?}
  D -->|No| E[View public set]
  D -->|Yes| F[Review listening link and selected tracks]
  F -->|Publish| E
  F -->|Cancel| B
  E -->|Owner removes recording| B
```

The site checks the public event, current lineup and profile ownership again at save time and on reads. Moving a set preserves the recording. A replacement performer cannot inherit it. Participants listed only at the event level have no set to attach to.

## DJ Studio handoff

The [set endpoints and tracklist example](../developers/public-api.md#dj-sets-and-recordings) are implemented in this candidate. The desktop app can read them without a signed-in session and open the exact row on the website. The DJ Studio development build exports the reviewed timeline as JSON. On VRDex, publish a listening link alone or choose **Add tracklist** for the file or **Paste JSON** for the same export. The paste field only handles text the user pastes there. Both paths show the public labels and times before publication. Cancelling the paste keeps the previous tracklist.

Use the event ID and timed slot ID together. Check the artist IDs before applying a saved selection. A room code, display code, copied playback link or scheduled time grants no authority.

The optional tracklist uses 48,000 frames per second and half-open intervals. Each entry carries only the chosen public label and start and end frames. The DJ app rebases a trim to the first frame of the shared recording. Keep overlaps, gaps and repeated plays. Exclude private cue, hidden titles, local IDs, paths, deck controls, room details and audio. Never submit a recorder project.

## Boundaries and checks

This slice uses the existing web app and database. It adds no media hosting, paid relay, world command, client polling loop or OAuth grant. The direct Orbit directory can advertise an optional [live observation](../developers/world-displays.md). GitHub Pages carries the schedule only. The [product direction](./product-direction.md#sets-and-performance-artifacts) leaves hosted audio and automatic capture for a separate decision.

Check a B2B followed by a solo slot, an early or delayed handoff, slate, stale or withdrawn output, a changed lineup, an unlinked guest and a hidden artist. Exercise a performer publishing and removing a recording, an unrelated account, a stale save and two recordings with different time origins. Use synthetic titles and public link examples throughout.

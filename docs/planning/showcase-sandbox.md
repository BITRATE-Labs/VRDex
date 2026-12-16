# One set from booking to replay

## Sandbox checkpoint

Can a DJ open the right set from their gig list, let visitors identify who is on air, and share a replay without asking the organizer to edit the event? Test a shared set and a solo set in one synthetic show. Keep real recordings, credentials, paid workers and production outside the rehearsal.

### How does a performer reach their set?

```mermaid
flowchart LR
    G[DJ Studio gig] --> S[Public event and set]
    P[Profile] --> S
    E[Event lineup] --> S
    S --> V[View public recordings]
    S --> A{Signed in and credited?}
    A -->|Signed out| I[Sign in] --> S
    A -->|Yes| R[Review a listening link]
    R --> F[Optional file or paste]
    F --> C{Confirm?}
    C -->|Publish| V
    C -->|Cancel| S
```

The existing JSON file is the reference for clipboard transfer. The performer chooses the public labels in Studio, then pastes or uploads the reviewed data in VRDex. A listening link works alone. Keep authority on the website. Never copy an audio file, local track identifier, private cue or credential. The listener can follow a public recording from an artist back to the same lineup row. Each artist in a B2B owns a separate recording and clock.

### Which information should a guest trust?

Use the public event ID with the timed slot key. Recheck the linked artist IDs on any saved selection. A scheduled slot, a healthy input and a pending switch can all differ from the actual program. Reuse [the public observation](../developers/public-api.md#dj-sets-and-recordings) with its server expiry. An expired or missing observation clears the on-air label, including when the client has no connection. Keep the ordinary schedule useful. A static mirror can carry the timetable. A live label needs a fresh direct observation.

## Work that can proceed together

| Owner | First useful change | What to verify |
| --- | --- | --- |
| Performer | Open a credited set and share the reviewed tracklist | Both input methods agree, cancel leaves nothing public, withdrawal removes the link and tracklist |
| Organizer | Reuse a lineup while authoring another show | Review a draft before saving, preserve shared credits, leave old playback choices and the previous show alone |
| Listener | Reach a recording from a DJ profile and find upcoming favorites | Only eligible public credits and recordings appear, including after a change or withdrawal |
| Event page | Show who is on air in the lineup | A delayed handoff leaves the actual DJ marked, stale evidence and slate clear the mark |
| World | Read the current set through a fixed address for an opted-in display | A host's event selection wins, guest sees both names for one shared set, no polling per frame |

The existing series editor, favorites and display directory are the starting points. Reuse their permissions and visibility rules. Keep reads bounded and avoid new background jobs, provider polling or hosted audio. A guest can use an ordinary public link without installing software. This checkpoint does not enable live provider probes, add desktop account grants or send notifications.

## Release check

Use the same synthetic event across the API, signed-in controls and anonymous mobile views. Test keyboard, touch, enlarged text and both palettes. Compare the public projection before and after a lineup change, including a stale editor. Keep the desktop build, browser proof, Unity simulation and real-world playback results separate. Review the combined diff against main before any production proposal.

Test whether a performer can get from Studio to the right recording unaided before extending authorization to a desktop client. Revisit notification consent, instant publishing and hosted audio separately.

# Community displays in VRChat

An Orbit host can choose a group and an event in the world. The club publishes its schedule on VRDex as usual. A running world can refresh the lineup and posters without a new build.

## What changes for the host?

```mermaid
flowchart LR
  Start[Instance host] --> Club[Choose a connected club]
  Club --> Auto[Auto]
  Club --> Pick[Choose a published event]
  Auto --> Upcoming[Current or next]
  Pick --> Pin[Remember its public ID]
  Pin -->|Withdrawn| Clear[Clear that lineup]
  Upcoming --> Guest[Show sets in local time]
  Pin --> Guest
```

## What can the club change?

```mermaid
flowchart TD
  Club[Club workspace] --> I[Integrations]
  Link[Direct link] --> Login{Signed in?}
  Login -->|No| Return[Sign in and return]
  Login -->|Yes| I
  Return --> I
  I --> Allowed{Manage integrations and venue connection?}
  Allowed -->|No| Stop[No editor]
  Allowed -->|Yes| Edit[World displays]
  Edit --> Choose[Enable public lineups or choose approved prints]
  Choose --> Save[Save display]
  Save -->|Another edit| Reload[Reload latest version]
  Reload --> Edit
  Save -->|Saved| Read[World reads the update]
```

**Locked decision.** Hosts make the event choice in the world. VRDex supplies published sets as text, including a single row for a shared set. The website controls the club's gallery independently. The guest sees the actual organizer artwork or an empty mount. No generated schedule images.

**Pilot.** Start with BITRATE in Orbit. The venue operator assigns a permanent slot and code to an exact community. Members with `manage_integrations` can use the editor. They cannot grant a slot, approve media or change another club. An operator must approve each published native poster by its content digest for this display. This release grants no artwork rights. GitHub Pages receives a separate, explicitly enabled public lineup feed with no pictures.

**Delivery.** The website reads from Convex on demand. It rebuilds a small directory and selected group's response from current public records. No new worker or storage service is needed. Fixed URLs support preconfigured receivers. [VRChat image downloads](https://creators.vrchat.com/worlds/udon/image-loading/) require direct responses up to 2048 by 2048. [Text downloads](https://creators.vrchat.com/worlds/udon/string-loading/) and images each have a five-second queue interval and separate trusted domain lists. Direct VRDex access depends on guest settings. The mirror trades automatic access for refresh delay. A mirror failure can leave an old copy until a successful refresh.

**Release check.** Verify the real public event projection and independent image and schedule revisions. Test the editor in both themes, narrow screens, permission loss, stale saves, removal and reordering. Check the directory, each active bank and retirement of old content. Verify the trusted feed separately. A browser check cannot establish what a guest sees in VRChat.

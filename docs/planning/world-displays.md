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
  Edit --> Choose[Select a wall and position]
  Choose --> Upload[Upload a poster]
  Choose --> Event[Choose a published club poster]
  Choose --> Clear[Clear or swap positions]
  Event --> Layout[Preview the layout]
  Upload --> Layout
  Clear --> Layout
  Layout -->|Cancel| Edit
  Layout --> Share[Choose whether to mirror these posters]
  Share --> Save[Save display]
  Edit --> Lineup[Choose lineup sharing separately]
  Lineup --> Save
  Save -->|Another edit| Reload[Reload latest version]
  Reload --> Edit
  Save -->|Saved| Read[World reads the update]
```

**Locked decision.** Hosts make the event choice in the world. VRDex supplies published sets as text, including a single row for a shared set. The website controls the club's gallery independently. The guest sees the actual organizer artwork or an empty mount. No generated schedule images.

**Locked decision.** The venue operator assigns a permanent slot and code to a community. Its integration managers arrange the posters without asking an operator to approve each image. Orbit's editor groups the thirteen positions by wall as seen from the room. The wire format keeps the original position numbers.

**Publication.** An upload stays private until Save. A linked event must belong to the club and keep its public listing and artwork. Changing or withdrawing that source removes the linked print. A manager can remove a print without changing the event. A saved layout is public on VRDex. Sharing the selected posters on GitHub Pages is a separate choice from sharing the lineup. Existing connections start with poster mirroring off.

**Pilot.** Exercise the whole edit, publish and withdrawal path privately with generated fixtures. Preserve BITRATE's published lineups and leave its real poster choices to the club. Confirm the production editor starts with all positions available and that the real feeds only include material the club chose.

**Delivery.** The website reads from Convex on demand. It rebuilds a small directory and selected group's response from current public records. No new worker or storage service is needed. Fixed URLs support preconfigured receivers. [VRChat image downloads](https://creators.vrchat.com/worlds/udon/image-loading/) require direct responses up to 2048 by 2048. [Text downloads](https://creators.vrchat.com/worlds/udon/string-loading/) and images each have a five-second queue interval and separate trusted domain lists. Direct VRDex access depends on guest settings. The mirror trades automatic access for refresh delay. A mirror failure can leave an old copy until a successful refresh.

**Release check.** Verify the real public event projection and independent image and schedule revisions. Test the editor in both themes, narrow screens, permission loss, stale saves, removal and reordering. Check the directory, each active bank and retirement of old content. Verify the trusted feed separately. A browser check cannot establish what a guest sees in VRChat.

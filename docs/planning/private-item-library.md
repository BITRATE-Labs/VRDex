# Wardrobe

Open **Account → Wardrobe** to browse your outfits. Choose a card to see the full look alongside its pieces. Tap the image to enlarge it. **All pieces** also shows anything you haven’t put in an outfit yet.

## Put a look together

1. Choose **New outfit**, give it a name and select pieces or saved groups. A piece can belong to several outfits. Editing its fit updates the same record everywhere.
2. Drop a render or photo onto the image control. A portrait with room around the whole outfit works best. With no image, the card shows a few of its pieces. Changing the selection keeps a saved photo until you replace or remove it.
3. Open an outfit and choose **New group** to move a selection under one name. You can do this again inside the group. Select a saved group when editing another outfit to reuse it.
4. Choose **Show all pieces together** to see each piece once. To undo a split, choose **Edit group → Ungroup**. Its pieces and smaller groups stay in each parent. Ungrouping a top-level outfit keeps the contents in Wardrobe.

A shared group has one membership list. Editing it changes every look that uses it. To make changes for just one look, remove the group from that outfit and add the pieces you want.

```mermaid
flowchart TD
  A[Account or direct Wardrobe link] --> B{Signed in?}
  B -- No --> C[Sign in and return]
  C --> D{Any outfits?}
  B -- Yes --> D
  D -- Yes --> E[Outfits]
  D -- No --> F[All pieces]
  E <--> F
  F --> G[Add or edit a piece]
  F --> H[Review an import]
  H --> D
  F --> I[New outfit]
  I --> J[Choose pieces and groups]
  J --> K[Save and open the look]
  E --> K
  K --> L[New group]
  L --> J
  K --> M[Open a group]
  M --> N[Edit or ungroup]
  N --> K
  K --> G
  G --> O[Save original details and fits]
```

## Record a fit

Open a piece to change the creator, category, store link or stock version. Choose **Add fit** for another avatar base. Pick a base or enter a new one. Keep the fit revision separate from the seller’s release. Set the status to planned, fitted or tested and add notes if needed. You can also change which outfits include this piece.

## Keep a copy

**Export** downloads a private JSON file with photos, notes, fits and group links. Keep the file private. **Import** shows what will be added. Existing keys are skipped by default. Choose **Fill missing images** to use photos from the file where an existing item or group has no picture and its other details match. Changing a fit or rearranging a group keeps it out of that selection. You can retry an interrupted import. Two similar names can still refer to different pieces.

## Connect a computer

1. Open the local [Wardrobe app](https://github.com/BITRATE-Labs/wardrobe). Choose **Connect to VRDex** in the sidebar.
2. In the browser, check the signed-in account and match the six characters on both screens. Only choose **Connect** if you started the request. If you cancel or the code expires, choose **Connect to VRDex** again for a new code.
3. Wardrobe sends new items, fits, pictures and sets to your account and imports the ones you saved online. Edit either copy. The app checks for changes on opening, after edits and every minute while open. It retries interruptions. You can pause it from the sidebar.
4. If both copies changed the same field, open **Review changes** on the computer. Choose the values to keep. Removing a piece online keeps a local copy marked **Removed on VRDex**. Remove this tag to send it again.

File links, local tags, receipts, and the history of your edits stay on the computer. The title, creator, store link, versions, notes and pictures are shared with the signed-in account. Keep private information out of those fields. A **Local only** tag skips a record. It does not remove a copy previously saved online.

**Disconnect** forgets the credential on that computer. In VRDex, open **Developers → Tokens** and revoke the **Wardrobe desktop** entry ending in the matching six characters. If you lose the computer, revoke its token from another device.

```mermaid
flowchart LR
  A[Local Wardrobe] --> B[Sign in to VRDex]
  B --> C{Account and code match?}
  C -- Yes --> D[Connect]
  C -- No --> E[Cancel]
  D --> F[Sync private library]
  F --> G{Same field changed twice?}
  G -- Yes --> H[Choose local or VRDex value]
  H --> F
  G -- No --> I[Up to date]
```

## Library limits

- Only the signed-in owner or a connection they authorize can read or edit their records. A profile claim or club role grants no access. Keep private titles and searches out of URLs, analytics and static page data.
- Wardrobe holds 1,024 pieces, 120 groups and 3,000 links per account. A group can contain other groups but cannot contain itself, even indirectly. Concurrent edits are checked against the saved revision.
- Photos become small WebP copies. The website has no meshes, source packages, editor paths or license records. It cannot render new combinations from 3D files. A render is one view of the look, which can include alternate pieces.
- An export without groups uses `vrdex.library/1`. Version 2 adds `groups`, each with its own key, title, piece keys, group keys and optional cover. Both versions import here. The file limit is 48 MB.
- Creator listings, store synchronization, purchases and changes to the source project are outside the private library.

### Short-lived previews

For a disposable preview only, set `VRDEX_LIBRARY_PREVIEW_EXPIRES` to the UTC retirement date in ISO 8601 format, such as `2027-01-13T00:00:00Z`. The account page displays an export reminder. The date has no effect on storage or access. The preview operator retires the environment separately. Leave this setting unset in production.

### Sync protocol

The desktop client opens the signed-in account page. Only the requesting loopback window can receive the confirmation. The page sends a dedicated personal credential with the single `wardrobe:sync` scope to the exact loopback origin. The desktop contacts VRDex before saving the credential. The server gives unused credentials three minutes for that first authenticated request, even if the browser closes. An explicit refusal revokes access. If the acknowledgement times out, check the desktop sync status before reconnecting. OAuth clients and developer API tokens cannot request this scope.

The browser shows the first page of pieces as soon as it has the outfit links. Search and browsing stay available as other pieces and covers arrive. Import, export and outfit editing wait for the full collection.

Pairing uses the signed-in browser route `POST /api/developer/tokens` with a same-origin JSON request. The public `POST /api/v0/developer/tokens` uses `DeveloperTokenCreateRequest` and rejects the desktop scope.

Every item in a sync write must include a thumbnail field. Send an empty string to clear it. Omitting the field rejects the whole batch. Group covers may be omitted to retain the current image.

A layout write includes every outfit and its membership list. To upload many covers, send the full layout with up to 16 changed covers at a time. Leave the cover field out of the other groups and use the returned version for the next batch. A 409 with `group_omitted` means the layout dropped an existing group. Fetch the current layout and restore the missing references before sending changes. To remove a group, use **Ungroup** in VRDex. A 400 means the submitted data needs correction before retrying.

The client posts its last version to `/api/wardrobe/sync`. The response includes changed keys and the current group layout when a refresh is needed. Item and cover pages return up to 40 rows. Writes use PUT with the paired account, expected revision and up to 48 items or an updated layout. The authenticated owner determines record access. A stale revision returns 409. Read again before retrying. Client uploads preserve unmentioned covers and existing groups. The server rejects cyclic groups and missing members. Keep request bodies, credentials, catalog fields and pictures out of telemetry. The account layout blocks the entire library from replay, including preview images.

Send JSON without a Content-Encoding header. A 415 with `content_encoding` means the client needs to retry without compression. Limit each write to 1,600,000 bytes. A 413 with `body_too_large` means the client should split the batch. A 413 with `library_full` means the account is at capacity. Personal tokens share the standard budget of 30 writes per minute. A large first sync can span more than one window. On 429, use the HTTP status and `Retry-After` header on the rate limiter's problem response. If no header is available, wait at least a minute. Fetch the latest revision before resuming. Desktop sync waits 65 seconds and retries only outstanding changes.

## Possible public direction

Give items their own searchable record in VRDex. A listing links to its creator and original storefront. A fit names the item revision, exact base revision and author of the edit. A base can also be an item. Users could browse compatible edits from either side. A look could reference several fits. Keep these links separate from the private inventory and any proof of purchase.

```mermaid
flowchart TD
  A[Creator profile or item search] --> B[Item listing]
  C[Base page] --> D[Community fits for a base]
  B --> D
  D --> E[Fit and editor credit]
  E --> B
  B --> F[Creator storefront]
  B --> G[Save privately]
  G --> H[Sign in if needed and return to this item]
```

**Deferred.** A public entry would be an explicit submission with its own reviewed fields and image, creator attribution, reporting and removal. Do not promote private records in place. Check route collisions before reserving an items namespace. Decide who can submit unclaimed items and how to distinguish a creator-supported fit from a community test. Keep downloads and any redistribution of edits out of scope until requirements are clear.

## Evidence and limits

The [account session contract](../backend/auth-sessions.md) and [Convex authentication guide](https://docs.convex.dev/auth/functions-auth) support checking identity at the function boundary. The [marketplace recommendation](marketplace-api-research.md) starts with external links. The [preview runbook](../deployment/vercel-preview.md) separates trial backends from production. [Vercel deployment protection](https://vercel.com/docs/deployment-protection) and record ownership are separate checks.

Two web journeys informed the split between an original and a personal edit. The observed screens establish the controls on those pages. They do not establish permission to redistribute a creator's assets.

| Reference | Observed steps | Application | Unknown |
| --- | --- | --- | --- |
| [Rive](https://mobbin.com/flows/8633dcbc-7aae-4033-8701-93ccd179bf3d) | Search results 1–2, credit and license on 3, save or start editing on 4, editor on 5 | Keep the source visible and let a personal edit stay private | Review and publication |
| [FLORA](https://mobbin.com/flows/5fa4a1e0-e3eb-41bb-8067-2bc8f8d4aa59) | Community grid 1–2, creator and clone action on 3, copied project on 4 | Keep the creator's name next to the work. An edit gets its own identity | Returning to updated originals |

Mobbin web search on 2026-12-30 used “Remixing a community creator's design from its original listing into a personal workspace”. No anonymous purchase or sign-in flow appeared in either capture.

### Organizing a collection

On 2026-12-30 the Mobbin web searches were “organizing saved items into nested collections and adding a collection inside a collection” and “Creating a subfolder inside a folder of saved designs and navigating back to the parent folder”. The first two flows show how a collection starts. Only the fourth shows a new folder inside an existing one.

| Web flow | Screens in order | What it informed | Limit |
| --- | --- | --- | --- |
| [Mobbin saved collections](https://mobbin.com/flows/43f54892-c76d-476b-94c7-495ee201e038) | Empty Saved view 1, name 2–3, empty card then cover 4–5, contents 6–7 | Use a cover to recognize a saved set | No nesting shown |
| [Mobbin team collections](https://mobbin.com/flows/ee6b4af4-e0af-4945-ac1d-4c674f73b960) | Starting view 1, name 2–3, blank collection 4–5 | A new collection can start empty | No shared pieces shown |
| [Figma](https://mobbin.com/flows/cbd46eea-588e-411b-9252-0dcbf5aff7c4) | Recent view 1, all folders 2 | Keep a route back to all outfits | No nested navigation shown |
| [Okta](https://mobbin.com/flows/7ff5a5fa-8ea3-4a4d-aa33-b14b1466cefd) | Parent actions 1–2, name a subfolder 3–4, sidebar child 5 | Put New group inside the parent | No return path or reuse shown |

Reusing a set across looks and putting a full render on a card came from Wardrobe feedback. The observed flows leave those decisions open.

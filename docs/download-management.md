# Download management

Fanatical Library has an optional Download Manager (beta) for DRM-free files in saved purchases: HB
1.2.1's manager page and background, with the differences listed below. It is off by default. Download
links are requested one file at a time and accepted only on the link host observed in live validation
(see "Observed Fanatical link behavior"). This document records the architecture, every
difference from HB and the rules later changes must follow.

## Reference implementation and parity

Humble Library (HB) 1.2.1 is the reference for behavior, safety properties, visual design
and interaction. FAN's manager must look and behave identically: the same pages, layout, controls,
terminology, states and flows, using the GL-mirrored theme files that both extensions already share.

A difference from HB is allowed only when Fanatical requires it, and each one is listed and justified
in this document. Acceptance includes side-by-side screenshots of equivalent HB and FAN screens on
equivalent synthetic data, in light and dark themes, at wide and narrow widths, in Chrome and Firefox.

Every difference a person can see, with its reason (each source difference is also listed in
`scripts/download-mirror.json`):

| HB | FAN | Reason |
|---|---|---|
| Humble wording: Humble, Humble Library, Humble’s listing | Fanatical, Fanatical Library, Fanatical’s listing | Provider |
| Open Humble Library; Check Humble connection | Open Fanatical (its Orders page); Check Fanatical connection | Provider page |
| Waiting for the Humble Library sync | Waiting for the Fanatical purchase scan | FAN's equivalent operation |
| Sync your Humble Library to find direct downloads | Scan your Fanatical purchases with the importer on Fanatical’s Orders page | FAN's equivalent operation |
| Account-unidentified notice: Confirm same Humble account; Forget download account confirmation | Another-account notice and settings: Reset linked Fanatical account (confirmed) | FAN links the account from an agreeing order and never replaces it; reset is the only recovery |
| Account not identified: confirm the account | Fanatical did not confirm the account or its email is not verified: check the connection | Fanatical identifies the account from the session; unverified email is the provider's download gate |
| Guarded preview wording (validation builds only) | You can review download plans. This version does not request Fanatical download links yet | Shown only when link requests are switched off (`LINK_REQUESTS`) |
| Presets include Python backup tool compatible | Not offered | It reproduces a Humble-specific tool |
| A purchase is a bundle | A pick-and-mix offer is a purchase too: the products chosen in it, in one order | Fanatical lists pick-and-mix choices as directly bought products |
| Omit the Humble bundle prefix | Hidden | Fanatical names have no Humble prefix |
| Content types: Books, Comics, Audiobooks, Games, Software, Videos | Also Audio, with its own format group (it wraps to its own row, as HB's groups do when they do not fit) | Fanatical sells music and sound effects |
| — | File labels: Archive of all editions; archives listed but not selected by default | Fanatical's "All" archives (decision D2) |
| Unchecked purchase: older orders cannot authorize downloads | File details could not be verified; rescan if saved by an older version | Purchases saved before order navigation existed |
| Dates from saved purchase transactions; campaign dates | Dates from saved Fanatical orders | Fanatical order dates are exact |
| Example destination: a Humble comics bundle | A generic comics bundle | Provider |
| Files in Humble's listing order (its identifiers are ordinal) | Files in Fanatical's listing order (recorded position; identifiers are hashes) | Same order a person sees at the provider |

Not visible but intentional: Start shows the guarded-preview message while link requests are disabled
(HB shows its connection message when no Humble tab is open), and FAN's Activity offers no "Check
connection and retry" for that hold, because there is nothing to retry.

## Modules

| Module | Origin | Role |
|---|---|---|
| `src/download-store.js` | HB, unchanged | IndexedDB and memory record stores with one contract |
| `src/download-paths.js` | HB, one difference | Sanitization, organization policies, folders and names |
| `src/download-core.js` | HB, listed differences | File model, planning, queue engine, recovery, activity text |
| `src/download-discovery.js` | HB, unchanged | Bounded, resumable metadata discovery |
| `src/download-backup.js`, `src/download-backup-access.js` | HB, unchanged | Backup recognition, coverage, folder access |
| `src/download-hash.js`, `src/download-verify-worker.js` | HB, unchanged | Incremental MD5/SHA-1 and the checksum worker |
| `src/download-history.js` | HB, unchanged | Portable download history |
| `src/download-background.js` | HB, listed differences | Database, queue, discovery, policies, folders, history, backup evidence and manager requests |
| `src/download-fanatical.js` | FAN | Inventory, order reading, admission, file roles, account association, tab binding, link requests |
| `src/download-provider-page.js` | FAN | Registers a Fanatical tab while the manager is enabled |
| `src/downloads.html`, `src/downloads.css`, `src/downloads.js`, `src/downloads-backup.js` | HB, listed differences (the stylesheet unchanged) | The manager page: selection, preferences, plans, Activity, History and Backup |

HB's `download-migrate.js` is not used: FAN has no earlier download store.

### Mirror check

`scripts/download-mirror.json` lists every copied module and test, the HB commit, the SHA-256 of each
HB source, and each allowed difference with its reason. `node scripts/download-mirror.mjs` reverses the
differences, requires the HB hash, and reapplies them; it needs no HB checkout and runs in `npm test`.
`--reference <HB checkout>` also compares with HB's pinned commit, and `--write --reference <HB checkout>`
regenerates the copies after a reviewed manifest change. Edit a copied file only through the manifest.

Differences in run-time modules:

- `audio` content type for music and sound effects. It uses HB's audiobook format order and edition
  formats, and its own `Audio` folder.
- Archive files (`aggregate`): never chosen by a format rule, never companions, and excluded with
  `aggregate-not-selected` unless the plan's policy sets `aggregates` (the list of selectable files).
- Activity text names Fanatical instead of Humble.
- `download-background.js`: Fanatical's adapter, keys, database name, scan lease and wording; no
  migration module; order reading through the adapter's reader; the association reset in place of HB's
  account confirmation; the guarded-preview flag in the manager state; tab registration by the adapter;
  request stages reported by the adapter; archives offered as selectable files; the archive flag and listing
  order passed to the page. Each difference is listed with its reason.
- `download-core.js` plans a purchase's files in the provider's listing order when the adapter records it.
- The page files: the wording and behavior in the table above, applied as one word rule (Humble becomes
  Fanatical, applied first) and specific rules. `tests/download-mirror.test.mjs` checks that no Humble
  identifier, page, key or message remains.

## Entry points

As in HB: a Download Manager link in the popup and at the top of Extension options; **Download files**
on each title purchase with direct-download formats and **Download purchase** for each such purchase in a
Bundles & Orders order (a verified order and its bundle or directly bought product); and a **Download
Manager** button in the importer panel on Fanatical's Orders page. The page accepts `purchase`, `title`
and `account` parameters, as HB's does.

The default folder root stays HB's fallback value. The adapter supplies `Fanatical Library`, as HB's
adapter supplies its own root.

## Permissions

The lifecycle matches HB exactly. The manager is disabled by default, including after an upgrade (no
setting exists until the manager page writes `fanaticalDownloadsExperimental`). Enabling it requests no
permission. The optional `downloads` permission is requested by the manager page when the person starts
their first reviewed download plan. Browsing saved inventory and preferences works without it. Removing
the permission holds pending work and keeps every record; granting it again starts nothing until the
person resumes. Turning the manager off holds work, keeps its records and removes the permission. No
host or other permission is added; `https://www.fanatical.com/*` and `scripting` already exist.

## Background integration

`src/service-worker.js` imports the provider-neutral modules, the adapter and `download-background.js`
(HB's background with the listed differences), so the queue lifecycle, bounded attempts, concurrency,
durable recovery, discovery scheduling, history accounting and duplicate-transfer protections are HB's.

- **Requests:** `FAN_DL` messages are accepted only from `src/downloads.html`
  (`FanaticalDownloads.MANAGER_PAGE`), the packaged manager page; no other page can send them. There is no external route: other extensions, including Galactic Library under its built-in
  or a saved custom ID, cannot reach any manager operation, setting or record. The storage route refuses
  every `fanaticalDownload*` key from every sender.
- **Tab registration:** `src/download-provider-page.js`, in the top frame of a Fanatical page, announces
  its tab only while the manager is enabled. The background accepts it only from this extension's top
  frame of a Fanatical page and records the tab and its container in session storage. The background
  checks the page, container and signed-in account again before every request.
- **Account association:** `fanaticalDownloadAccounts` maps a saved account ID to the provider account
  digest. It is established only when a signed-in session reads an order whose ID matches the saved order
  navigation, whose SHA-256 is the saved order reference, which is complete, and which lists the
  purchase's parent product and every saved product of the purchase. Another account never replaces it
  (the read is refused with `account`); only `reset-provider-account`, confirmed from the manager page
  while downloads are settled, removes it. Files carry the digest they were admitted under and are offered
  only while it is the association.
- **Scan lease:** while a purchase scan holds `fanaticalSyncControl`, discovery and link requests wait
  (`library-sync`), as HB waits for its Library sync.
- **Storage:** records live in the IndexedDB database `fan-downloads-fanatical`. Extension storage holds
  only `fanaticalDownloadsExperimental`, `fanaticalDownloadAccounts` and
  `fanaticalDownloadDataClearedAt`; session storage holds `fanaticalDownloadProviderTabs`. None of them
  is in the library backup, restored or cleared with the library, or observed by purchase sharing.
  Clearing manager data removes the database, the association and the registrations, and nothing else.
- **Guarded preview:** if `LINK_REQUESTS` is switched off, the adapter answers every link request with
  `validation-disarmed`: the engine holds queued work without using its attempts, and the manager state
  reports `validationDisarmed`, as in HB's guarded preview.

Deviations from HB, all provider-specific: no storage migration; no content-script bridge (requests are
page functions in registered tabs); the association is learned from an agreeing order and can only be
reset, where HB asks the person to confirm the account; `focus-fanatical-tab` and
`check-fanatical-tab` replace their Humble names. Manager behavior and every request otherwise match HB.

## Fanatical data

Evidence classes: **observed** (read-only structure of a real account, 2026-12-13: 3 orders,
251 files), **code-inferred** (Fanatical's order-page JavaScript), and **unverified**.

- Observed: `GET /api/user/orders/{orderId}` with the `bsauth.token` authorization lists
  `items[]` (a bundle with `bundles[].games[]`, or a directly bought product). Each product has
  `downloads[]` entries (`_id`, optional `name`, `is_group`, `is_sample`), each with `files[]` of
  `_id`, `format`, `path` (`<md5>.<file name>`), `md5` and `size`. Every observed file had a 32-hex
  MD5, a positive size and a format matching the path extension. Steam products had no downloads.
  Order summaries (`GET /api/user/orders`) carry names only.
- Code-inferred: `GET /api/user/download/{orderId}/{fileId}` returns a signed link and key for one
  file. `GET /api/user/download/{orderId}/all/{format}` signs every file of a format in the order at
  once and must never be used. `is_group` entries are archives of all editions ("All"), the videos of
  a video product ("Videos"), or extras of a key product ("Extras", shown once a key is present).
  `is_sample` entries are never offered. Downloads require a verified account email. Audio arrives in
  ZIP archives labelled by the file path.
- Unverified: the signed link's host, lifetime, redirects and naming; whether link requests count
  toward a limit; file ID reuse across orders; removed and refunded products; old orders.

## Identity and roles

- Purchase (one bundle or one directly bought product): `purchaseId = <purchaseRef>:<parent product ID>`,
  where `purchaseRef` is FAN's SHA-256 order reference. The raw order ID needed for link requests comes
  from `fanaticalOrderNavigation`; a purchase without one is unresolved until a rescan records it.
- Item: the product ID.
- File: `fileKey = fanatical:<product ID>:<hash(purchaseId | download ID | file ID)>`. A file Fanatical
  lists in several orders or bundles is a separate occurrence in each purchase, downloaded, organized
  and recorded independently. Skipping identical bundle purchases remains a separate, checksum-backed
  policy (`skip-identical`).
- Roles: `is_sample` entries are not files. On key products every download is a supplement. On video
  products `is_group` entries are the content and other entries (code files) are supplements.
  Otherwise `is_group` entries are archives (`aggregate`).
- Content type: `display_type`, then `type` (observed comic-bundle products with `type: book` and
  `display_type: comic`). The saved library keeps comics as books (Fanatical Library's identity kind);
  once an order is read, the type Fanatical reports for each product decides the item's type for
  folders and the manager's filters (`observedPurchase`). No rule guesses a type from titles or
  formats: an unread purchase keeps the saved type. Live: the 155 products of the three comic bundles
  (PDF, CBZ, EPUB) all report `comic` and go to Comics; the 14 direct ebooks stay in Books.
- Format: the media format, from `format`, else the file extension. A ZIP of audio or an audiobook
  takes the media format its file name names when it names exactly one (`_MP3`, `(WAV)`); otherwise
  it stays `zip`. The file name keeps the real extension.
- Metadata: an invalid MD5 is no checksum; a missing or invalid size is unknown; a size of 0 is listed
  and never planned. Size checks and checksum verification stay separate, and a file without a
  checksum is matched by size only, as in HB. A changed MD5 or size is a new provider version.

`src/download-fanatical.js` implements these rules. `tests/download-fanatical-reference.mjs` is an
independent test-only statement of the same mapping; the adapter's output must equal it on every
fixture, apart from admission (refunded or removed products are not accessible).
`tests/fixtures/fanatical-downloads/` holds synthetic fixtures labelled by evidence class.

## Fanatical adapter

- **Inventory:** purchases of the active saved account from `fanaticalLibraryItems` purchase origins,
  with the order ID from `fanaticalOrderNavigation`. Only provider object IDs are accepted. A product the
  scan recorded as a key (a key status) with no downloadable format is counted as an entitlement
  redeemed elsewhere (`otherEntitlements`), not an item, as HB counts key entitlements apart from its
  items; a purchase left without items is not listed. This needs no order read. A key product that lists
  downloads (extras) stays an item, and products the scan has no key evidence for stay listed until a
  read decides.
- **Pick-and-mix offers:** the library scan records, on each directly bought product's purchase origin,
  the pick-and-mix offer Fanatical's order detail names it under (`pickAndMix`), or `''` for a product
  bought on its own. It is purchase metadata: kept by later scans, backups and restores, and not sent
  to Galactic Library. The manager treats an offer as a purchase, as a bundle: `purchaseId =
  <purchaseRef>:offer-<hash of the offer name>`, titled with the offer's name, with its products as
  items, so it is one expandable purchase and its files go to one bundle-style folder. Two offers bought
  in one checkout are two purchases; the same offer bought in another order is another purchase; two
  purchases of the same offer in one checkout cannot be told apart and are one. A product keeps the file
  keys it had as a purchase of its own (`fanatical:<product ID>:<hash(purchaseRef:product ID | download
  ID | file ID)>`), so download history, backup results and recorded paths stay with it; files
  downloaded before keep their saved paths.
- **Existing libraries:** a library saved before offers were recorded has products with no
  `pickAndMix`. The next Import new purchases (Quick update) reads those orders again, up to 50 per
  update, and the offers appear; nothing is cleared or reset. Until then such products are their own
  purchases, and the manager shows a notice naming how many saved orders still need this one-time update,
  with an action that opens Fanatical's Orders page (where Import new purchases runs). The count comes
  from the saved library with the same rule the import uses, so it stays accurate after an interrupted or
  partial import and the notice disappears once no order needs it. Opening the manager reads nothing.
- **Listing after a read:** a product the read found without any download is left out of the list, and
  a purchase left without products is not listed.
- **Page functions:** `readOrderInPage` and `requestLinkInPage` run in Fanatical's page (MAIN world). The
  session token stays there. They return allowlisted fields, the result of a bounded request (20 s),
  and `SHA-256("fanatical-account:" + provider user ID)` as the account digest. A key is tested for
  presence only. The background rebuilds every reply field by field and refuses oversized replies.
- **Tabs:** a Fanatical content script in a top frame registers its tab and container
  (`cookieStoreId`). Requests go to registered tabs in turn, at least 1 s apart. Before each request
  the tab must still be a Fanatical page in the same container and not discarded. A tab whose signed-in
  account is not the associated account, or that is signed out, is skipped; one that cannot see the
  order is skipped while other tabs remain. The focused tab is never queried.
- **Account association:** learned once, from an order that agrees with the saved purchase in full (see
  Background integration), and stored per saved account. Afterwards another account's tab is refused
  (`account`).
- **Resolutions:** `verified`; `no-direct-download` (no downloads, key products, samples only);
  `not-accessible` (refunded or removed); `missing-at-provider`; `not-in-library`; `unresolved`
  (no order reference saved, or no usable file). A wrong or incomplete order is `order-mismatch`.
- **Provider codes:** 401/403 `signin`; 429 `rate-limited` with Retry-After; 404 `not-found`; 408/5xx,
  network and timeouts `transient`; other replies `incompatible`; an unverified email
  `account-unavailable` with reason `email-unverified` (link requests only).
- **Link requests:** `LINK_REQUESTS` is enabled with one allowed host,
  `fan-dl-lon.lon1.cdn.digitaloceanspaces.com` (exact host or its subdomains). A request re-checks the
  saved purchase, its order reference and the associated account; the page then compares its signed-in
  account with the associated one and sends nothing for another account. A link is accepted only over
  HTTPS without credentials or a port, on the allowed host, with a provider key naming the requested
  file. The key (`uploads/<md5>.<name>`) is compared with the saved file name in the saved name's
  sanitized form: Fanatical leaves two spaces where it removed a character such as "&" (observed
  2026-12-18), and saved names collapse them. A key naming another file fails as `link-mismatch` for
  that file only (Unavailable, with Retry); the rest of the queue continues. A link on any other host
  fails as `incompatible` and holds the queue without a transfer, so a new Fanatical link host fails
  safely and shows as a compatibility problem. Only
  `/api/user/download/{orderId}/{fileId}` is ever built.

### Observed Fanatical link behavior (2026-12-17)

Recorded by the guarded live hosts without keeping any link (host, parameter names and shapes only):

- Reply: `200` JSON with exactly `signedGetUrl` and `key`; `key` is `uploads/<MD5>.<file name>`, the
  MD5 being Fanatical's published checksum of the file.
- Link: `https://fan-dl-lon.lon1.cdn.digitaloceanspaces.com/uploads/<MD5>.<file name>` with AWS SigV4
  query parameters (`X-Amz-Algorithm`, `X-Amz-Content-Sha256`, `X-Amz-Credential`, `X-Amz-Date`,
  `X-Amz-Expires=3600`, `X-Amz-Signature`, `X-Amz-SignedHeaders`, `x-amz-checksum-mode`, `x-id`). Every
  one of the 27 links requested in Chrome and Firefox used this host.
- Response: no redirect; served through Cloudflare; `Content-Disposition: attachment` with the
  provider file name; byte ranges supported (`206`, `Accept-Ranges: bytes`); `Cache-Control:
  max-age=604800`. A link can be reused within its hour (the manager does not rely on it; a resumed
  transfer continues the browser's own download, and a retry requests a new link). An expired link
  answers `403` with an XML error and no file; the browser reports `SERVER_FORBIDDEN`, which the
  engine treats as a reason to request a new link (bounded), never to resume.
- Browser file names: Chrome and Firefox both saved each file under the planned name and folder; the
  provider's own name (for example `VPA_Bite_Digital.pdf`) is kept as Fanatical lists it.

## Backups, incremental plans and portable history

The Backup view and every rule behind it are HB's, unchanged: folder selection and inspection
(`download-backup-access.js`), matching, coverage and recognized folders (`download-backup.js`),
checksums in workers (`download-hash.js`, `download-verify-worker.js`), evidence, incremental
categories and plan stamps (`download-core.js`, `download-background.js`), and portable history
(`download-history.js`). What Fanatical changes is only the file facts these rules receive:

- **Checksums.** Fanatical publishes one MD5 per file. A 32-hex MD5 is kept (lowercased); a missing or
  malformed one is dropped, never kept as evidence. There is no SHA-1. A file without a published MD5
  can be found by path and size but is never reported as verified by checksum, and a size match alone
  is never a checksum match.
- **Sizes.** A safe non-negative integer is kept; anything else is an unknown size. A file of unknown
  size can still be verified by its MD5. An empty file (size 0) is shown and never planned.
- **Identity.** `fileKey = fanatical:<product ID>:<hash(purchaseId | download ID | file ID)>` and
  `purchaseId = <SHA-256 of the order ID>:<bundle or product ID>`. The same Fanatical file in two
  orders, or in two bundles, is two files: completing or finding one never completes the other.
- **Repeat purchases.** Each purchase keeps its own order's date. Dated layouts (`compact-dated`)
  name repeat purchases' folders apart, and each local folder then belongs to its own purchase. With
  the default undated layout both purchases expect one folder, and HB's rules apply: a copy there is
  ambiguous, and once its checksum is confirmed it is shared content that belongs to neither as a
  verified copy. When identical purchases are planned, such content counts as present for the
  purchase that recorded downloading it (see the next point).
- **Identical bundles.** Repeat purchases with complete, checksum-backed matching inventories are
  planned once by default, as in HB. A bundle with a key product is kept out of the comparison: a
  key-only product is counted in `otherEntitlements`, and any key product in the order's record
  (`redeemElsewhere`). Identical content
  in different bundles is never compared: each bundle keeps its own copy. Of identical purchases the
  plan keeps the one whose files are already present (recorded downloads or copies verified in the
  checked folder), so Fanatical's re-uploads and repairs of that copy are planned there and never
  skipped in favor of a repeat purchase that was never downloaded.
- **Archives and audio.** Archives of all editions are not wanted by default and never stand for the
  files inside them. Audio ZIPs named after one media format take that format; each is matched by its
  own name.
- **Provider changes.** A re-upload (another size or MD5) is a provider update. The same contents under
  a new name, or an MD5 newly published for the same size, are not. An order read is reused for two
  minutes within one worker, so a revision made in that time is read at the next check after it.

Portable history uses HB's format with provider `fanatical`. Its account digest is derived from the
linked account digest. It carries no links, sign-in details, account identifiers, order IDs, download
or file IDs, provider references, browser download IDs or absolute paths. A Humble Library history is
refused (`other-provider`), as is a library backup (`not-a-history-file`); another Fanatical account's
history is shown with its overlap and cannot be imported, even with confirmation.

### Large library (synthetic, installed browsers, one Windows machine)

25,000 titles in 625 purchases, 50,000 file records (`tests/download-scale-runtime.mjs`), beside HB
1.2.0's own scale run (`tests/downloads-runtime.mjs --backup --scale --scale-files 50000`) on the
same machine the same day:

| | FAN Chrome 158 | FAN Firefox 161 | HB Chrome | HB Firefox |
|---|---|---|---|---|
| Manager reload / library render / search (median) | 0.08 s / 0.5 s / 2 ms | 0.07 s / 0.8 s / 3 ms | 0.76 s reload | 0.04 s reload |
| Whole-library plan (25,000 preferred files, 625 summaries) | 2.2 s | 4.6 s | — | — |
| Expected paths / match ~49,000 entries / save 50,000 results | 8.6 s / 0.7 s / 20.2 s | 12.9 s / 0.7 s / 21.3 s | 15.1 s / 1.8 s / 23.5 s | 13.5 s / 0.7 s / 21.6 s |
| Backup summary / incremental plan / ordinary plan | 2.6 s / 2.9 s / 2.0 s | 2.0 s / 4.3 s / 4.1 s | 2.4 s / 2.8 s / 2.9 s | 1.7 s / 3.6 s / 4.2 s |
| Account switch and back | 1.9 s | 1.7 s | 3.6 s | 3.0 s |
| History export (50,000 records, 43.1 MiB) | 2.6 s | 3.9 s | 1.9 s (45,008, 26.9 MiB) | 3.1 s |
| History import: preview / apply | 13.9 s / 21.1 s | 19.9 s / 30.9 s | 14.1 s / 29.4 s | 21.0 s / 25.1 s |
| Quick check of a 20,000-file folder on disk: to review / save | 17.4 s / 9.0 s | 17.5 s / 10.3 s | listing only: 5.1 s + 3.9 s | not measured |
| Full check of 2,000 real files (4–5 KB) | 23.8 s, all verified | 20.3 s, all verified | — | — |
| MD5 of a 256 MiB file from disk / cancel | 265 MiB/s / 15 ms | 71 MiB/s / 90 ms | 150 MiB/s / 46 ms | 64 MiB/s / 74 ms |

A Full check of many small files costs about 10–12 ms per file to open it through the browser, on top
of reading its bytes. History import reads three records per history record (150,000 reads for
50,000 records); HB's evidence reads already switch to one scan per store above 200 files, and the
same change would shorten import in both extensions. Neither was changed here: both are HB's code
and behave as in HB.

### Corrections from live validation

Found with real purchases and corrected; the shared-code corrections are HB 1.2.1's and mirrored:

- **A repaired copy beside a damaged one.** A repair is saved beside the damaged copy (the browser
  numbers it, for example `name (1).pdf`; nothing is overwritten) and history records that name. A
  Full check now reads every copy at the expected place (up to five, `toHash`), and a verified copy
  decides; it previously read only the damaged one.
- **Permission missing when the background starts.** If the downloads permission is gone when the
  background starts (removed while it was not running, so no removal event arrived), unfinished work
  is held as on removal ("Held group. Download permission was removed.") instead of showing as in
  progress. Transfers the browser finished meanwhile are recorded once the permission returns.
  Removing the permission holds only groups with unfinished files.
- **Identical repeat purchases** keep the downloaded purchase (above), so its updates and repairs are
  never hidden; in an undated shared folder an Update no longer plans the repeat purchase again.
- **A Fanatical tab signed in to another account** sent the link request and the reply was refused
  afterwards; the page now refuses before sending (FAN-only code).

### Known limitations

- Other Fanatical link hosts: only the London host was observed (one account, one region). Another host
  fails safely as `incompatible`; it is added only from observation.
- Destination: as in HB, files go only under the browser's download directory. The README documents
  redirecting the `Fanatical Library` folder with an NTFS directory junction (validated with a real
  Chrome library of 170 files, 2026-12-18).

### Recorded behaviors inherited from HB (no FAN difference)

- **Firefox reads a file's current bytes.** Firefox keeps the size and modification time a file had
  when the folder was chosen, but reads its current bytes up to that size: an append is not seen, a
  shorter file gives a short read (reported as changed while being read), and a same-size change made
  after the folder was chosen is read as it is now and recorded with the chosen size and time. No
  browser interface reports that change. Firefox never reuses earlier checksums (it keeps no folder
  handle), and a later check sees the new size or time. Chrome refuses to read a file that changed
  after it was chosen and reports it as changed.

## Testing

- `tests/download-background.test.mjs`: the background over a fake browser and simulated Fanatical
  pages: defaults, sender rules, registration, association, guarded preview, synthetic transfers with a
  worker restart, permission removal and regrant, disabling, clearing, the scan lease and history export,
  with negative controls.
- `tests/download-worker-routes.test.mjs`: the whole worker's routes and data isolation.
- `node tests/download-runtime.mjs [--firefox]`: the release files in a disposable Chrome or Firefox
  profile, with the adapter pointed at a local synthetic Fanatical server, driving the real manager page:
  enabling, selection, plan review, Start with the permission request (Firefox; Chrome's test package holds
  the permission from install, as in HB's runs), pause and resume, a worker restart mid-transfer, History,
  another account and the reset, permission removal and regrant (Firefox), clearing data, the importer
  panel's button and refused senders. It makes no request to Fanatical.
- `node tests/download-parity-screens.mjs --reference ../HB`: HB and FAN in one disposable Chrome
  profile with the same synthetic purchases, files, history and appearance; screenshots of Select content,
  plan review, Preferences, Activity, History and Backup in light and dark at 1200 and 420 px, and a
  side-by-side image of each.

- `tests/download-fanatical-backup.test.mjs`: the background after discovery of synthetic Fanatical
  orders: repeat purchases and identical bundles (with a key product, and a negative control),
  identical content in another bundle, MD5 and size metadata (with a negative control), provider
  re-uploads, archives, audio and formats, recognition under every organization preset and saved
  layout, explicit acceptance, coverage-bound repairs and retries, portable history (exclusions, round
  trip, another account, another provider), account scoping, and read-only inspection code.
- `tests/download-recognition.test.mjs`: HB's recognition suite, with its historical-order date tests
  replaced by Fanatical's order dates (see the mirror manifest).
- `node tests/download-backup-runtime.mjs [--firefox]`: the Backup view in an installed browser against
  a real folder on disk: Create, Verify (Quick and Full) with damaged, renamed, partial, missing and
  unchecksummed files, an interrupted check, keeping a damaged copy, a background restart, a provider
  re-upload, Update (repair, update, retry), the history file (export, re-import, the other browser's
  file, another account's file), and HB's continuity, checksum-throughput and changed-file workflows.
  Chrome chooses the folder through the folder input; Firefox receives the folder's real files through
  a file input (Marionette cannot choose a folder) with their relative paths.
- `node tests/download-scale-runtime.mjs [--firefox]`: large-library acceptance (25,000 titles, 50,000
  file records): manager rendering and planning, HB's backup-scale operations, and real Quick and Full
  checks of folders on disk.

- `tests/download-fanatical-types.test.mjs`: comics typed from the read order (folders and filters),
  with a negative control.
- `tests/download-backup-copies.test.mjs` (mirrored from HB): a Full check reads every copy at the
  expected place, with a negative control.

Live validation (real purchases, guarded dedicated profiles): Chrome's real optional-permission
prompt, real transfers in Chrome and Firefox, pause and resume, cancel in the browser and retry, worker
restarts while paused and while transferring, duplicate prevention, Full verification against
Fanatical's MD5s, a damaged copy and its incremental repair, account isolation and a missing tab.

- `node tests/download-container-runtime.mjs`: Firefox containers in the installed manager: tabs in the
  default container and in a container register separately with their own container; the linked
  account's tab does the work; with only another account's container tab open, nothing is requested.

Not verified: the browsers' native folder dialogs. Automation answers the folder choice (Chrome's file
chooser interception, Firefox's file input); in a visible window, Chrome's directory picker and Firefox's
folder dialog opened but could not be driven reliably through Windows UI automation. Interaction parity
by running the same clicks against HB is covered by HB's own backup runs.

## Boundaries for later changes

- Signed links stay in memory between the link request and `downloads.download()`.
- Link hosts change only from observed Fanatical behavior; an unobserved host is never admitted by
  pattern.

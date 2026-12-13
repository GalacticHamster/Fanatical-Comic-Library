# Download management (in development)

Fanatical Library is gaining an optional Download Manager for DRM-free files in saved purchases. It is
not yet part of the extension package: no page, permission or background wiring exists. This document
records the architecture and the rules later phases must follow.

## Reference implementation and parity

Humble Library (HB) 1.2.0 (`55858d4`) is the reference for behavior, safety properties, visual design
and interaction. FAN's manager must look and behave identically: the same pages, layout, controls,
terminology, states and flows, using the GL-mirrored theme files that both extensions already share.

A difference from HB is allowed only when Fanatical requires it, and each one is listed and justified
in this document. Acceptance includes side-by-side screenshots of equivalent HB and FAN screens on
equivalent synthetic data, in light and dark themes, at wide and narrow widths, in Chrome and Firefox.

Planned provider-specific differences:

| HB | FAN | Reason |
|---|---|---|
| Check Humble connection; progress while Humble's download method is located | Check Fanatical connection; reading the order, requesting the link | Fanatical has a fixed link endpoint |
| Waiting for the Humble Library sync | Waiting for the Fanatical purchase scan | FAN's equivalent operation |
| Campaign-date and Order History date wording | None | Fanatical order dates are exact |
| `reference-compatible` organization preset | Not offered | It reproduces a Humble-specific backup tool |
| — | Hold: verify your Fanatical email to download | Fanatical refuses downloads until the email is verified |
| — | File labels for archives of all editions, extras and the content type Audio | Fanatical file roles and products |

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
| Fanatical adapter, background wiring, manager pages | FAN (later phases) | Inventory, admission, link requests, message routing, UI |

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

The default folder root stays HB's fallback value. The adapter supplies `Fanatical Library`, as HB's
adapter supplies its own root.

## Permissions

The lifecycle matches HB exactly. The manager is disabled by default. Enabling it requests no
permission. The optional `downloads` permission is requested when the person starts their first
reviewed download plan. Browsing saved inventory and preferences works without it. Removing the
permission holds pending work, and turning the manager off removes the permission and keeps its
records. No host or other permission is added; `https://www.fanatical.com/*` and `scripting` exist.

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
  `display_type: comic`).
- Format: the media format, from `format`, else the file extension. A ZIP of audio or an audiobook
  takes the media format its file name names when it names exactly one (`_MP3`, `(WAV)`); otherwise
  it stays `zip`. The file name keeps the real extension.
- Metadata: an invalid MD5 is no checksum; a missing or invalid size is unknown; a size of 0 is listed
  and never planned. Size checks and checksum verification stay separate, and a file without a
  checksum is matched by size only, as in HB. A changed MD5 or size is a new provider version.

`tests/download-fanatical-reference.mjs` states these rules for tests;
`tests/fixtures/fanatical-downloads/` holds synthetic fixtures labelled by evidence class.

## Boundaries for later phases

- Manager requests are accepted only from FAN's own extension pages, never through
  `onMessageExternal`; companion configuration never grants download access, and download records
  never enter purchase sharing.
- Each metadata read and link request runs in an identified Fanatical tab and checks that its signed-in
  account is the active saved account (order reference and a one-way digest of the provider account
  ID). It never falls back to whichever tab has focus.
- Signed links stay in memory between the link request and `downloads.download()`.
- The engine's limits, journal, reconciliation, review states and account isolation are HB's.

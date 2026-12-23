# Fanatical Library

Fanatical Library is an unofficial Chrome and Firefox extension that helps you
compare Fanatical standard/tiered bundles and Pick & Mix offers with your saved
purchases. It shows purchase and ownership evidence, possible matches, and
bundle-planning information for supported games, books/comics, audiobooks and software.

It works independently using purchase metadata stored locally in your browser.
Optional Galactic Library integration adds identity and reviewed contents evidence
from other libraries; supported saved-purchase synchronization is on by default when GL is installed, with a persistent opt-out.
It is not affiliated with or endorsed by Fanatical.

[Privacy policy](PRIVACY.md) | [Import and backup guide](docs/backups-and-purchases.md) | [Galactic Library setup](docs/companion-pairing.md) | [Report an issue](https://github.com/GalacticHamster/Fanatical-Comic-Library/issues)

## Installation and availability

Version **1.2.0** supports Chrome and Firefox desktop 140+. It makes game matches safer and works with Galactic Library 1.2.0; Steam AppID matching starts with Galactic Library 1.3.0, which is not yet released. The Download Manager beta was introduced in 1.1.0. 1.2.0 is finalized for both stores. Verified store links will be added when available. Normal Firefox distribution requires signing.

For source installation or temporary Firefox testing, see [Development and testing](#development-and-testing).

## Get started

Open the extension popup and choose **Manage library**. In Extension options,
select **Open Fanatical orders importer**, then use **Import new purchases** on
that signed-in Orders page. **Rescan all purchases** saves verified purchases as
it goes. If the scan is interrupted, run it again for the same saved account to
continue. Earlier purchases stay available until a complete scan verifies the
order history. Backups include purchases already saved during a scan. Restoring
a backup starts with fresh scan progress.

Importer messages distinguish **No new purchases**, new purchases, unchanged
purchases skipped, and full rescans. Live progress shows purchase-list pages,
purchase-detail checks and request retries. A restored backup or older saved
account without trusted scan history says it is rechecking purchase history;
those purchases are not reported as newly bought. FAN checks purchase records,
not redemption-key status. HB's key-status refresh wording appears only in HB.

Options now include confirmed JSON backup restore, a naturally ordered
50-item library preview, an automatic Galactic Library connection check, and an
opt-in bundle/catalogue diagnostics switch. Existing custom IDs remain under
Advanced / Developer pairing. See [companion pairing](docs/companion-pairing.md).

Restoring a supported Fanatical backup replaces the local library after
confirmation, keeping product IDs, matching IDs, every purchase origin and profile archives.
It clears the last scan summary and order fingerprints so the next quick
scan checks every completed order. Pairing and display settings are kept.
Invalid backups are rejected without changing storage; unknown fields are
never stored. Export your current library before replacing it.

## Download Manager

Open the **Download Manager** from the popup, the top of Extension options, a
title's or purchase's **Download files** / **Download purchase** link in the
Library, or the importer panel on Fanatical's Orders page. It plans downloads of
the DRM-free files in your saved Fanatical purchases, manages download groups,
keeps a download history and checks files in an existing backup, with the same
pages and controls as Humble Library's Download Manager. It is off by default:
select **Enable Download Manager**, keep a signed-in Fanatical tab open, and the
browser asks for the optional `downloads` permission when you first start a
reviewed plan. Archives of all editions are listed but not selected by default.
Starting a plan requests a short-lived link for each selected file in the
signed-in Fanatical tab, and the browser downloads it from Fanatical's delivery
service. See the [Download Manager design](docs/download-management.md).

**Books or comics.** The manager files and filters each title by the type Fanatical lists for it
in your order. Fanatical lists the titles of comic bundles as comics, but lists some graphic-novel
titles, such as those of a "Build your own Graphic Novels" pick-and-mix offer, as books. To file
such a title as a comic, change its classification in Options (Library, the title's
classification); the manager uses your choice for that title. A purchase that already has a
download folder keeps it, so files already downloaded are never moved or downloaded again.

### Where downloads are saved

Browsers let an extension save files only inside the browser's own download directory, the folder
set in the browser's settings. The manager saves everything in a **Fanatical Library** folder there
and cannot choose another drive or folder; it never reads or changes the browser's setting, and
checking a backup folder does not change where downloads go. Choosing any destination folder in the
manager is a possible later improvement.

To keep the library on another drive on Windows without moving the browser's other downloads,
replace the **Fanatical Library** folder with an NTFS directory junction to a folder on that drive.
The browser still saves to `Downloads\Fanatical Library\…`; Windows stores the files on the other
drive. Only that folder is redirected: the browser's download location and every other download are
unchanged, and recorded paths, history and backup checks stay valid.

1. Let running downloads finish, then close the Download Manager.
2. Create the target folder, for example `D:\Fanatical Library`. If `Downloads\Fanatical Library`
   already exists, move everything in it to the target, keeping its folders, and delete the then
   empty folder.
3. In **Command Prompt** (`mklink` is a Command Prompt command, not a PowerShell one), run, with
   your own download directory if it is not `Downloads`:

   ```
   mklink /J "%USERPROFILE%\Downloads\Fanatical Library" "D:\Fanatical Library"
   ```

4. Open the Download Manager and continue. Free space is that of the target drive.

The target must be a folder on a local drive; a junction cannot point to a network share. To undo,
remove the junction with `rmdir "%USERPROFILE%\Downloads\Fanatical Library"` (without `/s`): that
removes the link and keeps the files on the target drive. Do not delete the junction folder's
contents, which are the files on the target drive. A symbolic link may work the same way on macOS
and Linux; that has not been tested.

## Matching policy

Owned accepts an unambiguous local purchase despite punctuation, spacing, volume-abbreviation or trailing book-format differences. Articles, Roman numerals, preview labels and meaningful symbols are retained for that comparison; conflicting identifiers/authors, numbered units and edition wording still prevent a weak title from proving ownership. Product IDs and compatible validated identifiers remain stronger evidence.

Possible is deliberately broader: related editions, shortened/subtitled titles, parenthetical qualifiers, software versions, named game collections and small spelling differences can warn about another library item. Multiple local candidates remain available in the evidence inspector with their actual titles. These warnings never establish complete edition, DLC or collection ownership. Very short generic prefixes and independent subtitle-bearing works are not inferred solely from a shared main title.

## Privacy boundary

The importer uses `chrome.scripting.executeScript` in Fanatical's main world.
Only that short-lived function reads `localStorage.bsauth.token`, solely to
call these fixed read-only endpoints:

```text
GET /api/user/orders
GET /api/user/orders/{orderId}
```

It returns only a strict allowlisted ownership DTO to extension context. When
the optional Download Manager is enabled, its order reader calls the same
`GET /api/user/orders/{orderId}` in a signed-in Fanatical tab and returns an
allowlisted file listing and a one-way account digest; its single-file link
request (`GET /api/user/download/{orderId}/{fileId}`) returns a short-lived link
that is returned from that tab to the background, used once to start the
browser's download and not saved by the extension. The token, raw responses,
activation/redemption fields, payment, address, email, hashes, and key-like
fields are never persisted, exported, logged, or messaged, and download links
are never persisted, exported or logged. The extension never calls `/api/basket` and has no cart,
checkout, account-mutation, telemetry, backend, or remote-storage feature.

## Persisted local schema

`chrome.storage.local` contains only:

```text
fanaticalLibraryItems: Array<{
  source: 'fanatical', sourceItemId, title, slug?, mediaType,
  externalIds?: { steamAppId?, isbn? }, drm?, platforms?, formats?,
  authors?, language?, edition?, series?, run?, volume?, issue?, publisher?,
  bundle: { sourceItemId, title, slug? }, purchaseDate,
  purchaseOrigins?: [{ purchaseRef?, bundle, purchaseDate, quantity }]
}>

fanaticalImportSummary: {
  importedAt, scanMode, ordersScanned, ordersAvailable, ordersSkipped,
  addedProducts, ownedLeafProducts, historyCoverage,
  coverage: { complete, listedOrders, validatedOrders, emptyAccount,
    pagesFetched, expectedTotal, paginationEvidence, retries, concurrency }
}

fanaticalWishlistItems: Array<{title, mediaType, weight: 1..100, identity fields?}>
fanaticalProfileLabel: string
fanaticalProfileArchives: Array<{profileLabel, items, historicalItems, localScanState?}> // inactive, selectable snapshots
fanaticalHistoricalItems: Array<{profileLabel, item, missingSince}> // review only
fanaticalSyncControl: {revision, lease} // queued worker coordination

fanaticalScannedOrderFingerprints: string[] // SHA-256 fingerprints only
fanaticalLastScanAttempt: { status: 'complete' | 'incomplete', scanMode, attemptedAt } | null

galacticLibraryExtensionId: string
fanaticalShowDiagnostics: boolean // off by default
fanaticalShowNewItemsOnly: boolean
fanaticalCatalogueFilters: { hidePurchased, endingSoon }
```

Recoverable backups and separately labeled portable title catalogs are explained in [backups and purchase origins](docs/backups-and-purchases.md). The export uses the same allowlisted ownership data; scan fingerprints are
local importer state and are not exported.

## Edition and package matching

An exact purchased Fanatical product ID remains authoritative. A shared Steam
App ID identifies a base game; it does not by itself prove ownership of a
different deluxe edition, soundtrack, DLC or package. Known differences remain
**Possible**, with the owned title and package warning shown in card captions
and the summary's review list, without enabling diagnostics.

When the public product data explicitly lists components, each component is
checked separately. Only verified component ownership counts toward **Partial**;
all listed components must be verified and `componentsComplete: true` must
explicitly establish an exhaustive list to claim the full package. Components
are not guessed from marketing text. Possible/Partial packages stay visible
under "Show new items only" and are excluded from confirmed-new tier coverage.

The live parser retains allowlisted authors, validated ISBNs, edition,
series/run, language, and explicit `contents` entries. Unit entries use the
Galactic Library schema (`series`, `run`, `unitType`, `number`, `language`,
`completeness`). Whole-product content ownership additionally requires
`contentsComplete: true`. Ranges parsed from issue/volume titles are query
targets only. Unknown run/language and excerpts cannot establish full coverage.

Local Possible and Partial items, plus explicitly enumerated components, are
checked centrally. Scoped contents coverage is combined across current local
Fanatical purchases and reviewed central collections. Central Fanatical records
are excluded so stale copies do not appear as ownership elsewhere. Requests
respect both the 500-item and 20,000-unit API limits. Failed, omitted, or
incompatible responses stay incomplete and can be retried; they never count as
confirmed-new. Successful responses are cached by their full query evidence
for the current page, and reset when the library or pairing changes.
Older title-only book responses need a validated identifier or compatible
title-and-author evidence to establish edition ownership. If central contents
coverage is unavailable, unit gaps and additional-content totals remain
unconfirmed even when a title lookup succeeds.

Unicode scripts and meaningful edition labels are retained. ISBN checksums are
validated and ISBN-10/13 compared equivalently. Normalized book titles without
identity evidence remain Possible; an unambiguous literal local purchase title
or exact Fanatical product ID remains usable. Known related book editions and
game packages remain Possible in either direction, with the actual owned title.
"New" means not found in the libraries checked, whose purchase-history coverage
is not guaranteed by the companion API.

Click a badge or a title in the summary to open its keyboard-accessible evidence
inspector. It shows the actual library titles, edition/contents relationships,
ownership status, source, rule score (not a probability), observed/review dates,
and coverage limitations. Missing dates are shown as unknown. Private purchase
IDs and download URLs are not included. The inspector can refresh central
evidence and open Galactic Library's options for ownership/contents review.
Navigation uses the configured pairing and Chrome's extension settings route;
an unsupported addon ID receives toolbar instructions.

Bundle summaries also show distinct additional full issues/volumes, already
covered units, and uncertain units across local and central collections.
Overlapping offers count once. Standard tiers show cumulative unit counts;
Pick & Mix separates the available pool from the current page selection and
excludes sold-out or unavailable offers. Unknown scope and failed lookups do
not add units to the additional-content total. Offers without enumerable
contents are disclosed separately. These counts describe content not found
in the checked libraries; they do not establish edition identity or a complete
purchase history.

Series coverage queries bounded intervening issue/volume numbers using the same
central contents API. It separates series/run, language, annuals/specials, and
fractional units. Covered issues outside the current offer can close a gap;
units not offered here are labeled separately. Unknown scope, unavailable
central coverage and bounded spans are disclosed. Numeric ordering describes
the compared span, not a complete series bibliography or publisher chronology.

Central evidence reminders flag unknown/temporary ownership, missing observation
dates, observations older than 30 days, older contents reviews, uncertain scope,
and unavailable coverage. They do not revoke recorded permanent ownership.
Use the item inspectors to open central review or refresh the comparison after
sync/review. Settings also consumes Galactic Library's advertised entitlement-reminder
feed with safe paged DTOs, reported deadlines, unknown dates and activation distinctions.
See [central reminders](docs/central-reminders.md). No separate enrichment engine or
reminder database is created in Fanatical.

Bundle summaries include [wishlist and purchase planning](docs/purchase-planning.md):
weighted wishes, cheapest qualifying cumulative tiers, scoped additional-unit costs
and availability/uncertainty-aware Pick & Mix suggestions. Version 3 backups save
wishes along with ownership and provenance using an atomic queued snapshot.

## Scan safety

The `storage` and `unlimitedStorage` permissions support large local libraries, purchase histories and saved account snapshots. `unlimitedStorage` lifts the normal extension-local quota; it does not add website access, remote storage or unlimited disk space. Browser-wide limits and disk failures can still reject a save. Failed imports keep existing purchases, manual corrections and the last successful scan history.

Scans validate the observed order-list array and the identity/status/structure
of every requested completed order before making a single storage update.
Order details must include every product occurrence named in their summaries;
unknown structures, missing leaves, invalid JSON and partial HTTP responses
abort the scan. Failed scans leave library records, scan fingerprints and the
last successful summary unchanged. A separate last-attempt flag exposes an
incomplete scan in settings, without saving raw error/response data.

Within one order, the production importer admits products individually. A
product is saved only when the order list corroborates its parent (same name
and, where listed, the same parent ID) and the product has its own validated
ID. An unrecognized product structure, an omitted or unexpected parent and a
malformed product or promotional item stay unresolved without withholding
their verified siblings. No bundle, group or nested collection is
all-or-nothing: in a bundle of ten with one malformed product, nine are saved.
The order keeps no skip eligibility, keeps a recovery scope naming its
incomplete bundles, and is read again by later scans until every part is
recognized; re-reads never add copies.

At most **three order-detail requests** run at once. Each GET has a 20-second
timeout (including the body read) and at most three attempts. Network/timeouts,
408, 429, 500, 502, 503 and 504 use exponential backoff plus jitter. Authentication
errors and malformed successful responses are not retried. A server's
`Retry-After` seconds or HTTP date is respected; 429/503 also pause queued
requests. If the requested wait exceeds 30 seconds, the scan stops and asks you
to try later instead of retrying early. A failed detail stops the queue and
aborts other in-flight requests. Overlapping purchase scans are rejected.

Order-list pages are fetched sequentially, following only explicit `Link`
`rel="next"` URLs on the same HTTPS Fanatical order-list endpoint. The importer
does not invent page/cursor parameters or assume an undocumented JSON envelope.
It checks consistent total counts and contiguous ranges when supplied, and
rejects repeated pages/orders, missing next links, changing totals, gaps and
unsafe links. Safety caps are 1,000 pages and 100,000 listed orders; hitting a
cap never commits partial results. Coverage reports page counts and whether
evidence came from ranges, totals, a next-page chain, or just a bare array.

A valid empty array is distinguished from an unreadable response. If the list
omits previously scanned orders (including an unexpectedly empty list), the
scan refuses to declare complete coverage. This conservative guard also means
switching to a saved Fanatical account requires website-account confirmation and restores only that snapshot. New accounts require an initial full rescan. Inactive snapshots never contribute active ownership. The importer retains private order IDs locally for Library and reminder navigation. Raw response bodies stay in the page context.

## Development and testing

Run `node tests/storage-quota-runtime.mjs` and repeat with `--firefox` for installed-browser saves and incremental updates above 20 MiB using disposable synthetic libraries. The Chrome-only `--limited` negative control removes `unlimitedStorage` from its disposable copy to verify real quota rejection preserves previous purchases, account archives and manual corrections. The production importer pipeline is also covered by `tests/import-safety.test.mjs`; no personal browser profile is used.

These installs are for development and testing, not signed store distribution.

### Load unpacked in Chrome

1. Open `chrome://extensions`.
2. Enable **Developer mode**.
3. Choose **Load unpacked** and select this project directory.
4. Follow [Get started](#get-started) to import purchases and check bundles.

### Firefox desktop

Run `npm run package:firefox` and extract `dist/FanaticalLibrary-<version>-firefox.zip`, or use the isolated candidate procedure in [release and pairing](docs/release-and-pairing.md). Select the extracted manifest through `about:debugging#/runtime/this-firefox`. This is a temporary development install; permanent distribution requires signing. Firefox 140+ is supported with a module event page and the same runtime assets as Chrome.

Compatible builds automatically pair using the existing `fanatical-library@galactichamster.com` and `galactic-library@galactichamster.com` IDs. Use **Check connection**. Advanced / Developer pairing retains custom IDs; signing/listing continuity must be confirmed before publication. Firefox central review asks the allowed GL extension to open its own options; it needs no native helper or private URL. Older GL versions show toolbar instructions.

`npm run browser-check:firefox` checks all nine packaged DOM fixtures. From the adjacent GalacticLibrary repo, `node tests/firefox.mjs --companions` verifies actual installed pairing and GL/FAN MAIN injection against 200 synthetic purchases over ten pages, a quick scan over eleven pages fetching only one new detail, and rejection of broken pagination. These test isolated profiles and synthetic accounts.

### Automated checks

Run `npm test` (Node 20 or later) for parser, matching, privacy, scan safety, backup validation and options
behavior tests. Run `npm run browser-check` for real-DOM checks in isolated
headless Chrome profiles, using mock data on localhost (no signed-in session).
Set `CHROME_PATH` if Chrome is not installed at its usual Windows path.
Run `npm run package` to create a deterministic runtime-only ZIP and SHA-256
report; `npm run check:package` validates dependencies without writing.
`npm run browser-check:release` executes the actual packaged runtime in Chrome
DOM fixtures. See [release and pairing](docs/release-and-pairing.md).
`npm run runtime-check` installs the validated ZIP and tests real Chrome
content/worker/MAIN imports against locally intercepted synthetic paginated orders.
`npm run runtime-check:central` additionally tests real pairing with the adjacent
GalacticLibrary repository, including software and entitlement-reminder DTOs.
`node tests/download-runtime.mjs [--firefox]` drives the installed Download
Manager page against a local synthetic Fanatical site,
`node tests/download-backup-runtime.mjs [--firefox]` checks a real backup folder
on disk through its Backup view, `node tests/download-scale-runtime.mjs [--firefox]`
measures a 50,000-file library, and
`node tests/download-parity-screens.mjs --reference ../HB` captures side-by-side
screenshots of Humble Library's and Fanatical Library's managers.
Public catalogue markup has also been checked using captured live pages;
signed-in flows still need the manual checks below.

## Manual browser checklist

- Run a Quick scan while signed in; confirm its owned-leaf count and no
  sensitive data appears in extension storage/export. Run it again and confirm
  it skips already scanned orders; use a Full scan to rebuild all orders.
- Check the coverage message on Orders and in settings. A bare-array response
  should explicitly warn that silent server truncation cannot be ruled out.
  If a scan fails, settings should show "Last scan incomplete" while keeping
  the prior successful summary and purchases. A successful rescan clears it.
- Reload the purchased tiered comic bundle; confirm all 47 matching leaf cards
  display **Owned** and duplicate badges do not appear after navigation.
- Open a Pick & Mix bundle; confirm all pool cards receive interactive
  evidence badges and that selecting/removing products does not produce an
  extension-initiated basket request.
- Confirm a signed-out import reports a sign-in/session error without exposing
  token data.
- Pair Galactic Library; verify an exact external match reads **Owned
  elsewhere — Provider**, never **Owned**.
- Verify that disabling/removing the paired ID leaves local matching functional.
- Compare a deluxe edition with an owned base game sharing its Steam App ID;
  confirm **Possible** and the owned-title/package explanation. If explicit
  components are supplied, verify **Partial** rather than full ownership until
  every component is independently owned.
- Export a backup, then restore it; confirm the confirmation dialog, preview,
  purchase badges and matching survive. Cancel a restore and try an invalid
  file; both should leave your library untouched.
- Test the Galactic link, then remove it while a bundle is open; external
  badges should return to local matching without a page reload.
- Turn diagnostics on and off while a bundle or category catalogue is open;
  verify counts/match reasons/expiry readings appear only when enabled.
- Clear the library; confirm it removes titles and scan history but keeps
  pairing and display settings.

## Known limitations

- A real large `/api/user/orders` history has not been captured. Synthetic
  tests cover 5,000 orders across 100 pages, full/quick scans, bounded concurrency,
  retries/timeouts, unsafe links and broken pagination. Array responses with
  explicit next-page links are supported, but an undocumented pagination
  envelope is rejected. Silent server-side truncation without metadata or
  missing known orders cannot be ruled out, and is explicitly disclosed.
- Unrecognized purchase layouts are rejected rather than silently skipped.
- A game order containing activation data has not been live-tested; the
  allowlist and adversarial tests deliberately exclude those fields.
- Product-card DOM selectors are heuristic and need validation across all
  Fanatical layouts.
- Firefox 140+ packages and actual Galactic pairing are tested; signed-in
  provider smoke checks and AMO signing remain separate release steps.

## Companion interface

GL checks include a random timing correlation ID and sender timestamp. Updated GL builds acknowledge it so the companion can report when the response arrives; that report is best effort and never delays ownership results or changes the 30-second deadline. GL keeps at most 50 timing rows in worker memory for its local timing export. The added diagnostic fields contain no titles, library records or account labels. Older GL builds continue matching; missing timing acknowledgements or rejected callback reports are ignored.

Bundle summaries use the same status vocabulary, Explain action, evidence dialog sizing, and compact panel controls. Possible and Partial items show the actual related library title, with other candidates available in the summary. Use the corner selector to move the panel; Minimize/Expand and the corner are saved across visits. Settings contains the same display preferences. These device preferences survive ownership restore and clear and stay outside backups. HB key purchases still say Purchased because a key purchase cannot prove destination activation. FAN edition/package captions retain warnings about unverified extras.

Wishlist priorities range from 1 to 100 and affect planning without establishing ownership. FAN full backups include the wishlist; HB exports/restores its wishlist separately and preserves it during ownership restore. Clearing the ownership library preserves wishes in both extensions. Settings begins with imports, wishlist and Galactic Library linking, followed by provider-specific reminders, display, and backup/recovery.


## Imports and settings

The purchase importer groups its description, three account controls, and status/actions into separate rows. Account nickname is a local name, not a detected login. Confirm the signed-in website account before importing. Expand **Saved accounts** in Settings or the purchase importer to select an existing snapshot. Confirm the website is signed into that account, then choose **Use saved account**. Its library and account-specific scan history become active without a mandatory full rescan. **Rename account** changes only the nickname and keeps purchase/scan evidence. To add a new account, sign in on the website, enter a new nickname, select **Save a new account on full rescan**, and use **Rescan all purchases** once. Ownership matching uses only the active snapshot; the other saved accounts remain separate.

Both companions offer a searchable, paged wishlist with editable priorities and separate wishlist export/restore. Wishes influence planning on bundles you open; there is no background bundle discovery or wishlist notification. Each companion keeps its own wishes. Both offer ownership backups and a title catalog export containing identity metadata only. Ownership backup formats remain provider-specific: FAN full backups include wishes and reset scan authority on restore; HB preserves wishes during ownership restore and exports them separately. Clearing the library preserves wishes, display preferences and pairing.

In the Library, **Titles** lists the merged catalog used by both exports. Expand a title to see its purchase count, known date range, and individual purchase records. **Bundles & Orders** groups saved products by order, including orders with multiple bundles or standalone products. Pick & Mix selections saved as individual products appear under their order. A bundle name is shown when it was recorded with the products. Earlier records without an order reference are listed as individual pieces of purchase evidence. Quantities reflect the saved evidence, and the last-scan summary describes any unresolved orders separately.

Use **Open purchase** on a specific purchase to open its Fanatical order page. Records without a saved verified link offer **Find in Order History**. Quick update can recover those links as it encounters orders from the active account. Exact order IDs stay in that installation and are excluded from exports and companion sharing. The orders view shows saved purchased products; promotional and unresolved entries do not contribute to its counts.

HB's optional manual title replacement and reviewed collection mappings live under Advanced in Settings, with a shipped JSON example and review instructions. HB collects local Humble key reminders and shares supported evidence under the automatic-sharing setting; FAN records dated unrevealed-key observations for supported Steam purchases, displays and reviews them locally without GL, and shares observations and reviews through compatible default-on GL purchase synchronization unless sharing is turned off. Its separate optional GL list supports cross-provider reminders. These observations never establish redemption status. Privacy explanations reflect each provider's actual storage behavior.


## Saved accounts and scan history

Saved accounts are usable profiles, with a selector and rename control in both Settings and the purchase importer. Selecting restores that account's library, historical review evidence and incremental scan state. Website sign-in is still manual. Every scan requires confirmation of the signed-in account; the extension cannot infer it from a nickname. Pending scans and reminder-sharing snapshots are invalidated when account identity changes, so older requests cannot overwrite the active account. Duplicate nicknames are rejected. Renaming does not fetch purchases, clear scan history, or change the website account. Display preferences, pairing and wishlist remain extension-wide.

FAN keeps each account's order fingerprints and import/failure summary locally when switching. Those fingerprints remain excluded from exported backups and are never trusted on backup restore. Older FAN archives and restored backups retain their items but recheck completed orders on the next incremental import because no trustworthy skip history exists. HB restores its existing purchase/reminder scan history; older records may still need the normal media backfill. Full rescan remains available for reconciliation, but switching to an existing saved account does not require it.

## Appearance

Settings offer Dark, Light and System using the shared GalacticHamster navy/neutral palettes and purple controls. System updates when your browser/OS changes appearance. Fresh installations default to System; existing settings without a theme retain Light. The choice and optional Follow Galactic Library appearance cache live in the private local `galacticHamsterAppearance` settings key, outside ownership/library backups.

When following GL, your independent mode is retained and its selector is disabled. Open a page or select Refresh linked appearance to fetch GL's mode using your existing pairing. There is no polling. If GL is unavailable, its cached mode for that target is retained; a different target falls back to your local choice. These overlays do not restyle native store controls. Browser-owned tooltips and confirmation prompts remain controlled by the browser.

Theme version 1 is authored in GalacticLibrary/shared/theme.js, theme.css, theme-app.css and theme-overlays.css. From GL run `node scripts/sync-companion-themes.mjs`, then `node scripts/sync-companion-themes.mjs --check`; commit and validate the resulting copies in all three repos. Packaged extensions carry their own assets and work independently.

## Automatic purchase synchronization

[Share saved purchases](docs/purchase-sharing.md) with Galactic Library without another website scan. Both directions use compatible trusted extensions and a safely mapped saved-account relationship. Sharing defaults on; ambiguous or populated accounts without verified lineage need one account decision in Advanced. Historical limitations are reported; repeated imports are additive and idempotent.

Automatic local sharing defaults on for fresh installs and eligible legacy upgrades, with a persistent sharing checkbox in Extension options. Verified mappings are reused and one saved provider account on each side needs no setup action, even when both are populated. Multiple ambiguous accounts need one decision; names alone do not prove identity. Meaningful saved-purchase commits synchronize both ways with GL; advanced manual recovery remains available. See [purchase sync](docs/purchase-sharing.md) for retries, account replacement, privacy and recovery. The alarms permission supports bounded durable retries.

Galactic Library availability is checked before an external ownership lookup. When the browser reports no receiver, or GL explicitly denies the connection, local matches are final and unmatched items show **New**. This does not diagnose why the connection is unavailable. Timeouts, incompatible replies, and failures after a successful connection remain **Check incomplete**. Reload the bundle page or refresh central evidence after installing, enabling, or reconnecting GL. No purchase records are changed.

Fanatical single-page navigation initializes the Orders importer and bundle summary independently. Leaving Orders removes import controls; an already started background import can finish safely. Returning Orders reconnects its controls to that pending operation. Bundle and account changes invalidate older rendering callbacks without changing saved purchases. Navigation detection uses browser navigation events, DOM observation, and a lightweight URL fallback for isolated content scripts.

With the adjacent GalacticLibrary checkout, run `node tests/browser-check.mjs --release --navigation` (and repeat with `--firefox`) to check both packaged import panels during single-page navigation and pending imports. The fixture uses disposable data, not signed-in accounts.

## Support development

Enjoying Galactic Hamster's free, open-source tools? If you'd like to support continued development, you can [buy us a coffee on Ko-fi](https://ko-fi.com/galactichamster). Donations are entirely optional.

Game-key badges distinguish a saved purchase from platform ownership. A local marketplace purchase shows **Purchased** until Galactic Library returns a compatible exact, permanent ownership record from Steam, GOG, Epic Games, Amazon Games, Nintendo, PlayStation or Xbox. Then it shows **Owned**, with both sources in the explanation. Another marketplace purchase, a synchronized copy, a Possible match or temporary access cannot provide that confirmation. Independently owned games without a local purchase retain **Owned elsewhere**. Book badges are unchanged.

Run `node --test tests/purchased-owned.test.mjs` for the evidence matrix, and `node tests/purchased-owned-browser.mjs` (also with `--firefox`) for disposable storefront checks of badges, explanations and two-phase updates. The optional integration case uses the adjacent GL checkout and never imports personal data.

## License and attribution

Fanatical Library is free software: you can redistribute it and/or modify it under the terms of the GNU General Public License as published by the Free Software Foundation, either version 3 of the License, or (at your option) any later version (GPL-3.0-or-later). See [LICENSE](LICENSE) for the full license text.

Copyright (C) 2026 Galactic Hamster
Published and distributed by Galactic Hamster LLC.

Original runtime icons (`icons/icon*.png`) are licensed under GPL-3.0-or-later. Project names, trademarks, and logos are reserved pursuant to GPLv3 Section 7(e). "Fanatical" is a registered trademark of Focus Multimedia Ltd. Fanatical Library is an independent project not affiliated with or endorsed by Focus Multimedia Ltd. Complete notices and disclaimers are documented in [NOTICE](NOTICE).



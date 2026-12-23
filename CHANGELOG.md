# Release notes

## 1.2.0

Available now:

- **Safer game matches:** When a storefront game is a different installment by title (for example a sequel number), a Galactic Library match is no longer accepted because its explanation text mentions Steam. Such games are not shown as owned elsewhere without verified evidence.
- **Steam identifiers in your purchases:** A saved Fanatical Steam identifier is used for matching only when Fanatical marked it as an application. Other saved identifiers are kept but ignored; those games still match by title.
- **Upgrade:** Saved purchases, accounts, reminders, Download Manager records and Galactic Library pairing are kept. Permissions and extension IDs are unchanged. Works with Galactic Library 1.2.0, the current release.

Requires Galactic Library 1.3.0, which is not yet released:

- **Steam AppID matching:** Storefront games are also compared by Steam AppID when Fanatical marks the identifier as an application. A game whose title looks like a different installment can then count as owned elsewhere when Galactic Library confirms the same verified AppID.
- **Galactic Library matching:** One item that cannot be checked no longer affects the others. With earlier Galactic Library versions, matching works as before.
- **Purchase sharing:** A manual import running while automatic sharing starts no longer stops sharing with Needs attention; sharing waits and finishes afterwards. Fanatical Library 1.2.0 already treats such an import as temporary, but Galactic Library coordinates sharing, so earlier versions can still stop and ask for attention.

These improvements start working when Galactic Library is updated. Fanatical Library does not need another update for them.

## 1.1.1

- **Historical key reminder refresh.** Quick updates (**Import new purchases**) now revisit up to 20 earlier purchases
  that have active unrevealed-key reminders, oldest check first, with a two-hour per-purchase cooldown tracked per
  account. Keys revealed since the previous check move from `unrevealed` to `unknown` (external Steam activation is
  never assumed) and reach Galactic Library on the next sync. Dismissed, active snoozed, unknown and legacy reminders
  are skipped; missing or ambiguous responses never clear an `unrevealed` reminder; existing reminder reviews are
  preserved; and cooldown bookkeeping never blocks or fails a committed scan. Full scans and Download Manager state
  are unaffected.
- **Phase 0 provider parity.** Accepts Galactic Library reminders for Manning, Nintendo, PlayStation and Xbox and
  completes the 15-provider display name mapping in the shared presentation helper.
- **Phase 1D shared matching policy.** Updated `src/shared.js` to policy `2026-12-19.1` (`NORMALIZER_VERSION` 2,
  matching Galactic Library 1.2.0 and Humble Library 1.2.2): strips trademark/service-mark/registered/copyright symbols
  before NFKC normalization, keeps surname particles attached to surnames in author comparisons, and matches dotted
  game initialisms followed by subtitles.
- **Shared synchronization and mirror pin.** Mirrored `src/purchase-sync.js` byte-exact from Galactic Library 1.2.0
  (adds optional `serialize` parameter; existing Fanatical callers behave unchanged). `src/purchase-snapshot.js`,
  `src/purchase-transfer.js` and `src/purchase-adapters.js` match byte for byte. Updated the Humble Library
  download-mirror pin in `scripts/download-mirror.json` from `v1.2.1` (`bad8c1f`) to `v1.2.2` (`87f300e`) and
  regenerated the two CRLF-portable negative-control tests (`tests/download-core.test.mjs`,
  `tests/download-backup-controls.test.mjs`).
- **Order-insensitive record comparisons.** Replaced raw `JSON.stringify` equality checks in `mergeAccountPurchases`,
  `mergeRestoreState` and `reviewKeyReminder` with canonical key-sorted serialization (`stableJson`).
- **Protocol and identifier boundaries.** `MATCH_ITEMS` v1 requests remain unchanged (no Steam AppIDs or contradiction
  metadata sent to Galactic Library). Existing captured order fixtures contain no `steam.id` / `steam.type` fields, so
  whether Fanatical `steam.id` is always an application ID (vs. package/sub ID) remains unverified; no speculative
  migration or reinterpretation was made.

Uses Fanatical acquisition revision fanatical-v1-7b885e18f335a7c6 (authoritative `src/order-importer.mjs` and
`src/acquisition-contract.mjs` unchanged). Permissions, host scope, Gecko identity and saved data are unchanged.

Acceptance and local finalization:

- Full unit suite on committed `c303fbb`: `1,160 / 1,160` passing (`0` failed, `0` skipped); HB download-mirror check
  passes against `v1.2.2` (`87f300e`); shared matching-policy pin check passes across GL, HB and FAN.
- Historical reminder-refresh validation: `tests/reminder-refresh.test.mjs` (`6 / 6`),
  `tests/reminder-refresh-integration.test.mjs` (`3 / 3` end-to-end worker Quick-update checks), installed Chrome
  `tests/reminder-refresh-browser.mjs` (real Orders panel Quick update revisiting an unrevealed purchase, updating to
  `unknown`, recording cooldown, skipping repeat fetch, preserving review and Download Manager state with no key
  leakage), and installed Firefox state/review/Download Manager/backup-exclusion/sender-guard check (Firefox network
  interception for `/api/user/orders` was not exercised).
- Direct packaged upgrades (`1.1.0 -> 1.1.1`): Chrome `9 / 9`, Firefox `9 / 9`. Packaged browser checks: Chrome
  `10 / 10`, Firefox `10 / 10`.
- Companion interoperability (`GL 1.2.0 + HB 1.2.2 + FAN 1.1.1` and `GL 1.0.7 + HB 1.2.1 + FAN 1.1.1`): `6 / 6` passing
  across Chrome and Firefox with `noChangeBytesDelta: 0` on repeated no-change sync.
- Remaining limitations: live authenticated reminder refresh and live Fanatical `steam.id` / `steam.type`
  verification were not performed in this offline environment. No speculative Steam identifier migration was made.

## 1.1.0

- **Download Manager beta.** Open it from the toolbar popup, Options or the Orders panel and choose **Enable Download Manager**. It lists the DRM-free files of your saved Fanatical purchases (ebooks, comics and other direct downloads), and you review a download plan for a file, title, purchase or selection before anything starts. Choose preferred formats and a folder layout, follow queued work in Activity, see past downloads in History, and check an existing backup folder against Fanatical's file sizes and MD5 checksums. It is the same manager as Humble Library's, with Fanatical's products and orders.
- The manager reads your saved orders in a signed-in Fanatical tab, using the site's own session in that page, and links your saved library to that Fanatical account; a tab signed in to another account is refused. Downloads request one short-lived link per file and are accepted only from Fanatical's delivery service. The order-wide "download all" request is never used. Keys are never revealed or redeemed.
- The manager lists only what can be downloaded: Steam keys and other key-only products are left out without checking their order, as are products Fanatical lists without any download once their order is read. A pick-and-mix offer is one purchase, like a bundle: it opens to its titles, each title can be selected on its own, and its files go to the offer's folder. The library scan records which offer each product was chosen in; a library saved by an earlier version learns it on the next Import new purchases, and until then the manager says so and links to Fanatical's Orders page.
- Comics in Fanatical's comic bundles are filed and filtered as comics once their order is read, as Fanatical lists them, even though the saved library keeps them as books.
- Files whose names Fanatical stored with two spaces where it removed a character, such as titles with "&", download normally; the manager no longer refuses their links and holds the queue. A link that names a different file is refused for that file only, with its own message, and the rest of the queue continues. A file whose link arrives just as another file pauses the whole queue no longer loses one of its link attempts each time; such holds stay limited.
- A title whose classification you correct in Options (for example a graphic novel Fanatical lists as a book) keeps that type in the Download Manager's filters and for new download folders. A purchase that already has a download folder keeps it: nothing is moved or downloaded again. The README explains that downloads always go to the browser's download folder, and how to keep the Fanatical Library folder on another Windows drive with a directory junction.
- Identical repeat purchases of a bundle are downloaded once by default, keeping the copy you already downloaded so that Fanatical's updated files and repairs reach it. Backup checks can repair missing or damaged files, and a download history can be exported and imported between browsers of the same account.

Uses Fanatical acquisition revision fanatical-v1-7b885e18f335a7c6.

The Download Manager is off on fresh installations and upgrades. The browser asks for the optional download permission only when you start your first reviewed plan. Saved purchases, accounts, corrections, preferences and purchase sharing with Galactic Library do not need the beta or this permission and are unchanged.

## 1.0.7

- A purchase with a part the scan cannot read no longer withholds its other products. Products whose bundle or pick-and-mix selection the order list confirms, each with its own product ID, are saved with the purchase's date and quantity. An unrecognized product type, a bundle missing from the order details, an unexpected or mismatched bundle and a malformed promotional item stay unresolved. The purchase is not marked complete and every later scan reads it again; a re-read never adds a second copy, and once every part is recognized the purchase completes normally. Promotional gifts are never saved as owned, and nothing is matched by title alone.
- The scan message says when items from a partly readable purchase were saved, and Options says how many unresolved purchases had verified items saved. Scan reports add `partialPurchasesSaved`, `partialProductRecordsSaved`, `partialProductRecordsPreviouslySaved` and a count-only `compatibility.components` section. A `parent-missing` report also says how many order-list items are promotional and whether a promotional item in the order details has an ID, which separates a renamed gift from a purchase missing from the order details. Earlier reports remain valid.
- A Full-scan batch that saves only the verified parts of partly readable purchases no longer ends the scan as if nothing had been read.
- No bundle or other container inside a purchase is all-or-nothing. In a bundle of ten products with one malformed product, the nine are saved and the tenth stays unresolved until a later scan can read it, which then adds only that product. A product that is itself a bundle is read the same way. A list of products under another name next to a bundle's contents, such as tiers or a selection pool, is never saved as purchased and keeps the bundle incomplete. A bundle whose ID or name the order details omit is identified by the ID the order list states.
- Fanatical Library records which purchased bundles of a partly read purchase are still incomplete. The record survives restarts, is replaced by the next read and removed once the purchase is complete. Backups do not include it, and restore or an account change resets it. Options and scan reports count incomplete bundles, and reports count fully, partly and not verified bundles.
- A purchase that contains only an excluded promotional gift no longer prevents the other purchases of a scan from being saved.
- Uses shared Fanatical acquisition revision fanatical-v1-33817701c47cf9bd.

## 1.0.6

- A purchase change saved while Galactic Library is sending purchases to Fanatical Library is now always sent to Galactic Library in the same sync, including with Galactic Library 1.0.4. Previously both extensions could show Synced until the next change.
- After a Full scan that ends with unread orders, or is paused or cancelled, Options reports how many purchases the whole scan verified, not only its last batch of up to 200 orders.

- Smaller consistency fixes with Humble Library: Library shows how many titles have a known purchase date; title details say "Verified order" and "N copies" instead of a shortened order hash and "Qty"; expanded Library rows stay open after a reminder review or a media change; unimported items are recovered with Import to library; the toolbar popup also counts verified orders; and the bundle panel leaves at least half of a short window clear and scrolls inside.

- Titles and Bundles & Orders can be sorted by Recently added, as in Humble Library. Fanatical Library now records when a scan or Galactic Library import first saves each product in this browser; it is kept by later scans, backups and restores and is never shown as a purchase date or shared. Products saved before this version have no such time and are listed after, newest purchase first; no time is invented for them. An opened purchase says when it was first saved.

- A bundle page's Already purchased notice lists every saved purchase of the bundle, as in Humble Library: how many times it was bought, then each purchase's date, oldest first, with copies bought in quantity. A purchase without a saved date says "date unknown" instead of hiding the notice, and an earlier record that may be the same purchase as a verified order makes the count "at least".

- Purchase dates use the same calendar day as Humble Library: Titles, Bundles & Orders and reminder cards show a timestamp's day in this browser's time zone instead of in UTC, matching the CSV catalog, and a date saved without a time of day (exactly midnight UTC) shows that date. Purchase date (oldest) sorts titles by their first purchase instead of their latest, as in Humble Library; titles without a known date stay last, and the Library note says how each date sort works. Saved dates are unchanged.

- Key reminder cards follow Humble Library's layout: the order link comes first, then Dismiss and Snooze, and the status reads Not yet revealed or Key status unknown with a sentence saying what Fanatical reported. The views are ordered as in Humble Library, and the reminder section shows one count for the selected view.

- Bundles & Orders matches Humble Library's purchase browsing more closely. A search for a contained title counts the matching titles on each purchase and lists them first, marked Match, when it opens. Purchases can be filtered by contents (games, books or comics, software, audiobooks, video or mixed media) and to bundles bought more than once, and sorted by most or fewest products. An opened purchase lists its media, bundles and standalone products, copies bought in quantity, whether it is a verified order and how many separate purchases share its name. Contents name a bundle only when it differs from the purchase name and appear in batches of 100.

- An unfinished Full scan is visible and controllable, as in Humble Library. The Orders panel and Options show how many orders it verified and saved, when, and how long the progress is kept, with Continue full scan and Discard unfinished scan. While a Full scan runs, the panel shows saved progress per batch and offers Pause, which keeps the progress for Continue, and Cancel, which discards it; both stop after the batch being read. Stopping or discarding never removes saved purchases, and the last complete scan is not changed. The panel also shows the last scan in this browser and a Browse your library button.

- Restoring a backup adds it to the saved library instead of replacing it, as in Humble Library. Purchases, purchase records, corrections, wishes and saved accounts already in the browser are kept and the backup fills in what is missing; a saved account that the backup does not contain stays as a saved account. Each key reminder keeps its newer dismiss, snooze or restore decision, and the confirmation names what happens to the wishlist. Scan history is still reset for a safe recheck.

- Browse the Library by **Titles** or **Bundles & Orders**. Both views can open a verified Fanatical order, with Order History available for earlier records without a saved link.

- Key reminders can open the exact Fanatical order. Quick updates recover missing links when the order appears in the signed-in history. Order IDs stay local to the saved account.

- Key and access reminders display searchable, scrollable cards with separate snoozed and dismissed views. Cards link to Fanatical Order History and identify the purchase to look for.

- A Full scan in progress cannot carry saved batches across an account switch or library restore. Verified purchases already saved remain in the account that imported them.
- Bundle badges use **Owned elsewhere**, with store names available in the match explanation.

- The Library can be filtered to titles with No known purchase date, as in Humble Library. The toolbar popup formats large counts and, when nothing is saved yet, says to open the Fanatical Orders page.
- The bundle panel steps aside while a Fanatical dialog or the cart is open and returns unchanged afterwards, as in Humble Library. Moving, minimizing or expanding it, and purchase-sync or appearance updates, no longer recheck ownership or recreate badges; changes to saved purchases and display settings still refresh results.
- Export title catalog (CSV) gives spreadsheet-ready titles with purchase status, first and last purchase dates, a numeric purchase count with its confidence, source, bundle names and every purchase date, in the same columns as Humble Library's CSV. Both catalogs now list the same merged titles as the Library page; the JSON format is unchanged.
- An undated purchase among several orders of the same title is no longer shown with another order's date.
- Library rows count purchases instead of bundles, as Humble Library does: two orders of the same bundle are two purchases, a quantity of two in one order is two, and a total that may include the same order twice says "at least". Owned titles bought more than once show Owned ×N on bundle pages and "purchased N times" in the bundle summary. Ownership on other stores and promotional gifts are never counted. The Bought more than once filter replaces Multiple purchase origins.
- A game whose name is a dotted acronym now matches its undotted title on bundle pages, as in Humble Library: F.E.A.R. 2 and FEAR 2 are the same game. Sequel numbers, editions, remasters, collections, subtitles and other media are still kept apart.
- Rescan all purchases reads order details in batches of 200 and saves each batch's verified purchases as it goes. If the scan stops, running it again continues where it left off instead of starting over. The library is replaced and absent items move to history only once every order has been verified, as before.
- An unsafe optional store link on a saved purchase is left out of sharing instead of withholding the purchase. Withheld records and dropped links are counted in the connection limitations.
- A purchase whose free promotional gift is renamed in the order details, for example after it is revealed, now imports when the gift keeps the same item ID as in the order list. The gift is recorded as promotional, not owned; without a matching ID the purchase stays unresolved and retryable.
- Automatic Galactic Library pairing no longer fails with a generic connection error when saved purchases include comics, Unclassified or Video items, or a record that cannot be shared. Those records keep their saved media type; comics are shared as books, other unsupported types are not imported as owned titles in Galactic Library, and unshareable records are listed as connection limitations.
- Scan reports for an unmatched order-list item now say whether it carried an item ID and whether a promotional item shares it, without exporting either.

## 1.0.5

- Fixed imports failing after navigating to Fanatical's Orders page, improved handling of promotional items in purchases, and expanded diagnostics for incomplete imports.

## 1.0.4 — automatic local sharing

- Automatically pair the sole saved provider account on each side, including populated libraries; retain relationships over sharing OFF/ON. Preserve valid historical Humble key dates and isolate malformed optional observations. Correct sharing checkbox alignment and actionable connection diagnostics.

- Discover official Galactic Hamster companions automatically and share supported saved purchases locally by default. Upgrade legacy setup states without treating them as explicit opt-outs; remember the new sharing setting across restart and library restore.
- Preserve verified account mappings, additive purchase/history merges and save-time authorization. Ambiguous populated accounts still need a one-time account decision in Advanced.
- Keep standalone imports and reminders available without GL; share supported additional HB reminders through the mapped account without duplicate native reminders. No key values or provider credentials are shared.

## 1.0.3 — Release candidate

- Make Fanatical key reminders standalone, with purchase-specific dismissal, snooze, restoration, backup persistence and account isolation. Compatible consented GL sync shares the same reviews; GL remains the only optional desktop notifier.

- Record dated unrevealed-key observations for supported Steam purchases without reading or revealing keys. Share them through compatible, consented GL purchase sync and show them in Key and access reminders. Quick checks new purchases; Full refreshes older observations.

- Recognize standalone purchased game items with empty bundle arrays in authenticated orders, including pick-and-mix selections. Require exact order/product evidence and retain duplicate occurrences, partial-save safeguards and unverified array-only coverage.

- Refresh an already-open Library when imports commit in another tab, reading item/account context together and retaining unsaved settings drafts. Preserve exact detail-failure diagnostics when repeated sparse summary shapes reach the report limit.

- Check identity-bearing sparse completed summaries through authenticated order details instead of rejecting empty summary bundle arrays before requesting detail. Products still require matching identity/status/parent evidence and normal validation; unresolved details remain retryable with privacy-safe recovery counters.

- Add bounded, value-free structural diagnostics for rejected purchase bundle containers, distinguishing empty arrays from non-array representations without admitting unverified pick-and-mix products or changing import behavior.

- Accept identical purchase summaries with reordered JSON fields, without relaxing status, product or account checks. Scan reports separate unreadable statuses, product structures and detail failures using aggregate counts only; actionable order failures take precedence over technical coverage limitations. Unrecognized purchases remain retryable and earlier purchases are kept.

- Show bounded progress and waiting feedback during long-running purchase imports, helping distinguish active work from delayed order responses.

This is a maintenance update since published 1.0.2. Additional local corrections improve import compatibility and diagnostics without changing ownership or purchase-synchronization rules. Prepared locally for review; not submitted or published. Permissions and protocol versions are unchanged.

## 1.0.2

- Distinguish a clean purchase acquisition from verified full-history coverage. Headerless array responses can finish normally and support incremental updates without erasing purchases or claiming a complete scan. Actual order and pagination failures retain partial-import behavior. Clean acquisitions use concise success counts; technical coverage qualifications remain in Scan diagnostics. Scan reports now include privacy-safe response-shape and pagination-header presence counts.
- Save independently verified Fanatical orders atomically when another order or pagination fails. Partial scans preserve earlier purchases, corrections, history and the last complete-scan timestamp; unresolved orders remain retryable. Session/account conflicts still reject the entire save. Companion sharing continues to use the existing additions-only partial purchase protocol.
- Preserve specific purchase-scan failure categories across Chrome's page-script boundary instead of replacing them with a generic completeness warning. Orders now offers an explicitly downloaded scan report containing only aggregate counts, scan mode and failure categories. Ownership validation and transactional saves remain enforced.
- Initialize named accounts with a full scan when successful scan metadata or valid skip history is missing, including after restore. Established quick scans remain incremental.
- Validated partial imports can establish per-order skip eligibility without claiming a complete-library baseline. Bare responses without independent pagination/end evidence retain unverified coverage; backups retain their purchases but never restore private checkpoint authority.

## 1.0.1

- Request `unlimitedStorage` for large local libraries and purchase/account history in Chrome and Firefox. Import validation and single-write saves are unchanged; failed writes retain previous purchases, corrections and successful scan history. Disk exhaustion and browser-wide storage limits remain possible.

## 1.0.0 ? Local release candidate

- Import supported purchases from the signed-in Fanatical order history and refresh new purchases without repeatedly retrieving known details.
- Check Fanatical products and bundles with conservative Owned, New, Possible and Partial results, source explanations, tier summaries and optional planning controls.
- Use the extension independently, or connect optional Galactic Library checks and explicitly authorized saved-purchase synchronization.
- Reuse a default saved account for routine imports; keep additional accounts, purchase provenance and scan history separate.
- Export and restore supported library state locally. API session tokens, redemption values and live synchronization authorization are not part of library backups.

Incomplete provider pagination or uncertain identity does not become confirmed ownership. An API response without an independent total retains that completeness qualification. All provider access is read-only.

Prepared locally; not yet published.

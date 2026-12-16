// The installed Download Manager's backup workflows in a disposable Chrome or Firefox profile.
//   node tests/download-backup-runtime.mjs [--firefox]
// A development test package (tests/helpers/download-browser.mjs) and a synthetic Fanatical site. The
// whole library is downloaded through Create, then a real backup folder on disk (a copy with damaged,
// renamed, partial and missing files) is checked through the Backup view: Verify (Quick and Full), an
// interrupted check, an explicit decision to keep a damaged copy, a provider re-upload, Update (repair,
// update and retry), the portable history file, a foreign history, a background restart and the
// continuity, throughput and changed-file workflows adapted from HB's backup checks. Page checks:
// tests/download-backup-checks.js. No real account, Fanatical request or personal folder is involved.
import assert from 'node:assert/strict';
import {readFile, writeFile, mkdir, readdir, stat, utimes, appendFile, open as openFile} from 'node:fs/promises';
import {join, dirname, relative} from 'node:path';
import {fileURLToPath} from 'node:url';
import {createHash} from 'node:crypto';
import {setTimeout as pause} from 'node:timers/promises';
import {savedState, ACCOUNT} from './download-fanatical-harness.mjs';
import {orderBuilder, bytes, md5, detail, filesOf, syntheticFanatical, testPackage, launch} from './helpers/download-browser.mjs';

const firefox = process.argv.includes('--firefox'), name = firefox ? 'Firefox' : 'Chrome', browserKey = firefox ? 'firefox' : 'chrome';
const log = check => console.log(`PASS installed ${name}: ${check}`);
const root = dirname(dirname(fileURLToPath(import.meta.url))), evidence = join(root, 'audit-artifacts/download-manager-phase5');
const BIG = 160 * 1024 * 1024, {file, product, bundle, order} = orderBuilder();
// O1: products bought directly. O2: a comic bundle with an audio product. O3: the same bundle bought again
// (identical contents). O4: another bundle that includes the same comic as O2.
const comic1 = product('Synthetic Comic 1', 'comic', [file('comic 1.cbz', 'cbz', 3000)]);
const comic2 = product('Synthetic Comic 2', 'comic', [file('comic 2.cbz', 'cbz', 3000)]);
const soundtrack = product('Synthetic Soundtrack', 'audio', [file('Soundtrack_MP3.zip', 'zip', 4000), file('Soundtrack_WAV.zip', 'zip', 5000)]);
const comicBundle = bundle('Synthetic Comic Bundle', [comic1, comic2, soundtrack]);
const ORDERS = [
  order('2026-09-01T00:00:00.000Z', [product('Synthetic Prose', 'book', [file('prose.epub', 'epub', 1000), file('prose.pdf', 'pdf', 2000)]), product('Synthetic Notes', 'book', [file('notes.pdf', 'pdf', 1100, {published: false})]),
    product('Synthetic Big Book', 'book', [file('big.epub', 'epub', BIG)]), product('Synthetic Review Book', 'book', [file('review.epub', 'epub', 1200)]), product('Synthetic Atlas', 'book', [file('atlas.epub', 'epub', 2500)]), product('Synthetic Broken Book', 'book', [file('broken.epub', 'epub', 1300)])]),
  order('2026-10-01T00:00:00.000Z', [comicBundle]),
  order('2026-10-15T00:00:00.000Z', [comicBundle]),
  order('2026-11-01T00:00:00.000Z', [bundle('Synthetic Other Bundle', [comic1, product('Synthetic Other Only', 'book', [file('other.epub', 'epub', 1500)])])])
];
const LABELS = Object.fromEntries(ORDERS.map((o, i) => [o.date, 'O' + (i + 1)]));
const MEDIA = {book: 'book', comic: 'comic', audio: 'audio'};
// Saved library state as the importer keeps it, with each product's media type.
const state = savedState(ORDERS.map(detail));
const types = new Map(ORDERS.flatMap(o => o.items.flatMap(i => [...(i.bundles ?? []).flatMap(b => b.games), i])).map(p => [p._id, p.type]));
for (const item of state.fanaticalLibraryItems) if (MEDIA[types.get(item.sourceItemId)]) item.mediaType = MEDIA[types.get(item.sourceItemId)];

const site = await syntheticFanatical(ORDERS, {slowSize: Infinity});
let fixed = false;
// The review book is served short (a transfer that needs review) until Fanatical fixes it.
site.serve = name => name === 'review.epub' && !fixed ? bytes('review short', 900) : null;
// The broken book fails at the server (HTTP 500) until then: the transfer fails after its retries.
site.failing.add('broken.epub');
const browser = await launch({firefox, files: await testPackage({firefox, origin: site.origin}), prefix: 'fan-backup-runtime-'});
const {open, run, dl, until, click, chooseFiles, restart, tabs, driver, managerUrl} = browser;
const checksSource = await readFile(join(root, 'tests/download-backup-checks.js'), 'utf8');
const config = {account: ACCOUNT, labels: LABELS};
async function phase(phaseName, extra = {}) {
  await run('manager', `${checksSource}; delete document.documentElement.dataset.fanChecks; fanBackupChecks(${JSON.stringify(phaseName)}, ${JSON.stringify({...config, ...extra})}).then(r => { document.documentElement.dataset.fanChecks = JSON.stringify(r); }, e => { document.documentElement.dataset.fanChecks = JSON.stringify({error: e.message + '\\n' + e.stack}); }); return true;`);
  for (let n = 0; n < 2400; n++) {
    const raw = await run('manager', 'return document.documentElement.dataset.fanChecks ?? null;');
    if (raw) { const v = JSON.parse(raw); if (v.error) throw Error(phaseName + ': ' + v.error); for (const c of v.checks ?? []) log(c); return v; }
    await pause(250);
  }
  throw Error(phaseName + ' did not finish');
}
const walk = async dir => { const out = []; for (const e of await readdir(dir, {withFileTypes: true, recursive: true})) if (e.isFile()) out.push(join(e.parentPath ?? e.path, e.name)); return out; };
const fingerprint = async dir => Object.fromEntries(await Promise.all((await walk(dir)).map(async p => [relative(dir, p).replaceAll('\\', '/'), createHash('sha256').update(await readFile(p)).digest('hex')])));
const metrics = {};

try {
  // ------------------------------------------------------------ setup: enabled manager, library read
  await open('manager', managerUrl);
  await until('the manager page loads', () => run('manager', 'return Boolean(globalThis.FanaticalDownloadManager);'));
  await run('manager', `await fan.set(${JSON.stringify(state)}); return true;`);
  await open('fanatical', site.origin + '/en/orders');
  await click('manager', '#dl-enable');
  await until('the Fanatical tab registers', async () => (await dl('state')).providerTabs === 1);
  if (firefox) { await browser.grant(); await until('permission granted', async () => (await dl('state')).permission); }
  const purchases = (await dl('inventory')).purchases.length;
  assert.equal(purchases, 9, 'six products bought directly and three bundle purchases');
  // Reads every order again and waits until each purchase has its file information.
  async function readAll(label) {
    const readsBefore = site.seen.orders;
    await dl('discover', {mode: 'all', expectedAccount: ACCOUNT});
    await until(label, async () => { const d = (await dl('state')).discovery; return site.seen.orders > readsBefore && d?.state === 'idle' && !d.counts?.pending && d.counts?.complete === purchases; }, 900);
  }
  await readAll('every order read');
  assert.equal(site.seen.orders, 4, 'each order was read once, also for its several purchases');
  log('the manager is enabled; each of the four orders was read once in the Fanatical tab for its nine purchases');

  // ------------------------------------------------------------ Create a new backup
  let created = await phase('create');
  // HB keeps one of the identical purchases by purchase ID (FAN's are digests): call the kept one O2.
  assert.deepEqual([created.kept, created.skipped].sort(), ['O2', 'O3']);
  if (created.kept === 'O3') {
    const [d2, d3] = [ORDERS[1].date, ORDERS[2].date];
    [LABELS[d2], LABELS[d3]] = ['O3', 'O2'];
    created = {...created, chosen: created.chosen.map(c => c.replace(/^O3 /u, 'O2 ')).sort()};
  }
  assert.deepEqual(created.chosen, ['O1 atlas.epub', 'O1 big.epub', 'O1 broken.epub', 'O1 notes.pdf', 'O1 prose.epub', 'O1 review.epub', 'O2 Soundtrack_MP3.zip', 'O2 comic 1.cbz', 'O2 comic 2.cbz', 'O4 comic 1.cbz', 'O4 other.epub'], 'preferred formats, no repeat bundle, the shared comic in both bundles: ' + created.chosen.join(', '));
  await click('manager', '#dl-start');
  const done = await phase('completed', {completed: 9, failed: 1});
  assert.deepEqual(done.review, ['review.epub'], 'the short transfer needs review');
  assert.deepEqual(done.failed, ['broken.epub'], 'the transfer the server refused failed after its retries');
  const downloaded = await walk(join(browser.downloads, 'Fanatical Library'));
  assert.equal(downloaded.length, 10, downloaded.join('\n'));
  log('Start downloaded the plan: nine files complete, a short transfer held for review, a refused transfer failed after its retries, the shared comic once per bundle');

  // ------------------------------------------------------------ a real backup folder on disk
  const paths = (await phase('paths')).files, at = (o, n) => paths.find(f => f.label === o && f.fileName === n);
  const backup = join(browser.temporary, 'Backup Drive'), place = async (rel, data) => { const p = join(backup, ...rel.split('/')); await mkdir(dirname(p), {recursive: true}); await writeFile(p, data); };
  const relOf = f => f.path.split('/').slice(1).join('/'), served = new Map(filesOf(ORDERS).map(f => [f.fileName, f.data])), source = n => served.get(n);
  for (const [o, n] of [['O1', 'prose.epub'], ['O1', 'notes.pdf'], ['O1', 'big.epub'], ['O2', 'comic 1.cbz']]) await place(relOf(at(o, n)), source(n));
  await place(relOf(at('O2', 'comic 2.cbz')), bytes('damaged comic', 3000));
  // A whole-second time, so the replacement below can be given exactly the same modification time.
  const damagedAt = new Date('2026-06-01T00:00:00.000Z');
  await utimes(join(backup, ...relOf(at('O2', 'comic 2.cbz')).split('/')), damagedAt, damagedAt);
  await place(relOf(at('O2', 'Soundtrack_MP3.zip')), source('Soundtrack_MP3.zip'));
  await place(relOf(at('O1', 'atlas.epub')).replace('atlas.epub', 'atlas (backup copy).epub'), source('atlas.epub'));
  await place(relOf(at('O2', 'comic 2.cbz')) + '.part', Buffer.alloc(100, 1));
  await place('desktop.ini', Buffer.from('[.ShellClassInfo]\r\n')); await place('Unrelated/readme.txt', Buffer.from('not from Fanatical'));
  const listing = (await walk(backup)).map(p => ({rel: relative(backup, p).replaceAll('\\', '/'), path: p}));
  assert.equal(new Set(listing.map(e => e.rel.split('/').at(-1))).size, listing.length, 'file names in the test folder are unique');
  const before = await fingerprint(backup);
  log(`a backup folder on disk: ${listing.length} files, with a damaged copy, a renamed copy, a partial transfer and unrelated files`);
  const pageListing = await Promise.all(listing.map(async e => ({path: 'Backup Drive/' + e.rel, size: (await stat(e.path)).size})));
  async function chooseFolder() {
    if (!firefox) { await chooseFiles('manager', '#dl-backup-input', [backup]); return; }
    await phase('files-input');
    await chooseFiles('manager', '#fan-test-files', listing.map(e => e.path));
    await phase('inject', {listing: pageListing});
  }
  if (!firefox) log('the backup folder was chosen through the folder input and read from disk');

  // ------------------------------------------------------------ Verify: Quick, then Full
  await phase('select', {mode: 'verify', label: 'Backup Drive', level: 'quick'});
  let t0 = Date.now(); await chooseFolder();
  metrics.quick = (await phase('review-quick')).evidence; metrics.quickMs = Date.now() - t0;
  await phase('select', {mode: 'verify', label: 'Backup Drive', level: 'full'});
  t0 = Date.now(); await chooseFolder();
  metrics.full = (await phase('review-full')).summary; metrics.fullMs = Date.now() - t0;
  await phase('kept-plan', {label: 'Backup Drive'});

  // ------------------------------------------------------------ an interrupted Full check, then again
  await phase('select', {mode: 'verify', label: 'Backup Drive', level: 'full'});
  await chooseFolder();
  await phase('interrupt', {label: 'Backup Drive'});
  await phase('select', {mode: 'verify', label: 'Backup Drive', level: 'full'});
  await chooseFolder();
  await phase('review-again');

  // ------------------------------------------------------------ restart: saved evidence and decisions survive
  const saved = await phase('summary', {label: 'Backup Drive'});
  // Fanatical re-uploads the atlas and fixes the refused file meanwhile.
  const atlas = ORDERS[0].items.find(p => p.name === 'Synthetic Atlas').downloads[0].files[0], v2 = bytes('atlas.epub v2', 2600);
  Object.assign(atlas, {data: v2, size: v2.length, md5: md5(v2), path: md5(v2) + '.atlas.epub'});
  fixed = true; site.failing.clear();
  await restart();
  if (firefox) { await driver.send('WebDriver:SwitchToWindow', {handle: tabs.fanatical}); await open('manager', managerUrl); await until('the Fanatical tab registers', async () => (await dl('state')).providerTabs >= 1); }
  else { await run('manager', 'location.reload(); return true;').catch(() => {}); await pause(500); }
  await until('the manager page loads', () => run('manager', 'return document.readyState === "complete" && Boolean(globalThis.FanaticalDownloadManager);'));
  const restored = await phase('summary', {label: 'Backup Drive'});
  assert.deepEqual(restored.summary, saved.summary, 'the saved backup summary is unchanged after the restart');
  assert.deepEqual(restored.kept, {accepted: true, checksum: 'mismatch'}); assert.equal(restored.history, saved.history); assert.equal(restored.completed, saved.completed);
  log(`after ${firefox ? 'the extension restarted' : 'the service worker stopped'}: saved results, the kept copy and history are unchanged`);

  // ------------------------------------------------------------ Update an existing backup
  await readAll('the orders are read again');
  const update = await phase('update-plan', {label: 'Backup Drive'});
  const want = {'O1 broken.epub': ['failed-before', true], 'O1 review.epub': ['queued', false], 'O4 other.epub': ['missing', true], 'O1 atlas.epub': ['changed', true],
    'O1 prose.epub': ['satisfied', false], 'O1 notes.pdf': ['satisfied', false], 'O1 big.epub': ['satisfied', false], 'O4 comic 1.cbz': ['uncertain', false],
    // Inherited from HB 1.2.0 (reproduced against HB's own background): in the shared undated folder the
    // downloaded bundle's files are confirmed only as content shared with the identical repeat purchase.
    // They need review; the repeat purchase, never downloaded, has no claim on shared content, so its
    // files are planned as new.
    'O2 comic 1.cbz': ['uncertain', false], 'O2 comic 2.cbz': ['accepted-copy', false], 'O2 Soundtrack_MP3.zip': ['uncertain', false],
    'O3 comic 1.cbz': ['not-recorded', true], 'O3 Soundtrack_MP3.zip': ['not-recorded', true], 'O3 comic 2.cbz': ['uncertain', false]};
  console.log('UPDATE ' + JSON.stringify(update.status) + '\nPREVIOUS ' + JSON.stringify(update.previous) + '\nDUPLICATES ' + JSON.stringify(update.duplicates));
  for (const [k, v] of Object.entries(want)) assert.deepEqual(update.status[k], v, k + ': ' + JSON.stringify(update.status));
  assert.deepEqual(update.duplicates, [], 'no identical-bundle skip: the downloaded copy has nothing planned');
  log('Update planned: a repair of the file confirmed missing, the re-uploaded atlas and a retry of the failed transfer; a transfer awaiting review, verified copies and the other bundle’s equivalent comic are not chosen');
  log('as in HB 1.2.0, the identical repeat purchase’s files are planned as new because the downloaded copies in the shared folder are only confirmed as shared content (recorded for review)');
  const transfersBefore = site.seen.transfers.length, completedBefore = restored.completed;
  await click('manager', '#dl-start');
  await phase('completed', {completed: completedBefore + 5});
  const fetched = site.seen.transfers.slice(transfersBefore).map(t => t.name).sort();
  assert.deepEqual(fetched, ['Soundtrack_MP3.zip', 'atlas.epub', 'broken.epub', 'comic 1.cbz', 'other.epub']);
  const files2 = await walk(join(browser.downloads, 'Fanatical Library'));
  const sizeOf = async n => Promise.all(files2.filter(p => p.split(/[\\/]/u).at(-1).replace(/ ?\(\d+\)(?=\.[^.]+$)/u, '') === n).map(async p => (await stat(p)).size));
  assert.deepEqual((await sizeOf('atlas.epub')).sort(), [2500, 2600], 'the updated atlas was kept beside the old one');
  assert.ok((await sizeOf('broken.epub')).includes(1300), 'the retried file has the listed size');
  assert.deepEqual(await fingerprint(backup), before, 'the checked folder is unchanged');
  log('the update downloaded exactly the five planned files as new copies in the download folder; the checked folder was not written to');

  // ------------------------------------------------------------ portable history
  await phase('export');
  const exported = await until('the history file is saved', async () => (await readdir(browser.downloads)).find(n => /^fanatical-library-download-history-.+\.json$/u.test(n)), 100);
  const historyText = await readFile(join(browser.downloads, exported), 'utf8'), manifest = JSON.parse(historyText);
  assert.equal(manifest.provider, 'fanatical'); assert.ok(manifest.records.length >= 10, String(manifest.records.length));
  const ids = ORDERS.flatMap(o => [o._id, ...o.items.flatMap(i => [...(i.bundles ?? []).flatMap(b => b.games), i]).flatMap(p => (p.downloads ?? []).flatMap(d => [d._id, ...d.files.map(f => f._id)]))]);
  for (const secret of ['SYNTHETIC-SESSION', 'SYNTHETIC-LINK', 'token', site.origin, '127.0.0.1', ...Object.values(site.users), ACCOUNT, browser.temporary, browser.temporary.replaceAll('\\', '/'), browser.temporary.replaceAll('\\', '\\\\'), 'downloadId', ...ids])
    assert.ok(!historyText.includes(secret), 'the history file contains ' + secret);
  assert.ok(manifest.records.some(r => r.verifications?.some(v => v.location === 'Backup Drive' && v.checksum?.result === 'match')), 'checked-folder results are exported by location label');
  assert.ok(manifest.records.some(r => r.verifications?.some(v => v.userAcceptedAt)), 'the explicit decision is exported as a decision');
  await mkdir(evidence, {recursive: true}); await writeFile(join(evidence, `history-export-${browserKey}.json`), historyText);
  log(`the history file (${manifest.records.length} records) holds no link, sign-in detail, account or order identifier, or local path`);
  // The same file imported again: recognized as this installation's own, nothing to add.
  await chooseFiles('manager', '#dl-history-import', [join(browser.downloads, exported)]);
  let preview = await phase('import-preview');
  assert.ok(preview.open, preview.status);
  assert.match(preview.review, /this browser|this installation|same account|Same account/iu);
  await phase('import-apply');
  // History exported by the other browser for the same synthetic account.
  const otherBrowser = join(evidence, `history-export-${firefox ? 'chrome' : 'firefox'}.json`);
  if (await stat(otherBrowser).catch(() => null)) {
    await chooseFiles('manager', '#dl-history-import', [otherBrowser]);
    preview = await phase('import-preview');
    assert.ok(preview.open && !preview.applyDisabled, JSON.stringify(preview));
    const applied = await phase('import-apply');
    log(`the other browser's history imported as the same account from another installation: ${applied.status}`);
  } else console.log(`NOTE no history from a ${firefox ? 'Chrome' : 'Firefox'} run yet; run that browser to exchange history files`);
  // A history of another Fanatical account: shown, never importable.
  const foreign = join(browser.temporary, 'foreign-history.json');
  await writeFile(foreign, JSON.stringify({...manifest, account: {digest: 'f'.repeat(64)}, source: {id: '99999999-0000-4000-8000-000000000000'}}));
  await chooseFiles('manager', '#dl-history-import', [foreign]);
  preview = await phase('import-preview');
  assert.ok(preview.applyDisabled, 'another account’s history cannot be imported: ' + JSON.stringify(preview));
  assert.match(preview.review + preview.status, /another Fanatical account/u);
  await run('manager', 'document.getElementById("dl-history-import-cancel").click(); return true;');
  log('a history file of another Fanatical account is shown with its overlap and cannot be imported');

  // ------------------------------------------------------------ adapted from HB: continuity, throughput, changed file
  // Files of one purchase each, at their expected places (as HB's listing): synthetic folders built in the page.
  await phase('continuity', {listing: [['O1', 'prose.epub'], ['O1', 'review.epub'], ['O1', 'broken.epub'], ['O4', 'other.epub']].map(([o, n]) => ({path: 'Backup Drive/' + relOf(at(o, n)), source: n, size: at(o, n).size}))});
  const large = join(browser.temporary, 'large', 'large.bin'); await mkdir(dirname(large), {recursive: true});
  { const fd = await openFile(large, 'w'), chunk = Buffer.alloc(4 * 1024 * 1024, 7); for (let i = 0; i < 64; i++) await fd.write(chunk); await fd.close(); }
  const largeMd5 = createHash('md5').update(await readFile(large)).digest('hex');
  await phase('large-input'); await chooseFiles('manager', '#fan-test-large', [large]);
  metrics.checksum = (await phase('throughput', {largeMd5})).metrics;
  console.log('METRICS ' + JSON.stringify(metrics.checksum));
  await phase('modify-start'); await pause(150);
  await appendFile(large, Buffer.alloc(1024, 9));
  await phase('modify-finish', {firefox, largeMd5});

  assert.deepEqual(await fingerprint(backup), before, 'the checked folder is unchanged by every check');
  log('no check wrote, renamed, moved or deleted anything in the checked folder');

  // ------------------------------------------------------------ the kept copy: Quick, then a same-size replacement
  await phase('select', {mode: 'verify', label: 'Backup Drive', level: 'quick'});
  await chooseFolder();
  await phase('kept-quick', {label: 'Backup Drive'});
  const damaged = listing.find(e => e.rel.endsWith('/comic 2.cbz')).path;
  await writeFile(damaged, bytes('damaged comic, replaced', 3000)); await utimes(damaged, damagedAt, damagedAt);
  await phase('select', {mode: 'verify', label: 'Backup Drive', level: 'full'});
  await chooseFolder();
  await phase('kept-changed', {label: 'Backup Drive'});
  assert.deepEqual(site.seen.forbidden, [], 'the order-wide endpoint was never used');
  assert.deepEqual(site.seen.other.filter(p => !p.startsWith('/favicon')), [], 'no unexpected request reached the synthetic site');
  await writeFile(join(evidence, `backup-metrics-${browserKey}.json`), JSON.stringify(metrics, null, 2));
  console.log(`Installed ${name} backup checks passed.`);
} finally {
  await browser.close();
  site.close();
}

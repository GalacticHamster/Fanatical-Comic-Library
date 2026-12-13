// The provider-neutral planner and file model with Fanatical data shapes: purchase identity, archives,
// audio formats, missing metadata and provider changes, using the production Fanatical adapter
// (src/download-fanatical.js) on the synthetic fixtures.
import test from 'node:test';
import assert from 'node:assert/strict';
import {copy} from './download-fixture.mjs';
import {fixture, purchaseOf} from './download-fanatical-reference.mjs';
import {adapter, adapterFiles} from './download-fanatical-harness.mjs';

const ctx = adapter(), D = ctx.LibraryDownloads, P = ctx.LibraryDownloadPaths, F = ctx.FanaticalDownloads, archiveMediaFormat = F.archiveMediaFormat;
const ORG = P.normalizeOrganization({root: F.ROOT});
// Adapter output for every fixture, keyed by the order's content.
const admitted = new Map();
for (const f of fixture('manifest.json').fixtures.filter(f => f.file !== 'observed-orders-list.json')) {
  const order = fixture(f.file); admitted.set(JSON.stringify(order), await adapterFiles(F, order));
}
const normalized = order => copy(admitted.get(JSON.stringify(order)) ?? []);
function pathsFor(orders) {
  const paths = new Map();
  for (const order of orders) for (const item of order.items) {
    const purchase = purchaseOf(order, item), files = normalized(order).filter(f => f.purchaseId === purchase.purchaseId);
    for (const [k, v] of P.purchasePaths({files, purchase, policy: ORG, folder: P.bundleFolder(purchase, ORG)}).paths) paths.set(k, v);
  }
  return paths;
}
const planOf = (orders, o = {}) => copy(D.plan({files: orders.flatMap(normalized), paths: pathsFor(orders), ...o}));
const included = plan => plan.entries.filter(e => e.include);
const names = list => list.map(e => (e.file ?? e).fileName).sort();

test('observed shapes: one entry per product, display type decides comics, preferred formats per item', () => {
  const comic = fixture('observed-comic-bundle.json'), files = normalized(comic);
  assert.equal(new Set(files.map(f => f.purchaseId)).size, 1, 'a bundle is one purchase (D1)');
  assert.ok(files.filter(f => f.itemTitle === 'Synthetic Art Book').every(f => f.contentType === 'comic'), 'type book, display comic');
  assert.deepEqual(names(included(planOf([comic]))), ['synthetic_art_book.pdf', 'synthetic_comic_1.pdf', 'synthetic_comic_2.cbz', 'synthetic_comic_3.cbz']);
  const ebooks = planOf([fixture('observed-direct-ebooks.json')]);
  assert.equal(new Set(ebooks.entries.map(e => e.file.purchaseId)).size, 3, 'each directly bought product is its own purchase');
  assert.deepEqual(names(included(ebooks)), ['synthetic_ebook_a.epub', 'synthetic_ebook_b.epub', 'synthetic_two_volume_ebook_vol1.epub', 'synthetic_two_volume_ebook_vol2.epub']);
  assert.ok(ebooks.notes.some(n => n.note === 'multiple-files-same-format'));
  assert.deepEqual(normalized(fixture('observed-steam-games.json')), [], 'key products without downloads add no files');
  for (const f of files) assert.ok(f.checksums.md5 && f.expectedSize > 0 && !/^[0-9a-f]{32}\./u.test(f.fileName), 'name without the MD5 prefix');
});

test('repeated provider file IDs stay separate purchase occurrences with their own destinations and history', () => {
  const x1 = fixture('scenario-repeat-bundle-x-first.json'), x2 = fixture('scenario-repeat-bundle-x-second.json'), y = fixture('scenario-repeat-in-bundle-y.json');
  const shared = [x1, x2, y].flatMap(normalized).filter(f => f.itemTitle === 'Synthetic Shared Comic' && f.format === 'cbz');
  assert.equal(new Set(shared.map(f => f.providerRef.fileId)).size, 1, 'one provider file ID');
  assert.equal(new Set(shared.map(f => f.fileKey)).size, 3, 'three purchase occurrences');
  const plan = planOf([x1, x2, y]);
  assert.deepEqual(plan.duplicates, []);
  const targets = included(plan).filter(e => e.file.itemTitle === 'Synthetic Shared Comic').map(e => e.target);
  assert.equal(targets.length, 3);
  assert.ok(targets.some(t => t.includes('/Synthetic Bundle Y/')), targets.join(' | '));
  // A completed copy in one purchase does not complete the same title in another purchase.
  const done = shared.find(f => f.purchaseId.endsWith(':5f00000000000000000000b1') && f.providerRef.purchaseRef === shared[0].providerRef.purchaseRef);
  const history = new Map([[done.fileKey, {signature: D.signature(done), intendedName: done.fileName, expectedSize: done.expectedSize}]]);
  const statuses = copy(D.plan({files: shared, paths: pathsFor([x1, x2, y]), history})).entries.map(e => [e.file.fileKey === done.fileKey, e.status]);
  assert.deepEqual(statuses.sort(), [[false, 'new'], [false, 'new'], [true, 'completed-before']]);
  // Whole-bundle duplicate detection is a separate, checksum-backed comparison: identical inventories.
  const inventory = order => normalized(order).map(f => [f.itemId, f.format, f.checksums.md5, f.expectedSize].join()).sort().join('|');
  assert.equal(inventory(x1), inventory(x2));
  assert.notEqual(inventory(x1), inventory(y));
});

test('archives are excluded by default and planned only when selected; they never change format choice', () => {
  const order = fixture('inferred-comic-editions-archive.json'), files = normalized(order);
  assert.deepEqual(files.filter(f => f.aggregate).map(f => f.fileName).sort(), ['synthetic_series_all_issues_cbz.zip', 'synthetic_series_all_issues_pdf.zip']);
  const plan = planOf([order]);
  assert.deepEqual(names(included(plan)), ['synthetic_series_issue_1.cbz', 'synthetic_series_issue_2.cbz'], 'both editions kept, no archive');
  assert.deepEqual(plan.excluded.filter(x => x.reason === 'aggregate-not-selected').length, 2);
  assert.ok(!plan.notes.some(n => n.note === 'companion-files-kept'), 'an archive is not a companion');
  const everything = planOf([order], {policy: {mode: 'all'}});
  assert.equal(everything.excluded.filter(x => x.reason === 'aggregate-not-selected').length, 2, 'All available keeps every edition, not archives');
  const selectable = planOf([order], {policy: {mode: 'all', aggregates: true}});
  assert.deepEqual(names(included(selectable)).filter(n => n.endsWith('.zip')), ['synthetic_series_all_issues_cbz.zip', 'synthetic_series_all_issues_pdf.zip']);
  assert.equal(D.normalizeFile({...files.find(f => !f.aggregate), aggregate: false}).aggregate, undefined, 'ordinary files carry no archive flag');
});

test('samples are never files; key-product downloads are supplements; video groups are the videos', () => {
  assert.deepEqual(normalized(fixture('inferred-samples.json')).map(f => f.fileName).sort(), ['synthetic_ebook_full.epub', 'synthetic_ebook_full.pdf']);
  const extras = normalized(fixture('inferred-key-product-extras.json'));
  assert.ok(extras.length === 3 && extras.every(f => f.supplemental && !f.aggregate));
  assert.equal(planOf([fixture('inferred-key-product-extras.json')], {policy: {supplemental: false}}).excluded.filter(x => x.reason === 'supplemental-excluded').length, 3);
  const video = normalized(fixture('inferred-video.json'));
  assert.deepEqual(video.filter(f => !f.supplemental).map(f => f.fileName).sort(), ['synthetic_course_part_1.mp4', 'synthetic_course_part_2.mp4']);
  assert.ok(video.every(f => !f.aggregate) && video.find(f => f.fileName.endsWith('code.zip')).supplemental, 'code files are companions');
});

test('audio archives use the media format they name and HB\'s audio order; ambiguous archives stay ZIP', () => {
  assert.equal(archiveMediaFormat('Synthetic_Soundtrack_MP3.zip'), 'mp3');
  assert.equal(archiveMediaFormat('Synthetic SFX Pack (WAV).zip'), 'wav');
  assert.equal(archiveMediaFormat('Synthetic_Loops.zip'), null);
  assert.equal(archiveMediaFormat('Synthetic_MP3_and_WAV.zip'), null, 'two formats named: not reliable');
  assert.equal(archiveMediaFormat('Mp3Gain_Tutorial.zip'), null, 'a word that merely contains a format');
  const files = normalized(fixture('inferred-audio.json'));
  const soundtrack = files.filter(f => f.itemTitle === 'Synthetic Soundtrack');
  assert.deepEqual(soundtrack.map(f => [f.contentType, f.format, f.fileName.split('.').at(-1)]).sort(), [['audio', 'mp3', 'zip'], ['audio', 'wav', 'zip']]);
  const plan = planOf([fixture('inferred-audio.json')]);
  assert.deepEqual(names(included(plan)), ['Synthetic_Loops.zip', 'Synthetic_SFX_Pack_WAV.zip', 'Synthetic_Soundtrack_MP3.zip', 'synthetic_audiobook.mp3'],
    'one format of the soundtrack; the only archive of a pack is kept; audiobook MP3 before M4B');
  assert.ok(plan.excluded.some(x => x.file.fileName === 'Synthetic_Soundtrack_WAV.zip' && x.reason === 'format-not-selected'));
  assert.ok(files.every(f => !f.supplemental && !f.aggregate), 'audio archives are content, not supplements');
  assert.ok(pathsFor([fixture('inferred-audio.json')]).get(soundtrack[0].fileKey).startsWith('Fanatical Library/Mixed media/Synthetic Audio Bundle/'), 'audio with an audiobook is mixed media');
  const purchase = {purchaseId: 'p-audio', title: 'Synthetic Audio Pack', purchasedAt: null, itemKinds: {audio: 1}};
  assert.equal(P.purchasePaths({files: [soundtrack[0]], purchase, policy: ORG, folder: P.bundleFolder(purchase, ORG)}).paths.get(soundtrack[0].fileKey),
    'Fanatical Library/Audio/Synthetic Audio Pack/Synthetic_Soundtrack_MP3.zip');
  assert.equal(P.TYPE_FOLDERS.audio, 'Audio');
});

test('missing or malformed metadata keeps HB semantics: no checksum, unknown size, empty files shown not planned', () => {
  const files = normalized(fixture('synthetic-metadata-anomalies.json')), by = n => files.find(f => f.fileName === n);
  assert.deepEqual(by('no_checksum.pdf').checksums, {}); assert.equal(D.signature(by('no_checksum.pdf')), 'size:1000', 'size-only identity');
  assert.deepEqual(by('bad_checksum.pdf').checksums, {});
  assert.equal(by('no_size.epub').expectedSize, null); assert.match(D.signature(by('no_size.epub')), /^md5:/u);
  assert.equal(by('no_format.pdf').format, 'pdf', 'the file extension stands in for a missing format');
  assert.equal(by('unprefixed.pdf').fileName, 'unprefixed.pdf'); assert.equal(by('nested.pdf').fileName, 'nested.pdf', 'directories in a provider path are not used');
  assert.equal(by('synthetic_kindle.mobi').format, 'mobi');
  const plan = planOf([fixture('synthetic-metadata-anomalies.json')], {policy: {mode: 'all'}});
  assert.ok(plan.excluded.some(x => x.file.fileName === 'empty.epub' && x.reason === 'provider-empty-file'));
  assert.equal(plan.summary.unknownSize, 1);
});

test('provider changes: re-upload, rename, newly published checksum, removed and added files', () => {
  const before = normalized(fixture('synthetic-version-before.json')), after = normalized(fixture('synthetic-version-after.json'));
  const record = f => ({signature: D.signature(f), intendedName: f.fileName, expectedSize: f.expectedSize});
  const old = new Map(before.map(f => [f.providerRef.fileId, f]));
  const change = Object.fromEntries(after.map(f => [f.fileName, old.has(f.providerRef.fileId) ? D.providerChange(record(old.get(f.providerRef.fileId)), f) : 'new-file']));
  assert.deepEqual(change, {'versioned.pdf': 'content-changed', 'versioned_2nd_edition.epub': 'renamed', 'versioned_extra.pdf': 'checksum-added', 'versioned_new_chapter.epub': 'new-file'});
  assert.equal(after.find(f => f.fileName === 'versioned.pdf').fileKey, before.find(f => f.fileName === 'versioned.pdf').fileKey, 'identity survives a re-upload');
  assert.ok(!after.some(f => f.fileName === 'versioned_appendix.pdf'));
  const history = new Map(before.map(f => [f.fileKey, record(f)]));
  const statuses = Object.fromEntries(planOf([fixture('synthetic-version-after.json')], {history, policy: {mode: 'all'}}).entries.map(e => [e.file.fileName, e.status]));
  assert.equal(statuses['versioned.pdf'], 'changed-since-download');
  assert.equal(statuses['versioned_2nd_edition.epub'], 'completed-before', 'a rename is not a content change');
});

// Backup recognition of historical purchase folders, intended coverage, recognized folder names and
// purchase dates for organization. Synthetic data only.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {load, copy, ACCOUNT} from './download-fixture.mjs';

const B = load(['download-backup.js']).LibraryDownloadBackup;
const altered = (file, from, to) => { const s = fs.readFileSync(new URL('../src/' + file, import.meta.url), 'utf8'); assert.equal(s.split(from).length, 2, 'negative-control anchor: ' + from); return load([], {}, {[file]: s.replace(from, () => to)}).LibraryDownloadBackup; };
const local = (path, size) => ({path, size, lastModified: 1});
// A provider file with its expected path under the reference layout; folderAt: the purchase folder's index.
const pf = (key, purchaseId, folder, name, size, {md5 = key.padEnd(32, '0'), wanted = true, contentType = 'comic', category = 'Books/Comics'} = {}) => {
  const path = `Humble Library/${category}/${folder}/${name}`;
  return {fileKey: key, purchaseId, contentType, fileName: name, expectedSize: size, checksums: {md5, sha1: null}, wanted, paths: [{layout: 'reference', path, folderAt: path.split('/').indexOf(folder)}], names: []};
};
const states = r => Object.fromEntries([...r.results].map(([k, x]) => [k, x.state]));

test('a purchase folder is recognized whatever its date prefix: dated, another date, legacy 000000_ or none', () => {
  for (const [expected, found] of [['AstroCity', '261028_AstroCity'], ['AstroCity', '000000_AstroCity'], ['200101_AstroCity', '261028_AstroCity'], ['261028_AstroCity', 'AstroCity'], ['261028_AstroCity', '20261028_AstroCity'], ['261028_AstroCity', '2026-10-28_AstroCity']]) {
    const files = [pf('a', 'p1', expected, 'astro1.cbz', 100), pf('b', 'p1', expected, 'astro2.cbz', 200)];
    const r = B.match(B.buildIndex([local(`Backup/Books/Comics/${found}/astro1.cbz`, 100), local(`Backup/Books/Comics/${found}/astro2.cbz`, 200)]), files);
    assert.deepEqual(copy(states(r)), {a: 'located', b: 'located'}, expected + ' vs ' + found);
    assert.equal(r.scope?.layout, 'reference'); assert.equal(r.results.get('a').chosen.folder.name, found);
    assert.equal(r.results.get('a').chosen.exact, expected.toLowerCase() === found.toLowerCase());
  }
  // A file name keeps its digits: 261028_a.cbz is not a.cbz.
  const r = B.match(B.buildIndex([local('Backup/Books/Comics/AstroCity/261028_astro1.cbz', 100)]), [pf('a', 'p1', 'AstroCity', 'astro1.cbz', 100)]);
  assert.notEqual(r.results.get('a').state, 'located');
});
test('negative control: comparing folders with their dates, an undated or differently dated folder is not recognized', () => {
  const broken = altered('download-backup.js', "const folderKey = s => norm(s).replace(DATED, '');", 'const folderKey = s => norm(s);');
  const files = [pf('a', 'p1', 'AstroCity', 'astro1.cbz', 100), pf('b', 'p1', 'AstroCity', 'astro2.cbz', 200)];
  const r = broken.match(broken.buildIndex([local('Backup/Books/Comics/261028_AstroCity/astro1.cbz', 100), local('Backup/Books/Comics/261028_AstroCity/astro2.cbz', 200)]), files);
  assert.deepEqual(copy(states(r)), {a: 'probable', b: 'probable'});
});
test('repeated purchases of one bundle stay ambiguous unless exactly one dated folder matches each', () => {
  // Same name, same contents: two purchases expect the same file in folders that differ only by date.
  const two = (da, db) => [pf('a', 'p1', da, 'issue1.cbz', 100, {md5: 'f'.repeat(32)}), pf('b', 'p2', db, 'issue1.cbz', 100, {md5: 'f'.repeat(32)})];
  // One local copy, dates unknown: either purchase could own it.
  let r = B.match(B.buildIndex([local('Backup/Books/Comics/261028_Valiant/issue1.cbz', 100)]), two('Valiant', 'Valiant_ab12cd'.replace('_ab12cd', '')));
  assert.deepEqual(copy(states(r)), {a: 'ambiguous', b: 'ambiguous'});
  // Two local folders with the purchases' own dates: each is its purchase's copy.
  const both = [local('Backup/Books/Comics/200101_Valiant/issue1.cbz', 100), local('Backup/Books/Comics/210101_Valiant/issue1.cbz', 100)];
  r = B.match(B.buildIndex(both), two('200101_Valiant', '210101_Valiant'));
  assert.deepEqual(copy(states(r)), {a: 'located', b: 'located'});
  assert.equal(r.results.get('a').chosen.entry.path, 'Backup/Books/Comics/200101_Valiant/issue1.cbz');
  assert.equal(r.results.get('b').chosen.entry.path, 'Backup/Books/Comics/210101_Valiant/issue1.cbz');
  // Two local folders whose dates match neither purchase: still ambiguous, never guessed.
  r = B.match(B.buildIndex([local('Backup/Books/Comics/190101_Valiant/issue1.cbz', 100), local('Backup/Books/Comics/190202_Valiant/issue1.cbz', 100)]), two('200101_Valiant', '210101_Valiant'));
  assert.deepEqual(copy(states(r)), {a: 'ambiguous', b: 'ambiguous'});
  // Negative control: without the date preference, the dated folders would be ambiguous too.
  const broken = altered('download-backup.js', "(['path', 'path-renamed'].includes(c.rank) && !c.exact ? 0.5 : 0)", '0');
  r = broken.match(broken.buildIndex(both), two('200101_Valiant', '210101_Valiant'));
  assert.deepEqual(copy(states(r)), {a: 'ambiguous', b: 'ambiguous'});
});
test('identical contents in another purchase’s folder are equivalent content, not this purchase’s copy', () => {
  const md5 = 'e'.repeat(32), files = [pf('a', 'p1', 'BundleA', 'shared.pdf', 500, {md5}), pf('b', 'p2', 'BundleB', 'shared.pdf', 500, {md5})];
  const r = B.match(B.buildIndex([local('Backup/Books/Comics/BundleA/shared.pdf', 500)]), files);
  assert.equal(r.results.get('a').state, 'located');
  assert.notEqual(r.results.get('b').state, 'located');
  assert.equal(r.results.get('b').equivalentContent?.fileKey, 'a');
});

test('nothing is missing until the person confirms what the folder should contain', () => {
  const files = [pf('a', 'p1', 'BundleA', 'a1.cbz', 100), pf('b', 'p1', 'BundleA', 'a2.cbz', 200), pf('c', 'p2', 'BundleB', 'b1.epub', 300, {contentType: 'book'}), pf('d', 'p3', 'BundleC', 'c1.pdf', 400, {wanted: false}),
    pf('e', 'p3', 'BundleC', 'empty.pdf', 0)];
  const r = B.match(B.buildIndex([local('Backup/Books/Comics/BundleA/a1.cbz', 100), local('Backup/Books/Comics/BundleC/x.txt', 1), local('Backup/Books/Comics/BundleZ/z.cbz', 9), local('Backup/Books/Comics/BundleA/zz.cbz', 9)]), files);
  // Matching alone finds the recognized place and the files absent from it.
  assert.equal(r.scope?.prefix, '');
  const rows = [...r.results.values()].map(x => ({fileKey: x.file.fileKey, purchaseId: x.file.purchaseId, contentType: x.file.contentType, wanted: x.file.wanted, expectedSize: x.file.expectedSize, state: x.state, reason: x.reason}));
  assert.deepEqual(rows.filter(x => x.state === 'missing').map(x => x.fileKey), ['b', 'c', 'd', 'e']);
  const missing = c => B.applyCoverage(rows, c).filter(x => x.state === 'missing').map(x => x.fileKey);
  assert.deepEqual(missing(undefined), [], 'default: some of the library, extent unknown');
  assert.deepEqual(missing({mode: 'partial'}), []);
  assert.deepEqual(missing({mode: 'complete'}), ['b', 'c'], 'preferred formats only; an empty provider file is never missing');
  assert.deepEqual(missing({mode: 'complete', formats: 'all'}), ['b', 'c', 'd']);
  assert.deepEqual(missing({mode: 'categories', categories: ['book']}), ['c']);
  assert.deepEqual(missing({mode: 'categories', categories: []}), [], 'no category chosen is partial');
  assert.deepEqual(missing({mode: 'purchases'}), ['b'], 'only purchases with a file found here');
  const covered = B.applyCoverage(rows, {mode: 'complete'});
  assert(covered.filter(x => x.state === 'missing').every(x => x.coverage === 'confirmed'));
  assert.equal(covered.find(x => x.fileKey === 'e').reason, 'provider-empty-file');
  assert.equal(B.applyCoverage(rows, {}).find(x => x.fileKey === 'c').reason, 'outside-confirmed-coverage');
  assert.deepEqual(copy(B.normalizeCoverage({mode: 'bogus'})), {mode: 'partial', categories: [], formats: 'preferred'});
});

test('recognized purchase folders: one folder per purchase, used by no other purchase', () => {
  const row = (purchaseId, name, parent = 'Backup/Books/Comics', extra = {}) => ({purchaseId, state: 'located', match: 'expected-path', folder: {name, parent}, layout: 'reference', ...extra});
  const found = B.recognizedFolders([row('p1', '261028_AstroCity'), row('p1', '261028_AstroCity'), row('p2', 'Valiant'), row('p3', 'Valiant'), row('p4', 'X'), row('p4', 'Y'),
    row('p5', 'Solo', 'Backup/Books/Comics', {state: 'probable'}), row('p6', 'Six'), {purchaseId: 'p6', state: 'located', match: 'expected-path', folder: null, layout: 'reference'}]);
  assert.deepEqual(copy(found), [{purchaseId: 'p1', folder: '261028_AstroCity', parent: 'Backup/Books/Comics', layout: 'reference', files: 2}]);
});

// ------------------------------------------------------------ purchase dates for organization
// Each Fanatical purchase carries its own order's date, saved with the purchase: no historical
// reconciliation is needed, and repeat purchases of one bundle are told apart by their dates.
const FAN = load(['download-paths.js', 'download-core.js', 'download-fanatical.js']), F = FAN.FanaticalDownloads, P = FAN.LibraryDownloadPaths;
const {savedState} = await import('./download-fanatical-harness.mjs'), {fixture} = await import('./download-fanatical-reference.mjs');
const X1 = fixture('scenario-repeat-bundle-x-first.json'), X2 = fixture('scenario-repeat-bundle-x-second.json');
const datesOf = inv => inv.purchases.map(p => [p.title, p.purchasedAt]);
const folders = (inv, preset) => copy(inv.purchases.map(p => P.bundleFolder(p, P.normalizeOrganization({preset, root: F.ROOT}))));

test('a Fanatical purchase takes its own order date, for folder names only as a dated preset asks', () => {
  const inv = F.inventory(savedState([X1]));
  assert.deepEqual(copy(datesOf(inv)), [['Synthetic Bundle X', '2026-01-10T12:00:00.000Z']]);
  assert.deepEqual(folders(inv, 'compact-dated'), ['260110_SyntheticBundleX']);
  assert.deepEqual(folders(inv, 'hb-default'), ['Synthetic Bundle X'], 'the default layout is undated');
});
test('repeat purchases of one bundle: each has its own order date, so dated folders tell them apart', () => {
  const inv = F.inventory(savedState([X1, X2]));
  assert.deepEqual(copy(datesOf(inv)).map(d => d[1]).sort(), ['2026-01-10T12:00:00.000Z', '2026-02-11T12:00:00.000Z']);
  assert.deepEqual(folders(inv, 'compact-dated').sort(), ['260110_SyntheticBundleX', '260211_SyntheticBundleX']);
  // Identical contents in two dated folders: each local copy belongs to the purchase whose date its folder has.
  const [a, b] = inv.purchases, md5 = 'e'.repeat(32), folderOf = p => P.bundleFolder(p, P.normalizeOrganization({preset: 'compact-dated', root: F.ROOT}));
  const files = [pf('a', a.purchaseId, folderOf(a), 'issue1.cbz', 100, {md5}), pf('b', b.purchaseId, folderOf(b), 'issue1.cbz', 100, {md5})];
  let r = B.match(B.buildIndex([local(`Backup/Books/Comics/${folderOf(a)}/issue1.cbz`, 100), local(`Backup/Books/Comics/${folderOf(b)}/issue1.cbz`, 100)]), files);
  assert.deepEqual(copy(states(r)), {a: 'located', b: 'located'});
  // An undated copy could belong to either purchase: ambiguous, never located or missing.
  r = B.match(B.buildIndex([local('Backup/Books/Comics/SyntheticBundleX/issue1.cbz', 100)]), files);
  assert.deepEqual(copy(states(r)), {a: 'ambiguous', b: 'ambiguous'});
});
test('a missing or unreadable order date gives no date, and no date means no prefix', () => {
  const state = savedState([X1]);
  for (const purchaseDate of [undefined, null, 'not a date', 20260110]) {
    const s = structuredClone(state); for (const i of s.fanaticalLibraryItems) for (const o of i.purchaseOrigins) o.purchaseDate = purchaseDate;
    const inv = F.inventory(s);
    assert.deepEqual(copy(datesOf(inv)), [['Synthetic Bundle X', null]], String(purchaseDate));
    assert.deepEqual(folders(inv, 'compact-dated'), ['SyntheticBundleX']);
  }
});
test('negative control: without the saved order date, dated folders would lose their dates', () => {
  const s = fs.readFileSync(new URL('../src/download-fanatical.js', import.meta.url), 'utf8'), from = "purchasedAt: typeof origin.purchaseDate === 'string' && Number.isFinite(Date.parse(origin.purchaseDate)) ? origin.purchaseDate : null";
  assert.equal(s.split(from).length, 2);
  const broken = load(['download-paths.js', 'download-core.js'], {}, {'download-fanatical.js': s.replace(from, 'purchasedAt: null')}).FanaticalDownloads;
  assert.deepEqual(folders(broken.inventory(savedState([X1, X2])), 'compact-dated'), ['SyntheticBundleX', 'SyntheticBundleX']);
});

// ------------------------------------------------------------ checksum-only recognition and shared content
const resolved = (r, digests) => Object.fromEntries([...r.results].map(([k, x]) => { const y = B.resolve(x, digests); return [k, [y.state, y.reason]]; }));
const digestsFor = (r, md5ByPath) => new Map([...new Set([...r.results.values()].flatMap(x => x.candidates.map(c => c.entry)))].filter(e => md5ByPath[e.path]).map(e => [e.id, {md5: md5ByPath[e.path]}]));
test('a full check identifies a renamed file by size and published checksum; a quick check does not', () => {
  const files = [pf('a', 'p1', 'AstroCity', 'astro1.cbz', 1234, {md5: 'a'.repeat(32)})];
  const index = B.buildIndex([local('Backup/My Comics/Astro City #1 (2026).cbz', 1234), local('Backup/Other/unrelated.cbz', 999)]);
  assert.equal(B.match(index, files).results.get('a').state, 'unknown', 'quick: an equal size proves nothing');
  const r = B.match(index, files, {bySize: true});
  assert.deepEqual([r.results.get('a').state, r.results.get('a').reason], ['needs-checksum', 'size-only']);
  assert.deepEqual(copy(resolved(r, digestsFor(r, {'Backup/My Comics/Astro City #1 (2026).cbz': 'a'.repeat(32)}))), {a: ['located', 'checksum-only']});
  // Another file of that size: not a damaged copy, just not this file.
  assert.deepEqual(copy(resolved(r, digestsFor(r, {'Backup/My Comics/Astro City #1 (2026).cbz': 'b'.repeat(32)}))), {a: ['unknown', 'scope-undetermined']});
});
test('checksum-only recognition: claimed files are never offered, every file of a size is a candidate once, and digests tell provider files apart', () => {
  const files = [pf('a', 'p1', 'AstroCity', 'astro1.cbz', 1234), pf('b', 'p1', 'AstroCity', 'astro2.cbz', 1234)];
  // The only local file of that size is astro2.cbz itself: it is never offered to astro1.
  let r = B.match(B.buildIndex([local('Backup/x/astro2.cbz', 1234)]), files, {bySize: true});
  assert.notEqual(r.results.get('a').reason, 'size-only');
  // Four local files of one size: all are candidates; the digest picks the right one.
  const many = [1, 2, 3, 4].map(i => local(`Backup/x/renamed${i}.cbz`, 777));
  r = B.match(B.buildIndex(many), [pf('c', 'p1', 'AstroCity', 'astro3.cbz', 777, {md5: 'd'.repeat(32)})], {bySize: true});
  assert.equal(r.results.get('c').candidates.length, 4);
  assert.deepEqual(copy(resolved(r, digestsFor(r, {'Backup/x/renamed3.cbz': 'd'.repeat(32), 'Backup/x/renamed1.cbz': 'e'.repeat(32)}))), {c: ['located', 'checksum-only']});
  // Two provider files of one size with different checksums: each gets its own local file.
  const two = [pf('x', 'p1', 'A', 'one.cbz', 555, {md5: '1'.repeat(32)}), pf('y', 'p2', 'B', 'two.cbz', 555, {md5: '2'.repeat(32)})];
  r = B.match(B.buildIndex([local('Backup/q/first.cbz', 555), local('Backup/q/second.cbz', 555)]), two, {bySize: true});
  const got = Object.fromEntries([...r.results].map(([k, x]) => { const y = B.resolve(x, digestsFor(r, {'Backup/q/first.cbz': '1'.repeat(32), 'Backup/q/second.cbz': '2'.repeat(32)})); return [k, [y.state, y.reason, y.chosen?.entry.path]]; }));
  assert.deepEqual(copy(got), {x: ['located', 'checksum-only', 'Backup/q/first.cbz'], y: ['located', 'checksum-only', 'Backup/q/second.cbz']});
});
test('identical content of two purchases confirmed by checksum stays ambiguous: neither purchase owns the copy', () => {
  const md5 = 'c'.repeat(32), files = [pf('a', 'p1', '200101_ValiantFree', 'xo1.cbz', 500, {md5}), pf('b', 'p2', '210101_ValiantFree', 'xo1.cbz', 500, {md5})];
  const r = B.match(B.buildIndex([local('Backup/Elsewhere/xo1.cbz', 500)]), files);
  assert.deepEqual(copy(states(r)), {a: 'ambiguous', b: 'ambiguous'});
  assert.deepEqual(copy(resolved(r, digestsFor(r, {'Backup/Elsewhere/xo1.cbz': md5}))), {a: ['ambiguous', 'content-confirmed-shared'], b: ['ambiguous', 'content-confirmed-shared']});
  // Size-only: one renamed copy offered to two provider files with the same content.
  const r2 = B.match(B.buildIndex([local('Backup/Elsewhere/renamed.cbz', 500)]), [pf('c', 'p1', 'A', 'one.cbz', 500, {md5}), pf('d', 'p2', 'B', 'two.cbz', 500, {md5})], {bySize: true});
  assert.deepEqual(copy(resolved(r2, digestsFor(r2, {'Backup/Elsewhere/renamed.cbz': md5}))), {c: ['ambiguous', 'content-confirmed-shared'], d: ['ambiguous', 'content-confirmed-shared']});
  // Two local copies of one purchase's file: confirmed, and that purchase's own.
  const r3 = B.match(B.buildIndex([local('Backup/A/solo.cbz', 400), local('Backup/B/solo.cbz', 400)]), [pf('e', 'p3', 'Solo', 'solo.cbz', 400, {md5: 'e'.repeat(32)})]);
  assert.deepEqual(copy(resolved(r3, digestsFor(r3, {'Backup/A/solo.cbz': 'e'.repeat(32), 'Backup/B/solo.cbz': 'e'.repeat(32)}))), {e: ['located', 'name-and-size-elsewhere']});
});
test('negative control: without the shared-content rule, one copy would be assigned to both purchases', () => {
  const broken = altered('download-backup.js', 'const own = verified.filter(c => !r.shared?.has(c.entry.id));', 'const own = verified;');
  const md5 = 'c'.repeat(32), files = [pf('a', 'p1', '200101_ValiantFree', 'xo1.cbz', 500, {md5}), pf('b', 'p2', '210101_ValiantFree', 'xo1.cbz', 500, {md5})];
  const r = broken.match(broken.buildIndex([local('Backup/Elsewhere/xo1.cbz', 500)]), files);
  const out = Object.fromEntries([...r.results].map(([k, x]) => [k, broken.resolve(x, new Map([...new Set([...r.results.values()].flatMap(y => y.candidates.map(c => c.entry)))].map(e => [e.id, {md5}]))).state]));
  assert.deepEqual(copy(out), {a: 'located', b: 'located'});
});
test('an older version or another format of a file is named in the reason but never counts as the file', () => {
  const files = [pf('a', 'p1', 'TheBoys', 'theboys_vol8.cbz', 1000), pf('b', 'p1', 'TheBoys', 'electronics.pdf', 2000)];
  const r = B.match(B.buildIndex([local('Old/Comics/TheBoys/EPUB/theboys_vol8.epub', 900), local('Old/Books/electronics.pdf', 1999)]), files);
  assert.deepEqual(copy(Object.fromEntries([...r.results].map(([k, x]) => [k, [x.state, x.reason]]))), {a: ['unknown', 'other-format'], b: ['unknown', 'older-version']});
  // A full check does not read them either: they are never candidates.
  const full = B.match(B.buildIndex([local('Old/Comics/TheBoys/EPUB/theboys_vol8.epub', 900), local('Old/Books/electronics.pdf', 1999)]), files, {bySize: true});
  assert.deepEqual(copy([...full.results.values()].map(x => x.candidates.length)), [0, 0]);
});
test('a full check confirms a copy whose size differs from an out-of-date provider size by its checksum', () => {
  const md5 = '7'.repeat(32), files = [pf('a', 'p1', 'AstroCity', 'astro1.cbz', 1000, {md5})];
  const r = B.match(B.buildIndex([local('Backup/Books/Comics/AstroCity/astro1.cbz', 1010)]), files);
  assert.deepEqual([r.results.get('a').state, r.results.get('a').reason], ['mismatch', 'size-differs']);
  assert.deepEqual(copy(resolved(r, digestsFor(r, {'Backup/Books/Comics/AstroCity/astro1.cbz': md5}))), {a: ['located', 'provider-size-outdated']});
  assert.deepEqual(copy(resolved(r, digestsFor(r, {'Backup/Books/Comics/AstroCity/astro1.cbz': '8'.repeat(32)}))), {a: ['mismatch', 'checksum-differs']});
});

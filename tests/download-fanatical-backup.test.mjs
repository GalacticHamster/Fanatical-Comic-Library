// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 Galactic Hamster
// Backup verification, incremental plans and portable history with Fanatical data: the real background
// (download-background.js and the provider-neutral HB modules) after discovery has read synthetic
// Fanatical orders in a registered tab (tests/download-background-harness.mjs). HB's own rules are tested
// by the mirrored HB suites; these tests check that Fanatical's file facts reach them intact: purchase-
// scoped identities, repeat purchases, MD5 and size metadata, aggregate archives, audio containers,
// provider changes and account scoping. Synthetic data only; no network.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {settle} from './download-fixture.mjs';
import {fixture} from './download-fanatical-reference.mjs';
import {ACCOUNT, USER, OTHER_USER, digestOf, savedState} from './download-fanatical-harness.mjs';
import {background, fanaticalPage, checked, copy, ORDERS, LINK_HOST, ORDERS_URL, LIBRARY} from './download-background-harness.mjs';

const X1 = fixture('scenario-repeat-bundle-x-first.json'), X2 = fixture('scenario-repeat-bundle-x-second.json'), Y = fixture('scenario-repeat-in-bundle-y.json');
const BEFORE = fixture('synthetic-version-before.json'), AFTER = fixture('synthetic-version-after.json');
const ANOMALIES = fixture('synthetic-metadata-anomalies.json'), AUDIO = fixture('inferred-audio.json'), ARCHIVE = fixture('inferred-comic-editions-archive.json');
const ask = {expectedAccount: ACCOUNT};

async function ready(orders, options = {}) {
  const b = await background({orders, ...options});
  await checked(b);
  return b;
}
const purchaseIds = b => b.F.inventory(b.area.data).purchases.map(p => p.purchaseId);
const purchaseOf = (b, order) => b.F.inventory(b.area.data).purchases.filter(p => p.purchaseRef === b.F.inventory(savedState([order])).purchases[0].purchaseRef).map(p => p.purchaseId);
const newLocation = async (b, label = 'Drive', rootName = 'Backup') => (await b.request('backup-location-save', {label, rootName})).id;
async function expected(b, locationId) {
  const out = [];
  for (let page = 0, pages = 1; page < pages; page++) { const r = await b.request('backup-expected', {locationId, page, ...ask}); out.push(...r.files); pages = r.pages; }
  return copy(out);
}
// A local folder listing: the chosen files at a path under the selected folder (the library root's place).
const at = (path, size, root = 'Backup') => ({path: root + '/' + path.split('/').slice(1).join('/'), size, lastModified: 1700000000000});
const placed = (files, pick = () => true, path = f => f.paths[0].path) => files.filter(pick).map(f => at(path(f), f.expectedSize));
const match = (b, files, entries) => b.context.LibraryDownloadBackup.match(b.context.LibraryDownloadBackup.buildIndex(entries), files);
// Saved results as the Backup view sends them; md5: fileKey -> the digest the local copy was found to have.
function rows(result, md5 = {}) {
  return [...result.results.values()].filter(r => r.state !== 'unknown').map(r => {
    const f = r.file, local = md5[f.fileKey], published = f.checksums?.md5 ?? null;
    return {fileKey: f.fileKey, state: local && published && local !== published ? 'mismatch' : r.state, reason: r.reason, match: r.match ?? r.reason, relativePath: r.chosen?.entry.path ?? null,
      localSize: r.chosen?.entry.size ?? null, localModified: 1700000000000, size: r.chosen?.size ?? 'unknown', method: 'fresh',
      ...(local && published ? {checksum: {algorithm: 'md5', result: local === published ? 'match' : 'mismatch', expected: published}} : {})};
  });
}
const apply = (b, locationId, results, check = {id: 'check-' + Math.random().toString(16).slice(2), complete: true}) => b.request('backup-apply', {locationId, results, check, ...ask});
const plan = async (b, options = {}) => copy(await b.request('plan', {purchaseIds: purchaseIds(b), policy: {}, ...options, ...ask}));
const byName = (entries, purchaseId = null) => Object.fromEntries(entries.filter(e => !purchaseId || e.purchaseId === purchaseId).map(e => [e.fileName, e]));
async function completed(b, files) {
  const D = b.context.LibraryDownloads;
  await b.db.tx(['history'], 'readwrite', async t => {
    for (const f of files) await t.put('history', {accountId: ACCOUNT, fileKey: f.fileKey, purchaseId: f.purchaseId, intendedPath: f.paths?.[0]?.path ?? 'x/' + f.fileName, intendedName: f.fileName,
      actualName: f.fileName, completedAt: '2026-11-02T00:00:00.000Z', evidence: 'browser-reported-complete', sizeCheck: 'matches-expected', signature: D.signature(f), expectedSize: f.expectedSize});
  });
}

// ------------------------------------------------------------ purchase-scoped identity and repeat purchases
test('repeat purchases of one bundle are planned once by default; the same comic in another bundle stays its own file', async () => {
  const b = await ready([X1, X2, Y]);
  const [x1] = purchaseOf(b, X1), [x2] = purchaseOf(b, X2), [y] = purchaseOf(b, Y);
  const files = await expected(b, 'browser-downloads');
  const shared = files.filter(f => f.fileName === 'synthetic_shared_comic.cbz');
  assert.equal(shared.length, 3, 'one file per purchase occurrence');
  assert.equal(new Set(shared.map(f => f.fileKey)).size, 3);
  assert.equal(new Set(shared.map(f => f.checksums.md5)).size, 1, 'identical published content');
  const ordinary = await plan(b);
  assert.equal(ordinary.duplicatePurchases.length, 1, JSON.stringify(ordinary.duplicatePurchases));
  const [duplicate] = ordinary.duplicatePurchases;
  assert.deepEqual([duplicate.purchaseId, duplicate.representative].sort(), [x1, x2].sort(), 'only the identical bundle purchases are paired');
  assert.equal(duplicate.matchedFiles, 3); assert.deepEqual(copy(duplicate.checksums), {md5: 3, sha1: 0});
  assert.ok(ordinary.entries.filter(e => e.purchaseId === duplicate.purchaseId).every(e => !e.include && !e.selectable));
  assert.deepEqual(Object.keys(byName(ordinary.entries.filter(e => e.include), y)).sort(), ['synthetic_bundle_y_only.pdf', 'synthetic_shared_comic.cbz'], 'bundle Y keeps its own copy of the shared comic');
  const separate = await plan(b, {policy: {duplicatePurchases: 'separate'}});
  assert.equal(separate.entries.filter(e => e.include).length, 6, 'deliberate separate copies of both repeat purchases');
  assert.equal(new Set(separate.entries.filter(e => e.include).map(e => e.target)).size, 6, 'each with its own destination');
});

test('repeat purchases: the downloaded purchase is kept and receives a Fanatical re-upload; the other bundle keeps its own copy', async () => {
  const b = await ready([X1, X2, Y]);
  const [x1] = purchaseOf(b, X1), [x2] = purchaseOf(b, X2), [y] = purchaseOf(b, Y);
  // The downloaded purchase is the one an identifier order would not choose.
  const [first, downloaded] = [x1, x2].sort();
  const files = await expected(b, 'browser-downloads');
  await completed(b, files.filter(f => f.purchaseId === downloaded));
  // Fanatical replaces the shared comic in bundle X: both X purchases list the new version.
  await b.db.tx(['files'], 'readwrite', async t => {
    for (const f of files.filter(f => [x1, x2].includes(f.purchaseId) && f.fileName === 'synthetic_shared_comic.cbz')) {
      const row = await t.get('files', [ACCOUNT, f.fileKey]); await t.put('files', {...row, expectedSize: row.expectedSize + 11, checksums: {md5: 'c'.repeat(32)}});
    }
  });
  for (const options of [{}, {incremental: {include: ['new', 'updates']}}]) {
    const p = await plan(b, options);
    assert.equal(p.duplicatePurchases.length, 1, JSON.stringify(options));
    assert.deepEqual([p.duplicatePurchases[0].purchaseId, p.duplicatePurchases[0].representative], [first, downloaded], 'the downloaded purchase is kept: ' + JSON.stringify(options));
    const x = p.entries.filter(e => e.include && [x1, x2].includes(e.purchaseId));
    assert.deepEqual(x.map(e => [e.purchaseId, e.fileName]), [[downloaded, 'synthetic_shared_comic.cbz']], 'only the re-uploaded file, in the downloaded purchase: ' + JSON.stringify(options));
    assert.ok(p.entries.some(e => e.include && e.purchaseId === y && e.fileName === 'synthetic_shared_comic.cbz'), 'bundle Y keeps its own copy');
  }
});

test('negative control: without otherEntitlements on Fanatical purchases, identical repeat purchases would never be compared', async () => {
  const from = "items: [], otherEntitlements: 0 });";
  const b = await background({orders: [X1, X2], replace: {'download-fanatical.js': [from, 'items: [] });']}});
  await checked(b);
  assert.deepEqual((await plan(b)).duplicatePurchases, []);
});

test('a repeated bundle that includes a key product is never treated as identical', async () => {
  // A Steam key product inside both purchases (the observed shape): its contents are not described by downloadable files.
  const withKey = order => { const o = structuredClone(order); o.items[0].bundles[0].games.push({_id: '5f00000000000000000000fe', name: 'Synthetic Key Game', type: 'game', display_type: 'game', status: 'fulfilled', drm: {drm_free: false, steam: true}, downloads: []}); return o; };
  const b = await ready([withKey(X1), withKey(X2)]);
  const p = await plan(b);
  assert.deepEqual(p.duplicatePurchases, []);
  assert.equal(p.entries.filter(e => e.include).length, 4, 'both purchases are planned independently, two files each');
});

test('a complete backup of one bundle is not satisfied by identical content in another bundle’s folder', async () => {
  const b = await ready([X1, Y]);
  const [x1] = purchaseOf(b, X1), [y] = purchaseOf(b, Y), loc = await newLocation(b);
  const files = await expected(b, loc), wanted = files.filter(f => f.wanted);
  // Bundle X is complete in the folder; bundle Y has only its own file. Both comics' content is identical.
  const entries = placed(wanted, f => f.purchaseId === x1 || f.fileName === 'synthetic_bundle_y_only.pdf');
  const result = match(b, files, entries), md5 = Object.fromEntries(wanted.map(f => [f.fileKey, f.checksums.md5]));
  const sharedY = wanted.find(f => f.purchaseId === y && f.fileName === 'synthetic_shared_comic.cbz');
  assert.notEqual(result.results.get(sharedY.fileKey).state, 'located', 'X’s copy is never Y’s copy by name and size');
  await completed(b, wanted);
  await apply(b, loc, rows(result, md5));
  const update = await plan(b, {incremental: {locationId: loc, include: ['new', 'repair', 'replace', 'updates', 'retry']}});
  const yRows = byName(update.entries, y), xRows = byName(update.entries, x1);
  assert.equal(xRows['synthetic_shared_comic.cbz'].status, 'satisfied');
  assert.equal(yRows['synthetic_bundle_y_only.pdf'].status, 'satisfied');
  assert.notEqual(yRows['synthetic_shared_comic.cbz'].status, 'satisfied', 'bundle Y’s comic is not in the backup: ' + yRows['synthetic_shared_comic.cbz'].status);
  assert.ok(yRows['synthetic_shared_comic.cbz'].selectable, 'and it can be downloaded into bundle Y');
  // Even confirmed by checksum, identical content of two purchases stays shared, never assigned to either.
  const both = placed(wanted, f => f.purchaseId === x1);
  const sharedOnly = [{...both.find(e => e.path.endsWith('synthetic_shared_comic.cbz')), path: 'Backup/Comics/Loose/synthetic_shared_comic.cbz'}];
  const loose = match(b, files.filter(f => f.fileName === 'synthetic_shared_comic.cbz'), sharedOnly);
  for (const r of loose.results.values()) assert.notEqual(r.state, 'located', 'one loose copy belongs to no particular purchase');
});

// ------------------------------------------------------------ Fanatical MD5 and size metadata
test('Fanatical MD5 and size are verification evidence only when valid; size alone never verifies a checksum', async () => {
  const b = await ready([ANOMALIES]), loc = await newLocation(b);
  await b.request('policy-set', {formats: {mode: 'all'}, ...ask});
  const files = await expected(b, loc), by = Object.fromEntries(files.map(f => [f.fileName, f]));
  assert.deepEqual(by['no_checksum.pdf'].checksums, {md5: null, sha1: null}, 'no published checksum');
  assert.deepEqual(by['bad_checksum.pdf'].checksums, {md5: null, sha1: null}, 'a malformed checksum is dropped, not kept as evidence');
  assert.equal(by['no_size.epub'].expectedSize, null, 'an unknown size stays unknown');
  assert.match(by['unprefixed.pdf'].checksums.md5, /^[0-9a-f]{32}$/u);
  // The page claims checksum matches for every file. Only a published Fanatical checksum can be matched.
  const claim = f => ({fileKey: f.fileKey, state: 'located', reason: 'expected-path', match: 'expected-path', relativePath: 'Backup/x/' + f.fileName, localSize: f.expectedSize ?? 5, localModified: 1, size: f.expectedSize == null ? 'unknown' : 'match', method: 'fresh',
    checksum: {algorithm: 'md5', result: 'match', expected: f.checksums.md5 ?? 'a'.repeat(32)}});
  const names = ['no_checksum.pdf', 'bad_checksum.pdf', 'unprefixed.pdf', 'no_size.epub'];
  await apply(b, loc, names.map(n => claim(by[n])));
  const previous = Object.fromEntries((await expected(b, loc)).filter(f => names.includes(f.fileName)).map(f => [f.fileName, f.previous]));
  assert.equal(previous['no_checksum.pdf']?.checksum ?? null, null, 'no checksum recorded without a published one');
  assert.equal(previous['bad_checksum.pdf']?.checksum ?? null, null);
  assert.equal(previous['unprefixed.pdf'].checksum.result, 'match');
  assert.equal(previous['no_size.epub'].checksum.result, 'match', 'a valid checksum verifies even when the size is unknown');
  // Equal size alone: located with a matching size, but no checksum evidence.
  const sizeOnly = await newLocation(b, 'Size only');
  await apply(b, sizeOnly, [{...claim(by['unprefixed.pdf']), checksum: null}, {...claim(by['no_checksum.pdf']), checksum: null}]);
  const s = copy(await b.request('backup-summary', {locationId: sizeOnly, ...ask}));
  assert.equal(s.evidence.checksumVerified, 0, 'size matches are not checksum verification: ' + JSON.stringify(s.evidence));
  assert.equal(s.evidence.sizeMatched, 2);
  const verified = copy(await b.request('backup-summary', {locationId: loc, ...ask}));
  assert.equal(verified.evidence.checksumVerified, 2, JSON.stringify(verified.evidence));
});

test('negative control: a checksum claim without a published Fanatical checksum would be recorded without the comparison', async () => {
  const from = "if (r.checksum != null && !(current && ['match', 'mismatch'].includes(r.checksum.result) && typeof r.checksum.expected === 'string' && r.checksum.expected.toLowerCase() === current)) continue;";
  const b = await background({orders: [ANOMALIES], replace: {'download-background.js': [from, '']}});
  await checked(b);
  const loc = await newLocation(b), f = (await expected(b, loc)).find(x => x.fileName === 'no_checksum.pdf');
  await apply(b, loc, [{fileKey: f.fileKey, state: 'located', reason: 'expected-path', relativePath: 'Backup/x/no_checksum.pdf', localSize: 1000, localModified: 1, size: 'match', method: 'fresh', checksum: {algorithm: 'md5', result: 'match', expected: 'a'.repeat(32)}}]);
  assert.equal((await expected(b, loc)).find(x => x.fileKey === f.fileKey).previous?.checksum?.result, 'match', 'the comparison is what refuses it');
});

// ------------------------------------------------------------ changed provider metadata
test('after a verified backup, a re-uploaded file is a provider update; a rename or a newly published checksum is not', async () => {
  const b = await ready([BEFORE]), loc = await newLocation(b);
  await b.request('policy-set', {formats: {mode: 'all'}, ...ask});
  const before = await expected(b, loc), wanted = before.filter(f => f.wanted);
  assert.equal(wanted.length, 4, 'every format is wanted');
  await completed(b, wanted);
  await apply(b, loc, rows(match(b, before, placed(wanted)), Object.fromEntries(wanted.filter(f => f.checksums.md5).map(f => [f.fileKey, f.checksums.md5]))));
  assert.ok((await plan(b, {policy: {mode: 'all'}, incremental: {locationId: loc, include: ['new', 'updates']}})).entries.every(e => e.status === 'satisfied'));
  // Later, Fanatical lists the revised order: the same file IDs with new uploads, a rename and a new
  // checksum. (A worker reads it afresh; within one session an order read is reused for two minutes.)
  const later = await background({orders: [BEFORE], shared: b.shared, tabs: {7: {url: ORDERS_URL, page: fanaticalPage({orders: [AFTER]})}}});
  await checked(later);
  const after = byName((await plan(later, {policy: {mode: 'all'}, incremental: {locationId: loc, include: ['new', 'repair', 'replace', 'updates', 'retry']}})).entries);
  assert.equal(after['versioned.pdf'].status, 'changed', 'new size and checksum: a provider update');
  assert.ok(after['versioned.pdf'].include, 'updates are chosen when the person includes them');
  assert.equal(after['versioned_2nd_edition.epub'].status, 'satisfied', 'the same contents under a new name are not a change');
  assert.equal(after['versioned_extra.pdf'].status, 'satisfied', 'a checksum newly published for the same size is not a change');
  assert.ok(['not-recorded', 'newly-listed'].includes(after['versioned_new_chapter.epub'].status), after['versioned_new_chapter.epub'].status);
  assert.equal(after['versioned_appendix.pdf'], undefined, 'a removed file is no longer planned');
  // The earlier checksum match describes the old upload: it is not verification of the new one.
  const s = copy(await later.request('backup-summary', {locationId: loc, ...ask}));
  assert.ok(s.categories.changed >= 1, JSON.stringify(s.categories));
});

// ------------------------------------------------------------ archives, audio containers and formats
test('archives and audio containers are recognized by their own names; format preferences decide what a backup must hold', async () => {
  const b = await ready([ARCHIVE, AUDIO]), loc = await newLocation(b);
  const files = await expected(b, loc), by = Object.fromEntries(files.map(f => [f.fileName, f]));
  assert.equal(by['synthetic_series_all_issues_cbz.zip'].wanted, false, 'an archive of all editions is not wanted by default');
  assert.equal(by['synthetic_series_issue_1.cbz'].wanted, true);
  assert.equal(by['synthetic_series_issue_2.cbz'].wanted, true);
  assert.equal(by['synthetic_series_issue_1.pdf'].wanted, false, 'CBZ before PDF for comics');
  assert.equal(by['Synthetic_Soundtrack_MP3.zip'].wanted, true); assert.equal(by['Synthetic_Soundtrack_WAV.zip'].wanted, false, 'one soundtrack format by preference');
  assert.equal(by['synthetic_audiobook.mp3'].wanted, true); assert.equal(by['synthetic_audiobook.m4b'].wanted, false);
  // The archive in the folder does not stand in for the issues inside it, and the issues do not stand in for it.
  const entries = placed(files, f => ['synthetic_series_all_issues_cbz.zip', 'synthetic_series_issue_2.cbz', 'Synthetic_Soundtrack_MP3.zip'].includes(f.fileName));
  const result = match(b, files, entries), state = n => result.results.get(by[n].fileKey).state;
  assert.equal(state('synthetic_series_all_issues_cbz.zip'), 'located');
  assert.equal(state('synthetic_series_issue_2.cbz'), 'located');
  assert.notEqual(state('synthetic_series_issue_1.cbz'), 'located');
  assert.equal(state('Synthetic_Soundtrack_MP3.zip'), 'located', 'the audio container at its expected place');
  assert.notEqual(state('Synthetic_Soundtrack_WAV.zip'), 'located', 'the MP3 container is not the WAV one');
  // A same-stem file in another format is another file, never this one.
  const other = match(b, files, [at(by['synthetic_series_issue_1.cbz'].paths[0].path.replace(/\.cbz$/u, '.cbr'), by['synthetic_series_issue_1.cbz'].expectedSize)]);
  assert.notEqual(other.results.get(by['synthetic_series_issue_1.cbz'].fileKey).state, 'located');
  // Choosing every format, or including archives, changes what the backup must contain.
  await b.request('policy-set', {formats: {mode: 'all'}, ...ask});
  const all = Object.fromEntries((await expected(b, loc)).map(f => [f.fileName, f.wanted]));
  assert.equal(all['Synthetic_Soundtrack_WAV.zip'], true); assert.equal(all['synthetic_audiobook.m4b'], true);
  assert.equal(all['synthetic_series_all_issues_cbz.zip'], false, 'every format still excludes archives');
});

// ------------------------------------------------------------ folder organization policies
test('existing files are recognized under every organization preset, and under a custom layout once it is saved', async () => {
  const b = await ready(ORDERS), policy = copy(await b.request('policy')), loc = await newLocation(b);
  const targets = async organization => byName((await plan(b, {policy: {mode: 'all'}, organization})).entries);
  const located = async (organization, label) => {
    const t = await targets(organization), files = await expected(b, loc);
    const result = match(b, files, files.filter(f => f.wanted).map(f => at(t[f.fileName].target, f.expectedSize)));
    const states = files.filter(f => f.wanted).map(f => result.results.get(f.fileKey).state);
    return {label, located: states.filter(s => s === 'located').length, of: states.length};
  };
  for (const preset of Object.keys(policy.presets)) {
    const r = await located({preset}, preset);
    assert.equal(r.located, r.of, `files organized by the ${preset} preset are recognized under the saved default: ${JSON.stringify(r)}`);
  }
  for (const layout of ['bundle', 'year-type-bundle', 'type-bundle-title', 'type']) {
    const organization = {layout, root: 'Fanatical Library'}, unsaved = await located(organization, layout);
    await b.request('policy-set', {organization, ...ask});
    const saved = await located(organization, layout);
    assert.equal(saved.located, saved.of, `a saved ${layout} layout is recognized: ${JSON.stringify([unsaved, saved])}`);
    await b.request('policy-set', {organization: {preset: 'hb-default'}, ...ask});
  }
});

// ------------------------------------------------------------ explicit acceptance, coverage and repairs
test('keeping an inspected copy that differs is the person’s decision, kept apart from verification', async () => {
  const b = await ready(ORDERS), loc = await newLocation(b);
  const files = (await expected(b, loc)).filter(f => f.wanted), f = files.find(x => x.fileName === 'synthetic_comic_2.cbz');
  const D = b.context.LibraryDownloads, digest = {algorithm: 'md5', value: 'c'.repeat(32)};
  const evidence = (extra = {}) => ({fileKey: f.fileKey, state: 'mismatch', reason: 'expected-path', match: 'expected-path', relativePath: at(f.paths[0].path, f.expectedSize).path, localSize: f.expectedSize, localModified: 1700000000000,
    size: 'match', method: 'fresh', providerVersion: D.advertisedVersion(f), checksum: {algorithm: 'md5', result: 'mismatch', expected: f.checksums.md5}, observedChecksum: digest, ...extra});
  const status = async () => byName((await plan(b, {incremental: {locationId: loc, include: ['replace']}})).entries)[f.fileName];
  await apply(b, loc, [evidence()]);
  assert.equal((await status()).status, 'differs', 'same size, different contents: a full check found it');
  await apply(b, loc, [evidence({keepInspected: true})]);
  const kept = await status();
  assert.deepEqual([kept.status, kept.include, kept.selectable], ['accepted-copy', false, true]);
  const s = copy(await b.request('backup-summary', {locationId: loc, ...ask}));
  assert.equal(s.evidence.checksumVerified, 0, 'acceptance is not provider verification: ' + JSON.stringify(s));
  const saved = (await expected(b, loc)).find(x => x.fileKey === f.fileKey).previous;
  assert.equal(saved.checksum.result, 'mismatch', 'the provider comparison stays recorded beside the decision');
  assert.ok(saved.acceptedCopy?.acceptedAt || saved.acceptedCopy?.userAcceptedAt || saved.acceptedCopy, JSON.stringify(saved));
  // A changed Fanatical file ends the acceptance; the person decides again.
  await b.db.tx(['files'], 'readwrite', async t => { const row = await t.get('files', [ACCOUNT, f.fileKey]); await t.put('files', {...row, checksums: {md5: 'e'.repeat(32)}}); });
  assert.notEqual((await status()).status, 'accepted-copy', 'acceptance belongs to the version it was given for');
});

test('an incremental plan repairs missing files and retries failed ones only within confirmed coverage', async () => {
  const b = await ready(ORDERS), loc = await newLocation(b);
  const files = (await expected(b, loc)).filter(f => f.wanted), [kept, lost, failed] = files;
  await completed(b, [kept, lost]);
  await b.db.tx(['queue'], 'readwrite', t => t.put('queue', {id: 'q-failed', accountId: ACCOUNT, fileKey: failed.fileKey, state: 'failed', seq: 1, sessionId: 's', file: failed, downloadId: null}));
  // Not confirmed: a missing file stays unconfirmed, never a repair.
  await apply(b, loc, [{fileKey: kept.fileKey, state: 'located', reason: 'expected-path', relativePath: at(kept.paths[0].path, 1).path, localSize: kept.expectedSize, localModified: 1, size: 'match'}, {fileKey: lost.fileKey, state: 'missing'}]);
  let p = byName((await plan(b, {incremental: {locationId: loc, include: ['repair', 'retry']}})).entries);
  assert.deepEqual([p[lost.fileName].status, p[lost.fileName].include], ['needs-verification', false]);
  assert.deepEqual([p[failed.fileName].status, p[failed.fileName].include], ['failed-before', true]);
  await apply(b, loc, [{fileKey: lost.fileKey, state: 'missing', coverage: 'confirmed'}], {id: 'confirmed', complete: true, coverage: {mode: 'complete', formats: 'preferred'}});
  p = byName((await plan(b, {incremental: {locationId: loc, include: ['repair', 'retry']}})).entries);
  assert.deepEqual([p[lost.fileName].status, p[lost.fileName].include, p[lost.fileName].newCopy], ['missing', true, true]);
  assert.deepEqual([p[kept.fileName].status, p[kept.fileName].selectable], ['satisfied', false]);
});

// ------------------------------------------------------------ portable history
test('portable history: Fanatical-scoped, without links, credentials, order references or local paths', async () => {
  const b = await background({links: true}); await checked(b);
  const ids = purchaseIds(b), p = await plan(b), chosen = p.entries.filter(e => e.include);
  await b.request('enqueue', {purchaseIds: ids, policy: {}, fileKeys: chosen.map(e => e.fileKey), stamp: p.stamp, ...ask});
  const size = new Map(chosen.map(e => [e.fileName, e.expectedSize]));
  for (let i = 0; i < 1600 && (await b.request('history')).length < chosen.length; i++) {
    for (const [id, d] of b.downloads.items) if (d.state === 'in_progress') await b.engine.changed(b.downloads.finish(id, size.get(decodeURIComponent(new URL(d.url).pathname.split('/').at(-1)).replace(/^[0-9a-f]{32}\./u, ''))));
    await new Promise(r => setTimeout(r, 25));
  }
  const history = copy(await b.request('history'));
  assert.equal(history.length, chosen.length);
  const loc = await newLocation(b, 'Archive drive');
  const files = await expected(b, loc);
  await apply(b, loc, rows(match(b, files, placed(files.filter(f => f.wanted))), Object.fromEntries(files.map(f => [f.fileKey, f.checksums.md5]))));
  const {manifest} = await b.request('history-export', ask), text = JSON.stringify(manifest);
  assert.equal(manifest.provider, 'fanatical'); assert.equal(manifest.format, 'library-download-history');
  assert.match(manifest.account.digest, /^[0-9a-f]{64}$/u);
  assert.equal(manifest.records.length, chosen.length);
  // Order IDs, and the IDs of Fanatical's download entries and files (product and bundle IDs are catalog
  // identifiers, part of the file and purchase identities).
  const orderIds = ORDERS.map(o => o._id), fileIds = ORDERS.flatMap(o => o.items.flatMap(i => [...(i.bundles ?? []).flatMap(x => x.games), i]).flatMap(p => (p.downloads ?? []).flatMap(d => [d._id, ...d.files.map(f => f._id)])));
  assert.ok(fileIds.length > 8);
  for (const secret of [USER, digestOf(USER), ACCOUNT, LINK_HOST, 'SYNTHETIC-SECRET', 'Signature', 'Expires', 'token', 'C:\\', 'tester', 'Downloads\\', 'downloadId', 'purchaseRef', ...orderIds, ...fileIds])
    assert.ok(!text.includes(secret), 'the history file contains ' + secret);
  for (const r of manifest.records) assert.ok(!r.intendedPath || !/^([a-z]:|\/|\\)/iu.test(r.intendedPath), r.intendedPath);
  assert.ok(manifest.records.some(r => r.verifications?.some(v => v.location === 'Archive drive' && v.checksum?.result === 'match')), 'verifications are exported per labelled location');
  // The same account in another installation imports it once; it never authorizes or starts anything.
  const other = await ready(ORDERS), text2 = JSON.stringify(manifest);
  const preview = copy(await other.request('history-import', {text: text2, ...ask}));
  assert.deepEqual([preview.association, preview.source], ['same-account', 'other-installation']);
  const applied = copy(await other.request('history-import', {text: text2, apply: true, ...ask}));
  assert.equal(applied.applied, chosen.length);
  assert.equal(copy(await other.request('history-import', {text: text2, ...ask})).counts.accepted, 0, 'importing again changes nothing');
  const statuses = async trustImported => Object.values(byName((await plan(other, {incremental: {include: ['new'], trustImported}})).entries)).filter(e => chosen.some(c => c.fileKey === e.fileKey)).map(e => e.status);
  assert.ok((await statuses(false)).every(s => s === 'needs-verification'));
  assert.ok((await statuses(true)).every(s => s === 'satisfied-imported'));
  const located = byName((await plan(other, {incremental: {locationId: await newLocation(other), include: ['new', 'repair']}})).entries);
  assert.ok(chosen.every(c => located[c.fileName].status !== 'satisfied'), 'imported history never makes a file present in a checked folder');
  assert.equal(other.downloads.calls.filter(c => c.op === 'download').length, 0, 'nothing was started');
  for (const [k, v] of Object.entries(LIBRARY)) assert.deepEqual(other.area.data[k], v, 'library record unchanged: ' + k);
});

test('portable history belongs to one Fanatical account and to Fanatical: another account or provider is refused', async () => {
  const b = await ready(ORDERS);
  await completed(b, (await expected(b, 'browser-downloads')).filter(f => f.wanted));
  const {manifest} = await b.request('history-export', ask);
  assert.ok(manifest.records.length >= 8);
  // Another Fanatical account associated with the same saved account.
  const tabs = {7: {url: ORDERS_URL, page: fanaticalPage({user: OTHER_USER})}}, area = {...savedState(ORDERS)};
  const stranger = await background({tabs, state: area}); await checked(stranger);
  assert.notEqual(stranger.area.data.fanaticalDownloadAccounts?.[ACCOUNT]?.digest, b.area.data.fanaticalDownloadAccounts[ACCOUNT].digest, 'another provider account');
  const preview = copy(await stranger.request('history-import', {text: JSON.stringify(manifest), ...ask}));
  assert.equal(preview.association, 'other-account');
  assert.equal(preview.overlap.agree, manifest.records.length, 'the same files, sizes and checksums: customers of a bundle receive identical files');
  await assert.rejects(stranger.request('history-import', {text: JSON.stringify(manifest), apply: true, confirmAssociation: true, ...ask}), /another Fanatical account/u);
  assert.equal(stranger.db.snapshot().imports?.length ?? 0, 0);
  // A Humble Library history, even naming this account's digest, is not Fanatical history.
  const humble = {...manifest, provider: 'humble', records: manifest.records.map(r => ({...r, fileKey: 'humble:' + r.fileKey.split(':').slice(1).join(':')}))};
  assert.deepEqual(copy(await b.request('history-import', {text: JSON.stringify(humble), apply: true, ...ask})), {ok: false, error: 'other-provider'});
  // A library backup is not download history.
  assert.deepEqual(copy(await b.request('history-import', {text: JSON.stringify({version: 2, fanaticalLibraryItems: []}), apply: true, ...ask})), {ok: false, error: 'not-a-history-file'});
  assert.equal(b.db.snapshot().imports?.length ?? 0, 0, 'nothing was imported');
});

test('backup results and history are scoped to the saved account', async () => {
  const b = await ready(ORDERS), loc = await newLocation(b);
  const files = (await expected(b, loc)).filter(f => f.wanted);
  await apply(b, loc, rows(match(b, files, placed(files)), Object.fromEntries(files.map(f => [f.fileKey, f.checksums.md5]))));
  assert.equal(copy(await b.request('backup-summary', {locationId: loc, ...ask})).evidence.checksumVerified, files.length);
  await b.area.set({fanaticalAccountId: '99999999-8888-4777-8666-555555555555'});
  await assert.rejects(b.request('backup-apply', {locationId: loc, results: [], ...ask}), /account changed/u);
  await assert.rejects(b.request('backup-summary', {locationId: loc, ...ask}), /account changed/u);
  const otherSummary = copy(await b.request('backup-summary', {locationId: loc, expectedAccount: '99999999-8888-4777-8666-555555555555'}).catch(e => ({error: e.message})));
  assert.ok(otherSummary.error || !otherSummary.evidence?.checksumVerified, 'another saved account sees none of these results: ' + JSON.stringify(otherSummary));
  await b.area.set({fanaticalAccountId: ACCOUNT});
  assert.equal(copy(await b.request('backup-summary', {locationId: loc, ...ask})).evidence.checksumVerified, files.length, 'switching back shows them again');
});

// ------------------------------------------------------------ inspection is read-only
test('backup inspection code has no way to write, rename, move or delete files', () => {
  for (const file of ['download-backup.js', 'download-backup-access.js', 'downloads-backup.js', 'download-verify-worker.js', 'download-hash.js']) {
    const s = fs.readFileSync(new URL('../src/' + file, import.meta.url), 'utf8');
    for (const api of ['createWritable', 'removeEntry', '.move(', 'getFileHandle(', 'getDirectoryHandle(', 'downloads.removeFile', 'downloads.erase', 'downloads.download'])
      assert.ok(!s.includes(api), `${file} uses ${api}`);
    assert.ok(!/\bshowSaveFilePicker\b/u.test(s), file);
  }
});

test('a history file of 50,000 Fanatical records fits: up to 48 MiB is accepted, written without indentation', async () => {
  const b = await ready(ORDERS), Hy = b.context.LibraryDownloadHistory;
  // 50,000 records measured 43.1 MiB (tests/download-scale-runtime.mjs); HB's limit was 32 MiB.
  assert.notEqual(Hy.validate(' '.repeat(44 * 1024 * 1024), {provider: 'fanatical'}).error, 'too-large');
  assert.equal(Hy.validate(' '.repeat(48 * 1024 * 1024 + 1), {provider: 'fanatical'}).error, 'too-large');
  const page = fs.readFileSync(new URL('../src/downloads-backup.js', import.meta.url), 'utf8');
  assert.ok(page.includes('new Blob([JSON.stringify(manifest)], {') && page.includes('if (file.size > 48 * 1024 * 1024)'), 'the page writes compact files and checks the same limit');
});

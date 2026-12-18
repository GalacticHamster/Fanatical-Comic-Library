// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 Galactic Hamster
// Backup checks evaluated in the installed manager page (src/downloads.html) of a disposable profile, for
// tests/download-backup-runtime.mjs. The page's own controls and requests are used; the synthetic
// Fanatical site answers the background. The continuity, throughput, changed-file and scale phases are
// adapted from Humble Library 1.2.0's tests/downloads-runtime-checks.js (backup phases) so both
// extensions run the same representative workflows.
async function fanBackupChecks(phase, config) {
  const checks = [], $ = id => document.getElementById(id), M = globalThis.FanaticalDownloadManager, view = () => globalThis.FanaticalBackupView;
  const ACCOUNT = config.account;
  const check = (ok, message) => { if (!ok) throw Error('Check failed: ' + message); };
  const request = async (op, data = {}) => { const r = await chrome.runtime.sendMessage({ type: 'FAN_DL', op, ...data }); if (!r?.ok) throw Error(`${op}: ${r?.error}`); return r.result; };
  const sleep = ms => new Promise(r => setTimeout(r, ms));
  const until = async (label, fn, ms = 90000) => { const end = Date.now() + ms; let last; while (Date.now() < end) { last = await fn(); if (last) return last; await sleep(150); } throw Error('Timed out waiting for ' + label + (config.debug ? ': ' + $('dl-backup-progress')?.textContent : '')); };
  const text = id => $(id)?.textContent ?? '';
  const body = (name, size, salt = 0) => { const seed = [...name].reduce((a, c) => a + c.charCodeAt(0), 0) + salt, b = new Uint8Array(size); for (let i = 0; i < size; i++) b[i] = (i * 31 + seed) & 255; return b; };
  // Purchases by order date: config.labels maps a purchase date to a short name (O1 … O4).
  const labels = async () => Object.fromEntries((await request('inventory')).purchases.map(p => [p.purchaseId, config.labels[p.purchasedAt] ?? p.purchaseId]));
  async function expectedFiles(locationId) {
    const out = [];
    for (let page = 0, pages = 1; page < pages; page++) { const r = await request('backup-expected', { locationId, page, expectedAccount: ACCOUNT }); out.push(...r.files); pages = r.pages; }
    return out;
  }
  const locationByLabel = async label => (await request('backup-locations')).find(l => l.label === label) ?? null;
  async function rowsBy() {
    const named = await labels(), review = view().review;
    return { review, row: (label, fileName) => review.rows.find(r => named[r.purchaseId] === label && r.fileName === fileName) };
  }
  async function stored(label) {
    const location = await locationByLabel(label), named = await labels(), files = await expectedFiles(location.id);
    return { location, file: (o, name) => files.find(f => named[f.purchaseId] === o && f.fileName === name) };
  }
  const save = async () => { $('dl-backup-apply').click(); await until('results saved', () => /Saved \d/u.test(text('dl-backup-progress')), 30000); await until('the review closes', () => !view().review, 10000); };

  if (phase === 'create') {
    document.querySelector('[data-view="backup"]').click();
    document.querySelector('[data-backup-mode="create"]').click();
    await until('the Create button', () => !$('dl-backup-create').hidden && $('dl-backup-create-plan').getClientRects().length, 10000);
    $('dl-backup-create-plan').click();
    await until('a whole-library plan', () => document.querySelectorAll('#dl-plan-list > details').length >= 4, 60000);
    const plan = await request('plan', { purchaseIds: (await request('inventory')).purchases.map(p => p.purchaseId), policy: {}, expectedAccount: ACCOUNT });
    check(plan.duplicatePurchases.length === 1, 'the repeat purchase of the comic bundle is skipped: ' + JSON.stringify(plan.duplicatePurchases));
    check(!$('dl-duplicate-review').hidden && /identical bundle cop/u.test(text('dl-duplicate-summary')), 'the plan discloses the skipped identical bundle: ' + text('dl-duplicate-summary'));
    const named = await labels(), chosen = plan.entries.filter(e => e.include).map(e => named[e.purchaseId] + ' ' + e.fileName).sort();
    const [{ purchaseId, representative }] = plan.duplicatePurchases;
    return { checks: ['Create a new backup prepared a whole-library plan; the identical repeat purchase is skipped and disclosed'], chosen, kept: named[representative], skipped: named[purchaseId] };
  }
  if (phase === 'completed') {
    // config.completed: completed queue entries (history keeps one record per file, a new copy replaces it).
    await until('transfers finish', async () => { const s = await request('state'); return s.counts && !s.counts.queued && !s.counts.downloading && !s.counts.signing && !s.counts.starting && (s.counts.completed ?? 0) >= config.completed; }, 120000);
    if (config.failed) await until('the failed transfer', async () => ((await request('state', { page: 0, queueStates: ['failed'] })).items ?? []).filter(i => i.state === 'failed').length >= config.failed, 120000);
    const s = await request('state', { page: 0, queueStates: ['review', 'failed'] }), name = state => (s.items ?? []).filter(i => i.state === state).map(i => i.target.split('/').at(-1));
    return { checks: [], history: (await request('history')).length, completed: (await request('state')).counts.completed, review: name('review'), failed: name('failed') };
  }
  // Expected paths of every file, for building the folder on disk.
  if (phase === 'paths') {
    const named = await labels();
    return { checks: [], files: (await expectedFiles('browser-downloads')).map(f => ({ label: named[f.purchaseId], fileName: f.fileName, path: f.paths[0].path, size: f.expectedSize, wanted: f.wanted, md5: f.checksums.md5 })) };
  }
  // Chooses the view, workflow, location and level before a folder is selected.
  if (phase === 'select') {
    document.querySelector('[data-view="backup"]').click();
    document.querySelector(`[data-backup-mode="${config.mode}"]`).click();
    await until('locations listed', () => $('dl-backup-location').options.length >= 2, 15000);
    const existing = await locationByLabel(config.label);
    if (existing) await view().loadLocations(existing.id);
    else { $('dl-backup-location').value = '__new'; $('dl-backup-location').dispatchEvent(new Event('change')); $('dl-backup-label').value = config.label; }
    $('dl-backup-level').value = config.level;
    $('dl-backup-input').dataset.location = existing ? existing.id : '__new';
    return { checks: [], locationId: existing?.id ?? null };
  }
  // Firefox: the real files from disk, sent to a plain file input, with the relative paths they have in the
  // folder (a folder cannot be chosen through Marionette). The page's folder adapter receives them.
  if (phase === 'files-input') {
    if (!$('fan-test-files')) document.body.append(Object.assign(document.createElement('input'), { id: 'fan-test-files', type: 'file', multiple: true }));
    $('fan-test-files').value = '';
    return { checks: [] };
  }
  if (phase === 'inject') {
    const input = $('fan-test-files');
    await until('the files are chosen', () => input.files.length === config.listing.length, 30000);
    const byName = new Map([...input.files].map(f => [f.name, f])), files = new Map(), entries = [];
    for (const e of config.listing) { const f = byName.get(e.path.split('/').at(-1)); check(f && f.size === e.size, 'real file for ' + e.path); files.set(e.path, f); entries.push({ path: e.path, size: f.size, lastModified: f.lastModified }); }
    const root = entries[0].path.split('/')[0], chosen = $('dl-backup-location').value;
    const locationId = chosen === '__new' ? (await request('backup-location-save', { label: $('dl-backup-label').value, rootName: root })).id : chosen;
    await view().loadLocations(locationId);
    view().runWith({ kind: 'input', root, entries, complete: true, errors: 0, file: async p => files.get(p) ?? null }, locationId);
    return { checks: ['the real files of the folder were read from disk through a file input'] };
  }
  if (phase === 'review-quick') {
    const { review, row } = await until('the check finished', async () => view().review && rowsBy(), 120000);
    check(review.complete && review.level === 'quick', 'a complete quick check');
    check(review.partial.some(p => p.path.endsWith('comic 2.cbz.part')), 'the partial transfer is not a copy: ' + JSON.stringify(review.partial));
    for (const [o, name] of [['O1', 'prose.epub'], ['O1', 'notes.pdf'], ['O1', 'big.epub'], ['O2', 'comic 1.cbz']]) {
      const r = row(o, name);
      check(r?.state === 'located' && r.reason === 'expected-path' && !r.checksum, `${o} ${name} found at its place, sizes only: ` + JSON.stringify(r));
    }
    const damaged = row('O2', 'comic 2.cbz');
    check(damaged.state === 'located' && damaged.size === 'match' && !damaged.checksum, 'a same-size damaged file passes a size comparison and is not called verified: ' + JSON.stringify(damaged));
    check(/not verified by checksum/u.test(view().describe(damaged)), 'the review says it is not verified by checksum: ' + view().describe(damaged));
    check(row('O1', 'atlas.epub')?.state !== 'located', 'a renamed file is not identified by a quick check');
    check(review.rows.every(r => r.state !== 'missing'), 'nothing is missing before the coverage is confirmed');
    check(/not counted as missing/u.test(text('dl-backup-review-summary')), 'the review says why files not found are not missing');
    await save();
    const s = await request('backup-summary', { locationId: review.locationId, expectedAccount: ACCOUNT });
    check(s.evidence.checksumVerified === 0 && s.evidence.sizeMatched >= 5, 'a quick check records size matches, never checksum verification: ' + JSON.stringify(s.evidence));
    return { checks: ['Verify (Quick): found files by path and size, excluded a partial transfer, called nothing verified by checksum and nothing missing; results saved'], evidence: s.evidence };
  }
  if (phase === 'review-full') {
    const { review, row } = await until('the check finished', async () => view().review && rowsBy(), 180000);
    check(review.complete && review.level === 'full', 'a complete full check');
    for (const [o, name] of [['O1', 'prose.epub'], ['O1', 'big.epub']]) {
      const r = row(o, name);
      check(r?.state === 'located' && r.checksum?.result === 'match' && r.checksum.algorithm === 'md5', `${o} ${name} verified against Fanatical's MD5: ` + JSON.stringify(r));
    }
    // The identical repeat purchase O3 expects the same undated folder: the content is confirmed, but the
    // copy is not assigned to either purchase (HB's shared-content rule).
    const shared = row('O2', 'comic 1.cbz');
    check(shared.state === 'ambiguous' && shared.reason === 'content-confirmed-shared' && shared.checksum?.result === 'match', 'identical content of a repeat purchase stays shared: ' + JSON.stringify(shared));
    check(/^Identical content found/u.test(view().describe(shared)), 'the review says so: ' + view().describe(shared));
    const notes = row('O1', 'notes.pdf');
    check(notes.state === 'located' && !notes.checksum && /not verified by checksum/u.test(view().describe(notes)), 'a file without a published checksum stays size-matched only: ' + JSON.stringify(notes));
    const damaged = row('O2', 'comic 2.cbz');
    check(damaged.state === 'mismatch' && damaged.checksum?.result === 'mismatch' && damaged.localSize === damaged.expectedSize, 'same size, different contents: found by checksum: ' + JSON.stringify(damaged));
    const renamed = row('O1', 'atlas.epub');
    check(renamed.state === 'located' && renamed.checksum?.result === 'match' && /atlas \(backup copy\)\.epub$/u.test(renamed.relativePath ?? ''), 'a renamed file is identified by its size and published checksum: ' + JSON.stringify(renamed));
    const audio = row('O2', 'Soundtrack_MP3.zip');
    check(audio.state === 'ambiguous' && audio.reason === 'content-confirmed-shared' && audio.checksum?.result === 'match', 'the audio container of the repeated bundle is confirmed shared content too: ' + JSON.stringify(audio));
    const sharedOther = row('O4', 'comic 1.cbz');
    check(sharedOther?.state !== 'located', 'the same comic belongs to the other bundle only where that bundle keeps it: ' + JSON.stringify(sharedOther));
    check(review.rows.every(r => r.state !== 'missing'), 'still nothing missing before the coverage is confirmed');
    // Keep the damaged copy explicitly (the person decides), then confirm what the folder should contain.
    const keep = [...$('dl-backup-review-list').querySelectorAll('button')].find(b => b.textContent === 'Keep this inspected copy' && b.closest('li, .dl-row')?.textContent.includes('comic 2.cbz'));
    check(keep, 'the mismatch offers the explicit keep action');
    keep.click();
    await until('the review displays acceptance', () => /Kept by you/u.test(text('dl-backup-review-list')), 12000);
    document.querySelector('input[name="dl-backup-coverage"][value="complete"]').click();
    await until('coverage applied', () => view().review.rows.some(r => r.state === 'missing'), 10000);
    const after = await rowsBy();
    check(after.row('O4', 'other.epub')?.state === 'missing', 'O4 other.epub is missing once the folder is confirmed complete');
    // The same comic of the other bundle: identical content is in the folder, at O2's place. It is neither
    // O4's own copy nor absent (HB: identical contents at another purchase's path are equivalent contents).
    const equivalent = after.row('O4', 'comic 1.cbz');
    check(equivalent.state !== 'located' && equivalent.state !== 'missing' && equivalent.reason === 'content-confirmed-shared', 'the other bundle’s comic is equivalent content, not its copy: ' + JSON.stringify([equivalent.state, equivalent.reason, equivalent.relativePath]));
    check(after.row('O1', 'broken.epub')?.state === 'missing', 'a file whose transfer failed is absent too');
    await save();
    const s = await request('backup-summary', { locationId: review.locationId, expectedAccount: ACCOUNT });
    check(s.evidence.checksumVerified === 3 && s.categories.missing === 1 && s.evidence.sizeMatched > s.evidence.checksumVerified, 'the summary separates checksum matches, size matches and confirmed missing files: ' + JSON.stringify(s));
    check((s.categories['accepted-copy'] ?? 0) === 1, 'the kept copy is counted as kept, not as verified: ' + JSON.stringify(s.categories));
    return { checks: ['Verify (Full): MD5 matches, a same-size damaged file found by checksum, a renamed file identified by checksum, a file without a checksum left unverified',
      'the damaged copy was kept explicitly; it is counted apart from checksum matches', 'files count as missing only after the person confirmed the folder holds everything expected'], summary: s };
  }
  if (phase === 'interrupt') {
    const before = JSON.stringify((await request('backup-summary', { locationId: (await locationByLabel(config.label)).id, expectedAccount: ACCOUNT })).evidence);
    await until('the full check is reading files', () => !$('dl-backup-cancel').hidden && /Checking|Reading|checksum|Comparing/iu.test(text('dl-backup-progress')), 60000);
    await sleep(150);
    $('dl-backup-cancel').click();
    await until('the check stops', () => $('dl-backup-cancel').hidden, 30000);
    check(!view().review, 'a cancelled check offers no results to save');
    check(/cancel/iu.test(text('dl-backup-progress')), 'the page says the check was cancelled: ' + text('dl-backup-progress'));
    const after = JSON.stringify((await request('backup-summary', { locationId: (await locationByLabel(config.label)).id, expectedAccount: ACCOUNT })).evidence);
    check(before === after, 'nothing was saved by the cancelled check: ' + before + ' / ' + after);
    return { checks: ['an interrupted Full check saved nothing and kept the earlier results'] };
  }
  if (phase === 'review-again') {
    const { review, row } = await until('the check finished', async () => view().review && rowsBy(), 180000);
    check(row('O1', 'big.epub').checksum?.result === 'match' && row('O2', 'comic 2.cbz').accepted === 'confirmed', 'checked again after the interruption: verified, and the kept copy confirmed: ' + JSON.stringify(row('O2', 'comic 2.cbz')));
    document.querySelector('input[name="dl-backup-coverage"][value="complete"]').click();
    await until('coverage applied', () => view().review.rows.some(r => r.state === 'missing'), 10000);
    await save();
    return { checks: ['the check after the interruption completed: checksums matched again and the kept copy was confirmed'] };
  }
  // The kept copy is not downloaded again by default, and it can be chosen.
  if (phase === 'kept-plan') {
    const { location, file } = await stored(config.label);
    const saved = file('O2', 'comic 2.cbz').previous;
    check(saved?.acceptedCopy && saved.checksum?.result === 'mismatch', 'the acceptance and the provider mismatch are both kept: ' + JSON.stringify(saved));
    const plan = await request('plan', { purchaseIds: (await request('inventory')).purchases.map(p => p.purchaseId), policy: {}, incremental: { locationId: location.id, include: ['new', 'repair', 'replace'] }, expectedAccount: ACCOUNT });
    const named = await labels(), entry = plan.entries.find(e => named[e.purchaseId] === 'O2' && e.fileName === 'comic 2.cbz');
    check(entry.status === 'accepted-copy' && !entry.include && entry.selectable, 'the kept copy is excluded by default but can be selected: ' + JSON.stringify(entry));
    return { checks: ['a kept copy is excluded from the default plan, even with replacements included, and can still be chosen'] };
  }
  if (phase === 'update-plan') {
    document.querySelector('[data-view="backup"]').click();
    document.querySelector('[data-backup-mode="update"]').click();
    const location = await locationByLabel(config.label);
    await view().loadLocations(location.id);
    for (const box of document.querySelectorAll('[data-include]')) box.checked = ['new', 'repair', 'updates', 'retry'].includes(box.dataset.include);
    await until('the plan action', () => !$('dl-backup-update-plan').hidden, 15000);
    $('dl-backup-plan').click();
    await until('incremental plan shown', () => /Incremental plan:/u.test(text('dl-plan-summary')), 60000);
    const plan = await request('plan', { purchaseIds: (await request('inventory')).purchases.map(p => p.purchaseId), policy: {}, incremental: { locationId: location.id, include: ['new', 'repair', 'updates', 'retry'] }, expectedAccount: ACCOUNT });
    const named = await labels(), status = Object.fromEntries(plan.entries.map(e => [named[e.purchaseId] + ' ' + e.fileName, [e.status, e.include]]));
    const files = await expectedFiles(location.id), previous = Object.fromEntries(files.filter(f => ['O2', 'O3', 'O4'].includes(named[f.purchaseId])).map(f => [named[f.purchaseId] + ' ' + f.fileName, f.previous ? [f.previous.state, f.previous.reason, f.previous.checksum?.result ?? null, f.previous.checkId ?? null] : null]));
    return { checks: [], status, previous, duplicates: plan.duplicatePurchases.map(d => [named[d.purchaseId], named[d.representative], d.coverage]), summary: text('dl-plan-summary') };
  }
  if (phase === 'summary') {
    const location = await locationByLabel(config.label);
    const s = await request('backup-summary', { locationId: location.id, expectedAccount: ACCOUNT });
    const { file } = await stored(config.label), kept = file('O2', 'comic 2.cbz').previous;
    return { checks: [], summary: s, kept: { accepted: Boolean(kept?.acceptedCopy), checksum: kept?.checksum?.result ?? null }, history: (await request('history')).length, completed: (await request('state')).counts.completed };
  }
  if (phase === 'export') {
    $('dl-history-export').click();
    await until('the export is reported', () => /Saved a history file/u.test(text('dl-history-port-status')), 15000);
    return { checks: [], status: text('dl-history-port-status') };
  }
  if (phase === 'import-preview') {
    await until('the import review', () => !$('dl-history-import-review').hidden, 20000);
    return { checks: [], open: !$('dl-history-import-review').hidden, applyDisabled: $('dl-history-import-apply').disabled, review: text('dl-history-import-list'), status: text('dl-history-port-status') };
  }
  if (phase === 'import-apply') {
    $('dl-history-import-apply').click();
    await until('imported', () => $('dl-history-import-review').hidden && /Imported|imported/u.test(text('dl-history-port-status')), 20000);
    return { checks: [], status: text('dl-history-port-status') };
  }

  // After a decision to keep a damaged copy (HB's backup-kept phases): Quick does not claim to have read
  // the copy again; Full confirms the same contents, and finds a same-size replacement.
  if (phase === 'kept-quick') {
    const { row } = await until('the check finished', async () => view().review && rowsBy(), 120000);
    const kept = row('O2', 'comic 2.cbz');
    check(kept.accepted === 'unchecked' && !kept.observedChecksum, 'Quick does not claim that the local checksum was read: ' + JSON.stringify(kept));
    await save();
    const saved = (await stored(config.label)).file('O2', 'comic 2.cbz').previous;
    check(!saved.checksum && saved.acceptedCopy?.verification?.checksum?.result === 'mismatch', 'Quick keeps the original mismatch evidence beside an unchecked current result: ' + JSON.stringify(saved));
    return { checks: ['after keeping a copy, a Quick check reports it as unchecked and keeps the original mismatch evidence'] };
  }
  if (phase === 'kept-changed') {
    const { row } = await until('the check finished', async () => view().review && rowsBy(), 120000);
    const kept = row('O2', 'comic 2.cbz'), before = (await stored(config.label)).file('O2', 'comic 2.cbz').previous;
    check(!kept.accepted && kept.state === 'mismatch' && kept.localSize === before.localSize && kept.localModified === before.localModified, 'Full finds other contents at the same size and time: ' + JSON.stringify([kept, before.localModified]));
    await save();
    check(!(await stored(config.label)).file('O2', 'comic 2.cbz').previous.acceptedCopy, 'the changed contents end the decision to keep the copy');
    return { checks: ['a same-size replacement with the same modification time is found by a Full check and ends the decision to keep the old copy'] };
  }

  // ---------------------------------------------------------------- adapted from HB's backup phases
  // Folder continuity: a different folder with the same paths, sizes and times as one checked before
  // never inherits its checksums.
  if (phase === 'continuity') {
    const level = $('dl-backup-level'), v = view();
    const sourceOf = salt => { const files = new Map(), entries = []; for (const e of config.listing) { const f = new File([e.source ? body(e.source, e.size, salt) : new Uint8Array(e.size).fill(1)], e.path.split('/').at(-1), { lastModified: 1700000000000 }); files.set(e.path, f); entries.push({ path: e.path, size: f.size, lastModified: f.lastModified }); } return { kind: 'input', root: entries[0].path.split('/')[0], entries, complete: true, errors: 0, file: async p => files.get(p) ?? null }; };
    const location = await request('backup-location-save', { label: 'Primary Backup', rootName: config.listing[0].path.split('/')[0] });
    await v.loadLocations(location.id);
    const run = async (source, selection, lvl) => { level.value = lvl; await v.runWith(source, location.id, selection); check(v.review, 'check finished: ' + text('dl-backup-progress')); return v.review; };
    const named = await labels(), row = (r, name) => r.rows.find(x => x.fileName === name && named[x.purchaseId] === 'O1'), matched = r => r.rows.filter(x => x.checksum?.result === 'match');
    const A = { key: 'continuity-drive-A', continuity: 'same-handle' };
    let r = await run(sourceOf(0), A, 'full');
    check(matched(r).length >= 2 && matched(r).every(x => x.method === 'fresh') && !r.notes.reused, 'drive A: every checksum calculated: ' + JSON.stringify(r.notes));
    await save();
    r = await run(sourceOf(0), A, 'full');
    check(r.notes.reused >= 1 && matched(r).some(x => x.method === 'fresh') && matched(r).filter(x => x.method === 'reused').length === r.notes.reused && !r.notes.reuseRefused, 'the same kept folder again: earlier results reused after a fresh sample matched: ' + JSON.stringify(r.notes));
    checks.push('a kept folder checked again reuses earlier checksums only after a fresh sample matches, and labels them as reused');
    await save();
    r = await run(sourceOf(1), { key: 'continuity-drive-B', continuity: 'different' }, 'full');
    check(!r.notes.reused && row(r, 'prose.epub').state === 'mismatch' && matched(r).length === 0, 'drive B under the same location: nothing reused, different contents found: ' + JSON.stringify([r.notes, row(r, 'prose.epub')]));
    checks.push('drive B under the same location name (same paths, sizes, times; other contents): no earlier checksum reused, the differences are found');
    r = await run(sourceOf(1), A, 'full');
    check(r.notes.reuseRefused && !r.notes.reused && row(r, 'prose.epub').checksum?.result === 'mismatch' && matched(r).length === 0, 'drive B where the kept folder was: the sample differs, nothing reused: ' + JSON.stringify(r.notes));
    checks.push('a different drive at the place of the kept folder: the fresh sample differs, so no earlier result is reused');
    r = await run(sourceOf(0), { key: 'continuity-input-C', continuity: 'unknown' }, 'quick');
    check(matched(r).length === 0 && row(r, 'prose.epub').state === 'located', 'a quick check through a folder input calculates and reuses nothing');
    await save();
    const s = await request('backup-summary', { locationId: location.id, expectedAccount: ACCOUNT });
    check(s.evidence.checksumVerified === 0 && s.evidence.checksumEarlierOnly >= 2 && s.evidence.sizeMatched >= 2, 'earlier checksums stay earlier evidence: ' + JSON.stringify(s.evidence));
    checks.push('after a quick check of a folder not confirmed as the same, earlier checksum matches are reported as earlier evidence only');
    const expected = (await expectedFiles(location.id)).find(f => f.fileName === 'prose.epub');
    const claim = { fileKey: expected.fileKey, state: 'located', reason: 'expected-path', match: 'expected-path', relativePath: expected.previous.relativePath, localSize: expected.previous.localSize, localModified: expected.previous.localModified, size: 'match',
      checksum: { algorithm: 'md5', result: 'match', expected: expected.checksums.md5 }, method: 'reused' };
    await request('backup-apply', { locationId: location.id, selection: { key: 'continuity-drive-D', continuity: 'same-handle' }, results: [claim], expectedAccount: ACCOUNT });
    const after = (await expectedFiles(location.id)).find(f => f.fileName === 'prose.epub').previous;
    check(after.checksum === null && after.earlier?.expected === expected.checksums.md5, 'a reuse claim without continuity is not recorded as a checksum: ' + JSON.stringify(after));
    await request('backup-apply', { locationId: location.id, selection: { key: 'continuity-drive-D', continuity: 'unknown' }, results: [{ ...claim, method: 'fresh', checksum: { ...claim.checksum, expected: 'f'.repeat(32) } }], expectedAccount: ACCOUNT });
    check((await expectedFiles(location.id)).find(f => f.fileName === 'prose.epub').previous.checksum === null, 'a result against a checksum Fanatical no longer lists is not recorded');
    checks.push('the background records no reused checksum without continuity and no match against a provider checksum that changed');
    const root = await navigator.storage.getDirectory(), dir = async (...names) => { let d = root; for (const n of names) d = await d.getDirectoryHandle(n, { create: true }); return d; };
    const dA = await dir('continuity-A', 'Backup'), dB = await dir('continuity-B', 'Backup'), dA2 = await dir('continuity-A', 'Backup');
    const kept = { handle: dA, key: 'continuity-kept-A' };
    const same = await v.selectionFor(kept, dA2), other = await v.selectionFor(kept, dB), legacy = await v.selectionFor({ handle: dA, key: null }, dA2), first = await v.selectionFor(null, dA);
    check(same.continuity === 'same-entry' && same.key === kept.key, 'the same folder chosen again keeps its selection: ' + JSON.stringify(same));
    check(other.continuity === 'different' && other.key !== kept.key && dB.name === dA.name, 'another folder with the same name is a new selection: ' + JSON.stringify(other));
    check(legacy.continuity === 'different' && first.continuity === 'new', 'a kept folder without a selection key, and a first folder, start new selections');
    await root.removeEntry('continuity-A', { recursive: true }); await root.removeEntry('continuity-B', { recursive: true });
    checks.push('real directory handles: the same folder keeps its selection; another folder with the same name does not');
    await request('backup-location-remove', { id: location.id, expectedAccount: ACCOUNT });
    return { checks };
  }
  // Checksum throughput, cancellation and responsiveness for a large file read from disk.
  if (phase === 'throughput') {
    const A = globalThis.LibraryBackupAccess, big = $('fan-test-large').files[0];
    check(big?.size === 256 * 1024 * 1024, 'the large test file was chosen from disk');
    const pool = A.verifier({ workers: 1 }), lags = []; let ticking = true, lastTick = performance.now();
    const tick = () => { const now = performance.now(); lags.push(now - lastTick); lastTick = now; if (ticking) setTimeout(tick, 16); }; setTimeout(tick, 16);
    const t0 = performance.now(), r = await pool.verify(big, ['md5']), ms = performance.now() - t0;
    ticking = false;
    check(r.status === 'complete' && r.bytes === big.size && r.digests?.md5 === config.largeMd5, 'large file hashed: ' + JSON.stringify({ status: r.status, bytes: r.bytes, md5: r.digests?.md5 }));
    const started = pool.verify(big, ['md5']); await sleep(300); const c0 = performance.now(); pool.cancel(); const cancelled = await started; const cancelMs = performance.now() - c0;
    check(cancelled.status === 'cancelled' && !cancelled.digests, 'a cancelled read produces no checksum');
    pool.close();
    const sorted = [...lags].sort((a, b) => a - b);
    return { checks: ['a 256 MiB file from disk is hashed in bounded slices in a worker with the right MD5; cancellation stops it without a result'], metrics: { bytes: big.size, ms: Math.round(ms), mibPerSecond: +(big.size / 1048576 / (ms / 1000)).toFixed(1),
      cancelMs: Math.round(cancelMs), mainThreadLagMedianMs: +sorted[Math.floor(sorted.length / 2)].toFixed(1), mainThreadLagMaxMs: +sorted.at(-1).toFixed(1) } };
  }
  if (phase === 'large-input') {
    if (!$('fan-test-large')) document.body.append(Object.assign(document.createElement('input'), { id: 'fan-test-large', type: 'file' }));
    return { checks: [] };
  }
  if (phase === 'modify-start') {
    const pool = globalThis.LibraryBackupAccess.verifier({ workers: 1 });
    // The result is kept on the page: Marionette runs each script in a fresh global.
    delete document.documentElement.dataset.fanModified;
    pool.verify($('fan-test-large').files[0], ['md5']).then(r => { pool.close(); document.documentElement.dataset.fanModified = JSON.stringify({ status: r.status, error: r.error ?? null, digests: Boolean(r.digests), md5: r.digests?.md5 ?? null, bytes: r.bytes ?? null }); },
      e => { document.documentElement.dataset.fanModified = JSON.stringify({ status: 'error', error: String(e), digests: false }); });
    return { checks: [] };
  }
  if (phase === 'modify-finish') {
    const r = JSON.parse(await until('the read ends', () => document.documentElement.dataset.fanModified, 60000));
    // Firefox keeps the size and time a file had when it was chosen but reads its current bytes; reads
    // stop at the chosen size, so an append is not seen and the original bytes are hashed. (A same-size
    // change in place would be read; a shorter file gives a short read, reported as changed.)
    if (config.firefox) {
      check(r.status === 'complete' && r.md5 === config.largeMd5 && r.bytes === 256 * 1024 * 1024, 'Firefox hashes the chosen size: ' + JSON.stringify(r));
      return { checks: ['Firefox: a file that grows while it is read is hashed up to its chosen size (the append is not seen; recorded as a browser limitation)'], firefox: r };
    }
    check(r.status !== 'complete' && !r.digests, 'a file changed during reading gets no checksum: ' + JSON.stringify({ status: r.status, error: r.error }));
    return { checks: ['a file that changed on disk while being read is reported as changed, never verified (' + r.status + ')'] };
  }
  // ---------------------------------------------------------------- library scale (synthetic, real browser storage)
  // config.scale: { titles, md5s } — two files per title (EPUB and PDF), 40 titles per purchase; file n has
  // size 4096 + n % 512 and the MD5 given by the driver for its synthetic contents.
  const scaleSize = n => 4096 + n % 512;
  if (phase === 'scale-seed') {
    const { titles, md5s, digest } = config.scale, ms = () => performance.now(), out = {}, observedAt = new Date().toISOString();
    const hex = n => n.toString(16).padStart(24, '0'), refOf = g => 'b'.repeat(40) + g.toString(16).padStart(24, '0');
    const items = [], navigation = {};
    for (let i = 0; i < titles; i++) {
      const g = Math.floor(i / 40);
      navigation[refOf(g)] = 'c' + hex(g).slice(1);
      items.push({ source: 'fanatical', sourceItemId: 'a' + hex(i).slice(1), title: 'Synthetic Title ' + i, mediaType: 'book', purchaseOrigins: [{ purchaseRef: refOf(g), bundle: { sourceItemId: 'd' + hex(g).slice(1), title: 'Synthetic Purchase ' + g }, purchaseDate: '2025-01-01T00:00:00.000Z', quantity: 1 }] });
    }
    let t = ms();
    await chrome.storage.local.set({ fanaticalLibraryItems: items, fanaticalOrderNavigation: { [ACCOUNT]: navigation }, fanaticalDownloadAccounts: { [ACCOUNT]: { digest, learnedAt: observedAt, purchaseRef: null } } });
    out.librarySaveMs = Math.round(ms() - t);
    const db = await LibraryDownloadStore.indexedDB(indexedDB, 'fan-downloads-fanatical');
    t = ms();
    await db.tx(['files', 'purchases'], 'readwrite', async tr => {
      for (let g = 0; g * 40 < titles; g++) {
        const purchaseId = refOf(g) + ':' + 'd' + hex(g).slice(1), purchaseTitle = 'Synthetic Purchase ' + g, records = [];
        for (let i = g * 40; i < Math.min(titles, g * 40 + 40); i++) {
          const itemId = 'a' + hex(i).slice(1);
          records.push({ itemId, title: 'Synthetic Title ' + i, contentType: 'book', resolution: 'verified', files: 2, problems: [] });
          for (const [k, format] of [[0, 'epub'], [1, 'pdf']]) {
            const n = i * 2 + k, fileName = 'synthetic_title_' + i + '.' + format;
            await tr.put('files', { accountId: ACCOUNT, provider: 'fanatical', purchaseId, purchaseTitle, itemId, itemTitle: 'Synthetic Title ' + i, fileKey: 'fanatical:' + itemId + ':' + n.toString(16).padStart(16, '0'),
              fileName, format, label: format.toUpperCase(), contentType: 'book', expectedSize: scaleSize(n), supplemental: false, checksums: { md5: md5s[n] }, observedAt, itemVerifiedAt: observedAt, firstListedAt: observedAt,
              providerRef: { purchaseRef: refOf(g), parentId: 'd' + hex(g).slice(1), productId: itemId, downloadId: 'e' + hex(i).slice(1), fileId: 'f' + hex(n).slice(1), account: digest, position: (i - g * 40) * 10000 + k } });
          }
        }
        await tr.put('purchases', { accountId: ACCOUNT, purchaseId, purchaseTitle, status: 'complete', order: g, observedAt, items: records, unparsed: 0, redeemElsewhere: 0 });
      }
    });
    out.seedFiles = titles * 2; out.seedMs = Math.round(ms() - t); await db.close();
    return { checks: [`seeded ${titles.toLocaleString()} titles in ${Math.ceil(titles / 40)} purchases with ${(titles * 2).toLocaleString()} file records`], metrics: out };
  }
  // Manager rendering with the large library (after the page was reloaded).
  if (phase === 'scale-manager') {
    const { titles } = config.scale, purchases = Math.ceil(titles / 40), out = {};
    const input = (id, value) => { $(id).value = value; $(id).dispatchEvent(new Event('input', { bubbles: true })); };
    document.querySelector('[data-view="library"]').click();
    let t = performance.now();
    await until('large inventory', () => new RegExp(purchases.toLocaleString() + ' matching purchases').test(text('dl-inventory-status')), 120000);
    out.inventoryRenderMs = Math.round(performance.now() - t);
    check($('dl-purchases').children.length <= 12, 'a large library keeps a bounded number of rows: ' + $('dl-purchases').children.length);
    const samples = [];
    for (let i = 0; i < 20; i++) { const s0 = performance.now(); input('dl-search', 'Synthetic Title ' + (1000 + i)); samples.push(performance.now() - s0); }
    input('dl-search', '');
    samples.sort((a, b) => a - b); out.searchMedianMs = +samples[10].toFixed(1); out.searchP95Ms = +samples[18].toFixed(1);
    t = performance.now(); $('dl-select-all').click(); await Promise.resolve(); out.selectAllMs = +(performance.now() - t).toFixed(1);
    check(text('dl-selection').startsWith(titles.toLocaleString() + ' titles'), 'entire library selected: ' + text('dl-selection'));
    t = performance.now(); $('dl-plan').click();
    await until('large reviewed plan', () => new RegExp((titles).toLocaleString() + ' files').test(text('dl-plan-summary')), 180000);
    out.planRenderMs = Math.round(performance.now() - t);
    const mounted = $('dl-plan-list').children.length;
    check(mounted >= purchases - 1 && mounted <= purchases + 1 && !$('dl-plan-list').querySelector('input'), 'one collapsed summary per purchase: ' + mounted);
    const first = $('dl-plan-list').querySelector('summary'); t = performance.now(); first.click();
    await until('expanded purchase', () => first.parentElement.querySelectorAll('input').length === 40, 15000);
    out.expandMs = Math.round(performance.now() - t); out.planSummaries = mounted;
    return { checks: [`${titles.toLocaleString()} titles, ${purchases} purchases: bounded rows, a whole-library plan of ${titles.toLocaleString()} preferred files with one collapsed summary per purchase`], metrics: out };
  }
  // HB's backup-scale measurements with Fanatical records.
  if (phase === 'scale-backup') {
    const ms = () => performance.now(), out = {}, account = ACCOUNT, B = globalThis.LibraryDownloadBackup;
    const location = await request('backup-location-save', { label: 'Scale drive', rootName: 'Scale' });
    let t = ms(); const expected = [];
    for (let page = 0, pages = 1; page < pages; page++) { const r = await request('backup-expected', { locationId: location.id, page, expectedAccount: account }); expected.push(...r.files); pages = r.pages; }
    out.expectedFiles = expected.length; out.expectedPathsMs = Math.round(ms() - t);
    // A local listing: 90% of the files at their expected paths, plus unrelated files.
    const entries = [];
    for (const f of expected) if (parseInt(f.fileKey.split(':').at(-1), 16) % 10) entries.push({ path: 'Scale/' + f.paths[0].path.split('/').slice(1).join('/'), size: f.expectedSize, lastModified: 1 });
    for (let i = 0; i < 4000; i++) entries.push({ path: 'Scale/Other/' + (i % 50) + '/file-' + i + '.bin', size: i, lastModified: 1 });
    t = ms(); const index = B.buildIndex(entries); out.indexEntries = entries.length; out.indexMs = Math.round(ms() - t);
    t = ms(); const result = B.match(index, expected); out.matchMs = Math.round(ms() - t);
    const states = {}; for (const r of result.results.values()) states[r.state] = (states[r.state] ?? 0) + 1; out.states = states;
    check(states.located > expected.length * 0.85 && result.scope?.prefix === '', 'large backup matched: ' + JSON.stringify([states, result.scope]));
    const results = [...result.results.values()].filter(r => r.state !== 'unknown').map(r => ({ fileKey: r.file.fileKey, state: r.state, reason: r.reason, relativePath: r.chosen?.entry.path ?? null, localSize: r.chosen?.entry.size ?? null, localModified: 1, size: r.chosen?.size ?? 'unknown', method: 'fresh', ...(r.state === 'missing' ? { coverage: 'confirmed' } : {}) }));
    t = ms(); for (let i = 0; i < results.length; i += 5000) await request('backup-apply', { locationId: location.id, results: results.slice(i, i + 5000), expectedAccount: account, check: i + 5000 >= results.length ? { id: 'scale-check', complete: true, scope: 'whole library', level: 'quick', counts: states, coverage: { mode: 'complete', formats: 'all' } } : null });
    out.applyResults = results.length; out.applyMs = Math.round(ms() - t);
    t = ms(); const summary = await request('backup-summary', { locationId: location.id, expectedAccount: account }); out.summaryMs = Math.round(ms() - t); out.summaryCategories = summary.categories;
    const ids = (await request('inventory')).purchases.map(p => p.purchaseId);
    t = ms(); const plan = await request('plan', { purchaseIds: ids, policy: {}, incremental: { locationId: location.id, include: ['new', 'repair'] }, expectedAccount: account }); out.incrementalPlanFiles = plan.entries.length; out.incrementalPlanMs = Math.round(ms() - t);
    t = ms(); const ordinary = await request('plan', { purchaseIds: ids, policy: {}, expectedAccount: account }); out.ordinaryPlanFiles = ordinary.entries.length; out.ordinaryPlanMs = Math.round(ms() - t);
    t = ms(); await request('backup-summary', { locationId: location.id, expectedAccount: account }); out.summaryAgainMs = Math.round(ms() - t);
    // Switching to another saved account and back, with the views' first requests.
    const OTHER = '99999999-8888-4777-8666-555555555555';
    t = ms(); await chrome.storage.local.set({ fanaticalAccountId: OTHER }); await request('state', { summaryOnly: true }); await request('inventory');
    await chrome.storage.local.set({ fanaticalAccountId: ACCOUNT }); await request('state', { summaryOnly: true }); await request('inventory'); out.accountSwitchMs = Math.round(ms() - t);
    // Portable history: every located file is recorded as completed here first (synthetic history rows).
    const db = await LibraryDownloadStore.indexedDB(indexedDB, 'fan-downloads-fanatical'), completedAt = new Date().toISOString();
    t = ms();
    const byKey = new Map(expected.map(f => [f.fileKey, f]));
    await db.tx(['history'], 'readwrite', async tr => { for (const r of results.filter(x => x.state === 'located')) { await tr.put('history', { accountId: account, fileKey: r.fileKey, purchaseId: byKey.get(r.fileKey).purchaseId, intendedPath: r.relativePath.split('/').slice(1).join('/'), intendedName: r.relativePath.split('/').at(-1), actualName: r.relativePath.split('/').at(-1), completedAt, evidence: 'browser-reported-complete', sizeCheck: 'matches-expected', expectedSize: r.localSize }); } });
    out.historySeedMs = Math.round(ms() - t); await db.close();
    t = ms(); const exported = await request('history-export', { expectedAccount: account }); out.exportRecords = exported.records; out.exportMs = Math.round(ms() - t);
    const textOut = JSON.stringify(exported.manifest); out.exportMiB = +(textOut.length / 1048576).toFixed(1);
    const other = JSON.stringify({ ...exported.manifest, source: { id: '77777777-0000-4000-8000-000000000000' } });
    t = ms(); const preview = await request('history-import', { text: other, expectedAccount: account }); out.importPreviewMs = Math.round(ms() - t);
    t = ms(); const applied = await request('history-import', { text: other, apply: true, expectedAccount: account }); out.importApplyMs = Math.round(ms() - t); out.importApplied = applied.applied;
    check(preview.association === 'same-account' && applied.applied === exported.records, 'large history imported: ' + JSON.stringify([preview.error ?? preview.association, applied.error ?? applied.applied, exported.records, out.exportMiB]));
    t = ms(); const again = await request('history-import', { text: other, expectedAccount: account }); out.importAgainPreviewMs = Math.round(ms() - t);
    check(again.counts.accepted === 0 && again.counts.updated === 0, 'importing the same history again changes nothing');
    // Directory handles: a deep origin-private tree stands in for a picked folder (same API).
    const A = globalThis.LibraryBackupAccess, opfs = await navigator.storage.getDirectory(), rootDir = await opfs.getDirectoryHandle('scale-backup', { create: true });
    t = ms();
    for (let b = 0; b < 50; b++) {
      let dir = await rootDir.getDirectoryHandle('Bundle' + b, { create: true });
      for (let d = 0; d < (b % 5) + 1; d++) dir = await dir.getDirectoryHandle('level' + d, { create: true });
      for (let i = 0; i < 40; i++) { const fh = await dir.getFileHandle('file-' + i + '.epub', { create: true }); const w = await fh.createWritable(); await w.write(new Uint8Array(64)); await w.close(); }
    }
    out.handleTreeWriteMs = Math.round(ms() - t);
    t = ms(); const listing = await A.fromHandle(rootDir); out.handleFiles = listing.entries.length; out.handleEnumerateMs = Math.round(ms() - t);
    await opfs.removeEntry('scale-backup', { recursive: true });
    check(listing.entries.length === 2000 && listing.complete, 'handle listing complete');
    await request('backup-location-remove', { id: location.id, expectedAccount: account });
    return { checks: [`library-scale backup measurements (${expected.length.toLocaleString()} files) completed`], metrics: out };
  }
  // Expected paths for a real folder on disk: the first `count` files.
  if (phase === 'scale-paths') {
    const out = [];
    for (let page = 0, pages = 1; page < pages && out.length < config.count; page++) { const r = await request('backup-expected', { locationId: 'browser-downloads', page, expectedAccount: ACCOUNT }); out.push(...r.files); pages = r.pages; }
    return { checks: [], files: out.slice(0, config.count).map(f => ({ n: parseInt(f.fileKey.split(':').at(-1), 16), path: f.paths[0].path, size: f.expectedSize })) };
  }
  // A real check of a large folder through the Backup view: the time from the selection to the review.
  if (phase === 'scale-check') {
    const t0 = performance.now(), review = await until('the large check finished', () => view().review, 900000), ms = Math.round(performance.now() - t0);
    const states = {}; for (const r of review.rows) states[r.state] = (states[r.state] ?? 0) + 1;
    const located = review.found.filter(r => r.state === 'located').length, matched = review.found.filter(r => r.checksum?.result === 'match').length;
    check(located >= config.expectLocated, 'large check located the files: ' + JSON.stringify(states));
    if (config.level === 'full') check(matched >= config.expectLocated, 'every file verified by checksum: ' + matched);
    const s0 = performance.now(); await save(); const saveMs = Math.round(performance.now() - s0);
    return { checks: [`a ${config.level} check of ${config.files.toLocaleString()} real files through the Backup view located ${located.toLocaleString()}${config.level === 'full' ? ' and verified ' + matched.toLocaleString() + ' by checksum' : ''}`], metrics: { files: config.files, level: config.level, checkMs: ms, saveMs, located, matched } };
  }
  throw Error('Unknown phase ' + phase);
}

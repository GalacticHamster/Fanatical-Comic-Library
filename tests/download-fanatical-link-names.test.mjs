// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 Galactic Hamster
// Fanatical signed-link names. Fanatical leaves two spaces where it removed a character from a file
// name ("Archer & Armstrong" is stored as "Archer  Armstrong"); the saved name collapses them. A link
// whose object key names the requested file in any such form is accepted, a link for another file
// holds only that file, and a queue held by the earlier refusal recovers without repeating completed
// files. Synthetic data only.
import test from 'node:test';
import assert from 'node:assert/strict';
import {copy, load, fakeDownloads, file, settle, ACCOUNT as ENGINE_ACCOUNT} from './download-fixture.mjs';
import {fixture} from './download-fanatical-reference.mjs';
import {ACCOUNT, USER, digestOf, adapter, page, reply, ordersFrom, savedState, memoryAssociation, pageRemote} from './download-fanatical-harness.mjs';

// The fixture order with its first EPUB renamed as Fanatical names such files.
function renamedOrder(name) {
  const order = fixture('observed-direct-ebooks.json');
  let done = false;
  JSON.stringify(order, (k, v) => {
    if (!done && v && typeof v.path === 'string' && v.md5 && v.format === 'epub') { v.path = v.path.replace(/(^|\/)([0-9a-f]{32})\.[^/]*$/u, `$1$2.${name}`); done = true; }
    return v;
  });
  assert.ok(done, 'the fixture has an EPUB');
  return order;
}
async function signing(rawName) {
  const G = adapter({links: ['dl.synthetic.invalid']}).FanaticalDownloads;
  const orders = [renamedOrder(rawName)], state = savedState(orders), association = memoryAssociation({[ACCOUNT]: digestOf(USER)});
  const read = G.createReader({state: async () => state, association, remote: pageRemote(G, page({respond: ordersFrom(orders)}))});
  const purchase = G.inventory(state).purchases[0], file = copy(await read(ACCOUNT, purchase.purchaseId)).record.files.find(f => f.checksums.md5 && f.format === 'epub');
  const acquire = key => G.backgroundProvider({state: async () => state, association, remote: pageRemote(G, page({respond: async () => reply({signedGetUrl: 'https://dl.synthetic.invalid/uploads/x?X-Amz-Signature=s', key})}))})
    .acquire({accountId: ACCOUNT, file}).then(copy);
  return {G, file, acquire};
}

test('a link is accepted when its object key names the saved file in the form Fanatical stored it', async () => {
  // As observed on 2026-12-18: "Archer & Armstrong: Assassin Nation #1" is stored with two spaces.
  const raw = 'Archer  Armstrong Assassin Nation 1.epub', {G, file, acquire} = await signing(raw);
  assert.equal(file.fileName, 'Archer Armstrong Assassin Nation 1.epub', 'the saved name collapses the spaces');
  const md5 = file.checksums.md5;
  for (const key of [`uploads/${md5}.${raw}`, `${md5}.${raw}`, `uploads/${md5}.${file.fileName}`, `uploads/${raw}`]) {
    const r = await acquire(key);
    assert.equal(r.ok, true, key); assert.match(r.url, /^https:\/\/dl\.synthetic\.invalid\//u);
  }
  // Other characters the saved name replaces are compared the same way.
  for (const [stored, key] of [['Saga: Vol 1.epub', 'Saga_ Vol 1.epub'], ['A\tB.epub', 'A B.epub'], ['What If?.epub', 'What If_.epub']]) {
    const s = await signing(stored);
    assert.equal(s.file.fileName, key, stored);
    assert.equal((await s.acquire(`uploads/${s.file.checksums.md5}.${stored}`)).ok, true, stored);
  }
  assert.equal(G.keyNamesFile(`uploads/${md5}.${raw}`, file), true);
  assert.equal(G.keyNamesFile('', file), false);
});

test('a link for another file is refused for that file only, never as a provider-wide condition', async () => {
  const {file, acquire} = await signing('Archer  Armstrong Assassin Nation 1.epub'), md5 = file.checksums.md5;
  for (const key of [`uploads/${md5}.Archer  Armstrong Assassin Nation 2.epub`, `uploads/${md5}.Archer Armstrong Assassin Nation 1.pdf`, 'uploads/ffffffffffffffffffffffffffffffff.another-file.epub', `uploads/${md5}.ArcherArmstrong Assassin Nation 1.epub`])
    assert.deepEqual(await acquire(key), {ok: false, code: 'link-mismatch'}, key);
});

// ------------------------------------------------------------ the queue
const L = load(['download-store.js', 'download-paths.js', 'download-core.js']), D = L.LibraryDownloads, S = L.LibraryDownloadStore;
const fanFile = n => file(n, {provider: 'fanatical', fileKey: `fanatical:item-${n}:f${n}`});
const EXT = 'this-extension', entry = f => ({file: f, target: `Fanatical Library/Comics/Synthetic Collection/${f.fileName}`});
function engine(results) {
  const clock = {t: Date.parse('2026-12-18T00:00:00Z')}, acquired = [], api = fakeDownloads({extensionId: EXT}), db = S.memory();
  const provider = {id: 'fanatical', allowUrl: u => u.hostname === 'dl.example',
    async acquire(item) { acquired.push(item.file.itemId); return (await results.current(item)) ?? {ok: true, url: `https://dl.example/${item.file.itemId}?X-Amz-Signature=SYNTHETIC`}; }};
  const make = () => D.createEngine({db, downloads: api, provider, extensionId: EXT, account: async () => ENGINE_ACCOUNT, now: () => clock.t, settings: {concurrency: 2}});
  return {make, api, acquired, db};
}
const byItem = async e => Object.fromEntries((await e.status({states: D.STATES, limit: 1000})).items.map(i => [i.fileKey.split(':')[1], i.state]));
// Completes every transfer the engine has started, until nothing is left to start.
async function drain(e, api) {
  for (let n = 0; n < 20; n++) {
    await settle();
    const open = [...api.items.values()].filter(d => d.state === 'in_progress');
    if (!open.length) return;
    for (const d of open) await e.changed(api.finish(d.id));
  }
}

test('a link naming another file leaves the rest of the queue running', async () => {
  const results = {current: item => item.file.itemId === 'item-2' ? {ok: false, code: 'link-mismatch'} : null};
  const s = engine(results), e = s.make();
  await e.enqueue([1, 2, 3, 4].map(n => entry(D.normalizeFile(fanFile(n))))); await drain(e, s.api);
  const st = await byItem(e), status = await e.status({states: D.STATES, limit: 1000});
  assert.deepEqual(st, {'item-1': 'completed', 'item-2': 'unresolved', 'item-3': 'completed', 'item-4': 'completed'});
  assert.equal(status.blocked, null, 'the queue is not held');
  assert.equal(status.items.find(i => i.fileKey.includes('item-2')).error, 'link-mismatch');
  // A retry of that file is an explicit choice through the existing controls.
  results.current = () => null;
  const id = status.items.find(i => i.fileKey.includes('item-2')).id;
  await e.command('retry', [id]); await drain(e, s.api);
  assert.equal((await byItem(e))['item-2'], 'completed');
});

test('a queue held by the earlier refusal recovers its remaining files without repeating completed ones', async () => {
  // The earlier build refused the valid links of item-3 and item-4 (two concurrent transfers, as in the
  // reported queue) as incompatible: the whole queue was held.
  const results = {current: item => ['item-3', 'item-4'].includes(item.file.itemId) ? {ok: false, code: 'incompatible'} : null};
  const s = engine(results), e = s.make();
  await e.enqueue([1, 2, 3, 4, 5].map(n => entry(D.normalizeFile(fanFile(n))))); await drain(e, s.api);
  for (let n = 0; n < 3; n++) { await e.retryBlock('incompatible', ENGINE_ACCOUNT); await drain(e, s.api); }
  let status = await e.status({states: D.STATES, limit: 1000});
  assert.equal(status.blocked?.reason, 'incompatible');
  const before = await byItem(e), completed = Object.entries(before).filter(([, v]) => v === 'completed').map(([k]) => k);
  assert.ok(completed.length >= 2 && before['item-3'] === 'queued' && before['item-4'] === 'queued', JSON.stringify(before));
  // The corrected build (an extension reload restarts the engine on the same records); "Check again".
  results.current = () => null;
  const fixed = s.make(), signedBefore = s.acquired.length;
  assert.equal(await fixed.retryBlock('incompatible', ENGINE_ACCOUNT), true);
  await drain(fixed, s.api);
  status = await fixed.status({states: D.STATES, limit: 1000});
  assert.equal(status.blocked, null);
  assert.deepEqual(Object.values(await byItem(fixed)), Array(5).fill('completed'));
  const signedAfter = s.acquired.slice(signedBefore);
  for (const k of completed) assert.ok(!signedAfter.includes(k), k + ' is not requested again');
  assert.equal(s.api.calls.filter(c => c.op === 'download').length, 5, 'each file transferred once');
});

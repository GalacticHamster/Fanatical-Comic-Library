// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 Galactic Hamster
// Content types in the Download Manager. Fanatical Library saves comics as books (its identity kind,
// shared with Galactic Library); an order Fanatical returns types each product. Once a purchase has been
// read, the provider's type decides the item's type for folders and the manager's filters. Observed on the
// live validation account: comic-bundle products are typed "comic" (type and display_type) while their
// saved records say "book", and bundles named "... Comic Collection" without CBZ files went to Books.
import test from 'node:test';
import assert from 'node:assert/strict';
import {fixture} from './download-fanatical-reference.mjs';
import {ACCOUNT, savedState} from './download-fanatical-harness.mjs';
import {background, checked, copy, EBOOKS} from './download-background-harness.mjs';

const ask = {expectedAccount: ACCOUNT};
// The observed comic bundle, named as Fanatical names collections ("Comic Collection", not "bundle").
function comicCollection(type = 'comic') {
  const order = structuredClone(fixture('observed-comic-bundle.json'));
  order.items[0].name = 'Synthetic Horror Comic Collection';
  for (const p of order.items[0].bundles.flatMap(b => b.games)) { p.type = type; p.display_type = type; }
  return order;
}
// Saved as Fanatical Library saves them: every comic and ebook is a "book".
const saved = orders => { const s = savedState(orders); for (const i of s.fanaticalLibraryItems) i.mediaType = 'book'; return s; };
const folders = plan => [...new Set(plan.entries.map(e => e.target.split('/').slice(0, 2).join('/')))];
async function run(orders) {
  const b = await background({orders, state: saved(orders)});
  const before = copy(await b.request('inventory', {}));
  await checked(b);
  const after = copy(await b.request('inventory', {}));
  const ids = after.purchases.map(p => p.purchaseId);
  const plan = copy(await b.request('plan', {purchaseIds: ids, policy: {mode: 'all'}, ...ask}));
  return {before, after, plan, byTitle: Object.fromEntries(after.purchases.map(p => [p.title, p.contentTypes]))};
}

test('comic-bundle products Fanatical types as comics are comics once read, though saved as books', async () => {
  const comics = comicCollection(), {before, byTitle, plan} = await run([comics, EBOOKS]);
  const title = comics.items[0].name;
  assert.deepEqual(before.purchases.find(p => p.title === title).contentTypes, ['book'], 'unread: the saved type');
  assert.deepEqual(byTitle[title], ['comic'], 'read: the type Fanatical reported');
  const comicFolders = folders({entries: plan.entries.filter(e => e.purchaseTitle === title)});
  assert.deepEqual(comicFolders, ['Fanatical Library/Comics'], 'a PDF-only comic is not filed under Books');
  // Directly bought ebooks stay books: Fanatical types them as books.
  for (const p of EBOOKS.items) assert.deepEqual(byTitle[p.name], ['book'], p.name);
  assert.ok(folders({entries: plan.entries.filter(e => e.purchaseTitle !== title)}).every(f => f === 'Fanatical Library/Books'));
});

test('negative control: the same collection typed as books by Fanatical stays in Books', async () => {
  const books = comicCollection('book'), {byTitle, plan} = await run([books]);
  assert.deepEqual(byTitle[books.items[0].name], ['book']);
  // As before this change (HB's path rule): CBZ editions make their items comics, PDF-only items stay
  // books, so the purchase is mixed. The provider's type is used, never inferred from the bundle name.
  assert.deepEqual(folders(plan), ['Fanatical Library/Mixed media']);
});


// A title corrected in Options (Library, classification), as library-data.mjs setMediaOverride saves it.
const corrected = (state, kind = 'comic') => { for (const i of state.fanaticalLibraryItems) Object.assign(i, {automaticMediaType: i.mediaType, mediaType: kind, manualMediaType: kind}); return state; };
const ebookIds = b => b.request('inventory', {}).then(inv => inv.purchases.map(p => p.purchaseId));

test('a title corrected in Options keeps its type over the type Fanatical lists, as HB keeps media overrides', async () => {
  // As observed 2026-12-19: the titles of a "Build your own Graphic Novels" pick-and-mix offer are typed
  // "book" by Fanatical (type and display_type) and ship EPUB and PDF editions, so they file as Books.
  const b = await background({orders: [EBOOKS], state: corrected(saved([EBOOKS]))});
  await checked(b);
  const inv = copy(await b.request('inventory', {}));
  for (const p of inv.purchases) assert.deepEqual(p.contentTypes, ['comic'], p.title);
  const plan = copy(await b.request('plan', {purchaseIds: await ebookIds(b), policy: {mode: 'all'}, ...ask}));
  assert.ok(plan.entries.length > 0);
  assert.deepEqual(folders(plan), ['Fanatical Library/Comics']);
  assert.ok(plan.entries.every(e => e.contentType === 'comic'), 'the files carry the corrected type');
  // Reset to automatic: Fanatical's type decides again.
  const reset = await background({orders: [EBOOKS], state: saved([EBOOKS])});
  await checked(reset);
  assert.deepEqual(folders(copy(await reset.request('plan', {purchaseIds: await ebookIds(reset), policy: {mode: 'all'}, ...ask}))), ['Fanatical Library/Books']);
});

test('a correction never moves a purchase that already has a download folder, and starts nothing', async () => {
  const b = await background({orders: [EBOOKS], state: saved([EBOOKS])});
  await checked(b);
  const ids = await ebookIds(b);
  const plan = copy(await b.request('plan', {purchaseIds: ids, policy: {}, ...ask}));
  await b.request('enqueue', {purchaseIds: ids, policy: {}, fileKeys: plan.entries.filter(e => e.include).map(e => e.fileKey), stamp: plan.stamp, ...ask});
  const targets = Object.fromEntries(plan.entries.map(e => [e.fileKey, e.target]));
  assert.ok(Object.values(targets).every(t => t.startsWith('Fanatical Library/Books/')));
  // The person corrects the titles afterwards; a later read of the order follows.
  await b.area.set({fanaticalLibraryItems: corrected(copy(b.area.data)).fanaticalLibraryItems});
  await b.request('discover', {mode: 'all', expectedAccount: ACCOUNT}); await b.discovered();
  for (const p of copy(await b.request('inventory', {})).purchases) assert.deepEqual(p.contentTypes, ['comic'], 'the manager shows the correction');
  const again = copy(await b.request('plan', {purchaseIds: ids, policy: {mode: 'all'}, ...ask}));
  for (const e of again.entries) if (targets[e.fileKey]) assert.equal(e.target, targets[e.fileKey], 'the recorded folder is kept');
  assert.equal(b.downloads.calls.filter(c => c.op === 'download').length, 0, 'no transfer starts');
});

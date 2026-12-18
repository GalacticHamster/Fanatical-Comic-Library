// Which saved Fanatical purchases the Download Manager lists, and how. Key-only products are left out
// without reading their order (as Humble Library counts key entitlements apart from its items); products a
// read found without downloads are left out; and a pick-and-mix offer is one purchase, as a bundle is,
// from the offer the scan records on each directly bought product. A product keeps the file identities it
// had as a purchase of its own, so download history and backup results stay with it.
import test from 'node:test';
import assert from 'node:assert/strict';
import {projectOrderHistory} from '../src/projection.mjs';
import {parseLibraryBackup} from '../src/library-data.mjs';
import {fixture} from './download-fanatical-reference.mjs';
import {ACCOUNT, purchaseRef} from './download-fanatical-harness.mjs';
import {background, checked, copy} from './download-background-harness.mjs';

const EBOOKS = fixture('observed-direct-ebooks.json'), STEAM = fixture('observed-steam-games.json'), COMICS = fixture('observed-comic-bundle.json');
const OFFERS = fixture('scenario-pick-and-mix-offers.json'), EXTRAS = fixture('inferred-key-product-extras.json');
const ORDERS = [EBOOKS, STEAM, COMICS, OFFERS, EXTRAS];
// The saved library as the real importer writes it (formats, key status, pick-and-mix offers).
async function importerState(orders, {withoutOffers = false} = {}) {
  const projected = await projectOrderHistory(orders.map(o => ({_id: o._id, status: 'COMPLETE'})), orders);
  // As saved before offers were recorded (an existing installation).
  if (withoutOffers) for (const item of projected.items) for (const o of item.purchaseOrigins) delete o.pickAndMix;
  return {fanaticalAccountId: ACCOUNT, fanaticalLibraryItems: projected.items, fanaticalOrderNavigation: {[ACCOUNT]: Object.fromEntries(orders.map(o => [purchaseRef(o._id), o._id]))}};
}
const own = (order, item) => purchaseRef(order._id) + ':' + item._id;
const named = (order, name) => order.items.find(i => i.name === name);
const byTitle = (b, title) => b.F.inventory(b.area.data).purchases.find(p => p.title === title);
async function readAll(b) {
  await checked(b);
  for (let i = 0; i < 300 && (await b.request('inventory')).purchases.some(p => !p.detailsLoadedAt); i++) await new Promise(r => setTimeout(r, 100));
}

test('the scan records each directly bought product\'s pick-and-mix offer; bundles carry none; backups keep it', async () => {
  const {fanaticalLibraryItems: items} = await importerState(ORDERS);
  const origin = name => items.find(i => i.title === name).purchaseOrigins[0];
  assert.equal(origin('Synthetic Ebook A').pickAndMix, 'Synthetic Ebook Pick and Mix');
  assert.equal(origin('Synthetic Standalone Book').pickAndMix, '', 'a standalone product records that it has no offer');
  assert.equal(Object.hasOwn(origin(COMICS.items[0].bundles[0].games[0].name), 'pickAndMix'), false, 'a bundle\'s product carries none');
  const restored = parseLibraryBackup({schemaVersion: 1, items});
  assert.equal(restored.find(i => i.title === 'Synthetic Ebook A').purchaseOrigins[0].pickAndMix, 'Synthetic Ebook Pick and Mix');
});

test('a pick-and-mix offer is one purchase; other offers, other orders, standalone products and bundles are their own', async () => {
  const b = await background({orders: ORDERS, state: await importerState(ORDERS)});
  const purchases = b.F.inventory(b.area.data).purchases, titles = purchases.map(p => p.title);
  const ebooks = purchases.find(p => p.title === 'Synthetic Ebook Pick and Mix' && p.purchaseRef === purchaseRef(EBOOKS._id));
  assert.deepEqual(copy(ebooks.items.map(i => i.itemId).sort()), EBOOKS.items.map(i => i._id).sort());
  assert.equal(purchases.filter(p => p.title === 'Synthetic Ebook Pick and Mix').length, 2, 'the same offer name in another order is another purchase');
  assert.equal(byTitle(b, 'Synthetic Comic Pick and Mix').items.length, 2, 'one offer of one checkout');
  assert.equal(byTitle(b, 'Synthetic Novel Pick and Mix').items.length, 1, 'a second offer of the same checkout stays apart');
  assert.equal(byTitle(b, 'Synthetic Standalone Book').purchaseId, own(OFFERS, named(OFFERS, 'Synthetic Standalone Book')), 'a standalone product keeps its purchase');
  assert.equal(byTitle(b, 'Synthetic Offers Bundle').purchaseId, own(OFFERS, named(OFFERS, 'Synthetic Offers Bundle')), 'a bundle keeps its purchase');
  assert.ok(!titles.includes('Synthetic Game Pick and Mix') && !titles.includes('Synthetic Steam Pick and Mix'), 'offers of keys only are not listed');
  assert.ok(EXTRAS.items.every(g => purchases.some(p => p.purchaseId === own(EXTRAS, g))), 'key products with downloads keep their extras');
  assert.equal(b.pages[7]?.page.requests?.length ?? 0, 0, 'no order was read');
});

test('negative control: without the recorded offer every pick-and-mix product is its own purchase', async () => {
  const b = await background({orders: ORDERS, state: await importerState(ORDERS, {withoutOffers: true})});
  assert.equal(byTitle(b, 'Synthetic Ebook Pick and Mix'), undefined);
  assert.ok(EBOOKS.items.every(e => b.F.inventory(b.area.data).purchases.some(p => p.purchaseId === own(EBOOKS, e))));
});

test('an offer\'s files keep their identities, go to one bundle-style folder, and its order agrees', async () => {
  const before = await background({orders: ORDERS, state: await importerState(ORDERS, {withoutOffers: true})});
  await readAll(before);
  const keysBefore = (await before.db.tx(['files'], 'readonly', t => t.query('files', {}))).filter(f => EBOOKS.items.some(e => e._id === f.itemId)).map(f => f.fileKey).sort();
  const b = await background({orders: ORDERS, state: await importerState(ORDERS)});
  await readAll(b);
  const offer = b.F.inventory(b.area.data).purchases.find(p => p.title === 'Synthetic Ebook Pick and Mix' && p.purchaseRef === purchaseRef(EBOOKS._id));
  const files = (await b.db.tx(['files'], 'readonly', t => t.query('files', {}))).filter(f => f.purchaseId === offer.purchaseId);
  assert.ok(keysBefore.length > 0);
  assert.deepEqual(copy(files.map(f => f.fileKey).sort()), copy(keysBefore), 'the same file keys as before the offer was known');
  const plan = await b.request('plan', {purchaseIds: [offer.purchaseId], policy: {}, expectedAccount: ACCOUNT});
  assert.deepEqual(copy([...new Set(plan.entries.map(e => e.target.split('/').slice(0, -1).join('/')))]), ['Fanatical Library/Books/Synthetic Ebook Pick and Mix']);
  const record = await b.db.tx(['purchases'], 'readonly', t => t.get('purchases', [ACCOUNT, offer.purchaseId]));
  assert.equal(record.status, 'complete'); assert.ok(record.items.every(i => i.resolution === 'verified'));
});

test('an existing installation: downloads made before the offer was known stay completed and counted', async () => {
  const old = await background({orders: ORDERS, state: await importerState(ORDERS, {withoutOffers: true})});
  await readAll(old);
  const D = old.context.LibraryDownloads, files = (await old.db.tx(['files'], 'readonly', t => t.query('files', {}))).filter(f => f.itemId === EBOOKS.items[0]._id);
  await old.db.tx(['history'], 'readwrite', async t => { for (const f of files) await t.put('history', {accountId: ACCOUNT, fileKey: f.fileKey, purchaseId: f.purchaseId, intendedPath: 'Fanatical Library/Books/x/' + f.fileName, intendedName: f.fileName, actualName: f.fileName, completedAt: '2026-11-02T00:00:00.000Z', evidence: 'browser-reported-complete', sizeCheck: 'matches-expected', signature: D.signature(f), expectedSize: f.expectedSize}); });
  // The next library scan records the offers (as an Import new purchases does); the manager restarts.
  await old.area.set({fanaticalLibraryItems: (await importerState(ORDERS)).fanaticalLibraryItems});
  const b = await background({orders: ORDERS, shared: old.shared, tabs: old.pages});
  const offer = b.F.inventory(b.area.data).purchases.find(p => p.title === 'Synthetic Ebook Pick and Mix' && p.purchaseRef === purchaseRef(EBOOKS._id));
  await readAll(b);
  const plan = await b.request('plan', {purchaseIds: [offer.purchaseId], policy: {}, expectedAccount: ACCOUNT});
  assert.ok(files.length >= 1);
  assert.ok(plan.summary.completedBefore >= 1, JSON.stringify(plan.summary));
  assert.ok((await b.request('purchase-activity', {kind: 'completed', expectedAccount: ACCOUNT})).includes(offer.purchaseId), 'the Downloaded filter counts the offer');
});

test('after a read, a product Fanatical lists without downloads is not listed; a purchase left without products disappears', async () => {
  const state = await importerState(ORDERS);
  for (const item of state.fanaticalLibraryItems) for (const o of item.purchaseOrigins) delete o.keyStatus;
  const b = await background({orders: ORDERS, state});
  assert.ok((await b.request('inventory')).purchases.some(p => p.title === 'Synthetic Game Pick and Mix'));
  await readAll(b);
  const listed = copy((await b.request('inventory')).purchases);
  assert.ok(!listed.some(p => p.title === 'Synthetic Game Pick and Mix'), 'checked keys without downloads are gone');
  assert.ok(listed.some(p => p.purchaseId === own(EXTRAS, EXTRAS.items[0])), 'a key product with extras stays');
});

test('the manager reports the orders a library import still has to read for their offers; none for a current library', async () => {
  const fresh = await background({orders: ORDERS, state: await importerState(ORDERS)});
  assert.equal((await fresh.request('inventory')).libraryUpdate.orders, 0, 'a library saved with offers needs no update');
  const state = await importerState(ORDERS, {withoutOffers: true});
  const old = await background({orders: ORDERS, state});
  const direct = new Set(state.fanaticalLibraryItems.flatMap(i => i.purchaseOrigins.filter(o => o.bundle.sourceItemId === i.sourceItemId).map(o => o.purchaseRef)));
  assert.equal((await old.request('inventory')).libraryUpdate.orders, direct.size, 'every order with directly bought products');
  assert.ok(!direct.has(purchaseRef(COMICS._id)), 'an order of bundles only needs no update');
  // An import that read one of those orders: the count follows the saved library.
  const current = (await importerState(ORDERS)).fanaticalLibraryItems, ebooks = purchaseRef(EBOOKS._id);
  await old.area.set({fanaticalLibraryItems: state.fanaticalLibraryItems.map(i => i.purchaseOrigins.some(o => o.purchaseRef === ebooks) ? current.find(c => c.sourceItemId === i.sourceItemId) : i)});
  assert.equal((await old.request('inventory')).libraryUpdate.orders, direct.size - 1);
  assert.equal(old.pages[7]?.page.requests?.length ?? 0, 0, 'opening the manager reads no order');
});

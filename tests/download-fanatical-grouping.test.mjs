// Which saved Fanatical purchases the Download Manager lists, and how: key-only products are left out
// without reading their order (as Humble Library counts key entitlements apart from its items), products a
// read found without downloads are left out, and directly bought pick-and-mix products of one order and
// offer are shown together. Grouping is presentation only: every product keeps its purchase identity.
import test from 'node:test';
import assert from 'node:assert/strict';
import {projectOrderHistory} from '../src/projection.mjs';
import {fixture} from './download-fanatical-reference.mjs';
import {ACCOUNT, purchaseRef} from './download-fanatical-harness.mjs';
import {background, checked, copy} from './download-background-harness.mjs';

const EBOOKS = fixture('observed-direct-ebooks.json'), STEAM = fixture('observed-steam-games.json'), COMICS = fixture('observed-comic-bundle.json');
const OFFERS = fixture('scenario-pick-and-mix-offers.json'), EXTRAS = fixture('inferred-key-product-extras.json');
const ORDERS = [EBOOKS, STEAM, COMICS, OFFERS, EXTRAS];
// The saved library as the real importer writes it (formats, key status), for these orders.
async function importerState(orders) {
  const projected = await projectOrderHistory(orders.map(o => ({_id: o._id, status: 'COMPLETE'})), orders);
  return {fanaticalAccountId: ACCOUNT, fanaticalLibraryItems: projected.items, fanaticalOrderNavigation: {[ACCOUNT]: Object.fromEntries(orders.map(o => [purchaseRef(o._id), o._id]))}};
}
const id = (order, item) => purchaseRef(order._id) + ':' + item._id;
const named = (order, name) => order.items.find(i => i.name === name);
// Every purchase read (discovery paces its reads).
async function readAll(b) {
  await checked(b);
  for (let i = 0; i < 300 && (await b.request('inventory')).purchases.some(p => !p.detailsLoadedAt); i++) await new Promise(r => setTimeout(r, 100));
}

test('key-only products are not listed, without reading their order; key products with downloads and unread products are', async () => {
  const b = await background({orders: ORDERS, state: await importerState(ORDERS)});
  const listed = new Set((await b.request('inventory')).purchases.map(p => p.purchaseId));
  for (const g of STEAM.items) assert.ok(!listed.has(id(STEAM, g)), 'Steam key ' + g.name);
  for (const name of ['Synthetic Offer C Game 1', 'Synthetic Offer C Game 2']) assert.ok(!listed.has(id(OFFERS, named(OFFERS, name))), name);
  for (const g of EXTRAS.items) assert.ok(listed.has(id(EXTRAS, g)), 'a key product with downloads keeps its supplements: ' + g.name);
  for (const e of EBOOKS.items) assert.ok(listed.has(id(EBOOKS, e)), e.name);
  assert.ok(listed.has(id(COMICS, COMICS.items[0])));
  assert.equal(b.pages[7]?.page.requests?.length ?? 0, 0, 'no order was read');
  const inv = b.F.inventory(b.area.data);
  assert.equal(inv.purchases.some(p => p.items.some(i => STEAM.items.some(g => g._id === i.itemId))), false);
});

test('negative control: without key status every Steam key would be listed until its order is read', async () => {
  const state = await importerState(ORDERS);
  for (const item of state.fanaticalLibraryItems) for (const o of item.purchaseOrigins) delete o.keyStatus;
  const b = await background({orders: ORDERS, state});
  const listed = new Set((await b.request('inventory')).purchases.map(p => p.purchaseId));
  assert.ok(STEAM.items.every(g => listed.has(id(STEAM, g))));
});

test('after a read, pick-and-mix products of one order and offer are grouped; other purchases are not', async () => {
  const b = await background({orders: ORDERS, state: await importerState(ORDERS)});
  const before = copy((await b.request('inventory')).purchases);
  await readAll(b);
  const after = copy((await b.request('inventory')).purchases), by = new Map(after.map(p => [p.purchaseId, p]));
  assert.deepEqual(after.map(p => p.purchaseId).sort(), before.map(p => p.purchaseId).sort(), 'identities unchanged');
  const ebookGroup = new Set(EBOOKS.items.map(e => by.get(id(EBOOKS, e)).group?.key));
  assert.equal(ebookGroup.size, 1); assert.ok([...ebookGroup][0]);
  assert.equal(by.get(id(EBOOKS, EBOOKS.items[0])).group.title, 'Synthetic Ebook Pick and Mix');
  const key = name => by.get(id(OFFERS, named(OFFERS, name))).group?.key ?? null;
  assert.equal(key('Synthetic Offer A Book 1'), key('Synthetic Offer A Book 2'), 'one offer in one checkout');
  assert.notEqual(key('Synthetic Offer A Book 1'), key('Synthetic Offer B Book'), 'two offers in one checkout stay apart');
  assert.notEqual(key('Synthetic Same Name Offer Book'), [...ebookGroup][0], 'the same offer name in another order stays apart');
  assert.equal(key('Synthetic Standalone Book'), null, 'a standalone product is its own purchase');
  assert.equal(by.get(id(OFFERS, named(OFFERS, 'Synthetic Offers Bundle'))).group, null, 'a bundle is its own purchase');
  assert.equal(by.get(id(COMICS, COMICS.items[0])).group, null);
  // Plans, folders and files keep each product's own purchase.
  const members = EBOOKS.items.map(e => id(EBOOKS, e));
  const plan = await b.request('plan', {purchaseIds: members, policy: {}, expectedAccount: ACCOUNT});
  assert.deepEqual([...new Set(plan.entries.map(e => e.purchaseId))].sort(), members.sort());
  assert.equal(new Set(plan.entries.map(e => e.target.split('/').slice(0, -1).join('/'))).size, members.length, 'each product keeps its own folder');
});

test('after a read, a product Fanatical lists without downloads is not listed; a purchase left without products disappears', async () => {
  const state = await importerState(ORDERS);
  for (const item of state.fanaticalLibraryItems) for (const o of item.purchaseOrigins) delete o.keyStatus;
  const b = await background({orders: ORDERS, state});
  assert.ok((await b.request('inventory')).purchases.some(p => p.purchaseId === id(STEAM, STEAM.items[0])));
  await readAll(b);
  const listed = copy((await b.request('inventory')).purchases);
  assert.ok(!listed.some(p => STEAM.items.some(g => p.purchaseId === id(STEAM, g))), 'checked keys without downloads are gone');
  assert.ok(listed.some(p => p.purchaseId === id(EXTRAS, EXTRAS.items[0])), 'a key product with extras stays');
});

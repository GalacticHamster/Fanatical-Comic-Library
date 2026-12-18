// The installed manager page's purchase list for Fanatical pick-and-mix orders, in a disposable headless
// browser against this run's local synthetic Fanatical server (development test package).
//   node tests/download-grouping-runtime.mjs [--firefox]
// The saved library is written by the real importer projection (key status, formats). Steam keys bought in
// a pick-and-mix offer are never listed; after the orders are read, the ebooks of one pick-and-mix offer
// are one expandable purchase whose titles stay individually selectable; a second offer in the same
// checkout, a standalone ebook and a bundle are their own purchases.
import assert from 'node:assert/strict';
import {projectOrderHistory} from '../src/projection.mjs';
import {ACCOUNT, purchaseRef} from './download-fanatical-harness.mjs';
import {orderBuilder, detail, syntheticFanatical, testPackage, launch} from './helpers/download-browser.mjs';

const firefox = process.argv.includes('--firefox'), name = firefox ? 'Firefox' : 'Chrome';
const log = check => console.log(`PASS installed ${name} purchase list: ${check}`);
const {file, product, bundle, order} = orderBuilder();
const offer = (p, name) => ({...p, bundles: [], pickAndMix: name});
const steam = (title, name) => ({...product(title, 'game', []), downloads: [], drm: {steam: true}, bundles: [], pickAndMix: name});
const ORDERS = [
  order('2026-09-01T00:00:00.000Z', [steam('Synthetic Key Game 1', 'Synthetic Game Pick and Mix'), steam('Synthetic Key Game 2', 'Synthetic Game Pick and Mix')]),
  order('2026-10-01T00:00:00.000Z', [
    offer(product('Synthetic Offer Book 1', 'book', [file('offer one.epub', 'epub', 1000)]), 'Synthetic Ebook Pick and Mix'),
    offer(product('Synthetic Offer Book 2', 'book', [file('offer two.epub', 'epub', 1100)]), 'Synthetic Ebook Pick and Mix'),
    offer(product('Synthetic Other Offer Book', 'book', [file('other offer.epub', 'epub', 1200)]), 'Synthetic Novel Pick and Mix'),
    {...product('Synthetic Standalone Book', 'book', [file('standalone.epub', 'epub', 1300)]), bundles: []},
    bundle('Synthetic Comic Bundle', [product('Synthetic Comic 1', 'comic', [file('comic 1.cbz', 'cbz', 1400)]), product('Synthetic Comic 2', 'comic', [file('comic 2.cbz', 'cbz', 1500)])])])
];
const served = ORDERS.map(detail);
const projected = await projectOrderHistory(served.map(o => ({_id: o._id, status: 'COMPLETE'})), served);
const state = {fanaticalAccountId: ACCOUNT, fanaticalLibraryItems: projected.items, fanaticalOrderNavigation: {[ACCOUNT]: Object.fromEntries(served.map(o => [purchaseRef(o._id), o._id]))}};
const site = await syntheticFanatical(ORDERS);
const browser = await launch({firefox, files: await testPackage({firefox, origin: site.origin})});
const {open, run, dl, until, click, textOf} = browser;
const rowLabels = () => run('manager', 'return [...document.querySelectorAll("#dl-purchases > .dl-select-row > details > summary")].map(s => s.textContent);');
try {
  await open('manager', browser.managerUrl);
  await until('the manager page', () => run('manager', 'return Boolean(globalThis.FanaticalDownloadManager);'));
  await run('manager', `await fan.set(${JSON.stringify(state)}); return true;`);
  await open('fanatical', site.origin + '/en/orders');
  await open('manager', browser.managerUrl);
  await click('manager', '#dl-enable');
  await until('the Fanatical tab registers', async () => (await dl('state')).providerTabs === 1);
  await until('the list', async () => (await rowLabels()).length > 0);
  let labels = await rowLabels();
  assert.ok(!labels.some(l => /Key Game/u.test(l)), 'key-only products are not listed before any read: ' + JSON.stringify(labels));
  assert.equal(labels.length, 5, JSON.stringify(labels));
  log('before any order is read: the pick-and-mix Steam keys are not listed; ' + labels.length + ' purchases');
  assert.equal(site.seen.orders, 0);

  await dl('discover', {mode: 'all', expectedAccount: ACCOUNT});
  await until('every purchase is read', async () => (await dl('inventory')).purchases.every(p => p.detailsLoadedAt), 900);
  await until('the grouped list', async () => (await rowLabels()).length === 4, 300);
  labels = await rowLabels();
  assert.ok(labels.some(l => l.startsWith('Synthetic Ebook Pick and Mix')), JSON.stringify(labels));
  assert.ok(labels.some(l => l.startsWith('Synthetic Other Offer Book')), 'a second offer of one item stays its own purchase: ' + JSON.stringify(labels));
  assert.ok(labels.some(l => l.startsWith('Synthetic Standalone Book')) && labels.some(l => l.startsWith('Synthetic Comic Bundle')));
  assert.match(await textOf('manager', '#dl-inventory-status'), /4 matching purchases of 4/u);
  log('after the orders are read: ' + JSON.stringify(labels.map(l => l.split(' · ')[0])));

  // The offer opens to its titles; each title is selectable on its own and the offer selects both.
  await run('manager', 'const d = [...document.querySelectorAll("#dl-purchases details")].find(d => d.querySelector("summary").textContent.startsWith("Synthetic Ebook Pick and Mix")); d.open = true; return true;');
  await until('the offer\'s titles', async () => (await run('manager', 'return [...document.querySelectorAll("#dl-purchases details[open] .dl-children input[type=checkbox]")].map(i => i.getAttribute("aria-label"));')).length === 2);
  await run('manager', 'document.querySelector("#dl-purchases details[open] .dl-children input[aria-label=\'Select Synthetic Offer Book 2\']").click(); return true;');
  assert.equal(await textOf('manager', '#dl-selection'), '1 title selected in 1 purchase.');
  await run('manager', 'document.querySelector("input[aria-label=\'Select all eligible titles in Synthetic Ebook Pick and Mix\']").click(); return true;');
  await until('the offer is selected', async () => (await textOf('manager', '#dl-selection')) === '2 titles selected in 2 purchases.');
  log('the pick-and-mix offer expands to its two titles; one title or the whole offer can be selected');
  await click('manager', '#dl-plan');
  await until('the plan', () => run('manager', 'return document.querySelectorAll("#dl-plan-list > details").length === 2;'), 300);
  const plan = await run('manager', 'return [...document.querySelectorAll("#dl-plan-list > details > summary")].map(s => s.textContent);');
  assert.ok(plan.every(p => /1 file selected/u.test(p)), JSON.stringify(plan));
  log('the plan keeps each title\'s own purchase and folder: ' + JSON.stringify(plan.map(p => p.split(' · ').at(-1))));
  assert.deepEqual(site.seen.forbidden, []); assert.equal(site.seen.links, 0);
  console.log(`Installed ${name} purchase list checks passed.`);
} finally {
  await browser.close();
  site.close();
}

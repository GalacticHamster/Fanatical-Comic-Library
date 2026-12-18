// Pick-and-mix purchases in the installed Download Manager through ordinary use, in a disposable headless
// browser against this run's local synthetic Fanatical server (list and detail API, Orders page).
//   node tests/download-pick-and-mix-runtime.mjs [--firefox] [--fresh]
// Default (an existing installation): release candidate 1 scans the library and downloads a pick-and-mix
// title, the installation updates to candidate 2 (whose manager still lists each pick-and-mix title as a
// purchase), then to this build. One ordinary "Import new purchases" reads the orders whose directly bought
// products have no recorded offer; afterwards each pick-and-mix offer is one purchase with its titles, in a
// bundle-style folder, with the earlier download still recognized. --fresh: this build from the start.
// Nothing is seeded into storage and no internal read is forced: the importer button and the manager's
// own controls do the work.
import assert from 'node:assert/strict';
import {fileURLToPath} from 'node:url';
import {setTimeout as pause} from 'node:timers/promises';
import {orderBuilder, syntheticFanatical, testPackage, launch} from './helpers/download-browser.mjs';

const firefox = process.argv.includes('--firefox'), fresh = process.argv.includes('--fresh'), name = firefox ? 'Firefox' : 'Chrome';
const log = check => console.log(`PASS installed ${name} pick and mix${fresh ? ' (fresh)' : ''}: ${check}`);
const archive = rc => fileURLToPath(new URL(`../dist/1.1.0-${rc}/FanaticalLibrary-1.1.0${firefox ? '-firefox' : ''}.zip`, import.meta.url));
const {file, product, bundle, order} = orderBuilder();
const pick = (title, offer, files) => ({...product(title, 'book', files), bundles: [], pickAndMix: offer});
const key = (title, offer) => ({...product(title, 'game', []), downloads: [], drm: {steam: true}, bundles: [], pickAndMix: offer});
const GN = 'Synthetic Graphic Novel Pick and Mix', NOVEL = 'Synthetic Novel Pick and Mix';
const ORDERS = [
  order('2026-09-01T00:00:00.000Z', [key('Synthetic Key Game 1', 'Synthetic Game Pick and Mix'), key('Synthetic Key Game 2', 'Synthetic Game Pick and Mix')]),
  order('2026-10-01T00:00:00.000Z', [pick('Synthetic Novel One', GN, [file('novel one.epub', 'epub', 1000)]), pick('Synthetic Novel Two', GN, [file('novel two.epub', 'epub', 1100)]),
    pick('Synthetic Novel Three', GN, [file('novel three.epub', 'epub', 1200)]), pick('Synthetic Other Offer Book', NOVEL, [file('other offer.epub', 'epub', 1300)]),
    {...product('Synthetic Standalone Book', 'book', [file('standalone.epub', 'epub', 1400)]), bundles: []}]),
  order('2026-11-01T00:00:00.000Z', [bundle('Synthetic Comic Bundle', [product('Synthetic Comic 1', 'comic', [file('comic 1.cbz', 'cbz', 1500)]), product('Synthetic Comic 2', 'comic', [file('comic 2.cbz', 'cbz', 1600)])])])
];
const site = await syntheticFanatical(ORDERS);
const browser = await launch({firefox, files: await testPackage({firefox, origin: site.origin, ...(fresh ? {} : {archive: archive('rc1')})})});
const {open, run, dl, until, click, textOf, grant, value} = browser;
const rows = () => run('manager', 'return [...document.querySelectorAll("#dl-purchases > .dl-select-row > details > summary")].map(s => s.textContent.split(" · ")[0]);');
const listed = () => until('the purchase list', async () => { const r = await rows(); return r.length ? r : null; }, 300);
async function manager() {
  await open('manager', browser.managerUrl);
  await until('the manager page', () => run('manager', 'return Boolean(globalThis.FanaticalDownloadManager) && document.readyState === "complete";'));
}
async function orders() {
  await open('fanatical', site.origin + '/en/orders');
  await until('the importer panel', () => run('fanatical', 'return Boolean(document.querySelector("#fanatical-library-importer [data-import-mode=new]"));'), 300);
}
// The importer's "Import new purchases", as a person uses it; returns the order details it read.
// The one-time update notice: its text when shown, null when hidden.
const notice = () => run('manager', 'const n = document.getElementById("dl-library-update"); return n && !n.hidden && n.getClientRects().length ? n.textContent : null;');
async function importNew({partial = false} = {}) {
  await orders();
  const before = site.seen.orders;
  await run('fanatical', 'document.querySelector("#fanatical-library-importer [data-import-mode=new]").click(); return true;');
  await until('the scan starts', () => run('fanatical', 'return document.querySelector("#fanatical-library-importer [data-import-mode=new]").disabled;'), 100).catch(() => {});
  await until('the scan finishes', () => run('fanatical', 'return !document.querySelector("#fanatical-library-importer [data-import-mode=new]").disabled;'), 600);
  const status = await run('fanatical', 'return document.querySelector("#fanatical-library-importer output")?.textContent ?? "";');
  if (!partial) assert.doesNotMatch(status, /failed/iu, status);
  return site.seen.orders - before;
}
// Prepare download plan for the whole library, as from Select content (it reads unread purchases).
async function prepare() {
  await run('manager', 'document.querySelector("[data-view=library]").click(); return true;');
  await click('manager', '#dl-select-all');
  await click('manager', '#dl-plan');
  await until('the plan', () => run('manager', 'return document.querySelectorAll("#dl-plan-list > details").length > 0 && !/Checking|Reading/u.test(document.getElementById("dl-plan-summary").textContent);'), 900);
  return run('manager', 'return [...document.querySelectorAll("#dl-plan-list > details > summary")].map(s => s.textContent);');
}
try {
  const first = await importNew();
  log(`${fresh ? 'this build' : 'candidate 1'} scanned the library with Import new purchases (${first} order details read)`);
  await manager();
  await click('manager', '#dl-enable');
  await until('the Fanatical tab registers', async () => (await dl('state')).providerTabs >= 1);
  if (fresh) {
    await until('the list', async () => (await rows()).length === 4, 300);
    const first = await rows();
    assert.deepEqual([...first].sort(), ['Synthetic Comic Bundle', 'Synthetic Standalone Book', GN, NOVEL].sort(), JSON.stringify(first));
    log('a fresh installation lists each pick-and-mix offer as one purchase after its first scan, before any file check: ' + JSON.stringify(first));
    assert.equal(await notice(), null, 'a fresh library needs no update notice');
    log('a fresh, fully scanned library shows no update notice');
  } else {
    // ---------------------------------------------------------------- candidate 1: files read, one title downloaded
    await prepare();
    if (firefox) { await grant(); await until('permission', async () => (await dl('state')).permission); }
    const inv = await dl('inventory'), one = inv.purchases.find(p => p.title === 'Synthetic Novel One');
    const plan = await dl('plan', {purchaseIds: [one.purchaseId], policy: {}, expectedAccount: (await dl('inventory')).accountId});
    await dl('enqueue', {purchaseIds: [one.purchaseId], policy: {}, fileKeys: plan.entries.filter(e => e.include).map(e => e.fileKey), stamp: plan.stamp, expectedAccount: (await dl('inventory')).accountId});
    await until('the title is downloaded', async () => (await dl('history')).length === 1, 600);
    var downloaded = (await dl('history'))[0];
    log('candidate 1 read the files and downloaded "Synthetic Novel One" (' + downloaded.intendedPath + ')');

    // ---------------------------------------------------------------- candidate 2: the reported behavior
    await browser.upgrade(await testPackage({firefox, origin: site.origin, archive: archive('rc2')}));
    await manager(); await orders(); await open('manager', browser.managerUrl);
    await until('the list', async () => (await rows()).length > 0, 300);
    await prepare();
    await manager();
    const rc2 = await listed();
    assert.ok(['Synthetic Novel One', 'Synthetic Novel Two', 'Synthetic Novel Three'].every(t => rc2.includes(t)) && !rc2.includes(GN), 'candidate 2 lists each pick-and-mix title: ' + JSON.stringify(rc2));
    log('reproduced with candidate 2: after a plan, the pick-and-mix titles are still separate purchases ' + JSON.stringify(rc2));

    // ---------------------------------------------------------------- this build
    await browser.upgrade(await testPackage({firefox, origin: site.origin}));
    const opened = site.seen.orders;
    await manager();
    const shown = await until('the update notice', notice, 300);
    assert.match(shown, /2 orders/u); assert.match(shown, /Import new purchases/u); assert.match(shown, /download history/u);
    // PM_SCREENSHOT=<file.png>: keep a picture of the notice for review.
    if (process.env.PM_SCREENSHOT) (await import('node:fs')).writeFileSync(process.env.PM_SCREENSHOT, await browser.screenshot('manager'));
    await pause(1500);
    assert.equal(site.seen.orders, opened, 'opening the manager reads no order');
    log('after the update, the manager shows the one-time library update notice for 2 orders and reads nothing by itself');
    // The notice's action opens Fanatical's Orders page, where Import new purchases runs.
    const ordersPages = async () => {
      if (!firefox) return (await browser.driver.send('Target.getTargets')).targetInfos.filter(t => t.type === 'page' && t.url.startsWith(site.origin + '/en/orders')).length;
      const current = value(await browser.driver.send('WebDriver:GetWindowHandle')); let n = 0;
      for (const h of value(await browser.driver.send('WebDriver:GetWindowHandles'))) { await browser.driver.send('WebDriver:SwitchToWindow', {handle: h, focus: false}); if (value(await browser.driver.send('WebDriver:GetCurrentURL')).startsWith(site.origin + '/en/orders')) n++; }
      await browser.driver.send('WebDriver:SwitchToWindow', {handle: current, focus: false}); return n;
    };
    const pagesBefore = await ordersPages();
    await click('manager', '#dl-library-update-open');
    await until('the Orders page opens', async () => (await ordersPages()) > pagesBefore, 100);
    log('Open Fanatical Orders opens the Orders page with its Import new purchases');
    // An interrupted import: one order cannot be read; the notice stays and counts what remains.
    const gnOrder = ORDERS[1]._id;
    site.failOrders = new Set([gnOrder]);
    await importNew({partial: true});
    site.failOrders = new Set();
    await manager();
    const remaining = await until('the notice after a partial import', async () => { const t = await notice(); return t && /1 order\b/u.test(t) ? t : null; }, 300);
    assert.ok(remaining && (await listed()).includes('Synthetic Novel One'), 'the unread order\'s titles are still separate');
    log('an import that could not read one order leaves the notice for that 1 order, and its titles still separate');
    await importNew();
    await manager();
    await until('the notice disappears', async () => (await notice()) === null, 300);
    log('the next Import new purchases completes the update and the notice disappears');
  }
  await manager();
  await until('the grouped list', async () => (await rows()).includes(GN), 300);
  const shown = await rows();
  assert.equal(shown.length, 4, JSON.stringify(shown));
  assert.deepEqual([...shown].sort(), ['Synthetic Comic Bundle', 'Synthetic Standalone Book', GN, NOVEL].sort(), JSON.stringify(shown));
  // The offer opens to its titles, each selectable.
  await run('manager', `const d = [...document.querySelectorAll("#dl-purchases details")].find(d => d.querySelector("summary").textContent.startsWith(${JSON.stringify(GN)})); d.open = true; return true;`);
  await until('the offer\'s titles', async () => (await run('manager', 'return document.querySelectorAll("#dl-purchases details[open] .dl-children input[type=checkbox]").length;')) === 3);
  log('the pick-and-mix offer is one purchase with 3 titles; the second offer, the standalone book and the bundle are their own; the keys are not listed: ' + JSON.stringify(shown));

  // Plans read the offer's purchase and file it like a bundle; the earlier download is still recognized.
  const inv = await dl('inventory'), offer = inv.purchases.find(p => p.title === GN);
  const readBefore = site.seen.orders;
  const planned = await prepare();
  assert.ok(planned.some(p => p.startsWith(GN)), JSON.stringify(planned));
  const plan = await dl('plan', {purchaseIds: [offer.purchaseId], policy: {}, expectedAccount: (await dl('inventory')).accountId});
  assert.deepEqual([...new Set(plan.entries.map(e => e.target.split('/').slice(0, 3).join('/')))], ['Fanatical Library/Books/' + GN], 'one bundle-style folder: ' + JSON.stringify(plan.entries.map(e => e.target)));
  if (!fresh) {
    assert.equal(plan.summary.completedBefore, 1, 'the title downloaded by candidate 1 is still completed');
    assert.ok(plan.entries.some(e => e.fileKey === downloaded.fileKey), 'its file keeps its identity');
    const completedIds = await dl('purchase-activity', {kind: 'completed', expectedAccount: (await dl('inventory')).accountId});
    assert.ok(completedIds.includes(offer.purchaseId), 'the Downloaded filter counts the offer');
  }
  log(`Prepare download plan read the offer once (${site.seen.orders - readBefore} order details) and files its titles under ${GN}` + (fresh ? '' : '; the earlier download stays completed under its file identity'));

  // Backup plan, restarts and later scans keep the grouping.
  await run('manager', 'document.querySelector("[data-view=backup]").click(); return true;');
  await run('manager', 'document.querySelector("[data-backup-mode=create]").click(); return true;');
  await until('the backup plan button', () => run('manager', 'return Boolean(document.getElementById("dl-backup-create-plan")?.offsetParent);'), 300);
  await click('manager', '#dl-backup-create-plan');
  await until('the backup plan', () => run('manager', 'return document.querySelectorAll("#dl-plan-list > details").length > 0;'), 900);
  const backupPlan = await run('manager', 'return [...document.querySelectorAll("#dl-plan-list > details > summary")].map(s => s.textContent.split(" · ")[0]);');
  assert.ok(backupPlan.includes(GN) && !backupPlan.some(t => /Novel (One|Two|Three)/u.test(t)), JSON.stringify(backupPlan));
  log('Create a new backup → Prepare a library download plan lists the grouped purchases');
  await browser.restart(); await manager();
  assert.deepEqual((await listed()).sort(), [...shown].sort(), 'after a background restart');
  // A later update reads again only what any Quick update reads (orders whose list summary is sparse).
  const again = await importNew();
  await manager();
  assert.deepEqual((await listed()).sort(), [...shown].sort(), 'after a later scan');
  assert.equal(await notice(), null, 'no notice after a restart and a later import');
  log(`the grouping persists across a background restart, the manager reopening and a later Import new purchases (${again} order details read, as any Quick update reads orders with sparse summaries)`);
  assert.deepEqual(site.seen.forbidden, []);
  console.log(`Installed ${name} pick-and-mix checks passed.`);
} finally {
  await browser.close();
  site.close();
}

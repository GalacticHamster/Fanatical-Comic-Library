// The installed Download Manager (its page and background) in a disposable Chrome or Firefox profile.
//   node tests/download-runtime.mjs [--firefox]
// A development test package of the release files: the Fanatical adapter's origin, link-request seam and
// test link origins point at this run's local synthetic Fanatical server. The real manager page is driven
// through its controls; an extra test page stands for another extension page. Files go to a temporary
// download directory. No real account, Fanatical request or personal library is involved.
// Shared setup: tests/helpers/download-browser.mjs.
import assert from 'node:assert/strict';
import {readdir, stat} from 'node:fs/promises';
import {join} from 'node:path';
import {setTimeout as pause} from 'node:timers/promises';
import {savedState, ACCOUNT} from './download-fanatical-harness.mjs';
import {orderBuilder, filesOf, detail, syntheticFanatical, testPackage, launch} from './helpers/download-browser.mjs';

const firefox = process.argv.includes('--firefox'), name = firefox ? 'Firefox' : 'Chrome';
const log = check => console.log(`PASS installed ${name}: ${check}`);
const SLOW = 640 * 1024, {file, product, bundle, order} = orderBuilder();
const ORDERS = [
  order('2026-10-01T00:00:00.000Z', [product('Synthetic Prose', 'book', [file('prose.epub', 'epub', 1000), file('prose.pdf', 'pdf', 2000)]), product('Synthetic Slow Book', 'book', [file('slow.epub', 'epub', SLOW)])]),
  order('2026-11-01T00:00:00.000Z', [bundle('Synthetic Comic Bundle', [product('Synthetic Comic 1', 'comic', [file('comic 1.cbz', 'cbz', 3000)]), product('Synthetic Comic 2', 'comic', [file('comic 2.cbz', 'cbz', 3000)])])])
];
const BY_NAME = new Map(filesOf(ORDERS).map(f => [f.fileName, f]));
const site = await syntheticFanatical(ORDERS, {slowSize: SLOW});
const files = await testPackage({firefox, origin: site.origin});
files.set('src/test-other.html', Buffer.from('<!doctype html><html><head><meta charset="utf-8"><title>Other page</title></head><body><p>Another extension page</p></body></html>'));
const browser = await launch({firefox, files});
const {driver, tabs, downloads, extensionId, managerUrl, value} = browser;
const {open, front, run, dl, until, click, shown, textOf, grant, restart} = browser;
try {
  // ------------------------------------------------------------ fresh install
  await open('manager', managerUrl);
  await until('the manager page loads', () => run('manager', 'return Boolean(globalThis.FanaticalDownloadManager);'));
  const fresh = await dl('state');
  assert.equal(fresh.experimental, false); assert.equal(fresh.providerTabs, 0); assert.equal(fresh.permission, !firefox);
  assert.equal((await run('manager', 'return Object.keys(await fan.get(null)).filter(k => /^fanaticalDownload/u.test(k)).length;')), 0, 'a fresh install stores no manager setting');
  await until('the setup notice', () => shown('manager', '#dl-setup'));
  log('fresh install: the manager page offers to enable it; nothing is stored' + (firefox ? ' and no downloads permission is held' : ''));
  const state = savedState(ORDERS.map(detail));
  await run('manager', `await fan.set(${JSON.stringify(state)}); return true;`);
  const libraryKeys = Object.keys(state), library = async () => run('manager', `return JSON.stringify(await fan.get(${JSON.stringify(libraryKeys)}));`), librarySnapshot = await library();

  // ------------------------------------------------------------ unauthorized senders
  await open('other', managerUrl.replace('src/downloads.html', 'src/test-other.html'));
  assert.equal(await run('other', 'const r = await fan.dl("state"); return r.ok === false && r.error;'), 'Untrusted download request.');
  await open('fanatical', site.origin + '/en/orders');
  assert.equal(await run('fanatical', 'return typeof globalThis.chrome?.runtime?.sendMessage + "/" + typeof globalThis.browser?.runtime;'), 'undefined/undefined', 'a Fanatical page has no extension messaging');
  await pause(1500);
  assert.equal((await dl('state')).providerTabs, 0, 'a disabled manager registers no Fanatical tab');
  log('another extension page is refused; a Fanatical page cannot message the extension; nothing registers while disabled');

  // The importer panel on the Orders page opens the manager, as Humble Library's sync panel does.
  const managerTabs = async () => firefox ? value(await driver.send('WebDriver:GetWindowHandles')).length : (await driver.send('Target.getTargets')).targetInfos.filter(t => t.type === 'page' && t.url.startsWith(managerUrl)).length;
  const before = await managerTabs();
  await until('the importer panel offers the Download Manager', () => run('fanatical', 'return [...document.querySelectorAll("#fanatical-library-importer button")].some(b => b.textContent === "Download Manager" && !b.hidden);'), 300);
  await run('fanatical', '[...document.querySelectorAll("#fanatical-library-importer button")].find(b => b.textContent === "Download Manager").click(); return true;');
  await until('a manager tab opens', async () => await managerTabs() > before, 100);
  if (firefox) await driver.send('WebDriver:SwitchToWindow', {handle: tabs.manager});
  await front('manager');
  log('the importer panel on the Orders page opens the Download Manager');

  // ------------------------------------------------------------ enable from the page: no permission request
  await click('manager', '#dl-enable');
  await until('the setup notice closes', async () => !await shown('manager', '#dl-setup'));
  await until('the open Fanatical tab registers once enabled', async () => (await dl('state')).providerTabs === 1);
  await until('the page shows that Fanatical is connected', async () => !await shown('manager', '#dl-provider'));
  assert.equal(await run('manager', 'return await fan.has();'), !firefox, 'enabling requested no permission');
  log('Enable Download Manager registers the open Fanatical tab and requests no permission');

  // ------------------------------------------------------------ selection and the reviewed plan
  await click('manager', '#dl-select-all');
  await until('selection', async () => (await textOf('manager', '#dl-selection')) === '4 titles selected in 3 purchases.');
  await click('manager', '#dl-plan');
  await until('the plan lists three purchases', () => run('manager', 'return document.querySelectorAll("#dl-plan-list > details").length === 3;'), 600).catch(async e => { console.log('DIAG', JSON.stringify(await run('manager', 'return {start: document.getElementById("dl-start-status").textContent, message: document.getElementById("dl-message").textContent, load: document.getElementById("dl-load-status").textContent, plans: document.querySelectorAll("#dl-plan-list > details").length, summary: document.getElementById("dl-plan-summary").textContent, inv: (await fan.dl("inventory")).result.purchases.map(p => p.detailsStatus), disc: (await fan.dl("state")).result.discovery};')), site.seen.orders); throw e; });
  assert.equal(site.seen.orders, 2, 'preparing the plan read each order once');
  const association = await run('manager', 'return (await fan.get("fanaticalDownloadAccounts")).fanaticalDownloadAccounts;');
  assert.equal(Object.keys(association).join(), ACCOUNT); assert.match(association[ACCOUNT].digest, /^[0-9a-f]{64}$/u);
  const checked = await run('manager', 'return [...document.querySelectorAll("#dl-plan-list input[type=checkbox]:checked")].map(i => i.getAttribute("aria-label").split(" · ").at(-1)).sort();');
  assert.deepEqual(checked, ['comic 1.cbz', 'comic 2.cbz', 'prose.epub', 'slow.epub'], 'the plan selects preferred formats');
  assert.equal(site.seen.links, 0, 'reviewing a plan requests no link');
  log('Select entire library and Prepare download plan read each order once, linked the account and selected the preferred formats');

  // ------------------------------------------------------------ Start: the permission at the first reviewed plan
  if (firefox) assert.equal(await textOf('manager', '#dl-start-status'), 'Your browser will ask for permission when you start.');
  await click('manager', '#dl-start');
  await until('the plan is accepted', async () => /Plan accepted: 4 files queued\./u.test(await textOf('manager', '#dl-message')), 300);
  assert.equal(await run('manager', 'return await fan.has();'), true);
  log(firefox ? 'Start asked for the downloads permission (granted) and queued the reviewed plan' : 'Start queued the reviewed plan');
  await until('the three small files complete', async () => (await dl('history')).length >= 3, 600);
  await until('the slow file is transferring', async () => site.seen.transfers.some(t => t.name === 'slow.epub'));
  const plan = await dl('plan', {purchaseIds: (await dl('inventory')).purchases.map(p => p.purchaseId), policy: {}, expectedAccount: ACCOUNT});
  await assert.rejects(dl('enqueue', {purchaseIds: (await dl('inventory')).purchases.map(p => p.purchaseId), policy: {}, fileKeys: plan.entries.filter(e => ['prose.epub', 'slow.epub'].includes(e.fileName)).map(e => e.fileKey), stamp: plan.stamp, expectedAccount: ACCOUNT}),
    /no longer available|Review a new plan/u, 'queued or completed files cannot be queued again');

  // ------------------------------------------------------------ queue controls
  await until('Activity is shown', () => shown('manager', '#dl-activity'));
  await click('manager', '#dl-pause-all');
  await until('paused', async () => (await dl('state')).paused === true);
  const pausedAt = site.seen.transfers.length;
  await until('the running file is paused', async () => (await dl('state', {page: 0, queueStates: ['paused']})).items?.some(i => i.state === 'paused'));
  // With nothing queued behind it, HB's page resumes a paused file from its own row.
  await until('the file offers Resume', () => run('manager', 'return [...document.querySelectorAll("#dl-queue button")].some(b => b.textContent === "Resume");'), 300);
  await run('manager', '[...document.querySelectorAll("#dl-queue button")].find(b => b.textContent === "Resume").click(); return true;');
  await until('resumed', async () => !(await dl('state', {page: 0, queueStates: ['paused']})).items?.some(i => i.state === 'paused'));
  log('Pause existing work paused the running transfer; its Resume control continued it');

  // ------------------------------------------------------------ worker restart mid-transfer
  await restart();
  if (firefox) {
    // Reloading closes the extension's own tabs; the Fanatical tab stays open.
    await driver.send('WebDriver:SwitchToWindow', {handle: tabs.fanatical});
    await open('manager', managerUrl);
    log('the extension restarted mid-download');
  } else log('the service worker stopped mid-download');
  const history = await until('the slow file completes after the restart', async () => { const h = await dl('history'); return h.length === 4 && h; }, 900);
  assert.ok(history.every(h => h.sizeCheck === 'matches-expected'), JSON.stringify(history.map(h => [h.intendedName, h.sizeCheck])));
  assert.ok(site.seen.transfers.length >= pausedAt);
  await click('manager', '[data-view=completed]');
  await until('History lists the four files', () => run('manager', 'return document.querySelectorAll("#dl-history .dl-row").length === 4;'), 300);
  const onDisk = new Map();
  const walk = async dir => { for (const e of await readdir(dir, {withFileTypes: true})) { const p = join(dir, e.name); if (e.isDirectory()) await walk(p); else onDisk.set(e.name, (await stat(p)).size); } };
  await walk(downloads);
  for (const f of ['prose.epub', 'slow.epub', 'comic 1.cbz', 'comic 2.cbz']) assert.equal(onDisk.get(f), BY_NAME.get(f).size, f);
  assert.ok(!onDisk.has('prose.pdf'), 'the unselected format was not downloaded');
  assert.equal([...onDisk.keys()].filter(n => !n.endsWith('.part')).length, 4, 'exactly one copy of each file: ' + [...onDisk.keys()].join(', '));
  assert.equal(site.seen.links, 4, 'one single-file link request per file');
  assert.deepEqual(site.seen.forbidden, [], 'the order-wide endpoint was never used');
  log('after the restart the queue recovered and History lists four files: one copy each, served sizes, one link request each');

  // ------------------------------------------------------------ another account in the Fanatical tab
  const linksBefore = site.seen.links, readsBefore = site.seen.orders;
  site.user = 'B';
  await open('fanatical', site.origin + '/en/orders');
  await until('the reloaded tab registers again', async () => (await dl('state')).providerTabs >= 1);
  await click('manager', '[data-view=library]');
  await click('manager', '#dl-select-all');
  await run('manager', 'document.getElementById("dl-discovery").open = true; return true;');
  await click('manager', '#dl-load');
  await until('the page offers a reset for the other account', () => shown('manager', '#dl-account-confirmation'), 600);
  assert.equal((await dl('state')).discovery?.paused?.reason, 'account');
  assert.deepEqual(await run('manager', 'return (await fan.get("fanaticalDownloadAccounts")).fanaticalDownloadAccounts;'), association, 'the association was not replaced');
  assert.ok(site.seen.orders > readsBefore); assert.equal(site.seen.links, linksBefore);
  log('a tab signed in to another account is refused, the association is kept and the page offers a reset');
  // The person signs back in to the linked account; resetting and checking again links the same account.
  site.user = 'A';
  await open('fanatical', site.origin + '/en/orders');
  await click('manager', '#dl-confirm-account');
  await until('reset', async () => !(await run('manager', 'return (await fan.get("fanaticalDownloadAccounts")).fanaticalDownloadAccounts;'))?.[ACCOUNT]);
  await dl('retry-download-block', {expectedAccount: ACCOUNT, reason: 'account', preparation: true});
  await until('the account is linked again', async () => (await run('manager', 'return (await fan.get("fanaticalDownloadAccounts")).fanaticalDownloadAccounts;'))?.[ACCOUNT]?.digest === association[ACCOUNT].digest, 600);
  log('Reset linked Fanatical account removed the link; the next check linked the signed-in account again');

  // ------------------------------------------------------------ permission removal and regrant (Firefox)
  if (firefox) {
    await run('manager', 'return await fan.remove();');
    await until('the background sees the removal', async () => (await dl('state')).permission === false);
    assert.equal((await dl('history')).length, 4, 'records are kept');
    await grant();
    await until('regranted', async () => (await dl('state')).permission);
    await pause(1500);
    assert.equal(site.seen.links, linksBefore, 'regranting starts nothing by itself');
    log('removing the permission keeps records; regranting starts nothing by itself');
  }

  // ------------------------------------------------------------ clearing manager data from Preferences
  await click('manager', '[data-view=preferences]');
  await run('manager', 'document.getElementById("dl-delete-data").closest("details").open = true; return true;');
  // HB refuses to clear while another request is in flight (the page polls every 3 s); a person clicks again.
  for (let attempt = 0; attempt < 10 && (await dl('history').catch(() => [1])).length; attempt++) {
    await click('manager', '#dl-delete-data');
    await until('the clear request finishes', async () => /Wait for|Clearing/u.test(await textOf('manager', '#dl-delete-status')) || !(await dl('history').catch(() => [1])).length, 100).catch(() => {});
    await pause(700);
  }
  assert.equal((await dl('history')).length, 0, 'cleared: ' + await textOf('manager', '#dl-delete-status'));
  assert.equal(await library(), librarySnapshot, 'the saved library is unchanged');
  const after = await run('manager', 'return Object.fromEntries(Object.entries(await fan.get(null)).filter(([k]) => /^fanaticalDownload/u.test(k)));');
  assert.equal(after.fanaticalDownloadsExperimental, false); assert.equal(after.fanaticalDownloadAccounts, undefined);
  onDisk.clear(); await walk(downloads);
  assert.equal([...onDisk.keys()].filter(n => !n.endsWith('.part')).length, 4, 'downloaded files are never touched');
  log('Clear Download Manager data kept the saved library and the downloaded files');
  assert.deepEqual(site.seen.other.filter(p => !p.startsWith('/favicon')), [], 'no unexpected request reached the synthetic site');
  console.log(`Installed ${name} Download Manager checks passed.`);
} finally {
  await browser.close();
  site.close();
}

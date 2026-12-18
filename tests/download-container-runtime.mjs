// Firefox containers with the installed Download Manager, in a disposable profile against this run's local
// synthetic Fanatical server (development test package, as in tests/download-runtime.mjs).
//   node tests/download-container-runtime.mjs
// The default container is signed in to the linked account and a Firefox container to another account.
// Both tabs register with their own container; the work uses the linked account's tab; with only the
// other container's tab open, a link request is refused in that page before anything is sent.
import assert from 'node:assert/strict';
import {setTimeout as pause} from 'node:timers/promises';
import {savedState, ACCOUNT} from './download-fanatical-harness.mjs';
import {orderBuilder, detail, syntheticFanatical, testPackage, launch} from './helpers/download-browser.mjs';

const log = check => console.log(`PASS installed Firefox containers: ${check}`);
const {file, product, order} = orderBuilder();
const ORDERS = [order('2026-10-01T00:00:00.000Z', [product('Synthetic Prose', 'book', [file('prose.epub', 'epub', 1000)]), product('Synthetic Second', 'book', [file('second.epub', 'epub', 1500)])])];
const site = await syntheticFanatical(ORDERS);
const browser = await launch({firefox: true, files: await testPackage({firefox: true, origin: site.origin})});
const {driver, tabs, managerUrl, value, open, run, dl, until, click, grant} = browser;
const chrome = async (script, args = []) => {
  await driver.send('Marionette:SetContext', {value: 'chrome'});
  try { return value(await driver.send('WebDriver:ExecuteScript', {script, args})); } finally { await driver.send('Marionette:SetContext', {value: 'content'}); }
};
try {
  await chrome('Services.prefs.setBoolPref("privacy.userContext.enabled", true); return true;');
  await open('manager', managerUrl);
  await until('the manager page', () => run('manager', 'return Boolean(globalThis.FanaticalDownloadManager);'));
  await run('manager', `await fan.set(${JSON.stringify(savedState(ORDERS.map(detail)))}); return true;`);
  await open('fanatical', site.origin + '/en/orders');
  await click('manager', '#dl-enable');
  await until('the default-container tab registers', async () => (await dl('state')).providerTabs === 1);
  const purchaseIds = (await dl('inventory')).purchases.map(p => p.purchaseId);
  const plan = async () => dl('plan', {purchaseIds, policy: {}, expectedAccount: ACCOUNT});
  await dl('discover', {mode: 'all', expectedAccount: ACCOUNT});
  await until('the order is read and the account linked', async () => (await run('manager', 'return (await fan.get("fanaticalDownloadAccounts")).fanaticalDownloadAccounts;'))?.[ACCOUNT]?.digest, 600);
  await until('the files are listed', async () => (await plan()).entries.length === 2, 600);

  // Another account in Firefox container 1: its own site storage holds the other session.
  site.user = 'B';
  await chrome('const t = gBrowser.addTab(arguments[0], {userContextId: 1, triggeringPrincipal: Services.scriptSecurityManager.getSystemPrincipal()}); return true;', [site.origin + '/en/orders']);
  await until('both tabs register', async () => (await dl('state')).providerTabs === 2, 300);
  const stores = await run('manager', 'return Object.values(await chrome.storage.session.get(null)).flat().filter(r => r && typeof r === "object" && "tabId" in r).map(r => r.cookieStoreId).sort();');
  assert.deepEqual(stores, ['firefox-container-1', 'firefox-default'], 'each registration names its container: ' + JSON.stringify(stores));
  log('the default-container and container-1 Fanatical tabs register separately, each with its own container');

  await grant();
  await until('permission', async () => (await dl('state')).permission);
  const linksBefore = site.seen.links;
  const p1 = await plan();
  await dl('enqueue', {purchaseIds, policy: {}, fileKeys: p1.entries.filter(e => e.fileName === 'prose.epub').map(e => e.fileKey), stamp: p1.stamp, expectedAccount: ACCOUNT});
  await until('the file completes', async () => (await dl('history')).length === 1, 600);
  assert.equal(site.seen.links, linksBefore + 1, 'one link request, from the linked account (the server refuses the other)');
  log('with both tabs open, the linked account\'s tab requested the link and the file completed');

  // Only the other account's container tab remains.
  await driver.send('WebDriver:SwitchToWindow', {handle: tabs.fanatical}); await driver.send('WebDriver:CloseWindow');
  await driver.send('WebDriver:SwitchToWindow', {handle: tabs.manager});
  await until('one registration remains', async () => (await dl('state')).providerTabs === 1, 300);
  const before = {links: site.seen.links, transfers: site.seen.transfers.length};
  const p2 = await plan().catch(e => ({error: e.message}));
  if (!p2.error && p2.entries?.some(e => e.fileName === 'second.epub' && e.include)) {
    await dl('enqueue', {purchaseIds, policy: {}, fileKeys: p2.entries.filter(e => e.fileName === 'second.epub').map(e => e.fileKey), stamp: p2.stamp, expectedAccount: ACCOUNT}).catch(() => {});
  }
  await pause(4000);
  const s = await dl('state');
  assert.equal(site.seen.links, before.links, 'no link request from the other account\'s container');
  assert.equal(site.seen.transfers.length, before.transfers, 'no transfer');
  assert.equal((await dl('history')).length, 1);
  assert.ok(!s.counts.downloading && !s.counts.completed || s.counts.completed === 1, JSON.stringify(s.counts));
  log(`with only the other account's container tab open, nothing was requested or transferred (${s.blocked?.reason ?? s.discovery?.paused?.reason ?? 'held'})`);
  assert.deepEqual(site.seen.forbidden, []);
  console.log('Installed Firefox container checks passed.');
} finally {
  await browser.close?.().catch(() => {});
  site.close();
}

// The Download Manager background in Node: the real background scripts (download-background.js, adapted
// from HB 1.2.0) with a fake browser, the memory record store and simulated Fanatical pages in registered
// tabs (tests/download-background-harness.mjs). Synthetic data only; no network.
import test from 'node:test';
import assert from 'node:assert/strict';
import {settle} from './download-fixture.mjs';
import {ACCOUNT, USER, OTHER_USER, digestOf, page, reply, ordersFrom, savedState} from './download-fanatical-harness.mjs';
import {background, fanaticalPage, checked, copy, EXT, MANAGER, ORDERS, EBOOKS, COMICS, LINK_HOST, ORDERS_URL, LIBRARY} from './download-background-harness.mjs';

const purchaseIds = b => b.F.inventory(savedState(ORDERS)).purchases.map(p => p.purchaseId);
const ebookIds = b => b.F.inventory(savedState([EBOOKS])).purchases.map(p => p.purchaseId);

test('release defaults: disabled, no permission request, no tab registration and no provider request', async () => {
  const b = await background({enabled: false, permission: false, release: true});
  const status = await b.request('state');
  assert.equal(status.experimental, false); assert.equal(status.permission, false); assert.equal(status.validationDisarmed, false);
  assert.equal(status.providerTabs, 0);
  b.register(); await settle();
  assert.deepEqual(b.session.data, {}, 'a disabled manager keeps no tab registration');
  await assert.rejects(b.request('discover', {mode: 'all', expectedAccount: ACCOUNT}), /Enable Download Manager/u);
  await assert.rejects(b.request('enqueue', {purchaseIds: purchaseIds(b), fileKeys: ['x'], stamp: 'x'}), /Enable downloads/u);
  assert.equal(b.executed.length, 0); assert.equal(b.requested.length, 0, 'the background never requests a permission');
  assert.equal(b.alarm, null);
  // Enabling requests nothing either: the manager page asks when the first reviewed plan starts.
  await b.area.set({fanaticalDownloadsExperimental: true}); await settle();
  assert.equal(b.requested.length, 0);
  assert.equal((await b.request('state')).permission, false);
});

test('manager requests are accepted only from the manager page', async () => {
  const b = await background();
  const denied = [
    {id: EXT, url: `chrome-extension://${EXT}/src/options.html`},
    {id: EXT, url: `chrome-extension://${EXT}/src/popup.html`},
    {id: EXT, url: `chrome-extension://${EXT}/src/downloads.html.evil`},
    {id: EXT, url: `chrome-extension://${EXT}/downloads.html`},
    {id: EXT, url: ORDERS_URL, frameId: 0, tab: {id: 7, url: ORDERS_URL}},
    {id: EXT, url: `https://www.fanatical.com/src/downloads.html`, frameId: 0, tab: {id: 7}},
    {id: 'b'.repeat(32), url: `chrome-extension://${'b'.repeat(32)}/src/downloads.html`},
    {id: 'b'.repeat(32), url: MANAGER},
    {url: MANAGER}
  ];
  for (const sender of denied) for (const op of ['state', 'inventory', 'history', 'enqueue', 'policy-set', 'delete-data', 'reset-provider-account', 'history-export'])
    await assert.rejects(b.request(op, {confirmed: true, expectedAccount: ACCOUNT}, sender), /Untrusted download request/u, JSON.stringify(sender) + ' ' + op);
  assert.equal((await b.request('state', {}, {id: EXT, url: MANAGER + '?view=activity#x'})).experimental, true, 'the manager page itself, with a query or fragment');
  await assert.rejects(b.request('no-such-operation'), /Unknown download request/u);
  assert.equal(b.external.length, 0, 'the manager registers no external message listener');
});

test('only a Fanatical top frame of this extension registers a tab, with its container', async () => {
  const b = await background({tabs: {7: {url: ORDERS_URL, cookieStoreId: 'firefox-container-2', page: fanaticalPage()}, 8: {url: 'https://evil.example/', page: fanaticalPage()}}});
  b.register(7, {frameId: 3}); b.register(7, {id: 'b'.repeat(32)}); b.register(8); b.register(7, {url: 'https://evil.example/'}); await settle();
  assert.deepEqual(b.session.data, {});
  b.register(7); await settle();
  assert.deepEqual(b.session.data.fanaticalDownloadProviderTabs, [{tabId: 7, cookieStoreId: 'firefox-container-2'}]);
  assert.equal((await b.request('state')).providerTabs, 1);
});

test('discovery reads each order once in the registered tab and learns the account only from an agreeing order', async () => {
  const b = await background();
  await checked(b);
  assert.deepEqual([...new Set(b.executed.map(e => [e.tabId, e.world, e.frameIds.join(), e.fn].join()))], ['7,MAIN,0,readOrderInPage']);
  assert.equal(b.executed.length, 2, 'one read per order; purchases of one order share it');
  assert.equal(b.area.data.fanaticalDownloadAccounts[ACCOUNT].digest, digestOf(USER));
  const inventory = await b.request('inventory');
  assert.equal(inventory.bound, true);
  assert.ok(inventory.purchases.every(p => p.detailsStatus === 'complete'), JSON.stringify(copy(inventory.purchases.map(p => p.detailsStatus))));
  const files = await b.db.tx(['files'], 'readonly', t => t.query('files', {prefix: [ACCOUNT]}));
  assert.equal(files.length, 15); assert.ok(files.every(f => f.providerRef.account === digestOf(USER)));
  assert.ok(!JSON.stringify(b.db.snapshot()).includes(EBOOKS._id), 'no raw order ID is stored in the download database');
  assert.ok(!JSON.stringify(b.db.snapshot()).includes('SECRET-SESSION-TOKEN'));
});

test('another account in the tab is refused and never replaces the association; an explicit reset re-learns', async () => {
  const first = await background();
  await checked(first);
  // A restarted worker (no cached orders) finds the tab signed in to another Fanatical account.
  first.pages[7].page = fanaticalPage({user: OTHER_USER});
  const b = await background({shared: first.shared, tabs: first.pages});
  await b.request('discover', {mode: 'all', expectedAccount: ACCOUNT}); await b.discovered();
  assert.equal((await b.discovery.status(ACCOUNT)).paused?.reason, 'account');
  assert.equal(b.area.data.fanaticalDownloadAccounts[ACCOUNT].digest, digestOf(USER), 'the association was not replaced');
  await assert.rejects(b.request('reset-provider-account', {expectedAccount: ACCOUNT}), /account changed/u);
  await assert.rejects(b.request('reset-provider-account', {expectedAccount: 'someone-else', confirmed: true}), /account changed/u);
  assert.deepEqual(copy(await b.request('reset-provider-account', {expectedAccount: ACCOUNT, confirmed: true})), {reset: true});
  // Files admitted under the earlier account are no longer offered.
  const plan = await b.request('plan', {purchaseIds: purchaseIds(b), policy: {}, expectedAccount: ACCOUNT});
  assert.equal(plan.entries.length, 0);
  await b.request('retry-download-block', {expectedAccount: ACCOUNT, reason: 'account', preparation: true}); await b.discovered();
  assert.equal(b.area.data.fanaticalDownloadAccounts[ACCOUNT].digest, digestOf(OTHER_USER));
});

test('an order missing a saved product cannot establish the association', async () => {
  // The comic bundle is one purchase: Fanatical no longer lists one of its saved products.
  const changed = structuredClone(COMICS); changed.items[0].bundles[0].games.splice(0, 1);
  const b = await background({state: savedState([COMICS]), tabs: {7: {url: ORDERS_URL, page: fanaticalPage({respond: ordersFrom([changed])})}}});
  await checked(b);
  assert.equal(b.executed.length, 1, 'the order was read');
  assert.equal(b.area.data.fanaticalDownloadAccounts, undefined);
  const statuses = (await b.request('inventory')).purchases.map(p => p.detailsStatus);
  assert.ok(statuses.every(s => s !== 'complete'), JSON.stringify(statuses));
});

test('negative control: without the membership check, a partial order would establish the association', async () => {
  const changed = structuredClone(COMICS); changed.items[0].bundles[0].games.splice(0, 1);
  const weakened = await background({state: savedState([COMICS]), tabs: {7: {url: ORDERS_URL, page: fanaticalPage({respond: ordersFrom([changed])})}},
    replace: {'download-fanatical.js': ["if (!saved && DIGEST.test(entry.account ?? '') && !agreement.members) return fail('order-mismatch');", '']}});
  await checked(weakened);
  assert.equal(weakened.area.data.fanaticalDownloadAccounts, undefined, 'the second safeguard still refuses');
  const both = await background({state: savedState([COMICS]), tabs: {7: {url: ORDERS_URL, page: fanaticalPage({respond: ordersFrom([changed])})}},
    replace: {'download-fanatical.js': ["if (!saved && DIGEST.test(entry.account ?? '') && !agreement.members) return fail('order-mismatch');\n      const link = associate({ saved, observed: entry.account, ownsOrder: agreement.members });",
      'const link = associate({ saved, observed: entry.account, ownsOrder: true });']}});
  await checked(both);
  assert.equal(both.area.data.fanaticalDownloadAccounts?.[ACCOUNT]?.digest, digestOf(USER), 'the membership check is what refused it');
});

test('negative control: accepting any extension page would let Options send manager requests', async () => {
  const b = await background({replace: {'download-background.js': ["sender.url.split(/[?#]/u)[0] === chrome.runtime.getURL(H.MANAGER_PAGE)", "sender.url.startsWith(chrome.runtime.getURL(''))"]}});
  assert.equal((await b.request('state', {}, {id: EXT, url: `chrome-extension://${EXT}/src/options.html`})).experimental, true);
});

test('released link policy: a link on a host Fanatical was not observed to use holds the queue without a transfer', async () => {
  const b = await background({release: true});
  await checked(b);
  const plan = await b.request('plan', {purchaseIds: ebookIds(b), policy: {}, expectedAccount: ACCOUNT});
  const queued = await b.request('enqueue', {purchaseIds: ebookIds(b), policy: {}, fileKeys: plan.entries.filter(e => e.include).map(e => e.fileKey), stamp: plan.stamp, expectedAccount: ACCOUNT});
  assert.equal(queued.added, 4); await settle(100);
  const status = await b.request('state');
  assert.equal(status.validationDisarmed, false); assert.equal(status.blocked?.reason, 'incompatible');
  assert.equal(b.pages[7].page.links.length, 1, 'one link is requested, then the queue holds');
  assert.equal(b.downloads.calls.filter(c => c.op === 'download').length, 0);
  assert.equal(status.counts.failed ?? 0, 0, 'held work keeps its attempts');
});

test('link requests switched off hold a reviewed plan as a guarded preview: no link request and no transfer', async () => {
  const b = await background();
  await checked(b);
  const plan = await b.request('plan', {purchaseIds: ebookIds(b), policy: {}, expectedAccount: ACCOUNT});
  assert.deepEqual(copy(plan.entries.filter(e => e.include).map(e => e.format)), ['epub', 'epub', 'epub', 'epub']);
  const queued = await b.request('enqueue', {purchaseIds: ebookIds(b), policy: {}, fileKeys: plan.entries.filter(e => e.include).map(e => e.fileKey), stamp: plan.stamp, expectedAccount: ACCOUNT});
  assert.equal(queued.added, 4); await settle(100);
  const status = await b.request('state');
  assert.equal(status.validationDisarmed, true); assert.equal(status.blocked?.reason, 'validation-disarmed');
  assert.equal(b.downloads.calls.filter(c => c.op === 'download').length, 0);
  assert.ok(!b.executed.some(e => e.fn === 'requestLinkInPage'));
  assert.equal(b.pages[7].page.links.length, 0);
  assert.equal(status.counts.failed ?? 0, 0, 'held work keeps its attempts');
});

test('synthetic transfers: one link per file, no duplicate plan, and recovery after a worker restart', async () => {
  const b = await background({links: true});
  await checked(b);
  const plan = await b.request('plan', {purchaseIds: ebookIds(b), policy: {}, expectedAccount: ACCOUNT});
  const chosen = plan.entries.filter(e => e.include), request = {purchaseIds: ebookIds(b), policy: {}, fileKeys: chosen.map(e => e.fileKey), stamp: plan.stamp, expectedAccount: ACCOUNT};
  const size = new Map(chosen.map(e => [e.fileName, e.expectedSize]));
  const started = () => b.downloads.calls.filter(c => c.op === 'download');
  const until = async (n, label) => { for (let i = 0; i < 400 && started().length < n; i++) await new Promise(r => setTimeout(r, 25)); assert.equal(started().length, n, label); };
  const finish = async (engine, id) => { const d = b.downloads.items.get(id); await engine.changed(b.downloads.finish(id, size.get(decodeURIComponent(new URL(d.url).pathname.split('/').at(-1)).replace(/^[0-9a-f]{32}\./u, '')))); };
  await b.request('enqueue', request);
  await until(2, 'two transfers at a time, as in HB');
  // The same reviewed plan cannot queue the files again.
  await assert.rejects(b.request('enqueue', request), /Review a new plan|no longer available/u);
  // The worker restarts with two transfers running; the browser finishes them meanwhile.
  const running = [...b.downloads.items.keys()];
  const restarted = await background({links: true, shared: b.shared, tabs: b.pages});
  for (const id of running) await finish(restarted.engine, id);
  await settle(100);
  await until(4, 'the restarted worker starts the remaining two');
  for (const id of [...b.downloads.items.keys()].filter(id => !running.includes(id))) await finish(restarted.engine, id);
  await settle(100);
  assert.ok(started().every(c => c.url.startsWith(`https://${LINK_HOST}/`) && c.filename.startsWith('Fanatical Library/')), JSON.stringify(started().map(c => c.filename)));
  assert.equal(b.pages[7].page.links.length, 4, 'one single-file link request per file');
  assert.ok(b.pages[7].page.links.every(p => !p.includes('/all/')));
  const history = copy(await restarted.request('history'));
  assert.equal(history.length, 4, JSON.stringify(copy((await restarted.engine.status({states: restarted.D.STATES, limit: 100})).items.map(i => [i.state, i.error]))));
  assert.ok(history.every(h => h.sizeCheck === 'matches-expected'), JSON.stringify(history.map(h => h.sizeCheck)));
  assert.equal(new Set(history.map(h => h.fileKey)).size, 4, 'each file completed once');
  assert.equal(started().length, 4, 'no transfer was started twice');
  assert.ok(!JSON.stringify(restarted.db.snapshot()).includes('SYNTHETIC-SECRET'), 'no signed link is stored');
  // Nothing written by the manager reaches the saved library.
  for (const [k, v] of Object.entries(LIBRARY)) assert.deepEqual(restarted.area.data[k], v, k);
});

test('permission: removal holds queued work and keeps records; regrant does not restart it by itself', async () => {
  const b = await background({links: true});
  await checked(b);
  await b.setPermission(false);
  const plan = await b.request('plan', {purchaseIds: ebookIds(b), policy: {}, expectedAccount: ACCOUNT});
  const request = {purchaseIds: ebookIds(b), policy: {}, fileKeys: plan.entries.filter(e => e.include).map(e => e.fileKey), stamp: plan.stamp, expectedAccount: ACCOUNT};
  await assert.rejects(b.request('enqueue', request), /Enable downloads/u, 'no permission: the plan cannot start');
  await b.setPermission(true);
  await b.request('enqueue', request);
  await b.setPermission(false); await settle(100);
  const held = await b.request('state');
  assert.equal(held.permission, false);
  const records = (await b.db.tx(['files', 'purchases'], 'readonly', async t => [(await t.query('files', {})).length, (await t.query('purchases', {})).length]));
  assert.deepEqual(records, [15, 4], 'file and purchase records are kept');
  const before = b.downloads.calls.filter(c => c.op === 'download').length;
  await b.setPermission(true); await settle(100);
  assert.equal(b.downloads.calls.filter(c => c.op === 'download').length, before, 'held work waits for Resume');
  assert.equal(b.requested.length, 0);
});

test('permission missing when the worker starts (removed while it was not running): active work is held, not shown as progressing', async () => {
  const b = await background({links: true});
  await checked(b);
  const plan = await b.request('plan', {purchaseIds: ebookIds(b), policy: {}, expectedAccount: ACCOUNT});
  await b.request('enqueue', {purchaseIds: ebookIds(b), policy: {}, fileKeys: plan.entries.filter(e => e.include).map(e => e.fileKey), stamp: plan.stamp, expectedAccount: ACCOUNT});
  for (let i = 0; i < 400 && b.downloads.calls.filter(c => c.op === 'download').length < 2; i++) await new Promise(r => setTimeout(r, 25));
  const restarted = await background({links: true, permission: false, shared: b.shared, tabs: b.pages}); await settle(100);
  const s = await restarted.request('state');
  assert.equal(s.permission, false); assert.equal(s.paused, true); assert.ok(s.heldSessions >= 1, 'the group is held for the permission: ' + JSON.stringify(s.counts));
  await restarted.setPermission(true); await settle(100);
  assert.equal(b.downloads.calls.filter(c => c.op === 'download').length, 2, 'nothing new starts, also after the permission returns: held work waits for Resume');
});

test('turning the manager off holds work and keeps every record; the tab registration is not renewed', async () => {
  const b = await background({links: true});
  await checked(b);
  await b.area.set({fanaticalDownloadsExperimental: false}); await settle();
  const status = await b.request('state');
  assert.equal(status.experimental, false); assert.equal(status.providerTabs, 0);
  assert.equal((await b.db.tx(['files'], 'readonly', t => t.query('files', {}))).length, 15);
  assert.equal(b.area.data.fanaticalDownloadAccounts[ACCOUNT].digest, digestOf(USER));
  const executed = b.executed.length;
  await assert.rejects(b.request('discover', {mode: 'all', expectedAccount: ACCOUNT}), /Enable Download Manager/u);
  assert.equal(b.executed.length, executed);
});

test('clearing manager data removes only manager data and refuses active transfers', async () => {
  const b = await background();
  await checked(b);
  const before = b.area.data;
  await assert.rejects(b.request('delete-data', {}), /Confirm/u);
  const active = {id: 'synthetic-active', state: 'downloading', accountId: ACCOUNT, seq: 1};
  await b.db.tx(['queue'], 'readwrite', t => t.put('queue', active));
  await assert.rejects(b.request('delete-data', {confirmed: true}), /Finish or cancel/u);
  await b.db.tx(['queue'], 'readwrite', t => t.delete('queue', active.id));
  assert.equal((await b.request('delete-data', {confirmed: true})).cleared, true);
  const after = b.area.data;
  for (const k of Object.keys(before).filter(k => !k.startsWith('fanaticalDownload'))) assert.deepEqual(after[k], before[k], k);
  assert.equal(after.fanaticalDownloadsExperimental, false); assert.equal(after.fanaticalDownloadAccounts, undefined);
  assert.equal(typeof after.fanaticalDownloadDataClearedAt, 'string');
  assert.equal(b.session.data.fanaticalDownloadProviderTabs, undefined);
  assert.ok(Object.values(b.db.snapshot()).every(records => !records.length));
});

test('the scan lease holds provider requests until the scan finishes', async () => {
  const b = await background();
  b.register(); await settle();
  await b.area.set({fanaticalSyncControl: {token: 'scan', tabId: 7, label: 'x'}});
  await b.request('discover', {mode: 'all', expectedAccount: ACCOUNT}); await b.discovered();
  assert.equal(b.executed.length, 0);
  assert.equal((await b.discovery.status(ACCOUNT)).paused?.reason, 'library-sync');
  assert.equal((await b.request('state')).syncBusy, true);
  await b.area.set({fanaticalSyncControl: null}); await settle(); await b.discovered();
  assert.equal(b.executed.length, 2);
});

test('history export carries only a one-way digest of the associated account and needs an association', async () => {
  const fresh = await background();
  await assert.rejects(fresh.request('history-export', {expectedAccount: ACCOUNT}), /Check your Fanatical files first/u);
  const b = await background();
  await checked(b);
  const {manifest, fileName} = await b.request('history-export', {expectedAccount: ACCOUNT});
  assert.match(fileName, /^fanatical-library-download-history-/u);
  assert.equal(manifest.generator.name, 'Fanatical Library');
  const text = JSON.stringify(manifest);
  for (const secret of [USER, digestOf(USER), EBOOKS._id, ACCOUNT]) assert.ok(!text.includes(secret), secret);
});

test('a startup stage is reported by the remote itself, never by a page', async () => {
  const b = await background();
  for (const l of b.listeners) l({type: 'FAN_DL_PROVIDER_PROGRESS', stage: 'reading', done: 1, total: 1}, {id: EXT, url: ORDERS_URL, frameId: 0, tab: {id: 7}}, () => {});
  assert.equal((await b.request('state')).providerProgress, null);
  await checked(b);
  assert.equal((await b.request('state')).providerProgress.stage, 'reading');
});

test('an idle or disabled worker keeps no alarm and writes no queue state', async () => {
  const b = await background();
  await settle();
  assert.equal(b.alarm, null);
  const puts = b.db.stats.puts;
  b.context.chrome.alarms.create('fanatical-downloads', {periodInMinutes: 1});
  b.fireAlarm(); await settle();
  assert.equal(b.alarm, null); assert.equal(b.db.stats.puts, puts);
  // Turning the manager off holds the queue (one control write, as in HB) and schedules nothing.
  await b.area.set({fanaticalDownloadsExperimental: false}); await settle();
  b.fireAlarm(); await settle();
  assert.equal(b.alarm, null);
  assert.deepEqual(copy(await b.db.tx(['queue'], 'readonly', t => t.query('queue', {}))), []);
});

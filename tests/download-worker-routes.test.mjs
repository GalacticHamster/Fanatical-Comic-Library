// The installed worker's message routes around the Download Manager: no Fanatical page, other extension
// page, other extension or Galactic Library companion (built-in or saved custom ID) can reach a manager
// operation, change a manager setting or read manager records; and manager data stays out of the saved
// library, its backups and purchase sharing. Synthetic data only.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {webcrypto} from 'node:crypto';
import {prepareWorker, workerSourceURL} from './helpers/worker-runtime.mjs';
import {createSyncStore} from '../src/library-data.mjs';
import {memoryArea} from './download-fixture.mjs';

const EXT = 'a'.repeat(32), CUSTOM = 'b'.repeat(32), GL = globalThis.FanaticalLibrary.COMPANION_IDENTITIES.gl.chrome;
const purchaseModules = ['purchase-snapshot.js', 'purchase-transfer.js', 'purchase-sync.js', 'purchase-adapters.js'].map(f => fs.readFileSync(new URL('../src/' + f, import.meta.url), 'utf8')).join('\n');
const runtime = await prepareWorker({url: workerSourceURL()});
const MANAGER_KEYS = {fanaticalDownloadsExperimental: true, fanaticalDownloadAccounts: {'11111111-2222-4333-8444-555555555555': {digest: 'c'.repeat(64), learnedAt: '2026-12-13T00:00:00.000Z', purchaseRef: null}}};

function worker(saved = {}) {
  const listeners = [], external = [], session = {}, created = [], stored = {galacticLibraryExtensionId: CUSTOM, ...structuredClone(MANAGER_KEYS), ...saved}, executed = [];
  const chrome = {
    runtime: {id: EXT, getURL: p => `chrome-extension://${EXT}/` + p, getManifest: () => ({version: 'test'}), onMessage: {addListener: f => listeners.push(f)}, onMessageExternal: {addListener: f => external.push(f)}, sendMessage: async () => null},
    tabs: {query: async () => { throw Error('no tab lookup'); }, get: async () => { throw Error('no tab'); }, create: async o => { created.push(o.url); return {id: 99}; }},
    storage: {session: {get: async d => ({...d, ...structuredClone(session)}), set: async v => { Object.assign(session, structuredClone(v)); }, remove: async k => { for (const key of [].concat(k)) delete session[key]; }}, local: {get: async d => d === null ? structuredClone(stored) : {...(typeof d === 'object' && !Array.isArray(d) ? d : {}), ...structuredClone(stored)}, set: async c => { Object.assign(stored, structuredClone(c)); }, remove: async k => { for (const key of [].concat(k)) delete stored[key]; }}},
    scripting: {executeScript: async o => { executed.push(o.func?.name); throw Error('no page'); }}
  };
  runtime.run({chrome, FanaticalLibrary: globalThis.FanaticalLibrary, TextEncoder, TextDecoder, crypto: webcrypto, setTimeout, clearTimeout, structuredClone, Headers, AbortController, console, navigator: {userAgent: 'Node'}}, {prelude: purchaseModules, expression: 'globalThis.FanaticalDownloadService'});
  const send = (list, message, sender) => new Promise(resolve => {
    let done = false; const respond = r => { if (!done) { done = true; resolve(r); } };
    for (const fn of list) if (fn(message, sender, respond) === true) return;
    respond(null);
  });
  return {stored, session, executed, created, internal: (m, s) => send(listeners, m, s), external: (m, s) => send(external, m, s)};
}
const page = (path, id = EXT) => ({id, url: `chrome-extension://${id}/${path}`});
const tab = url => ({id: EXT, url, frameId: 0, tab: {id: 9, url}});

test('no Fanatical page, other page, other extension or companion can reach a Download Manager operation', async () => {
  const w = worker(), managerKeys = () => Object.fromEntries(Object.entries(w.stored).filter(([k]) => /^fanaticalDownload|^galacticLibraryExtensionId$/u.test(k))), before = managerKeys();
  const senders = [tab('https://www.fanatical.com/en/orders'), tab('https://www.fanatical.com/en/bundle/synthetic'), page('src/options.html'), page('src/popup.html'),
    page('src/downloads.html', CUSTOM), page('src/downloads.html', GL), {id: CUSTOM, url: `chrome-extension://${EXT}/src/downloads.html`}, {id: GL}, {id: CUSTOM}];
  for (const sender of senders) for (const op of ['state', 'inventory', 'files', 'history', 'history-export', 'enqueue', 'command', 'policy-set', 'reset-provider-account', 'delete-data', 'diagnostics']) {
    const message = {type: 'FAN_DL', op, confirmed: true, expectedAccount: '11111111-2222-4333-8444-555555555555'};
    assert.deepEqual(JSON.parse(JSON.stringify(await w.internal(message, sender))), {ok: false, error: 'Untrusted download request.'}, JSON.stringify([sender, op]));
    // Other extensions reach only the external route, which has no Download Manager operation.
    const reply = await w.external({...message, apiVersion: 1}, sender);
    assert.ok(reply === null || reply?.ok === false, JSON.stringify([sender, op, reply]));
    assert.ok(!JSON.stringify(reply ?? '').includes('fanatical-download'), 'no manager data is returned');
  }
  // A companion's ordinary status call still works and reveals nothing about downloads.
  for (const id of [GL, CUSTOM]) {
    const status = await w.external({type: 'GET_STATUS', apiVersion: 1}, {id});
    assert.equal(status.ok, true); assert.ok(!/download/iu.test(JSON.stringify(status)), JSON.stringify(status));
  }
  assert.deepEqual(managerKeys(), before, 'no manager setting, record or companion setting changed');
  assert.deepEqual(w.executed, [], 'no page function ran');
});

test('Fanatical pages cannot register while the manager is off, and registration carries no account or page data', async () => {
  const settle = () => new Promise(r => setTimeout(r, 20));
  const off = worker({fanaticalDownloadsExperimental: false}), ready = {type: 'FAN_DL_PROVIDER_READY', account: 'x', token: 'SECRET', tabId: 99};
  await off.internal(ready, tab('https://www.fanatical.com/en/orders')); await settle();
  assert.deepEqual(off.session, {});
  const on = worker();
  for (const sender of [{...tab('https://www.fanatical.com/en/orders'), frameId: 2}, {...tab('https://www.fanatical.com/en/orders'), id: CUSTOM}, tab('https://evil.example/'), page('src/options.html')]) await on.internal(ready, sender);
  await settle();
  assert.deepEqual(on.session, {}, 'only a Fanatical top frame of this extension registers');
  await on.internal(ready, {...tab('https://www.fanatical.com/en/orders'), tab: {id: 9, url: 'https://www.fanatical.com/en/orders', cookieStoreId: 'firefox-container-1'}}); await settle();
  assert.deepEqual(on.session, {fanaticalDownloadProviderTabs: [{tabId: 9, cookieStoreId: 'firefox-container-1'}]}, 'the sender\'s own tab and container only');
  assert.ok(!JSON.stringify([on.stored, on.session]).includes('SECRET'));
  assert.deepEqual(on.executed, []);
});

test('the storage route never changes Download Manager settings or records, from any sender', async () => {
  const w = worker(), store = (args, sender, operation = 'patch') => w.internal({type: 'FANATICAL_STORE', operation, args}, sender);
  const senders = [page('src/options.html'), page('src/popup.html'), tab('https://www.fanatical.com/en/orders'), tab('https://www.fanatical.com/en/bundle/synthetic'), page('src/options.html', CUSTOM)];
  for (const sender of senders) for (const updates of [{fanaticalDownloadsExperimental: false}, {fanaticalDownloadAccounts: {}}, {fanaticalDownloadDataClearedAt: 'x'}, {fanaticalShowNewItemsOnly: true, fanaticalDownloadsExperimental: false}, {fanaticalDownloadProviderTabs: []}]) {
    const reply = await store([updates], sender);
    assert.equal(reply.ok, false, JSON.stringify([sender, updates])); assert.equal(reply.error, 'Untrusted storage request.');
  }
  assert.deepEqual({fanaticalDownloadsExperimental: w.stored.fanaticalDownloadsExperimental, fanaticalDownloadAccounts: w.stored.fanaticalDownloadAccounts}, MANAGER_KEYS);
  // Ordinary settings keep working from Options.
  assert.equal((await store([{fanaticalShowDiagnostics: true}], page('src/options.html'))).ok, true);
});

test('manager data stays out of the saved library: backups, restore, clearing and purchase sharing', async () => {
  const area = memoryArea({...structuredClone(MANAGER_KEYS), fanaticalDownloadDataClearedAt: 'epoch'}), store = createSyncStore(area);
  const backup = await store.execute('backup', []);
  assert.ok(!/fanaticalDownload|download-manager/iu.test(JSON.stringify(backup)), 'the library backup holds no manager data');
  await store.execute('restore', [backup]);
  await store.execute('clear', []);
  assert.deepEqual({fanaticalDownloadsExperimental: area.data.fanaticalDownloadsExperimental, fanaticalDownloadAccounts: area.data.fanaticalDownloadAccounts, fanaticalDownloadDataClearedAt: area.data.fanaticalDownloadDataClearedAt},
    {...MANAGER_KEYS, fanaticalDownloadDataClearedAt: 'epoch'}, 'restoring or clearing the library leaves manager data alone');
  // Purchase sharing observes only library keys.
  const source = fs.readFileSync(workerSourceURL(), 'utf8'), observed = /observeCompanion\(chrome,purchaseSync,'fanatical',(\[[^\]]*\])/u.exec(source)[1];
  assert.deepEqual(JSON.parse(observed.replaceAll("'", '"')), ['fanaticalLibraryItems', 'fanaticalProfileArchives']);
  const accounts = await store.execute('syncAccounts', []);
  assert.ok(!/fanaticalDownload|digest/iu.test(JSON.stringify(accounts)));
});

test('the package carries the manager page, its backup modules, the background modules and the registration script', () => {
  const files = JSON.parse(fs.readFileSync(new URL('../scripts/runtime-files.json', import.meta.url), 'utf8'));
  for (const f of ['download-store', 'download-paths', 'download-core', 'download-discovery', 'download-history', 'download-backup', 'download-fanatical', 'download-background', 'download-provider-page']) assert.ok(files.includes(`src/${f}.js`), f);
  // The only page the background accepts manager requests from is the packaged manager page.
  const source = fs.readFileSync(new URL('../src/download-fanatical.js', import.meta.url), 'utf8');
  assert.match(source, /const MANAGER_PAGE = 'src\/downloads\.html';/u);
  for (const f of ['src/downloads.html', 'src/downloads.css', 'src/downloads.js', 'src/downloads-backup.js', 'src/download-backup-access.js', 'src/download-hash.js', 'src/download-verify-worker.js']) assert.ok(files.includes(f), f);
  const manifest = JSON.parse(fs.readFileSync(new URL('../manifest.json', import.meta.url), 'utf8'));
  assert.deepEqual(manifest.optional_permissions, ['downloads']);
  assert.ok(!manifest.permissions.includes('downloads') && !manifest.permissions.includes('tabs'), 'no required permission was added');
  assert.deepEqual(manifest.host_permissions, ['https://www.fanatical.com/*']);
  assert.deepEqual(manifest.content_scripts.at(-1), {matches: ['https://www.fanatical.com/*'], js: ['src/download-provider-page.js'], run_at: 'document_idle'});
});

test('the importer panel opens the Download Manager page; only the Orders page or this extension’s own pages can ask', async () => {
  const w = worker(), control = sender => w.internal({type: 'FANATICAL_SCAN_CONTROL', action: 'downloads'}, sender);
  for (const sender of [tab('https://www.fanatical.com/en/bundle/synthetic'), {...tab('https://www.fanatical.com/en/orders'), id: CUSTOM}, {id: GL}])
    assert.equal((await control(sender))?.ok, false, JSON.stringify(sender));
  assert.deepEqual(w.created, []);
  assert.equal((await control(tab('https://www.fanatical.com/en/orders'))).ok, true);
  assert.deepEqual(w.created, [`chrome-extension://${EXT}/src/downloads.html`]);
});

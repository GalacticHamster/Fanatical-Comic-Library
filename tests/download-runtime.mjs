// The installed Download Manager (its page and background) in a disposable Chrome or Firefox profile.
//   node tests/download-runtime.mjs [--firefox]
// A development test package of the release files: the Fanatical adapter's origin, link-request seam and
// test link origins point at this run's local synthetic Fanatical server. The real manager page is driven
// through its controls; an extra test page stands for another extension page. Files go to a temporary
// download directory. No real account, Fanatical request or personal library is involved.
import assert from 'node:assert/strict';
import {spawn, execFileSync} from 'node:child_process';
import {createServer} from 'node:http';
import {createHash} from 'node:crypto';
import {access, mkdtemp, mkdir, writeFile, readdir, stat, rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join, dirname} from 'node:path';
import {setTimeout as pause} from 'node:timers/promises';
import {chromePipe, firefoxMarionette, freePort} from './native-protocol.mjs';
import {createRelease, runtimeZip} from '../scripts/release.mjs';
import {savedState, ACCOUNT} from './download-fanatical-harness.mjs';

const firefox = process.argv.includes('--firefox'), name = firefox ? 'Firefox' : 'Chrome';
const log = check => console.log(`PASS installed ${name}: ${check}`);
const SLOW = 640 * 1024, USERS = {A: '5fe000000000000000000001', B: '5fe000000000000000000002'}, TOKENS = {A: 'SYNTHETIC-SESSION-A', B: 'SYNTHETIC-SESSION-B'};
const bytes = (label, size) => { const seed = [...label].reduce((a, c) => a + c.charCodeAt(0), 0), b = Buffer.alloc(size); for (let i = 0; i < size; i++) b[i] = (i * 31 + seed) & 255; return b; };
const md5 = b => createHash('md5').update(b).digest('hex');
const oid = n => '5fd' + n.toString(16).padStart(21, '0');
let next = 1;
const file = (fileName, format, size) => { const data = bytes(fileName, size); return {_id: oid(next++), format, path: md5(data) + '.' + fileName, md5: md5(data), size, data, fileName}; };
const product = (title, type, files) => ({_id: oid(next++), name: title, type, display_type: type, status: 'fulfilled', downloads: [{_id: oid(next++), files}]});
const ORDERS = [
  {_id: oid(next++), status: 'COMPLETE', date: '2026-10-01T00:00:00.000Z', items: [product('Synthetic Prose', 'book', [file('prose.epub', 'epub', 1000), file('prose.pdf', 'pdf', 2000)]), product('Synthetic Slow Book', 'book', [file('slow.epub', 'epub', SLOW)])]},
  {_id: oid(next++), status: 'COMPLETE', date: '2026-11-01T00:00:00.000Z', items: [{_id: oid(next++), name: 'Synthetic Comic Bundle', type: 'bundle', bundles: [{games: [product('Synthetic Comic 1', 'comic', [file('comic 1.cbz', 'cbz', 3000)]), product('Synthetic Comic 2', 'comic', [file('comic 2.cbz', 'cbz', 3000)])]}]}]}
];
const FILES = new Map(ORDERS.flatMap(o => o.items.flatMap(i => [...(i.bundles ?? []).flatMap(b => b.games), i]).flatMap(p => (p.downloads ?? []).flatMap(d => d.files)).map(f => [f._id, f])));
const BY_NAME = new Map([...FILES.values()].map(f => [f.fileName, f]));
const detail = o => JSON.parse(JSON.stringify(o, (k, v) => k === 'data' || k === 'fileName' ? undefined : v));

let user = 'A';
const seen = {orders: 0, links: 0, transfers: [], forbidden: [], other: []};
const server = createServer(async (req, res) => {
  // A paused or cancelled browser transfer drops its connection mid-stream; that is not a test failure.
  req.on('error', () => {}); res.on('error', () => {});
  const url = new URL(req.url, 'http://127.0.0.1'), owner = req.headers.authorization === TOKENS.A;
  if (url.pathname.includes('/all/')) seen.forbidden.push(url.pathname);
  if (url.pathname === '/en/orders') {
    res.writeHead(200, {'Content-Type': 'text/html'});
    res.end(`<!doctype html><html><body><main>Synthetic Fanatical orders</main><script>localStorage.setItem("bsauth",${JSON.stringify(JSON.stringify({token: TOKENS[user], authenticated: true, userId: USERS[user], email_confirmed: true}))});</script></body></html>`);
    return;
  }
  let m = /^\/api\/user\/orders\/([0-9a-f]{24})$/u.exec(url.pathname);
  if (m) { seen.orders++; const o = ORDERS.find(x => x._id === m[1]); res.writeHead(owner && o ? 200 : req.headers.authorization ? 404 : 401, {'Content-Type': 'application/json'}); res.end(JSON.stringify(owner && o ? detail(o) : {})); return; }
  m = /^\/api\/user\/download\/([0-9a-f]{24})\/([0-9a-f]{24})$/u.exec(url.pathname);
  if (m) { seen.links++; const f = FILES.get(m[2]); res.writeHead(owner && f ? 200 : 403, {'Content-Type': 'application/json'}); res.end(JSON.stringify(owner && f ? {signedGetUrl: `${origin}/files/${encodeURIComponent(f.fileName)}?token=SYNTHETIC-LINK`, key: f.path} : {})); return; }
  m = /^\/files\/(.+)$/u.exec(url.pathname);
  if (m) {
    const f = BY_NAME.get(decodeURIComponent(m[1]));
    if (!f || url.searchParams.get('token') !== 'SYNTHETIC-LINK') { res.writeHead(403); res.end(); return; }
    seen.transfers.push({name: f.fileName, range: req.headers.range ?? null});
    let data = f.data, status = 200; const headers = {'Content-Type': 'application/octet-stream', 'Accept-Ranges': 'bytes'};
    const range = /^bytes=(\d+)-$/u.exec(req.headers.range ?? '');
    if (range) { const start = Number(range[1]); data = data.subarray(start); status = 206; headers['Content-Range'] = `bytes ${start}-${f.size - 1}/${f.size}`; }
    headers['Content-Length'] = data.length; res.writeHead(status, headers);
    if (f.size < SLOW) { res.end(data); return; }
    // The slow file streams in small chunks so the worker restarts mid-transfer.
    for (let i = 0; i < data.length && !res.destroyed; i += 16384) { res.write(data.subarray(i, i + 16384)); await pause(250); }
    res.end(); return;
  }
  seen.other.push(url.pathname); res.writeHead(404); res.end();
});
await new Promise(r => server.listen(0, '127.0.0.1', r));
const origin = 'http://127.0.0.1:' + server.address().port;

// ---------------------------------------------------------------- the development test package
const files = new Map((await createRelease(undefined, undefined, firefox ? 'firefox' : 'chrome')).files);
const replaceOnce = (path, from, to) => { const s = files.get(path).toString(); assert.equal(s.split(from).length, 2, `${path}: test rewrite must apply once`); files.set(path, Buffer.from(s.replace(from, to))); };
replaceOnce('src/download-fanatical.js', "ORIGIN = 'https://www.fanatical.com'", `ORIGIN = '${origin}'`);
replaceOnce('src/download-fanatical.js', 'const LINK_REQUESTS = Object.freeze({ enabled: false, hosts: Object.freeze([]) });', 'const LINK_REQUESTS = Object.freeze({ enabled: true, hosts: Object.freeze([]) });');
replaceOnce('src/download-fanatical.js', 'const TEST_ORIGINS = Object.freeze([]);', `const TEST_ORIGINS = Object.freeze(['${origin}']);`);
// The worker's Orders-page checks accept the synthetic site, as in tests/import-progress-native.mjs.
files.set('src/service-worker.js', Buffer.from(files.get('src/service-worker.js').toString().replaceAll('https://www.fanatical.com', origin).replaceAll(String.raw`/^https:\/\/www\.fanatical\.com\/`, String.raw`/^http:\/\/127\.0\.0\.1:\d+\/`)));
const manifest = JSON.parse(files.get('manifest.json'));
assert.deepEqual(manifest.optional_permissions, ['downloads'], 'the release manifest asks for downloads only as an optional permission');
for (const entry of manifest.content_scripts) entry.matches = entry.matches.map(p => p === 'https://www.fanatical.com/*' ? 'http://127.0.0.1/*' : p);
manifest.host_permissions.push('http://127.0.0.1/*');
// Chrome cannot accept an optional-permission prompt headlessly: as in HB's runs, its test package holds
// the permission from install. Firefox requests, removes and regrants it through the real API.
if (!firefox) { manifest.permissions.push('downloads'); delete manifest.optional_permissions; }
files.set('manifest.json', Buffer.from(JSON.stringify(manifest)));
assert.ok(files.has('src/downloads.html'), 'the release package has the manager page');
// Test helpers, defined in the page before each script (the real page is not changed). Confirmation
// dialogs are accepted, as a person would after reading them.
const HELPER = `const fan = {dl: (op, data = {}) => chrome.runtime.sendMessage({type: 'FAN_DL', op, ...data}), get: keys => chrome.storage.local.get(keys), set: value => chrome.storage.local.set(value),
  has: () => chrome.permissions.contains({permissions: ['downloads']}), remove: () => chrome.permissions.remove({permissions: ['downloads']})}; window.confirm = () => true;`;
files.set('src/test-other.html', Buffer.from('<!doctype html><html><head><meta charset="utf-8"><title>Other page</title></head><body><p>Another extension page</p></body></html>'));

// ---------------------------------------------------------------- browser
const temporary = await mkdtemp(join(tmpdir(), 'fan-download-runtime-')), profile = join(temporary, 'profile'), stage = join(temporary, 'extension'), downloads = join(temporary, 'downloads');
await mkdir(profile); await mkdir(stage); await mkdir(downloads);
for (const [path, data] of files) { const target = join(stage, path); await mkdir(dirname(target), {recursive: true}); await writeFile(target, data); }
const candidates = firefox ? [process.env.FIREFOX_BIN, 'C:/Program Files/Mozilla Firefox/firefox.exe'] : [process.env.CHROME_BIN, 'C:/Program Files/Google/Chrome/Application/chrome.exe', '/usr/bin/chromium'];
if (firefox && process.platform === 'win32') { try { const l = execFileSync('powershell.exe', ['-NoProfile', '-Command', '(Get-AppxPackage -Name Mozilla.Firefox).InstallLocation'], {windowsHide: true, encoding: 'utf8'}).trim(); if (l) candidates.push(join(l, 'VFS/ProgramFiles/Firefox Package Root/firefox.exe')); } catch {} }
let binary; for (const c of candidates.filter(Boolean)) try { await access(c); binary = c; break; } catch {}
if (!binary) throw Error(`Set ${firefox ? 'FIREFOX_BIN' : 'CHROME_BIN'} to run installed download checks.`);
const value = r => r && typeof r === 'object' && 'value' in r ? r.value : r;
let child, driver, extensionId, managerUrl;
const tabs = {};
try {
  if (firefox) {
    const port = await freePort();
    await writeFile(join(profile, 'user.js'), [['marionette.port', port], ['browser.shell.checkDefaultBrowser', false], ['toolkit.telemetry.enabled', false], ['datareporting.healthreport.uploadEnabled', false],
      ['extensions.update.enabled', false], ['network.captive-portal-service.enabled', false], ['browser.download.folderList', 2], ['browser.download.dir', JSON.stringify(downloads)], ['browser.download.useDownloadDir', true],
      ['browser.download.always_ask_before_handling_new_types', false], ['browser.download.start_downloads_in_tmp_dir', false], ['extensions.webextOptionalPermissionPrompts', false]].map(([k, v]) => `user_pref("${k}", ${v});`).join('\n') + '\n');
    child = spawn(binary, ['--headless', '--no-remote', '--profile', profile, '--marionette', '--remote-allow-system-access', 'about:blank'], {windowsHide: true, env: {...process.env, MOZ_REMOTE_ALLOW_SYSTEM_ACCESS: '1'}, stdio: ['ignore', 'pipe', 'pipe']}); child.on('error', () => {});
    driver = await firefoxMarionette(port);
    await driver.send('WebDriver:NewSession', {capabilities: {alwaysMatch: {browserName: 'firefox'}}});
    const archive = join(temporary, 'extension.zip'); await writeFile(archive, runtimeZip(files));
    extensionId = value(await driver.send('Addon:Install', {path: archive, temporary: true}));
    await driver.send('Marionette:SetContext', {value: 'chrome'});
    const granted = await driver.send('WebDriver:ExecuteAsyncScript', {script: 'const done=arguments[arguments.length-1];const {ExtensionPermissions}=ChromeUtils.importESModule("resource://gre/modules/ExtensionPermissions.sys.mjs");ExtensionPermissions.add(arguments[0],{permissions:[],origins:["http://127.0.0.1/*"]},WebExtensionPolicy.getByID(arguments[0]).extension).then(()=>done(true),e=>done(String(e)));', args: [extensionId], newSandbox: true});
    assert.equal(value(granted), true);
    managerUrl = value(await driver.send('WebDriver:ExecuteScript', {script: 'return WebExtensionPolicy.getByID(arguments[0]).getURL("src/downloads.html");', args: [extensionId], newSandbox: true}));
    await driver.send('Marionette:SetContext', {value: 'content'});
    tabs.manager = value(await driver.send('WebDriver:GetWindowHandle'));
  } else {
    await mkdir(join(profile, 'Default'), {recursive: true});
    await writeFile(join(profile, 'Default', 'Preferences'), JSON.stringify({download: {default_directory: downloads, prompt_for_download: false, directory_upgrade: true}, savefile: {default_directory: downloads}}));
    child = spawn(binary, ['--headless=new', '--disable-gpu', '--no-first-run', '--no-default-browser-check', '--enable-unsafe-extension-debugging', '--remote-debugging-pipe', `--user-data-dir=${profile}`, 'about:blank'], {windowsHide: true, stdio: ['ignore', 'pipe', 'pipe', 'pipe', 'pipe']});
    child.on('error', () => {});
    driver = chromePipe(child, {timeoutMs: 60000});
    extensionId = (await driver.send('Extensions.loadUnpacked', {path: stage})).id;
    managerUrl = `chrome-extension://${extensionId}/src/downloads.html`;
  }
  // Opens a tab (or reuses a named one) and runs scripts in it.
  async function open(key, url) {
    if (firefox) {
      if (!tabs[key]) tabs[key] = value(await driver.send('WebDriver:NewWindow', {type: 'tab'})).handle;
      await driver.send('WebDriver:SwitchToWindow', {handle: tabs[key]});
      await driver.send('WebDriver:Navigate', {url});
    } else {
      const t = await driver.send('Target.createTarget', {url});
      tabs[key] = {targetId: t.targetId, session: (await driver.send('Target.attachToTarget', {targetId: t.targetId, flatten: true})).sessionId};
      await driver.send('Runtime.enable', {}, tabs[key].session);
    }
    for (let n = 0; n < 100; n++) { if (await run(key, 'return document.readyState === "complete";').catch(() => false)) { if (key !== 'manager' && tabs.manager) await front('manager'); return; } await pause(50); }
    throw Error('Tab did not load: ' + url);
  }
  // The manager refreshes only while visible, as for a person looking at it: keep it in front.
  async function front(key) {
    if (firefox) await driver.send('WebDriver:SwitchToWindow', {handle: tabs[key]});
    else await driver.send('Target.activateTarget', {targetId: tabs[key].targetId});
  }
  async function run(key, script) {
    script = HELPER + script;
    if (firefox) {
      await driver.send('WebDriver:SwitchToWindow', {handle: tabs[key]});
      const r = value(await driver.send('WebDriver:ExecuteAsyncScript', {script: '(async()=>{' + script + '})().then(v=>arguments[arguments.length-1]({v}),e=>arguments[arguments.length-1]({error:String(e?.message??e)}));', args: [], newSandbox: false}));
      if (r?.error) throw Error(r.error); return r?.v;
    }
    const r = await driver.send('Runtime.evaluate', {expression: '(async()=>{' + script + '})()', awaitPromise: true, returnByValue: true}, tabs[key].session);
    if (r.exceptionDetails) throw Error(r.exceptionDetails.exception?.description ?? JSON.stringify(r.exceptionDetails)); return r.result.value;
  }
  // A manager request from the stand-in page: resolves to the result or throws the background's error.
  const dl = async (op, data = {}, key = 'manager') => { const r = await run(key, `return await fan.dl(${JSON.stringify(op)}, ${JSON.stringify(data)});`); if (!r?.ok) throw Error(r?.error ?? 'no reply'); return r.result; };
  const until = async (label, check, tries = 600) => { for (let n = 0; n < tries; n++) { const v = await check().catch(() => null); if (v) return v; await pause(100); } throw Error('Timed out: ' + label); };
  // A click on a page control: a real user gesture in Firefox (needed for its permission request), a
  // programmatic click in Chrome (its test package already holds the permission).
  async function click(key, selector) {
    await until('visible ' + selector, () => run(key, `const e = document.querySelector(${JSON.stringify(selector)}); return Boolean(e && !e.disabled && e.getClientRects().length);`), 300);
    if (firefox) { await driver.send('WebDriver:SwitchToWindow', {handle: tabs[key]}); await run(key, 'window.confirm = () => true; return true;'); const el = value(await driver.send('WebDriver:FindElement', {using: 'css selector', value: selector})); await driver.send('WebDriver:ElementClick', {id: el['element-6066-11e4-a52e-4f735466cecf']}); return; }
    await run(key, `document.querySelector(${JSON.stringify(selector)}).click(); return true;`);
  }
  const shown = (key, selector) => run(key, `const e = document.querySelector(${JSON.stringify(selector)}); return Boolean(e && !e.hidden && e.getClientRects().length);`);
  const textOf = (key, selector) => run(key, `return document.querySelector(${JSON.stringify(selector)})?.textContent ?? '';`);
  // Firefox asks for a permission only after a user gesture: a test button the page did not have.
  async function grant() {
    await run('manager', "if (!document.getElementById('test-grant')) { const b = document.createElement('button'); b.id = 'test-grant'; b.textContent = 'Grant'; b.onclick = () => chrome.permissions.request({permissions: ['downloads']}); document.body.prepend(b); } return true;");
    await click('manager', '#test-grant');
  }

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
  await open('fanatical', origin + '/en/orders');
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
  assert.equal(await run('manager', 'return await fan.has();'), !firefox, 'enabling requested no permission');
  log('Enable Download Manager registers the open Fanatical tab and requests no permission');

  // ------------------------------------------------------------ selection and the reviewed plan
  await click('manager', '#dl-select-all');
  await until('selection', async () => (await textOf('manager', '#dl-selection')) === '4 titles selected in 3 purchases.');
  await click('manager', '#dl-plan');
  await until('the plan lists three purchases', () => run('manager', 'return document.querySelectorAll("#dl-plan-list > details").length === 3;'), 600).catch(async e => { console.log('DIAG', JSON.stringify(await run('manager', 'return {start: document.getElementById("dl-start-status").textContent, message: document.getElementById("dl-message").textContent, load: document.getElementById("dl-load-status").textContent, plans: document.querySelectorAll("#dl-plan-list > details").length, summary: document.getElementById("dl-plan-summary").textContent, inv: (await fan.dl("inventory")).result.purchases.map(p => p.detailsStatus), disc: (await fan.dl("state")).result.discovery};')), seen.orders); throw e; });
  assert.equal(seen.orders, 2, 'preparing the plan read each order once');
  const association = await run('manager', 'return (await fan.get("fanaticalDownloadAccounts")).fanaticalDownloadAccounts;');
  assert.equal(Object.keys(association).join(), ACCOUNT); assert.match(association[ACCOUNT].digest, /^[0-9a-f]{64}$/u);
  const checked = await run('manager', 'return [...document.querySelectorAll("#dl-plan-list input[type=checkbox]:checked")].map(i => i.getAttribute("aria-label").split(" · ").at(-1)).sort();');
  assert.deepEqual(checked, ['comic 1.cbz', 'comic 2.cbz', 'prose.epub', 'slow.epub'], 'the plan selects preferred formats');
  assert.equal(seen.links, 0, 'reviewing a plan requests no link');
  log('Select entire library and Prepare download plan read each order once, linked the account and selected the preferred formats');

  // ------------------------------------------------------------ Start: the permission at the first reviewed plan
  if (firefox) assert.equal(await textOf('manager', '#dl-start-status'), 'Your browser will ask for permission when you start.');
  await click('manager', '#dl-start');
  await until('the plan is accepted', async () => /Plan accepted: 4 files queued\./u.test(await textOf('manager', '#dl-message')), 300);
  assert.equal(await run('manager', 'return await fan.has();'), true);
  log(firefox ? 'Start asked for the downloads permission (granted) and queued the reviewed plan' : 'Start queued the reviewed plan');
  await until('the three small files complete', async () => (await dl('history')).length >= 3, 600);
  await until('the slow file is transferring', async () => seen.transfers.some(t => t.name === 'slow.epub'));
  const plan = await dl('plan', {purchaseIds: (await dl('inventory')).purchases.map(p => p.purchaseId), policy: {}, expectedAccount: ACCOUNT});
  await assert.rejects(dl('enqueue', {purchaseIds: (await dl('inventory')).purchases.map(p => p.purchaseId), policy: {}, fileKeys: plan.entries.filter(e => ['prose.epub', 'slow.epub'].includes(e.fileName)).map(e => e.fileKey), stamp: plan.stamp, expectedAccount: ACCOUNT}),
    /no longer available|Review a new plan/u, 'queued or completed files cannot be queued again');

  // ------------------------------------------------------------ queue controls
  await until('Activity is shown', () => shown('manager', '#dl-activity'));
  await click('manager', '#dl-pause-all');
  await until('paused', async () => (await dl('state')).paused === true);
  const pausedAt = seen.transfers.length;
  await until('the running file is paused', async () => (await dl('state', {page: 0, queueStates: ['paused']})).items?.some(i => i.state === 'paused'));
  // With nothing queued behind it, HB's page resumes a paused file from its own row.
  await until('the file offers Resume', () => run('manager', 'return [...document.querySelectorAll("#dl-queue button")].some(b => b.textContent === "Resume");'), 300);
  await run('manager', '[...document.querySelectorAll("#dl-queue button")].find(b => b.textContent === "Resume").click(); return true;');
  await until('resumed', async () => !(await dl('state', {page: 0, queueStates: ['paused']})).items?.some(i => i.state === 'paused'));
  log('Pause existing work paused the running transfer; its Resume control continued it');

  // ------------------------------------------------------------ worker restart mid-transfer
  if (firefox) {
    await driver.send('Marionette:SetContext', {value: 'chrome'});
    const r = await driver.send('WebDriver:ExecuteAsyncScript', {script: 'const done=arguments[arguments.length-1];const {AddonManager}=ChromeUtils.importESModule("resource://gre/modules/AddonManager.sys.mjs");AddonManager.getAddonByID(arguments[0]).then(a=>a.reload()).then(()=>done(true),e=>done(String(e)));', args: [extensionId], newSandbox: true});
    assert.equal(value(r), true);
    await driver.send('Marionette:SetContext', {value: 'content'});
    // Reloading closes the extension's own tabs; the Fanatical tab stays open.
    const remaining = new Set(value(await driver.send('WebDriver:GetWindowHandles')));
    for (const key of ['manager', 'other']) if (!remaining.has(tabs[key])) delete tabs[key];
    await driver.send('WebDriver:SwitchToWindow', {handle: tabs.fanatical});
    await open('manager', managerUrl);
    log('the extension restarted mid-download');
  } else {
    const workers = async () => (await driver.send('Target.getTargets')).targetInfos.filter(t => t.type === 'service_worker' && t.url.startsWith(`chrome-extension://${extensionId}`));
    const before = (await workers()).map(t => t.targetId);
    assert.ok(before.length > 0);
    await driver.send('ServiceWorker.enable', {}, tabs.manager.session); await driver.send('ServiceWorker.stopAllWorkers', {}, tabs.manager.session);
    // The open manager page wakes a new worker within seconds: stopped means the old one is gone.
    await until('the worker stops', async () => !(await workers()).some(t => before.includes(t.targetId)), 100);
    log('the service worker stopped mid-download');
  }
  const history = await until('the slow file completes after the restart', async () => { const h = await dl('history'); return h.length === 4 && h; }, 900);
  assert.ok(history.every(h => h.sizeCheck === 'matches-expected'), JSON.stringify(history.map(h => [h.intendedName, h.sizeCheck])));
  assert.ok(seen.transfers.length >= pausedAt);
  await click('manager', '[data-view=completed]');
  await until('History lists the four files', () => run('manager', 'return document.querySelectorAll("#dl-history .dl-row").length === 4;'), 300);
  const onDisk = new Map();
  const walk = async dir => { for (const e of await readdir(dir, {withFileTypes: true})) { const p = join(dir, e.name); if (e.isDirectory()) await walk(p); else onDisk.set(e.name, (await stat(p)).size); } };
  await walk(downloads);
  for (const f of ['prose.epub', 'slow.epub', 'comic 1.cbz', 'comic 2.cbz']) assert.equal(onDisk.get(f), BY_NAME.get(f).size, f);
  assert.ok(!onDisk.has('prose.pdf'), 'the unselected format was not downloaded');
  assert.equal([...onDisk.keys()].filter(n => !n.endsWith('.part')).length, 4, 'exactly one copy of each file: ' + [...onDisk.keys()].join(', '));
  assert.equal(seen.links, 4, 'one single-file link request per file');
  assert.deepEqual(seen.forbidden, [], 'the order-wide endpoint was never used');
  log('after the restart the queue recovered and History lists four files: one copy each, served sizes, one link request each');

  // ------------------------------------------------------------ another account in the Fanatical tab
  const linksBefore = seen.links, readsBefore = seen.orders;
  user = 'B';
  await open('fanatical', origin + '/en/orders');
  await until('the reloaded tab registers again', async () => (await dl('state')).providerTabs >= 1);
  await click('manager', '[data-view=library]');
  await click('manager', '#dl-select-all');
  await run('manager', 'document.getElementById("dl-discovery").open = true; return true;');
  await click('manager', '#dl-load');
  await until('the page offers a reset for the other account', () => shown('manager', '#dl-account-confirmation'), 600);
  assert.equal((await dl('state')).discovery?.paused?.reason, 'account');
  assert.deepEqual(await run('manager', 'return (await fan.get("fanaticalDownloadAccounts")).fanaticalDownloadAccounts;'), association, 'the association was not replaced');
  assert.ok(seen.orders > readsBefore); assert.equal(seen.links, linksBefore);
  log('a tab signed in to another account is refused, the association is kept and the page offers a reset');
  // The person signs back in to the linked account; resetting and checking again links the same account.
  user = 'A';
  await open('fanatical', origin + '/en/orders');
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
    assert.equal(seen.links, linksBefore, 'regranting starts nothing by itself');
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
  assert.deepEqual(seen.other.filter(p => !p.startsWith('/favicon')), [], 'no unexpected request reached the synthetic site');
  console.log(`Installed ${name} Download Manager checks passed.`);
} finally {
  try { driver?.close?.(); } catch {}
  child?.kill();
  server.close();
  await pause(500);
  await rm(temporary, {recursive: true, force: true}).catch(() => {});
}

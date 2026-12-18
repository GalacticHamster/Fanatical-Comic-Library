// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 Galactic Hamster
// Shared parts of the installed Download Manager checks (tests/download-runtime.mjs,
// tests/download-backup-runtime.mjs): synthetic Fanatical orders and a local server that answers as
// Fanatical does, a development test package of the release files, and a disposable Chrome or Firefox
// profile driven through CDP or Marionette. No real account, Fanatical request or personal library.
import assert from 'node:assert/strict';
import {spawn, execFileSync} from 'node:child_process';
import {createServer} from 'node:http';
import {createHash} from 'node:crypto';
import {access, mkdtemp, mkdir, writeFile, readFile, rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join, dirname} from 'node:path';
import {setTimeout as pause} from 'node:timers/promises';
import {chromePipe, firefoxMarionette, freePort} from '../native-protocol.mjs';
import {createRelease, runtimeZip, readRuntimeZip} from '../../scripts/release.mjs';

// ---------------------------------------------------------------- synthetic orders
export const bytes = (label, size) => { const seed = [...label].reduce((a, c) => a + c.charCodeAt(0), 0), b = Buffer.alloc(size); for (let i = 0; i < size; i++) b[i] = (i * 31 + seed) & 255; return b; };
export const md5 = b => createHash('md5').update(b).digest('hex');
// Builders in Fanatical's order-detail shape. data and fileName are local test fields, never served.
export function orderBuilder() {
  let next = 1;
  const oid = () => '5fd' + (next++).toString(16).padStart(21, '0');
  const file = (fileName, format, size, {data = bytes(fileName, size), published = true, id = oid()} = {}) => ({_id: id, format, path: published ? md5(data) + '.' + fileName : fileName, md5: published ? md5(data) : undefined, size, data, fileName});
  const product = (title, type, files, {id = oid(), entry = oid()} = {}) => ({_id: id, name: title, type, display_type: type, status: 'fulfilled', downloads: [{_id: entry, files}]});
  const bundle = (title, games, {id = oid()} = {}) => ({_id: id, name: title, type: 'bundle', bundles: [{games}]});
  const order = (date, items, {id = oid()} = {}) => ({_id: id, status: 'COMPLETE', date, items});
  return {oid, file, product, bundle, order};
}
const productsOf = orders => orders.flatMap(o => o.items.flatMap(i => [...(i.bundles ?? []).flatMap(b => b.games), i]));
export const filesOf = orders => productsOf(orders).flatMap(p => (p.downloads ?? []).flatMap(d => d.files));
// The order detail as Fanatical serves it: without the local test fields.
const strip = v => Array.isArray(v) ? v.map(strip) : v && typeof v === 'object' && !Buffer.isBuffer(v) ? Object.fromEntries(Object.entries(v).filter(([k, x]) => k !== 'data' && k !== 'fileName' && x !== undefined).map(([k, x]) => [k, strip(x)])) : v;
export const detail = o => strip(o);

// ---------------------------------------------------------------- the synthetic Fanatical site
// site.orders may be replaced or changed during a run (a later re-upload); site.user chooses the signed-in
// account; site.serve(name) may return other bytes for a transfer (a file served at a wrong size); a file
// named in site.failing is answered with HTTP 500.
export async function syntheticFanatical(orders, {slowSize = 640 * 1024, users = {A: '5fe000000000000000000001', B: '5fe000000000000000000002'}} = {}) {
  const tokens = Object.fromEntries(Object.keys(users).map(k => [k, 'SYNTHETIC-SESSION-' + k]));
  const site = {orders, user: 'A', users, slowSize, serve: null, failing: new Set(), seen: {orders: 0, links: 0, transfers: [], forbidden: [], other: []}};
  const server = createServer(async (req, res) => {
    // A paused or cancelled browser transfer drops its connection mid-stream; that is not a test failure.
    req.on('error', () => {}); res.on('error', () => {});
    const url = new URL(req.url, 'http://127.0.0.1'), owner = req.headers.authorization === tokens.A, seen = site.seen;
    const files = new Map(filesOf(site.orders).map(f => [f._id, f])), byName = new Map([...files.values()].map(f => [f.fileName, f]));
    if (url.pathname.includes('/all/')) seen.forbidden.push(url.pathname);
    if (url.pathname === '/en/orders') {
      res.writeHead(200, {'Content-Type': 'text/html'});
      res.end(`<!doctype html><html><body><main>Synthetic Fanatical orders</main><script>localStorage.setItem("bsauth",${JSON.stringify(JSON.stringify({token: tokens[site.user], authenticated: true, userId: users[site.user], email_confirmed: true}))});</script></body></html>`);
      return;
    }
    // The order list, as observed: summaries with names only, newest first.
    if (url.pathname === '/api/user/orders' || url.pathname === '/api/user/orders/') {
      seen.lists = (seen.lists ?? 0) + 1;
      if (!owner) { res.writeHead(401, {'Content-Type': 'application/json'}); res.end('{}'); return; }
      const rows = [...site.orders].sort((a, b) => Date.parse(b.date) - Date.parse(a.date)).map(o => ({_id: o._id, status: o.status, date: o.date, isGiftSender: false, hideForGiftRecipient: false,
        items: o.items.map(i => ({name: i.name, bundles: (i.bundles ?? []).map(b => ({games: b.games.map(g => ({name: g.name}))}))}))}));
      res.writeHead(200, {'Content-Type': 'application/json', 'x-total-count': String(rows.length)}); res.end(JSON.stringify(rows)); return;
    }
    let m = /^\/api\/user\/orders\/([0-9a-f]{24})$/u.exec(url.pathname);
    // site.failOrders: order IDs whose detail is answered with HTTP 503 (an interrupted read).
    if (m && site.failOrders?.has(m[1])) { seen.orders++; res.writeHead(503, {'Content-Type': 'application/json'}); res.end('{}'); return; }
    if (m) { seen.orders++; const o = site.orders.find(x => x._id === m[1]); res.writeHead(owner && o ? 200 : req.headers.authorization ? 404 : 401, {'Content-Type': 'application/json'}); res.end(JSON.stringify(owner && o ? detail(o) : {})); return; }
    m = /^\/api\/user\/download\/([0-9a-f]{24})\/([0-9a-f]{24})$/u.exec(url.pathname);
    if (m) { seen.links++; const f = files.get(m[2]); res.writeHead(owner && f ? 200 : 403, {'Content-Type': 'application/json'}); res.end(JSON.stringify(owner && f ? {signedGetUrl: `${site.origin}/files/${encodeURIComponent(f.fileName)}?token=SYNTHETIC-LINK`, key: f.path} : {})); return; }
    m = /^\/files\/(.+)$/u.exec(url.pathname);
    if (m) {
      const f = byName.get(decodeURIComponent(m[1]));
      if (!f || url.searchParams.get('token') !== 'SYNTHETIC-LINK') { res.writeHead(403); res.end(); return; }
      seen.transfers.push({name: f.fileName, range: req.headers.range ?? null});
      if (site.failing.has(f.fileName)) { res.writeHead(500); res.end(); return; }
      const full = site.serve?.(f.fileName) ?? f.data;
      let data = full, status = 200; const headers = {'Content-Type': 'application/octet-stream', 'Accept-Ranges': 'bytes'};
      const range = /^bytes=(\d+)-$/u.exec(req.headers.range ?? '');
      if (range) { const start = Number(range[1]); data = full.subarray(start); status = 206; headers['Content-Range'] = `bytes ${start}-${full.length - 1}/${full.length}`; }
      headers['Content-Length'] = data.length; res.writeHead(status, headers);
      if (full.length < slowSize) { res.end(data); return; }
      // A slow file streams in small chunks so work can be paused or the worker restarted mid-transfer.
      for (let i = 0; i < data.length && !res.destroyed; i += 16384) { res.write(data.subarray(i, i + 16384)); await pause(250); }
      res.end(); return;
    }
    seen.other.push(url.pathname); res.writeHead(404); res.end();
  });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  site.origin = 'http://127.0.0.1:' + server.address().port;
  site.close = () => server.close();
  return site;
}

// ---------------------------------------------------------------- the development test package
// Test helpers, defined in the page before each script (the real page is not changed). Confirmation
// dialogs are accepted, as a person would after reading them.
export const HELPER = `const fan = {dl: (op, data = {}) => chrome.runtime.sendMessage({type: 'FAN_DL', op, ...data}), get: keys => chrome.storage.local.get(keys), set: value => chrome.storage.local.set(value),
  has: () => chrome.permissions.contains({permissions: ['downloads']}), remove: () => chrome.permissions.remove({permissions: ['downloads']})}; window.confirm = () => true;`;
// archive: build the test package from an exact release archive (an earlier candidate) instead of the source.
export async function testPackage({firefox, origin, archive = null}) {
  const files = archive ? new Map(readRuntimeZip(await readFile(archive))) : new Map((await createRelease(undefined, undefined, firefox ? 'firefox' : 'chrome')).files);
  const replaceOnce = (path, from, to) => { const s = files.get(path).toString(); assert.equal(s.split(from).length, 2, `${path}: test rewrite must apply once`); files.set(path, Buffer.from(s.replace(from, to))); };
  replaceOnce('src/download-fanatical.js', "ORIGIN = 'https://www.fanatical.com'", `ORIGIN = '${origin}'`);
  replaceOnce('src/download-fanatical.js', "const LINK_REQUESTS = Object.freeze({ enabled: true, hosts: Object.freeze(['fan-dl-lon.lon1.cdn.digitaloceanspaces.com']) });", 'const LINK_REQUESTS = Object.freeze({ enabled: true, hosts: Object.freeze([]) });');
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
  return files;
}

// ---------------------------------------------------------------- the browser
const value = r => r && typeof r === 'object' && 'value' in r ? r.value : r;
export async function launch({firefox, files, prefix = 'fan-download-runtime-'}) {
  const temporary = await mkdtemp(join(tmpdir(), prefix)), profile = join(temporary, 'profile'), stage = join(temporary, 'extension'), downloads = join(temporary, 'downloads');
  await mkdir(profile); await mkdir(stage); await mkdir(downloads);
  for (const [path, data] of files) { const target = join(stage, path); await mkdir(dirname(target), {recursive: true}); await writeFile(target, data); }
  const candidates = firefox ? [process.env.FIREFOX_BIN, 'C:/Program Files/Mozilla Firefox/firefox.exe'] : [process.env.CHROME_BIN, 'C:/Program Files/Google/Chrome/Application/chrome.exe', '/usr/bin/chromium'];
  if (firefox && process.platform === 'win32') { try { const l = execFileSync('powershell.exe', ['-NoProfile', '-Command', '(Get-AppxPackage -Name Mozilla.Firefox).InstallLocation'], {windowsHide: true, encoding: 'utf8'}).trim(); if (l) candidates.push(join(l, 'VFS/ProgramFiles/Firefox Package Root/firefox.exe')); } catch {} }
  let binary; for (const c of candidates.filter(Boolean)) try { await access(c); binary = c; break; } catch {}
  if (!binary) throw Error(`Set ${firefox ? 'FIREFOX_BIN' : 'CHROME_BIN'} to run installed download checks.`);
  let child, driver, extensionId, managerUrl;
  const tabs = {};
  const b = {firefox, temporary, downloads, tabs, value, get driver() { return driver; }, get extensionId() { return extensionId; }, get managerUrl() { return managerUrl; }};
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
  b.open = async (key, url) => {
    if (firefox) {
      if (!tabs[key]) tabs[key] = value(await driver.send('WebDriver:NewWindow', {type: 'tab'})).handle;
      await driver.send('WebDriver:SwitchToWindow', {handle: tabs[key]});
      await driver.send('WebDriver:Navigate', {url});
    } else {
      const t = await driver.send('Target.createTarget', {url});
      tabs[key] = {targetId: t.targetId, session: (await driver.send('Target.attachToTarget', {targetId: t.targetId, flatten: true})).sessionId};
      await driver.send('Runtime.enable', {}, tabs[key].session);
    }
    for (let n = 0; n < 100; n++) { if (await b.run(key, 'return document.readyState === "complete";').catch(() => false)) { if (key !== 'manager' && tabs.manager) await b.front('manager'); return; } await pause(50); }
    throw Error('Tab did not load: ' + url);
  };
  // The manager refreshes only while visible, as for a person looking at it: keep it in front.
  b.front = async key => {
    if (firefox) await driver.send('WebDriver:SwitchToWindow', {handle: tabs[key]});
    else await driver.send('Target.activateTarget', {targetId: tabs[key].targetId});
  };
  b.run = async (key, script) => {
    script = HELPER + script;
    if (firefox) {
      await driver.send('WebDriver:SwitchToWindow', {handle: tabs[key]});
      const r = value(await driver.send('WebDriver:ExecuteAsyncScript', {script: '(async()=>{' + script + '})().then(v=>arguments[arguments.length-1]({v}),e=>arguments[arguments.length-1]({error:String(e?.message??e)}));', args: [], newSandbox: false}));
      if (r?.error) throw Error(r.error); return r?.v;
    }
    const r = await driver.send('Runtime.evaluate', {expression: '(async()=>{' + script + '})()', awaitPromise: true, returnByValue: true}, tabs[key].session);
    if (r.exceptionDetails) throw Error(r.exceptionDetails.exception?.description ?? JSON.stringify(r.exceptionDetails)); return r.result.value;
  };
  // A manager request from the manager page: resolves to the result or throws the background's error.
  b.dl = async (op, data = {}, key = 'manager') => { const r = await b.run(key, `return await fan.dl(${JSON.stringify(op)}, ${JSON.stringify(data)});`); if (!r?.ok) throw Error(r?.error ?? 'no reply'); return r.result; };
  b.until = async (label, check, tries = 600) => { for (let n = 0; n < tries; n++) { const v = await check().catch(() => null); if (v) return v; await pause(100); } throw Error('Timed out: ' + label); };
  // A click on a page control: a real user gesture in Firefox (needed for its permission request), a
  // programmatic click in Chrome (its test package already holds the permission).
  b.click = async (key, selector) => {
    await b.until('visible ' + selector, () => b.run(key, `const e = document.querySelector(${JSON.stringify(selector)}); return Boolean(e && !e.disabled && e.getClientRects().length);`), 300);
    if (firefox) { await driver.send('WebDriver:SwitchToWindow', {handle: tabs[key]}); await b.run(key, 'window.confirm = () => true; return true;'); const el = value(await driver.send('WebDriver:FindElement', {using: 'css selector', value: selector})); await driver.send('WebDriver:ElementClick', {id: el['element-6066-11e4-a52e-4f735466cecf']}); return; }
    await b.run(key, `document.querySelector(${JSON.stringify(selector)}).click(); return true;`);
  };
  b.shown = (key, selector) => b.run(key, `const e = document.querySelector(${JSON.stringify(selector)}); return Boolean(e && !e.hidden && e.getClientRects().length);`);
  b.textOf = (key, selector) => b.run(key, `return document.querySelector(${JSON.stringify(selector)})?.textContent ?? '';`);
  // Firefox asks for a permission only after a user gesture: a test button the page did not have.
  b.grant = async () => {
    await b.run('manager', "if (!document.getElementById('test-grant')) { const b = document.createElement('button'); b.id = 'test-grant'; b.textContent = 'Grant'; b.onclick = () => chrome.permissions.request({permissions: ['downloads']}); document.body.prepend(b); } return true;");
    await b.click('manager', '#test-grant');
  };
  // Real files for a file input: Chrome answers the chooser opened by a click on the input (a folder for a
  // folder input), Firefox sends the file paths to the input (Marionette cannot choose a folder).
  b.chooseFiles = async (key, selector, paths) => {
    if (firefox) {
      await driver.send('WebDriver:SwitchToWindow', {handle: tabs[key]});
      const el = value(await driver.send('WebDriver:FindElement', {using: 'css selector', value: selector}));
      await driver.send('WebDriver:ElementSendKeys', {id: el['element-6066-11e4-a52e-4f735466cecf'], text: paths.join('\n')});
      return;
    }
    const session = tabs[key].session;
    await driver.send('Page.enable', {}, session);
    await driver.send('Page.setInterceptFileChooserDialog', {enabled: true}, session);
    let chooser = null; const off = driver.on(e => { if (e.method === 'Page.fileChooserOpened' && e.sessionId === session) chooser = e.params; });
    try {
      await driver.send('Runtime.evaluate', {expression: `document.querySelector(${JSON.stringify(selector)}).click()`, userGesture: true}, session);
      for (let n = 0; n < 100 && !chooser; n++) await pause(50);
      assert.ok(chooser?.backendNodeId, 'the file chooser opened');
      await driver.send('DOM.setFileInputFiles', {backendNodeId: chooser.backendNodeId, files: paths}, session);
    } finally { off(); await driver.send('Page.setInterceptFileChooserDialog', {enabled: false}, session); }
  };
  // Restarts the background: Chrome stops the service worker (the open page wakes a new one), Firefox
  // reloads the add-on (its own tabs close; they are reopened by the caller).
  b.restart = async () => {
    if (firefox) {
      await driver.send('Marionette:SetContext', {value: 'chrome'});
      const r = await driver.send('WebDriver:ExecuteAsyncScript', {script: 'const done=arguments[arguments.length-1];const {AddonManager}=ChromeUtils.importESModule("resource://gre/modules/AddonManager.sys.mjs");AddonManager.getAddonByID(arguments[0]).then(a=>a.reload()).then(()=>done(true),e=>done(String(e)));', args: [extensionId], newSandbox: true});
      assert.equal(value(r), true);
      await driver.send('Marionette:SetContext', {value: 'content'});
      await settleFirefoxTabs();
      return;
    }
    const workers = async () => (await driver.send('Target.getTargets')).targetInfos.filter(t => t.type === 'service_worker' && t.url.startsWith(`chrome-extension://${extensionId}`));
    const before = (await workers()).map(t => t.targetId);
    assert.ok(before.length > 0);
    await driver.send('ServiceWorker.enable', {}, tabs.manager.session); await driver.send('ServiceWorker.stopAllWorkers', {}, tabs.manager.session);
    // The open manager page wakes a new worker within seconds: stopped means the old one is gone.
    await b.until('the worker stops', async () => !(await workers()).some(t => before.includes(t.targetId)), 100);
  };
  // After an add-on reload or update: its own pages are gone or stale; keep only live web tabs and leave
  // the session on one of them.
  async function settleFirefoxTabs() {
    await pause(500);
    let alive = null;
    for (const handle of value(await driver.send('WebDriver:GetWindowHandles'))) {
      try { await driver.send('WebDriver:SwitchToWindow', {handle, focus: false}); const url = value(await driver.send('WebDriver:GetCurrentURL'));
        if (/^moz-extension:/u.test(url)) { await driver.send('WebDriver:CloseWindow'); continue; } alive ??= handle; } catch { continue; }
    }
    const remaining = new Set(value(await driver.send('WebDriver:GetWindowHandles')));
    for (const key of Object.keys(tabs)) if (!remaining.has(tabs[key])) delete tabs[key];
    if (!alive) alive = value(await driver.send('WebDriver:NewWindow', {type: 'tab'})).handle;
    await driver.send('WebDriver:SwitchToWindow', {handle: alive, focus: false});
  }
  // Installs other files over the extension in place, as an update does: the same identity and storage.
  // The extension's own pages close; the caller reopens them.
  b.upgrade = async next => {
    if (firefox) {
      const archive = join(temporary, 'extension-upgrade-' + Date.now() + '.zip'); await writeFile(archive, runtimeZip(next));
      await driver.send('WebDriver:SwitchToWindow', {handle: value(await driver.send('WebDriver:NewWindow', {type: 'tab'})).handle});
      assert.equal(value(await driver.send('Addon:Install', {path: archive, temporary: true})), extensionId, 'the update keeps the add-on identity');
      await settleFirefoxTabs();
      return;
    }
    for (const [path, data] of next) { const target = join(stage, path); await mkdir(dirname(target), {recursive: true}); await writeFile(target, data); }
    assert.equal((await driver.send('Extensions.loadUnpacked', {path: stage})).id, extensionId, 'the update keeps the extension identity');
    await pause(500);
    const live = new Set((await driver.send('Target.getTargets')).targetInfos.map(t => t.targetId));
    for (const key of Object.keys(tabs)) if (!live.has(tabs[key].targetId)) delete tabs[key];
  };
  b.screenshot = async key => {
    if (firefox) { await driver.send('WebDriver:SwitchToWindow', {handle: tabs[key]}); return Buffer.from(value(await driver.send('WebDriver:TakeScreenshot', {full: true})), 'base64'); }
    const {cssContentSize} = await driver.send('Page.getLayoutMetrics', {}, tabs[key].session);
    return Buffer.from((await driver.send('Page.captureScreenshot', {format: 'png', captureBeyondViewport: true, clip: {...cssContentSize, scale: 1}}, tabs[key].session)).data, 'base64');
  };
  b.close = async () => {
    try { driver?.close?.(); } catch {}
    child?.kill();
    await pause(500);
    await rm(temporary, {recursive: true, force: true}).catch(() => {});
  };
  return b;
}

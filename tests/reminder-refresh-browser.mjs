// Focused installed-browser check for FAN 1.1.1 historical key reminder refresh.
// Disposable profiles and synthetic data only; never contacts Fanatical.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { spawn, execFileSync } from 'node:child_process';
import { mkdtemp, mkdir, writeFile, readFile, rm, access } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { setTimeout as pause } from 'node:timers/promises';
import { createRelease, readRuntimeZip } from '../scripts/release.mjs';
import { chromePipe, firefoxMarionette, freePort } from './native-protocol.mjs';

const firefox = process.argv.includes('--firefox');
const sha = v => createHash('sha256').update(v).digest('hex');
const orderId = 'order-remind-browser-001';
const orderRef = sha(orderId);
const oldChecked = new Date(Date.now() - 4 * 3600_000).toISOString();
const seedItem = {
  source: 'fanatical',
  sourceItemId: 'product-remind-b01',
  title: 'Synthetic Reminder Game',
  mediaType: 'game',
  bundle: { sourceItemId: 'bundle-remind-b01', title: 'Synthetic Key Bundle' },
  purchaseDate: '2026-10-01T00:00:00.000Z',
  purchaseOrigins: [{
    purchaseRef: orderRef,
    bundle: { sourceItemId: 'bundle-remind-b01', title: 'Synthetic Key Bundle' },
    purchaseDate: '2026-10-01T00:00:00.000Z',
    quantity: 1,
    keyStatus: 'unrevealed',
    keyCheckedAt: oldChecked,
    keyReview: { action: 'snoozed', basis: 'unrevealed', until: new Date(Date.now() - 60_000).toISOString(), updatedAt: oldChecked },
  }],
};

const temporary = await mkdtemp(join(tmpdir(), 'fan-reminder-browser-'));
let child, driver, exited;
try {
  const profile = join(temporary, 'profile');
  await mkdir(profile);
  const zipPath = process.env.FAN_RUNTIME_PACKAGE;
  const zip = zipPath ? await readFile(resolve(zipPath)) : (await createRelease(undefined, undefined, firefox ? 'firefox' : 'chrome')).zip;
  const stage = join(temporary, 'extension');
  if (!firefox) {
    for (const [name, bytes] of readRuntimeZip(zip)) {
      const target = join(stage, name);
      await mkdir(dirname(target), { recursive: true });
      await writeFile(target, bytes);
    }
  }
  const archive = join(temporary, 'fan.zip');
  if (firefox) await writeFile(archive, zip);

  const candidates = firefox ? [process.env.FIREFOX_BIN, 'C:/Program Files/Mozilla Firefox/firefox.exe'] : [process.env.CHROME_BIN, 'C:/Program Files/Google/Chrome/Application/chrome.exe'];
  if (firefox && process.platform === 'win32') {
    const loc = execFileSync('powershell.exe', ['-NoProfile', '-Command', '(Get-AppxPackage -Name Mozilla.Firefox).InstallLocation'], { windowsHide: true, encoding: 'utf8' }).trim();
    if (loc) candidates.push(join(loc, 'VFS/ProgramFiles/Firefox Package Root/firefox.exe'));
  }
  let binary;
  for (const c of candidates.filter(Boolean)) try { await access(c); binary = c; break; } catch {}
  if (!binary) throw Error('Browser binary not found.');

  if (firefox) {
    const port = await freePort();
    await writeFile(join(profile, 'user.js'), `user_pref("marionette.port",${port});\nuser_pref("extensions.update.enabled",false);\nuser_pref("toolkit.telemetry.enabled",false);\n`);
    child = spawn(binary, ['--headless', '--no-remote', '--profile', profile, '--marionette', '--remote-allow-system-access', 'about:blank'], { windowsHide: true, env: { ...process.env, MOZ_REMOTE_ALLOW_SYSTEM_ACCESS: '1' }, stdio: ['ignore', 'pipe', 'pipe'] });
    exited = new Promise(r => child.once('exit', r));
    driver = await firefoxMarionette(port);
    await driver.send('WebDriver:NewSession', { capabilities: { alwaysMatch: { browserName: 'firefox' } } });
    const inst = await driver.send('Addon:Install', { path: archive, temporary: true });
    const id = inst.value ?? inst;
    await driver.send('Marionette:SetContext', { value: 'chrome' });
    const url = (await driver.send('WebDriver:ExecuteScript', { script: 'return WebExtensionPolicy.getByID(arguments[0]).getURL("src/options.html");', args: [id], newSandbox: true })).value;
    await driver.send('Marionette:SetContext', { value: 'content' });
    await driver.send('WebDriver:Navigate', { url });
    const run = async script => {
      const res = await driver.send('WebDriver:ExecuteAsyncScript', { script: `(async()=>{${script}})().then(arguments[arguments.length-1],e=>arguments[arguments.length-1]({_err:e.message}));`, args: [], newSandbox: false });
      const val = res.value ?? res;
      assert.equal(val?._err, undefined, val?._err);
      return val;
    };
    const out = await run(`
      await chrome.storage.local.set({
        galacticPurchaseSharing:{version:1,humble:false,fanatical:false},
        fanaticalAccountId:'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa',
        fanaticalProfileLabel:'fixture',
        fanaticalLibraryItems:[${JSON.stringify(seedItem)}],
        fanaticalScannedOrderFingerprints:[${JSON.stringify(orderRef)}],
        fanaticalImportSummary:{importedAt:'2026-12-01T00:00:00.000Z',scanMode:'full'},
        fanaticalReminderRefreshAttempts:{'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa':{${JSON.stringify(orderRef)}:Date.now()-60000}},
        downloadManagerSettings:{enabled:true,root:'Fanatical Library'}
      });
      const b = await chrome.runtime.sendMessage({type:'FANATICAL_STORE',operation:'backup'});
      if (!b.ok) throw Error(b.error);
      if (JSON.stringify(b.result).includes('fanaticalReminderRefreshAttempts')) throw Error('Cooldown map leaked into backup');
      const blocked = await chrome.runtime.sendMessage({type:'FANATICAL_IMPORT_PURCHASES',fullScan:false,confirmed:true});
      if (blocked.ok) throw Error('Options page bypassed Orders sender guard');
      const st = await chrome.storage.local.get(['fanaticalLibraryItems','downloadManagerSettings','fanaticalReminderRefreshAttempts']);
      return {
        status: st.fanaticalLibraryItems[0].purchaseOrigins[0].keyStatus,
        review: st.fanaticalLibraryItems[0].purchaseOrigins[0].keyReview.action,
        dmRoot: st.downloadManagerSettings.root,
        hasCooldown: Boolean(st.fanaticalReminderRefreshAttempts['aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa'][${JSON.stringify(orderRef)}])
      };
    `);
    assert.deepEqual(out, { status: 'unrevealed', review: 'snoozed', dmRoot: 'Fanatical Library', hasCooldown: true });
    console.log('PASS installed Firefox: reminder state, review, Download Manager state, backup exclusion, and Orders sender guard verified');
  } else {
    child = spawn(binary, ['--headless=new', '--no-first-run', '--no-default-browser-check', '--disable-background-networking', `--user-data-dir=${profile}`, '--remote-debugging-pipe', '--enable-unsafe-extension-debugging', 'about:blank'], { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe', 'pipe', 'pipe'] });
    exited = new Promise(r => child.once('exit', r));
    driver = chromePipe(child);
    const evaluate = async (expression, sessionId) => {
      const r = await driver.send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true }, sessionId);
      assert.equal(r.exceptionDetails, undefined, JSON.stringify(r.exceptionDetails));
      return r.result.value;
    };
    const attach = async url => {
      const target = await driver.send('Target.createTarget', { url });
      return (await driver.send('Target.attachToTarget', { targetId: target.targetId, flatten: true })).sessionId;
    };
    const inst = await driver.send('Extensions.loadUnpacked', { path: stage });
    const options = await attach(`chrome-extension://${inst.id}/src/options.html`);
    for (let n = 0; n < 200; n++) {
      try { if (await evaluate("document.readyState==='complete'", options)) break; } catch {}
      await pause(30);
    }
    await evaluate(`(async()=>{
      await chrome.storage.local.set({
        galacticPurchaseSharing:{version:1,humble:false,fanatical:false},
        fanaticalAccountId:'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa',
        fanaticalProfileLabel:'fixture',
        fanaticalLibraryItems:[${JSON.stringify(seedItem)}],
        fanaticalScannedOrderFingerprints:[${JSON.stringify(orderRef)}],
        fanaticalImportSummary:{importedAt:'2026-12-01T00:00:00.000Z',scanMode:'full'},
        downloadManagerSettings:{enabled:true,root:'Fanatical Library'}
      });
      return true;
    })()`, options);

    const requested = [];
    const page = await attach('about:blank');
    driver.on(msg => {
      if (msg.method !== 'Fetch.requestPaused' || msg.sessionId !== page) return;
      const url = new URL(msg.params.request.url);
      requested.push(url.pathname);
      let body = '', type = 'application/json';
      if (url.pathname === '/en/orders') {
        type = 'text/html; charset=utf-8';
        body = `<!doctype html><html><body><h1>Orders</h1><script>localStorage.setItem('bsauth',JSON.stringify({token:'SYNTHETIC'}));</script></body></html>`;
      } else if (url.pathname === '/api/user/orders') {
        body = JSON.stringify([{ _id: orderId, status: 'COMPLETE', date: '2026-10-01T00:00:00.000Z', items: [{ _id: 'bundle-remind-b01', name: 'Synthetic Key Bundle', bundles: [{ games: [{ name: 'Synthetic Reminder Game' }] }] }] }]);
      } else if (url.pathname === `/api/user/orders/${orderId}`) {
        body = JSON.stringify({ _id: orderId, status: 'COMPLETE', date: '2026-10-01T00:00:00.000Z', items: [{ _id: 'bundle-remind-b01', name: 'Synthetic Key Bundle', bundles: [{ games: [{ _id: 'product-remind-b01', name: 'Synthetic Reminder Game', type: 'game', display_type: 'game', status: 'fulfilled', drm: { steam: true }, serialExpiry: null, key: 'REDACTED-KEY' }] }] }] });
      }
      driver.send('Fetch.fulfillRequest', { requestId: msg.params.requestId, responseCode: 200, responseHeaders: [{ name: 'Content-Type', value: type }], body: Buffer.from(body).toString('base64') }, page).catch(() => {});
    });
    await driver.send('Fetch.enable', { patterns: [{ urlPattern: 'https://www.fanatical.com/*' }] }, page);
    await driver.send('Page.navigate', { url: 'https://www.fanatical.com/en/orders' }, page);
    for (let n = 0; n < 200; n++) {
      try { if (await evaluate("document.readyState==='complete' && Boolean(localStorage.getItem('bsauth'))", page)) break; } catch {}
      await pause(30);
    }

    // Trigger real Quick update via the injected Orders panel button on the intercepted /en/orders tab.
    for (let n = 0; n < 200; n++) {
      try { if (await evaluate("Boolean(document.querySelector('[data-import-mode=new]'))", page)) break; } catch {}
      await pause(30);
    }
    await evaluate("document.querySelector('[data-import-mode=new]').click();true", page);
    for (let n = 0; n < 300; n++) {
      try {
        const done = await evaluate("!document.querySelector('[data-import-mode=new]').disabled && /updated|completed|checked|no new|import/i.test(document.querySelector('#fanatical-importer')?.textContent||'')", page);
        if (done) break;
      } catch {}
      await pause(50);
    }
    assert.ok(requested.includes(`/api/user/orders/${orderId}`), `expected first Quick update to fetch /api/user/orders/${orderId}; got ${JSON.stringify(requested)}`);
    const afterFirst = await evaluate(`(async()=>{
      const st = await chrome.storage.local.get(['fanaticalLibraryItems','downloadManagerSettings','fanaticalReminderRefreshAttempts']);
      return {
        status: st.fanaticalLibraryItems[0].purchaseOrigins[0].keyStatus,
        review: st.fanaticalLibraryItems[0].purchaseOrigins[0].keyReview.action,
        dmRoot: st.downloadManagerSettings.root,
        hasCooldown: Boolean(st.fanaticalReminderRefreshAttempts?.['aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa']?.[${JSON.stringify(orderRef)}]),
        leakedKey: JSON.stringify(st).includes('REDACTED-KEY')
      };
    })()`, options);
    assert.deepEqual(afterFirst, { status: 'unknown', review: 'snoozed', dmRoot: 'Fanatical Library', hasCooldown: true, leakedKey: false });

    // Second immediate Quick update must NOT re-fetch the order detail.
    requested.length = 0;
    await pause(200);
    await evaluate("document.querySelector('[data-import-mode=new]').click();true", page);
    for (let n = 0; n < 200; n++) {
      try { if (await evaluate("!document.querySelector('[data-import-mode=new]').disabled", page)) break; } catch {}
      await pause(50);
    }
    assert.ok(!requested.includes(`/api/user/orders/${orderId}`), `expected second Quick update to skip /api/user/orders/${orderId}; got ${JSON.stringify(requested)}`);
    console.log('PASS installed Chrome: real Orders Quick update revisited unrevealed purchase, updated reminder to unknown, recorded cooldown, skipped repeat fetch, preserved review & DM state, no key leakage');
  }
} finally {
  child?.kill();
  if (exited) await Promise.race([exited, pause(2000)]);
  await rm(temporary, { recursive: true, force: true }).catch(() => {});
}

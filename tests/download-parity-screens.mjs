// Side-by-side screenshots of Humble Library's and Fanatical Library's Download Managers in equivalent
// states, from disposable Chrome profiles with equivalent synthetic libraries.
//   node tests/download-parity-screens.mjs --reference ../HB [--out <folder>]
// The HB checkout is read only: its release files are copied into a temporary folder. Both extensions get
// the same synthetic purchases, files, history and appearance; no provider tab is open, so both show their
// waiting states. Output: one PNG per extension and state, and one side-by-side PNG per state.
import assert from 'node:assert/strict';
import {spawn, execFileSync} from 'node:child_process';
import {access, mkdtemp, mkdir, writeFile, readFile, copyFile, rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join, dirname, resolve} from 'node:path';
import {pathToFileURL} from 'node:url';
import {setTimeout as pause} from 'node:timers/promises';
import {createHash} from 'node:crypto';
import {chromePipe} from './native-protocol.mjs';
import {createRelease} from '../scripts/release.mjs';

const arg = name => { const i = process.argv.indexOf(name); return i > 0 ? process.argv[i + 1] : null; };
const reference = resolve(arg('--reference') ?? '../HB'), out = resolve(arg('--out') ?? 'audit-artifacts/download-manager-screens');
// The HB release the mirror is pinned to; a later HB checkout is accepted only if every file the
// screens load is unchanged since that release.
const mirror = JSON.parse(await readFile(new URL('../scripts/download-mirror.json', import.meta.url), 'utf8'));
const HB_COMMIT = mirror.reference.commit;
execFileSync('git', ['-C', reference, 'merge-base', '--is-ancestor', HB_COMMIT, 'HEAD']);
execFileSync('git', ['-C', reference, 'diff', '--quiet', HB_COMMIT, 'HEAD', '--', ':!tests', ':!docs', ':!*.md']);
assert.equal(execFileSync('git', ['-C', reference, 'status', '--porcelain'], {encoding: 'utf8'}).trim(), '', 'the HB checkout must be clean');
const binary = [process.env.CHROME_BIN, 'C:/Program Files/Google/Chrome/Application/chrome.exe', '/usr/bin/chromium'].find(Boolean);

// ---------------------------------------------------------------- one synthetic library, two providers
const LIBRARY = [
  {title: 'Synthetic Comics Bundle', date: '2026-10-01T00:00:00.000Z', items: [
    ['Synthetic Comic 1', [['Synthetic Comic 1.cbz', 'cbz', 52000000], ['Synthetic Comic 1.pdf', 'pdf', 48000000]]],
    ['Synthetic Comic 2', [['Synthetic Comic 2.cbz', 'cbz', 61000000], ['Synthetic Comic 2.pdf', 'pdf', 59000000]]],
    ['Synthetic Comic 3', [['Synthetic Comic 3.cbz', 'cbz', 44000000]]]]},
  {title: 'Synthetic Book Bundle', date: '2026-11-01T00:00:00.000Z', items: [
    ['Synthetic Novel', [['Synthetic Novel.epub', 'epub', 3000000], ['Synthetic Novel.pdf', 'pdf', 9000000]]],
    ['Synthetic Field Guide', [['Synthetic Field Guide.epub', 'epub', 2500000], ['Synthetic Field Guide.pdf', 'pdf', 7000000]]]]},
  {title: 'Synthetic Cookbook', date: '2026-12-01T00:00:00.000Z', items: [
    ['Synthetic Cookbook', [['Synthetic Cookbook.epub', 'epub', 4000000], ['Synthetic Cookbook.pdf', 'pdf', 11000000]]]]}
];
const md5 = s => createHash('md5').update(s).digest('hex'), hex = (seed, n) => createHash('sha256').update(seed).digest('hex').slice(0, n);
const ACCOUNT = '11111111-2222-4333-8444-555555555555', PROFILE = 'Synthetic profile', OBSERVED = '2026-12-10T00:00:00.000Z';
const kind = files => files.some(([, f]) => f === 'cbz') ? 'comic' : 'book';

function provider(name) {
  const fan = name === 'fan', purchases = [], files = [], history = [], local = {};
  const digest = hex('fanatical-account:synthetic', 64), items = [], observations = [], orders = {};
  for (const [n, p] of LIBRARY.entries()) {
    const orderId = hex('order' + n, 24), parentId = fan ? hex('parent' + n, 24) : 'synthetic-purchase-' + n;
    const ref = createHash('sha256').update(orderId).digest('hex'), purchaseId = fan ? ref + ':' + parentId : parentId;
    const record = {accountId: ACCOUNT, purchaseId, purchaseTitle: p.title, status: 'complete', order: n + 1, observedAt: OBSERVED, checkedAt: OBSERVED, attempts: 0, nextAttemptAt: null, error: null, items: [], redeemElsewhere: 0, unparsed: 0};
    for (const [m, [title, list]] of p.items.entries()) {
      const itemId = fan ? hex('item' + n + m, 24) : 'synthetic-item-' + n + '-' + m;
      record.items.push({itemId, title, contentType: kind(list), resolution: 'verified', files: list.length, problems: [], verifiedAt: OBSERVED});
      if (fan) {
        const saved = items.find(i => i.sourceItemId === itemId) ?? {source: 'fanatical', sourceItemId: itemId, title, mediaType: kind(list), purchaseOrigins: []};
        saved.purchaseOrigins.push({purchaseRef: ref, bundle: {sourceItemId: parentId, title: p.title}, purchaseDate: p.date, quantity: 1, formats: list.map(([, f]) => f)});
        if (!items.includes(saved)) items.push(saved);
      } else observations.push({scope: {principalId: 'principal-A', userId: 'hub-A'}, namespace: 'download_drm_free', nativeId: itemId, title, parentId, parentTitle: p.title, source: 'authenticated-humble-library',
        observedAt: OBSERVED, firstObservedAt: OBSERVED, delivery: {platforms: ['ebook'], formats: list.map(([, f]) => f)},
        eligibility: {expired: false, preOrdered: false, outOfStock: false, redeemable: true, directRedeem: false, parentPreOrder: false, revoked: null, temporaryAccess: null, giftStatus: 'unassigned', parentType: 'bundle', integration: 'none', redemptionGroups: 'none',
          unavailableBefore: {state: 'none', value: null}, unavailableAfter: {state: 'none', value: null}, redeemedAt: {state: 'none', value: null}}});
      for (const [k, [fileName, format, size]] of list.entries()) {
        const fileKey = fan ? `fanatical:${itemId}:${hex('file' + n + m + k, 16)}` : `humble:${itemId}:f${n}${m}${k}`;
        const providerRef = fan ? {purchaseRef: ref, parentId, productId: itemId, downloadId: hex('dl' + n + m, 24), fileId: hex('f' + n + m + k, 24), account: digest, position: m * 10000 + k}
          : {purchaseId, itemId, link: fileName, downloadKey: null, platform: 'ebook', principalId: 'principal-A', userId: 'hub-A'};
        const file = {fileKey, provider: name === 'fan' ? 'fanatical' : 'humble', accountId: ACCOUNT, purchaseId, purchaseTitle: p.title, itemId, itemTitle: title, contentType: kind(list), format, label: format.toUpperCase(),
          fileName, expectedSize: size, checksums: {md5: md5(fileName)}, supplemental: false, observedAt: OBSERVED, providerRef};
        files.push(file);
        // One earlier completion, so History and the plan show a downloaded file.
        if (n === 1 && m === 0 && k === 0) history.push({accountId: ACCOUNT, fileKey, purchaseId, itemId, purchaseTitle: p.title, itemTitle: title, contentType: kind(list), format,
          intendedPath: (fan ? 'Fanatical Library' : 'Humble Library') + '/Books/261101_Synthetic Book Bundle/' + fileName, intendedName: fileName, actualName: fileName, nameDiffers: false,
          completedAt: '2026-12-05T10:00:00.000Z', bytes: size, expectedSize: size, sizeCheck: 'matches-expected', evidence: 'browser-reported-complete'});
      }
    }
    purchases.push(record);
    orders['order-' + n] = {name: p.title, at: p.date};
  }
  const appearance = {galacticHamsterAppearance: null};
  if (fan) Object.assign(local, {fanaticalAccountId: ACCOUNT, fanaticalProfileLabel: PROFILE, fanaticalLibraryItems: items, fanaticalDownloadsExperimental: true,
    fanaticalOrderNavigation: {[ACCOUNT]: Object.fromEntries(LIBRARY.map((_, n) => { const id = hex('order' + n, 24); return [createHash('sha256').update(id).digest('hex'), id]; }))},
    fanaticalDownloadAccounts: {[ACCOUNT]: {digest, learnedAt: OBSERVED, purchaseRef: null}}});
  else Object.assign(local, {humbleAccountId: ACCOUNT, humbleProfileLabel: PROFILE, hclDownloadsExperimental: true,
    libraryEntitlements: {version: 1, scopes: [{principalId: 'principal-A', userId: 'hub-A', localAccountId: ACCOUNT, profileLabel: PROFILE, lastScan: null, sync: null, observations, orders: {lines: orders, newest: null, checkedAt: null}}]}});
  return {name, dbName: fan ? 'fan-downloads-fanatical' : 'hcl-downloads-humble', message: fan ? 'FAN_DL' : 'HCL_DL', page: fan ? 'src/downloads.html' : 'downloads.html', local: {...local, ...appearance}, files, purchases, history};
}

// ---------------------------------------------------------------- packages
const temporary = await mkdtemp(join(tmpdir(), 'fan-parity-screens-')), profile = join(temporary, 'profile'), downloads = join(temporary, 'downloads');
await mkdir(join(profile, 'Default'), {recursive: true}); await mkdir(downloads); await mkdir(out, {recursive: true});
async function stage(dir, files) {
  for (const [path, data] of files) { const target = join(dir, path); await mkdir(dirname(target), {recursive: true}); await writeFile(target, data); }
  // Chrome cannot accept the optional permission headlessly; both test packages hold it from install.
  const m = JSON.parse(await readFile(join(dir, 'manifest.json'), 'utf8'));
  m.permissions = [...new Set([...m.permissions, 'downloads'])]; delete m.optional_permissions;
  await writeFile(join(dir, 'manifest.json'), JSON.stringify(m));
}
const fanStage = join(temporary, 'fan'), hbStage = join(temporary, 'hb');
await stage(fanStage, (await createRelease(undefined, undefined, 'chrome')).files);
const list = (await readFile(join(reference, 'scripts/package-release.ps1'), 'utf8')).match(/\$releaseFiles = @\(([\s\S]+?)\n\)/u)[1];
await stage(hbStage, new Map(await Promise.all([...list.matchAll(/'([^']+)'/gu)].map(async ([, f]) => [f, await readFile(join(reference, f))]))));

await writeFile(join(profile, 'Default', 'Preferences'), JSON.stringify({download: {default_directory: downloads, prompt_for_download: false, directory_upgrade: true}}));
const child = spawn(binary, ['--headless=new', '--disable-gpu', '--no-first-run', '--no-default-browser-check', '--hide-scrollbars', '--font-render-hinting=none', '--force-color-profile=srgb', '--enable-unsafe-extension-debugging', '--remote-debugging-pipe', `--user-data-dir=${profile}`, 'about:blank'], {windowsHide: true, stdio: ['ignore', 'pipe', 'pipe', 'pipe', 'pipe']});
child.on('error', () => {});
const driver = chromePipe(child, {timeoutMs: 60000});
const ids = {fan: (await driver.send('Extensions.loadUnpacked', {path: fanStage})).id, hb: (await driver.send('Extensions.loadUnpacked', {path: hbStage})).id};
const sessions = {};
const run = async (who, script) => {
  if (process.env.PARITY_DEBUG) console.log('run', who, script.slice(0, 70).replace(/\s+/gu, ' '));
  const r = await driver.send('Runtime.evaluate', {expression: '(async()=>{' + script + '})()', awaitPromise: true, returnByValue: true}, sessions[who]);
  if (r.exceptionDetails) throw Error(who + ': ' + (r.exceptionDetails.exception?.description ?? JSON.stringify(r.exceptionDetails))); return r.result.value;
};
const until = async (label, check, tries = 200) => { for (let i = 0; i < tries; i++) { if (await check().catch(() => false)) return; await pause(100); } throw Error('Timed out: ' + label); };
const shots = [];
try {
  const providers = {hb: provider('hb'), fan: provider('fan')};
  for (const who of ['hb', 'fan']) {
    const p = providers[who], url = `chrome-extension://${ids[who]}/${p.page}`;
    const t = await driver.send('Target.createTarget', {url});
    sessions[who] = (await driver.send('Target.attachToTarget', {targetId: t.targetId, flatten: true})).sessionId;
    await driver.send('Runtime.enable', {}, sessions[who]); await driver.send('Page.enable', {}, sessions[who]);
    await until(who + ' page', () => run(who, 'return document.readyState === "complete" && Boolean(globalThis.LibraryDownloadStore);'));
    // The saved library, then the download records the background would hold after checking every purchase.
    await run(who, `const p = ${JSON.stringify(p)}, S = LibraryDownloadStore, D = LibraryDownloads;
      await chrome.storage.local.set(p.local);
      const db = await S.indexedDB(indexedDB, p.dbName);
      await db.tx(['files', 'purchases', 'history'], 'readwrite', async t => {
        for (const f of p.files) await t.put('files', {...D.normalizeFile(f), accountId: f.accountId, purchaseId: f.purchaseId, itemVerifiedAt: f.observedAt, staleSince: null, firstListedAt: f.observedAt});
        for (const r of p.purchases) await t.put('purchases', r);
        for (const h of p.history) await t.put('history', {...h, signature: D.signature(D.normalizeFile(p.files.find(f => f.fileKey === h.fileKey)))});
      });
      return true;`);
    await driver.send('Page.reload', {}, sessions[who]);
    await until(who + ' inventory', () => run(who, 'return document.querySelectorAll("#dl-purchases .dl-select-row").length === 3;'));
  }
  const inventories = {};
  for (const who of ['hb', 'fan']) inventories[who] = await run(who, `const r = await chrome.runtime.sendMessage({type: ${JSON.stringify(providers[who].message)}, op: 'inventory'}); return r.result.purchases.map(p => [p.title, p.purchasedAt, p.items.map(i => i.contentType).join()]);`);
  // The page sorts purchases itself; the background's order differs by provider identifiers.
  const sorted = list => [...list].sort((a, b) => a[0].localeCompare(b[0]));
  assert.deepEqual(sorted(inventories.hb), sorted(inventories.fan), 'both managers list the same purchases, dates and content types');

  // ------------------------------------------------------------ states
  const theme = async (who, mode) => { await run(who, `await chrome.storage.local.set({galacticHamsterAppearance: {version: 1, mode: ${JSON.stringify(mode)}}}); return true;`); await driver.send('Page.reload', {}, sessions[who]); await until('reload', () => run(who, 'return document.querySelectorAll("#dl-purchases .dl-select-row").length === 3;')); await until('theme', () => run(who, `return document.documentElement.dataset.ghTheme === ${JSON.stringify(mode)};`), 50); };
  const click = (who, selector) => run(who, `const e = document.querySelector(${JSON.stringify(selector)}); if (!e) throw Error('missing ' + ${JSON.stringify(selector)}); e.click(); return true;`);
  const settle = async who => { await driver.send('Page.bringToFront', {}, sessions[who]); await pause(600); };
  const STATES = {
    library: async who => {
      await click(who, '[data-view=library]');
      await click(who, '#dl-purchases .dl-select-row input[type=checkbox]');
      await run(who, 'const d = document.querySelector("#dl-purchases details"); d.open = true; d.dispatchEvent(new Event("toggle")); return true;');
      await until('titles', () => run(who, 'return document.querySelectorAll("#dl-purchases details details").length > 0;'));
      await run(who, 'const d = document.querySelector("#dl-purchases details details"); d.open = true; d.dispatchEvent(new Event("toggle")); return true;');
      await until('files', () => run(who, 'return document.querySelectorAll("#dl-purchases details details input[type=checkbox]").length >= 2;'));
    },
    plan: async who => {
      await click(who, '[data-view=library]');
      await run(who, 'document.querySelector("#dl-select-all").click(); return true;');
      await click(who, '#dl-plan');
      await until('plan', () => run(who, 'return document.querySelectorAll("#dl-plan-list > details").length === 3;'), 300);
      await run(who, 'document.getElementById("dl-plan-heading").scrollIntoView(); return true;');
    },
    preferences: async who => { await click(who, '[data-view=preferences]'); await until('preview', () => run(who, 'return document.querySelectorAll("#dl-org-list li").length > 0;')); },
    activity: async who => {
      await click(who, '[data-view=library]');
      await run(who, 'document.querySelector("#dl-select-all").click(); return true;');
      await click(who, '#dl-plan');
      await until('plan', () => run(who, 'return document.querySelectorAll("#dl-plan-list > details").length === 3;'), 300);
      // Queue the reviewed plan with the page's own requests, as Start does (Start itself is unavailable: no
      // provider tab in either, and link requests are off in FAN). Done once; later captures reuse the queue.
      await run(who, `const type = document.documentElement.dataset.ghApp === 'fan' ? 'FAN_DL' : 'HCL_DL', ask = async (op, d = {}) => { const r = await chrome.runtime.sendMessage({type, op, ...d}); if (!r.ok) throw Error(r.error); return r.result; };
        if ((await ask('state')).counts?.queued) return true;
        const inv = await ask('inventory'), purchaseIds = inv.purchases.map(p => p.purchaseId), plan = await ask('plan', {purchaseIds, policy: {}, expectedAccount: inv.accountId});
        await ask('enqueue', {purchaseIds, policy: {}, fileKeys: plan.entries.filter(e => e.include).map(e => e.fileKey), stamp: plan.stamp, expectedAccount: inv.accountId, label: '5 files', startNewPlan: true});
        return true;`);
      await pause(1500);
      await click(who, '[data-view=activity]');
    },
    history: async who => { await click(who, '[data-view=completed]'); await until('history', () => run(who, 'return document.querySelectorAll("#dl-history .dl-row, #dl-history li, #dl-history details").length > 0;')); },
    backup: async who => { await click(who, '[data-view=backup]'); await click(who, '[data-backup-mode=verify]'); await until('backup', () => run(who, 'return !document.getElementById("dl-backup-check").hidden;')); }
  };
  for (const mode of ['light', 'dark']) {
    for (const who of ['hb', 'fan']) await theme(who, mode);
    for (const width of [1200, 420]) {
      for (const [state, enter] of Object.entries(STATES)) {
        for (const who of ['hb', 'fan']) {
          await driver.send('Emulation.setDeviceMetricsOverride', {width, height: 900, deviceScaleFactor: 1, mobile: false}, sessions[who]);
          await enter(who); await settle(who);
          const shot = await driver.send('Page.captureScreenshot', {format: 'png', captureBeyondViewport: true}, sessions[who]);
          const file = join(out, `${state}-${mode}-${width}-${who}.png`);
          await writeFile(file, Buffer.from(shot.data, 'base64'));
        }
        shots.push({state, mode, width});
        console.log(`captured ${state} ${mode} ${width}`);
      }
    }
  }
  // ------------------------------------------------------------ side-by-side images
  const t = await driver.send('Target.createTarget', {url: 'about:blank'}), compose = (await driver.send('Target.attachToTarget', {targetId: t.targetId, flatten: true})).sessionId;
  await driver.send('Page.enable', {}, compose);
  for (const {state, mode, width} of shots) {
    const base = `${state}-${mode}-${width}`, html = join(out, base + '.html');
    await writeFile(html, `<!doctype html><meta charset="utf-8"><style>body{margin:0;font:14px system-ui;background:#888}div{display:flex;gap:12px;padding:12px;align-items:flex-start}figure{margin:0;background:#fff}figcaption{padding:6px 8px;font-weight:600}img{display:block;width:${width}px}</style>
<div><figure><figcaption>Humble Library ${mirror.reference.tag} · ${state} · ${mode} · ${width}px</figcaption><img src="${base}-hb.png"></figure><figure><figcaption>Fanatical Library · ${state} · ${mode} · ${width}px</figcaption><img src="${base}-fan.png"></figure></div>`);
    await driver.send('Emulation.setDeviceMetricsOverride', {width: width * 2 + 36, height: 900, deviceScaleFactor: 1, mobile: false}, compose);
    await driver.send('Page.navigate', {url: pathToFileURL(html).href}, compose);
    await until('compose', async () => (await driver.send('Runtime.evaluate', {expression: '[...document.images].every(i => i.complete && i.naturalWidth > 0)', returnByValue: true}, compose)).result.value);
    const shot = await driver.send('Page.captureScreenshot', {format: 'png', captureBeyondViewport: true}, compose);
    await writeFile(join(out, base + '-side-by-side.png'), Buffer.from(shot.data, 'base64'));
  }
  console.log(`Wrote ${shots.length} side-by-side comparisons to ${out}`);
} finally {
  child.kill(); await pause(500);
  await rm(temporary, {recursive: true, force: true}).catch(() => {});
}

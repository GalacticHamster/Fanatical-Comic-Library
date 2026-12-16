// Large-library acceptance of the installed Download Manager in a disposable Chrome or Firefox profile.
//   node tests/download-scale-runtime.mjs [--firefox] [--titles 25000] [--folder 20000] [--full 2000]
// Synthetic Fanatical records in real browser storage (two files per title, 40 titles per purchase), at
// the scale of HB's acceptance (50,000 files). Measures manager rendering and planning, HB's backup-scale
// operations (expected paths, matching, saving results, summaries, incremental plans, account switching,
// history export and import, directory handles), and real Backup-view checks of folders on disk: a Quick
// check of --folder files and a Full check of --full files with real contents. Page phases:
// tests/download-backup-checks.js. No real account, Fanatical request or personal folder is involved.
import assert from 'node:assert/strict';
import {readFile, writeFile, mkdir} from 'node:fs/promises';
import {join, dirname} from 'node:path';
import {fileURLToPath} from 'node:url';
import {setTimeout as pause} from 'node:timers/promises';
import {ACCOUNT, digestOf, USER} from './download-fanatical-harness.mjs';
import {bytes, md5, syntheticFanatical, testPackage, launch} from './helpers/download-browser.mjs';

const firefox = process.argv.includes('--firefox'), name = firefox ? 'Firefox' : 'Chrome', browserKey = firefox ? 'firefox' : 'chrome';
const arg = (flag, fallback) => { const i = process.argv.indexOf(flag); return i > 0 ? Number(process.argv[i + 1]) : fallback; };
const TITLES = arg('--titles', 25000), FOLDER = arg('--folder', 20000), FULL = arg('--full', 2000);
const log = check => console.log(`PASS installed ${name}: ${check}`);
const root = dirname(dirname(fileURLToPath(import.meta.url))), evidence = join(root, 'audit-artifacts/download-manager-phase5');
const size = n => 4096 + n % 512, content = n => bytes('scale-' + n, size(n));
const md5s = Array.from({length: TITLES * 2}, (_, n) => md5(content(n)));

const site = await syntheticFanatical([]);
const browser = await launch({firefox, files: await testPackage({firefox, origin: site.origin}), prefix: 'fan-scale-runtime-'});
const {open, run, until, click, chooseFiles, managerUrl} = browser;
const checksSource = await readFile(join(root, 'tests/download-backup-checks.js'), 'utf8');
const config = {account: ACCOUNT, labels: {}, scale: {titles: TITLES, md5s, digest: digestOf(USER)}};
async function phase(phaseName, extra = {}) {
  await run('manager', `${checksSource}; delete document.documentElement.dataset.fanChecks; fanBackupChecks(${JSON.stringify(phaseName)}, ${JSON.stringify({...config, ...extra})}).then(r => { document.documentElement.dataset.fanChecks = JSON.stringify(r); }, e => { document.documentElement.dataset.fanChecks = JSON.stringify({error: e.message + '\\n' + e.stack}); }); return true;`);
  for (let n = 0; n < 7200; n++) {
    const raw = await run('manager', 'return document.documentElement.dataset.fanChecks ?? null;');
    if (raw) { const v = JSON.parse(raw); if (v.error) throw Error(phaseName + ': ' + v.error); for (const c of v.checks ?? []) log(c); return v; }
    await pause(250);
  }
  throw Error(phaseName + ' did not finish');
}
const reload = async () => { const t = Date.now(); await open('manager', managerUrl); await until('the manager page loads', () => run('manager', 'return Boolean(globalThis.FanaticalDownloadManager);'), 600); return Date.now() - t; };
const metrics = {browser: name, titles: TITLES, files: TITLES * 2};

try {
  await open('manager', managerUrl);
  await until('the manager page loads', () => run('manager', 'return Boolean(globalThis.FanaticalDownloadManager);'));
  await run('manager', `await fan.set({fanaticalAccountId: ${JSON.stringify(ACCOUNT)}, fanaticalProfileLabel: 'Large synthetic library'}); return true;`);
  await click('manager', '#dl-enable');
  await until('enabled', () => run('manager', 'return (await fan.get("fanaticalDownloadsExperimental")).fanaticalDownloadsExperimental === true;'));
  Object.assign(metrics, (await phase('scale-seed')).metrics);
  metrics.managerReloadMs = await reload();
  Object.assign(metrics, (await phase('scale-manager')).metrics);
  metrics.managerReloadAgainMs = await reload();
  Object.assign(metrics, (await phase('scale-backup')).metrics);
  console.log('SCALE ' + JSON.stringify(metrics));

  // Real folders on disk, checked through the Backup view.
  const paths = (await phase('scale-paths', {count: Math.max(FOLDER, FULL)})).files;
  async function folder(dirName, count, real) {
    const dir = join(browser.temporary, dirName), t = Date.now();
    for (let i = 0; i < count; i += 500) await Promise.all(paths.slice(i, Math.min(count, i + 500)).map(async f => { const p = join(dir, ...f.path.split('/').slice(1)); await mkdir(dirname(p), {recursive: true}); await writeFile(p, real ? content(f.n) : Buffer.alloc(f.size)); }));
    return {dir, writtenMs: Date.now() - t, list: paths.slice(0, count).map(f => ({path: join(dir, ...f.path.split('/').slice(1)), rel: dirName + '/' + f.path.split('/').slice(1).join('/'), size: f.size}))};
  }
  async function check(dirName, count, level, real) {
    const {dir, writtenMs, list} = await folder(dirName, count, real);
    await phase('select', {mode: 'verify', label: dirName, level});
    const t = Date.now();
    if (!firefox) await chooseFiles('manager', '#dl-backup-input', [dir]);
    else { await phase('files-input'); await chooseFiles('manager', '#fan-test-files', list.map(e => e.path)); await phase('inject', {listing: list.map(e => ({path: e.rel, size: e.size}))}); }
    const r = (await phase('scale-check', {level, files: count, expectLocated: count})).metrics;
    return {...r, writtenMs, selectionToSavedMs: Date.now() - t};
  }
  metrics.quickFolder = await check('ScaleQuick', FOLDER, 'quick', false);
  console.log('QUICK ' + JSON.stringify(metrics.quickFolder));
  metrics.fullFolder = await check('ScaleFull', FULL, 'full', true);
  console.log('FULL ' + JSON.stringify(metrics.fullFolder));
  await mkdir(evidence, {recursive: true}); await writeFile(join(evidence, `scale-${browserKey}.json`), JSON.stringify(metrics, null, 2));
  assert.deepEqual(site.seen.other.filter(p => !p.startsWith('/favicon')), []);
  console.log(`Installed ${name} large-library checks passed.`);
} finally {
  await browser.close();
  site.close();
}

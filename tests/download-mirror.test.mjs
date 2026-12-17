// The Download Manager modules copied from Humble Library differ from the pinned HB source only by the
// reviewed differences in scripts/download-mirror.json. No HB checkout is needed.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {loadManifest, checkCopy, forward, reverse} from '../scripts/download-mirror.mjs';

const manifest = loadManifest();
const read = path => fs.readFileSync(new URL('../' + path, import.meta.url), 'utf8');

test('every copied module and test matches HB v1.2.0 apart from its listed differences', () => {
  assert.equal(manifest.reference.tag, 'v1.2.0');
  assert.equal(manifest.reference.commit, '55858d4c2ad7f6bf069b3fe71ee1ee287c2ff28c');
  for (const entry of manifest.files) checkCopy(entry, read(entry.path));
  const modules = manifest.files.filter(f => f.path.startsWith('src/')).map(f => f.path).sort();
  assert.deepEqual(modules, ['src/download-background.js', 'src/download-backup-access.js', 'src/download-backup.js', 'src/download-core.js', 'src/download-discovery.js', 'src/download-hash.js',
    'src/download-history.js', 'src/download-paths.js', 'src/download-store.js', 'src/download-verify-worker.js', 'src/downloads-backup.js', 'src/downloads.css', 'src/downloads.html', 'src/downloads.js']);
});

test('every listed difference states a reason and only the core, paths, history, backup, background and page files differ at run time', () => {
  for (const entry of manifest.files) for (const d of entry.differences ?? []) assert.ok(d.reason.length > 10, entry.path);
  const changed = manifest.files.filter(f => f.path.startsWith('src/') && f.differences?.length).map(f => f.path).sort();
  assert.deepEqual(changed, ['src/download-background.js', 'src/download-backup.js', 'src/download-core.js', 'src/download-history.js', 'src/download-paths.js', 'src/downloads-backup.js', 'src/downloads.html', 'src/downloads.js']);
  // The manager page is HB's, with Fanatical wording and names: no Humble identifier, page, key or message remains.
  for (const page of ['src/downloads.html', 'src/downloads.js', 'src/downloads-backup.js', 'src/downloads.css']) assert.doesNotMatch(read(page), /humble|hcl/iu, page);
  // The background is HB's with Fanatical wiring: no Humble identifier, key, page or message remains.
  const background = read('src/download-background.js').split('\n').filter(line => !line.includes('Adapted from Humble Library 1.2.0')).join('\n');
  assert.doesNotMatch(background, /humble|hcl/iu);
});

test('an unlisted change, a missing difference or an altered count is refused', () => {
  const core = manifest.files.find(f => f.path === 'src/download-core.js'), copy = read(core.path);
  assert.throws(() => checkCopy(core, copy + '\n// an unreviewed change\n'), /beyond the allowed differences/u);
  assert.throws(() => checkCopy({...core, differences: core.differences.slice(1)}, copy), /expected 1 occurrence|beyond the allowed differences/u);
  const counted = core.differences.findIndex(d => d.count === 2);
  const altered = core.differences.map((d, i) => i === counted ? {...d, count: 1} : d);
  assert.throws(() => checkCopy({...core, differences: altered}, copy), /expected 1 occurrence\(s\), found 2/u);
  assert.throws(() => checkCopy({...core, sourceSha256: '0'.repeat(64)}, copy), /beyond the allowed differences/u);
});

test('differences apply in order and reverse exactly, with CRLF checkouts accepted', () => {
  const differences = [{from: 'a', to: 'b', reason: 'first rule'}, {from: 'bc', to: 'x', reason: 'second rule'}];
  assert.equal(forward('ac\n', differences), 'x\n');
  assert.equal(reverse('x\r\n', differences), 'ac\n');
  assert.throws(() => forward('aa', differences), /expected 1 occurrence\(s\), found 2/u);
});

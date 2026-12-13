// The unit-test runner finds exactly the tests/*.test.mjs files on every supported Node version and
// never picks up browser, live-validation or helper scripts.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {testFiles} from '../scripts/run-tests.mjs';

const pkg = JSON.parse(fs.readFileSync(new URL('../package.json', import.meta.url), 'utf8'));

test('npm test runs the runner, which works without a directory argument', () => {
  assert.equal(pkg.scripts.test, 'node scripts/run-tests.mjs');
  assert.equal(pkg.engines?.node, '>=20');
});

test('the runner lists every unit test file, including the Download Manager tests', () => {
  const files = testFiles(), listed = fs.readdirSync(new URL('./', import.meta.url)).filter(f => f.endsWith('.test.mjs')).map(f => 'tests/' + f).sort();
  assert.deepEqual(files, listed);
  for (const f of ['tests/run-tests.test.mjs', 'tests/download-core.test.mjs', 'tests/download-mirror.test.mjs', 'tests/download-fanatical-model.test.mjs']) assert.ok(files.includes(f), f);
});

test('browser, live-validation and helper scripts are never run as unit tests', () => {
  const files = new Set(testFiles());
  for (const f of ['browser-check.mjs', 'runtime-check.mjs', 'import-progress-native.mjs', 'download-store-browser.mjs', 'release-upgrade.mjs', 'tab-icons.mjs',
    'purchased-owned-browser.mjs', 'download-fixture.mjs', 'download-fanatical-reference.mjs', 'native-protocol.mjs']) assert.ok(!files.has('tests/' + f), f);
  assert.ok([...files].every(f => /^tests\/[^/]+\.test\.mjs$/u.test(f)), 'top-level tests only; fixtures and audit artifacts are not searched');
});

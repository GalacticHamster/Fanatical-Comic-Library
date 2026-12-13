// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 Galactic Hamster
// Runs the unit tests: every tests/*.test.mjs file, passed explicitly to `node --test`.
//
//   node scripts/run-tests.mjs [node test flags, e.g. --test-concurrency=1 --test-name-pattern=x]
//
// Node 22 no longer accepts a directory argument (`node --test tests`), and Node 20 has no test-file
// globs, so the list is built here. Browser, live-validation and helper scripts in tests/ do not end
// in .test.mjs and are never run; nothing outside tests/ (audit-artifacts, dist) is searched.
import {spawnSync} from 'node:child_process';
import {readdirSync} from 'node:fs';
import {join, resolve, dirname} from 'node:path';
import {fileURLToPath} from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
export function testFiles(root = ROOT) {
  return readdirSync(join(root, 'tests'), {withFileTypes: true})
    .filter(entry => entry.isFile() && entry.name.endsWith('.test.mjs'))
    .map(entry => 'tests/' + entry.name).sort();
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const flags = process.argv.slice(2);
  const unknown = flags.filter(arg => !arg.startsWith('--'));
  if (unknown.length) throw Error('Pass node test flags only. To run one file: node --test ' + unknown[0]);
  const files = testFiles();
  if (!files.length) throw Error('No tests/*.test.mjs files found.');
  const result = spawnSync(process.execPath, ['--test', ...flags, ...files], {cwd: ROOT, stdio: 'inherit'});
  process.exit(result.status ?? 1);
}

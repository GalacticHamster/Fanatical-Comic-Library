// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 Galactic Hamster
// Download Manager modules copied from Humble Library (HB) at a pinned release, with explicit,
// reviewable differences (scripts/download-mirror.json).
//
//   node scripts/download-mirror.mjs                       check, without an HB checkout
//   node scripts/download-mirror.mjs --reference ../HB     also compare with HB's pinned commit
//   node scripts/download-mirror.mjs --write --reference ../HB
//                                                          regenerate the copies from HB
//
// The check reverses every allowed difference in a copy, requires the result to hash to the
// recorded HB source, then applies the differences again and requires the copy back. Each
// difference must occur exactly its stated number of times in both directions. Text is compared
// with LF line endings.
import {createHash} from 'node:crypto';
import {execFileSync} from 'node:child_process';
import {readFileSync, writeFileSync} from 'node:fs';
import {resolve, dirname} from 'node:path';
import {fileURLToPath} from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
export const MANIFEST_PATH = resolve(ROOT, 'scripts/download-mirror.json');
const lf = text => text.replace(/\r\n/gu, '\n');
const sha256 = text => createHash('sha256').update(text, 'utf8').digest('hex');
const occurrences = (text, part) => part ? text.split(part).length - 1 : 0;

function replaceExactly(text, from, to, count, where) {
  const found = occurrences(text, from);
  if (found !== count) throw Error(`${where}: expected ${count} occurrence(s), found ${found}`);
  return text.split(from).join(to);
}
export function forward(source, differences, where = 'difference') {
  return differences.reduce((text, d, i) => replaceExactly(text, d.from, d.to, d.count ?? 1, `${where} #${i + 1} (${d.reason})`), lf(source));
}
export function reverse(copy, differences, where = 'difference') {
  return [...differences].reverse().reduce((text, d, i) => replaceExactly(text, d.to, d.from, d.count ?? 1,
    `${where} #${differences.length - i} reversed (${d.reason})`), lf(copy));
}
function validManifest(m) {
  if (m?.format !== 'fanatical-download-mirror' || m.version !== 1) throw Error('Unsupported download mirror manifest.');
  if (!/^[0-9a-f]{40}$/u.test(m.reference?.commit ?? '')) throw Error('The manifest must pin an HB commit.');
  const paths = new Set();
  for (const f of m.files) {
    if (paths.has(f.path)) throw Error('Duplicate mirrored path: ' + f.path); paths.add(f.path);
    if (!/^(src|tests)\/[A-Za-z0-9._/-]+$/u.test(f.path) || !/^[A-Za-z0-9._/-]+$/u.test(f.source)) throw Error('Invalid mirrored path: ' + f.path);
    if (!/^[0-9a-f]{64}$/u.test(f.sourceSha256 ?? '')) throw Error('Missing source hash: ' + f.path);
    for (const d of f.differences ?? []) {
      if (typeof d.from !== 'string' || typeof d.to !== 'string' || d.from === d.to || !d.reason) throw Error('Invalid difference in ' + f.path);
      if (d.count !== undefined && (!Number.isSafeInteger(d.count) || d.count < 1)) throw Error('Invalid difference count in ' + f.path);
    }
  }
  return m;
}
export function loadManifest(path = MANIFEST_PATH) { return validManifest(JSON.parse(readFileSync(path, 'utf8'))); }

// Checks one copy against its manifest entry. `copy` and `source` are file contents.
export function checkCopy(entry, copy, source = null) {
  const differences = entry.differences ?? [];
  const original = reverse(copy, differences, entry.path);
  if (sha256(original) !== entry.sourceSha256) throw Error(`${entry.path}: differs from HB ${entry.source} beyond the allowed differences`);
  if (forward(original, differences, entry.path) !== lf(copy)) throw Error(`${entry.path}: the allowed differences do not reproduce the copy`);
  if (source !== null) {
    if (sha256(lf(source)) !== entry.sourceSha256) throw Error(`${entry.source}: the HB reference does not match the recorded hash`);
    if (forward(source, differences, entry.path) !== lf(copy)) throw Error(`${entry.path}: differs from the HB reference`);
  }
  return {path: entry.path, differences: differences.length};
}

function referenceSource(dir, commit, path) {
  return execFileSync('git', ['-C', dir, 'show', `${commit}:${path}`], {encoding: 'utf8', maxBuffer: 64 * 1024 * 1024});
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2), at = args.indexOf('--reference'), write = args.includes('--write');
  const reference = at >= 0 ? resolve(args[at + 1] ?? '') : null;
  if (write && !reference) throw Error('--write needs --reference <HB checkout>.');
  const manifest = write ? JSON.parse(readFileSync(MANIFEST_PATH, 'utf8')) : loadManifest();
  const results = [];
  for (const entry of manifest.files) {
    const source = reference ? referenceSource(reference, manifest.reference.commit, entry.source) : null;
    if (write) {
      entry.sourceSha256 = sha256(lf(source));
      writeFileSync(resolve(ROOT, entry.path), forward(source, entry.differences ?? [], entry.path));
    }
    results.push(checkCopy(entry, readFileSync(resolve(ROOT, entry.path), 'utf8'), source));
  }
  if (write) writeFileSync(MANIFEST_PATH, JSON.stringify(validManifest(manifest), null, 2) + '\n');
  const changed = results.filter(r => r.differences).map(r => `${r.path} (${r.differences})`);
  console.log(`Download mirror: ${results.length} file(s) match HB ${manifest.reference.tag} ${manifest.reference.commit.slice(0, 7)}${reference ? ' (reference checked)' : ''}; ` +
    `${results.length - changed.length} identical, ${changed.length} with allowed differences${changed.length ? ': ' + changed.join(', ') : ''}.`);
}

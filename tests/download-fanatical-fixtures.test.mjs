// Synthetic Fanatical download fixtures: structure, evidence labels, privacy and scenario coverage.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {FIXTURES, fixture} from './download-fanatical-reference.mjs';

const manifest = fixture('manifest.json');
const all = manifest.fixtures.map(f => ({...f, data: fixture(f.file)}));
const orders = all.filter(f => !Array.isArray(f.data));
// Field names observed at each level in the 2026-12-13 structure-only capture (3 orders, 251 files).
const OBSERVED = {
  order: ['_id', 'canBeRefunded', 'canBeRefundedReason', 'canConvertToGiftOrder', 'date', 'items', 'loc', 'payment', 'report', 'status'],
  item: ['_id', 'bundles', 'cover', 'discount', 'display_type', 'downloads', 'drm', 'genbaId', 'iid', 'isFreeProduct', 'mystery', 'mysteryGameDetails', 'mysteryRevealed', 'mysteryV2',
    'name', 'noKeyDelivery', 'order_smallprint', 'payment', 'pickAndMix', 'platforms', 'preorder', 'report', 'reveal_template', 'serialExpiry', 'serialId', 'slug', 'status',
    'supplier_id', 'support_link', 'type', 'xid', 'zenvaId'],
  product: ['_id', 'cover', 'display_type', 'downloads', 'drm', 'genbaId', 'giveaway', 'iid', 'mystery', 'name', 'noKeyDelivery', 'platforms', 'serialExpiry', 'slug', 'status',
    'supplier_id', 'support_link', 'type'],
  download: ['_id', 'carousel_type', 'cover_alt_text', 'cover_type', 'files', 'is_group', 'is_sample', 'name'],
  file: ['_id', 'format', 'md5', 'path', 'size']
};
// Fields Fanatical's order-page code reads that were not in the observed data.
const CODE_REFERENCED = {product: ['key'], item: ['key']};
const walk = order => {
  const levels = {order: [order], item: [], product: [], download: [], file: []};
  for (const item of order.items) {
    levels.item.push(item);
    const products = item.bundles?.length ? item.bundles.flatMap(b => b.games) : [];
    levels.product.push(...products);
    for (const p of item.bundles?.length ? products : [item]) for (const d of p.downloads ?? []) { levels.download.push(d); levels.file.push(...d.files); }
  }
  return levels;
};

test('the manifest lists every fixture file once, with a known evidence class', () => {
  const files = fs.readdirSync(FIXTURES).filter(f => f !== 'manifest.json').sort();
  assert.deepEqual(manifest.fixtures.map(f => f.file).sort(), files);
  for (const f of manifest.fixtures) assert.ok(Object.hasOwn(manifest.evidence, f.evidence) && f.basis && f.covers.length, f.file);
});

test('observed-shape fixtures use only observed fields; other classes add only code-referenced fields', () => {
  for (const f of orders) for (const [level, objects] of Object.entries(walk(f.data))) {
    const allowed = new Set([...OBSERVED[level], ...(f.evidence === 'observed-shape' ? [] : CODE_REFERENCED[level] ?? [])]);
    for (const o of objects) for (const k of Object.keys(o)) assert.ok(allowed.has(k), `${f.file}: ${level}.${k}`);
  }
  const list = all.find(f => f.file === 'observed-orders-list.json').data;
  for (const o of list) {
    assert.deepEqual(Object.keys(o).sort(), ['_id', 'date', 'hideForGiftRecipient', 'isGiftSender', 'items', 'status']);
    for (const i of o.items) assert.deepEqual(Object.keys(i).sort(), ['bundles', 'name'], 'order summaries carry names only');
  }
});

test('fixtures carry no real identifiers, links or keys', () => {
  for (const f of all) {
    const text = JSON.stringify(f.data);
    assert.doesNotMatch(text, /https?:|www\.|@/u, f.file);
    for (const id of text.matchAll(/"_id":"([^"]*)"/gu)) assert.match(id[1], /^5f[0-9a-f]{22}$/u, f.file);
    for (const key of text.matchAll(/"key":"([^"]*)"/gu)) assert.equal(key[1], 'SYNTHETIC-NOT-A-KEY', f.file);
    assert.doesNotMatch(text, /"(token|email|serial|code|password)"/u, f.file);
  }
});

test('observed-shape files have the observed metadata: 32-hex MD5, positive size, MD5-prefixed path', () => {
  for (const f of orders.filter(o => o.evidence === 'observed-shape')) for (const file of walk(f.data).file) {
    assert.match(file.md5, /^[0-9a-f]{32}$/u); assert.ok(Number.isSafeInteger(file.size) && file.size > 0); assert.ok(file.path.startsWith(file.md5 + '.'));
    assert.equal(file.path.split('.').at(-1), file.format, 'the observed path extension matched the format');
  }
});

test('each required scenario is present in the data, not only claimed', () => {
  const covered = new Set(manifest.fixtures.flatMap(f => f.covers));
  for (const s of ['repeated-file-ids-across-purchases', 'identical-bundle-repeat', 'same-title-different-bundle', 'multiple-files-same-format', 'multiple-editions', 'aggregate-archive',
    'supplements', 'samples', 'missing-checksum', 'malformed-checksum', 'missing-size', 'empty-file', 'missing-format', 'provider-version-change', 'audio-container-format',
    'ambiguous-audio-archive', 'video-group-primary', 'key-product-no-downloads', 'refunded']) assert.ok(covered.has(s), s);
  const where = new Map();
  for (const f of orders) for (const item of f.data.items) for (const p of item.bundles?.length ? item.bundles.flatMap(b => b.games) : [item])
    for (const d of p.downloads ?? []) for (const file of d.files) (where.get(file._id) ?? where.set(file._id, new Set()).get(file._id)).add(f.data._id + '/' + item._id);
  assert.ok([...where.values()].some(s => new Set([...s].map(x => x.split('/')[1])).size > 1), 'a file ID under two different bundles');
  assert.ok([...where.values()].some(s => new Set([...s].map(x => x.split('/')[0])).size > 2), 'a file ID in three orders');
  const downloads = orders.flatMap(f => walk(f.data).download);
  assert.ok(downloads.some(d => { const n = d.files.map(f => f.format); return new Set(n).size < n.length; }), 'several files of one format');
  assert.ok(downloads.some(d => d.is_group === true) && downloads.some(d => d.is_sample === true) && downloads.filter(d => d.name).length >= 2);
  const before = fixture('synthetic-version-before.json'), after = fixture('synthetic-version-after.json');
  const files = o => new Map(o.items[0].downloads[0].files.map(f => [f._id, f]));
  const [b, a] = [files(before), files(after)];
  assert.ok([...b.keys()].some(k => !a.has(k)) && [...a.keys()].some(k => !b.has(k)));
  assert.ok([...b].some(([k, f]) => a.get(k) && a.get(k).md5 !== f.md5 && f.md5) && [...b].some(([k, f]) => a.get(k) && !f.md5 && a.get(k).md5));
});

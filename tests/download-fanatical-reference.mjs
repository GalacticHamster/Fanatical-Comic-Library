// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 Galactic Hamster
// Test-only reference model of how Fanatical order data maps onto the provider-neutral download file
// model (src/download-core.js): the identity and role rules in docs/download-management.md, written
// independently of the adapter. tests/download-fanatical.test.mjs requires the production adapter
// (src/download-fanatical.js) to produce the same files on every fixture. Not loaded by the extension.
import {createHash} from 'node:crypto';
import fs from 'node:fs';

export const FIXTURES = new URL('./fixtures/fanatical-downloads/', import.meta.url);
export const fixture = name => JSON.parse(fs.readFileSync(new URL(name, FIXTURES), 'utf8'));
export const ACCOUNT = '11111111-2222-4333-8444-555555555555';
export const OBSERVED_AT = '2026-12-13T00:00:00.000Z';

// FAN's existing purchase reference: SHA-256 of the provider order ID (purchaseRef).
export const purchaseRef = orderId => createHash('sha256').update(String(orderId)).digest('hex');
const CONTENT = {comic: 'comic', book: 'book', audiobook: 'audiobook', audio: 'audio', video: 'video', software: 'software', game: 'game'};
const MEDIA = /(?:^|[_\s.(\[-])(mp3|m4b|m4a|aac|flac|ogg|opus|wav)(?=[_\s.)\]-]|$)/giu;
// The media format inside an audio archive, only when the file name names exactly one format.
export function archiveMediaFormat(name) {
  const found = new Set([...String(name).replace(/\.zip$/iu, '').matchAll(MEDIA)].map(m => m[1].toLowerCase()));
  return found.size === 1 ? [...found][0] : null;
}
// Products of one order item (D1: one bundle or one directly bought product is one purchase).
const products = item => Array.isArray(item.bundles) && item.bundles.length ? item.bundles.flatMap(b => b.games ?? []) : [item];
const isKeyProduct = p => Object.hasOwn(p, 'key') || (p.noKeyDelivery !== true && Object.entries(p.drm ?? {}).some(([k, v]) => v === true && k !== 'drm_free'));

// Raw files (input to LibraryDownloads.normalizeFile) for one order, as the adapter would admit them.
export function filesOf(order, {hash, accountId = ACCOUNT, observedAt = OBSERVED_AT} = {}) {
  const out = [], ref = purchaseRef(order._id);
  for (const item of order.items ?? []) {
    const purchaseId = `${ref}:${item._id}`;
    for (const p of products(item)) {
      const contentType = CONTENT[p.display_type ?? p.type] ?? CONTENT[p.type] ?? 'unknown', key = isKeyProduct(p);
      for (const entry of p.downloads ?? []) {
        if (entry.is_sample === true) continue; // never offered by Fanatical
        // is_group: the videos themselves for video products; extras for key products; otherwise an
        // archive that repackages the editions listed beside it.
        const role = key ? 'supplement' : entry.is_group === true ? (contentType === 'video' ? 'primary' : 'aggregate') : contentType === 'video' ? 'supplement' : 'primary';
        for (const f of entry.files ?? []) {
          const md5 = typeof f.md5 === 'string' && /^[0-9a-f]{32}$/iu.test(f.md5) ? f.md5.toLowerCase() : null;
          const raw = typeof f.path === 'string' ? f.path.split(/[\\/]/u).at(-1) : '';
          const fileName = md5 && raw.startsWith(md5 + '.') ? raw.slice(md5.length + 1) : raw;
          const extension = (/\.([a-z0-9]{1,12})$/iu.exec(fileName)?.[1] ?? '').toLowerCase();
          let format = typeof f.format === 'string' && /^[a-z0-9]{1,12}$/iu.test(f.format) ? f.format.toLowerCase() : extension || 'unknown';
          if (format === 'zip' && ['audio', 'audiobook'].includes(contentType)) format = archiveMediaFormat(fileName) ?? 'zip';
          out.push({
            fileKey: `fanatical:${p._id}:${hash([purchaseId, entry._id, f._id].join('|'))}`,
            provider: 'fanatical', accountId, purchaseId, purchaseTitle: item.name, itemId: p._id, itemTitle: p.name,
            contentType, format, label: entry.name || null, fileName,
            expectedSize: Number.isSafeInteger(f.size) && f.size >= 0 ? f.size : null,
            checksums: md5 ? {md5} : {}, supplemental: role === 'supplement', ...(role === 'aggregate' ? {aggregate: true} : {}),
            observedAt, providerRef: {purchaseRef: ref, parentId: item._id, productId: p._id, downloadId: entry._id, fileId: f._id}
          });
        }
      }
    }
  }
  return out;
}
export const purchaseOf = (order, item) => ({purchaseId: `${purchaseRef(order._id)}:${item._id}`, title: item.name, purchasedAt: order.date,
  itemKinds: products(item).reduce((o, p) => { const t = CONTENT[p.display_type ?? p.type] ?? 'unknown'; o[t] = (o[t] ?? 0) + 1; return o; }, {})});

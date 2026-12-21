// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 Galactic Hamster
import test from 'node:test';
import assert from 'node:assert/strict';
import '../src/shared.js';
import { sanitizeImportResult } from '../src/library-data.mjs';

const F = globalThis.FanaticalLibrary;

test('Phase 2E (F-P2-11): Fanatical externalIds requires steam.type === "app" and ignores untyped/package/historical unverified IDs', () => {
  // Storefront catalog product with steam.type === 'app' -> verified steamAppId
  const appProduct = F.parseBundle({
    _id: 'bnd-1', name: 'Test Bundle', slug: 'test-bundle',
    bundles: [{
      games: [
        { _id: 'g-app', name: 'Portal 2', type: 'game', steam: { type: 'app', id: 620 } },
        { _id: 'g-sub', name: 'Sub Pack', type: 'game', steam: { type: 'sub', id: 99999 } },
        { _id: 'g-untyped', name: 'Untyped Steam', type: 'game', steam: { id: 88888 } },
      ],
    }],
  }).products;
  assert.deepEqual(appProduct[0].externalIds, { steamAppId: '620', steamAppIdVerified: true });
  assert.deepEqual(appProduct[1].externalIds, {});
  assert.deepEqual(appProduct[2].externalIds, {});

  // Historical unverified saved record preserves raw externalIds.steamAppId in sanitizeImportResult
  // without activating Steam AppID matching
  const sanitized = sanitizeImportResult({
    items: [
      { sourceItemId: 'hist-001', title: 'Legacy Title', mediaType: 'game', externalIds: { steamAppId: '620' } },
      { sourceItemId: 'ver-0001', title: 'Verified Title', mediaType: 'game', externalIds: { steamAppId: '730', steamAppIdVerified: true } },
    ],
  });
  assert.equal(sanitized.items[0].externalIds.steamAppId, '620');
  assert.equal(sanitized.items[0].externalIds.steamAppIdVerified, undefined);
  assert.equal(F.externalIds(sanitized.items[0]).steamAppId, undefined, 'Historical unverified record must not match by Steam AppID');
  assert.equal(F.externalIds(sanitized.items[1]).steamAppId, '730');
});

test('Phase 2E: FAN negotiates MATCH_ITEMS v2 when advertised, keeps v1 for older GL, and isolates per-item v2 errors without downgrading', async () => {
  // 1. Capability negotiation with v2 GL vs legacy v1 GL
  const v2Caps = await F.galacticCapabilities(async () => ({
    ok: true, apiVersion: 1, apiVersions: [1, 2], ready: true,
    capabilities: { mediaTypes: ['game', 'book', 'audiobook', 'software'], identifiers: ['isbn', 'asin', 'workId', 'steamAppId'], perItemErrors: true, separatedEntitlement: true },
  }));
  assert.equal(v2Caps.matchApiVersion, 2);
  assert.deepEqual(v2Caps.identifiers, ['isbn', 'asin', 'workId', 'steamAppId']);

  const v1Caps = await F.galacticCapabilities(async () => ({
    ok: true, apiVersion: 1, ready: true,
    capabilities: { mediaTypes: ['game', 'book', 'audiobook', 'software'] },
  }));
  assert.equal(v1Caps.matchApiVersion, 1);

  // 2. Request building: v2 includes verified steamAppId, v1 omits it
  const products = [
    { sourceItemId: 'p-1', title: 'Portal 2', mediaType: 'game', externalIds: { steamAppId: '620', steamAppIdVerified: true } },
    { sourceItemId: 'p-2', title: 'Legacy Unverified', mediaType: 'game', externalIds: { steamAppId: '999' } },
  ];
  const v1Reqs = F.galacticRequestItems(products, true, { apiVersion: 1 });
  assert.equal(v1Reqs[0].identifiers, undefined, 'v1 requests must never include steamAppId');
  const v2Reqs = F.galacticRequestItems(products, true, { apiVersion: 2, identifiers: v2Caps.identifiers });
  assert.deepEqual(v2Reqs[0].identifiers, { steamAppId: '620' });
  assert.equal(v2Reqs[1].identifiers, undefined, 'Unverified steamAppId must not be sent even in v2');

  // 3. Per-item v2 error isolation: valid sibling succeeds, failed sibling marked failed, NO downgrade to v1
  const sentVersions = [];
  const lookup = await F.queryGalacticItems(v2Reqs, async (req) => {
    sentVersions.push(req.apiVersion);
    return {
      ok: true, apiVersion: 2,
      results: [
        { requestId: 'p-1', status: 'ok', owned: true, badgeOwned: true, indicator: 'Owned', matches: [{ provider: 'steam', title: 'Portal 2', ownership: 'owned', relationship: 'same-edition' }], possibleMatches: [], partialMatches: [], coverage: null },
        { requestId: 'p-2', status: 'error', errorCode: 'invalid-item', error: 'Synthetic item error', owned: false, matches: [], possibleMatches: [], partialMatches: [], coverage: null },
      ],
    };
  }, 5000, { apiVersion: 2 });
  assert.deepEqual(sentVersions, [2], 'Must not silently downgrade to v1 on per-item error');
  assert.equal(lookup.results.size, 1);
  assert.equal(lookup.results.get('p-1').owned, true);
  assert.equal(lookup.failed.has('p-2'), true);
});

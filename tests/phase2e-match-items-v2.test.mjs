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

test('Phase 2E closure: E2E FAN storefront parseBundle -> v2 request -> real GL matcher -> FAN badge state (with negative controls)', async () => {
  const { createEmptyDatabase, normalizeProviderItem, validateDatabase } = await import('../../GalacticLibrary/src/lib/models.js');
  const { handleExternalApiRequest } = await import('../../GalacticLibrary/src/lib/external-api.js');
  const { newProviderProfile } = await import('../../GalacticLibrary/src/lib/provider-profiles.js');

  const db = createEmptyDatabase();
  const sp = newProviderProfile('steam', 'Main');
  db.providerProfiles[sp.profileId] = sp;
  db.providers.steam = { ...sp.state, connected: true, activeProfileId: sp.profileId, profileLabel: sp.nickname };
  for (const raw of [
    { provider: 'steam', profileId: sp.profileId, providerItemId: '730', title: 'Counter-Strike 2', mediaType: 'game', ownership: 'owned' },
    { provider: 'steam', profileId: sp.profileId, providerItemId: '900000', title: 'Homonym Game', mediaType: 'game', ownership: 'owned' },
  ]) {
    const it = normalizeProviderItem(raw, '2026-12-20T00:00:00.000Z', { profileKeySpace: sp.keySpace });
    db.providerItems[it.id] = it;
  }
  const validatedDb = validateDatabase(db);

  // Storefront bundle with: verified renamed AppID, conflicting AppID, package sub ID, and locally owned game
  const parsed = F.parseBundle({
    _id: 'bnd-e2e-1', name: 'E2E Bundle', slug: 'e2e-bundle',
    bundles: [{
      games: [
        { _id: 'offer-csgo', name: 'Counter-Strike: Global Offensive', type: 'game', steam: { type: 'app', id: 730 } },
        { _id: 'offer-conflict', name: 'Homonym Game', type: 'game', steam: { type: 'app', id: 910000 } },
        { _id: 'offer-sub', name: 'Counter-Strike: Global Offensive', type: 'game', steam: { type: 'sub', id: 730 } },
        { _id: 'offer-local', name: 'Locally Owned Fanatical Game', type: 'game', steam: { type: 'app', id: 730 } },
      ],
    }],
  });

  const localLibrary = [{ source: 'fanatical', sourceItemId: 'offer-local', title: 'Locally Owned Fanatical Game', mediaType: 'game' }];
  const caps = await F.galacticCapabilities(async req => handleExternalApiRequest(validatedDb, req));
  assert.equal(caps.matchApiVersion, 2);

  const reqs = F.galacticRequestItems(parsed.products, true, { apiVersion: caps.matchApiVersion, identifiers: caps.identifiers });
  const lookup = await F.queryGalacticItems(reqs, async req => handleExternalApiRequest(validatedDb, req), 5000, { apiVersion: caps.matchApiVersion });
  assert.equal(lookup.results.size, 4);

  const badgeFor = (product) => F.resolveProduct(product, localLibrary, new Map(), p => lookup.results.get(p.sourceItemId) ?? (lookup.failed.has(p.sourceItemId) ? { lookupIncomplete: true } : null));
  const bCsgo = badgeFor(parsed.products[0]);
  const bConflict = badgeFor(parsed.products[1]);
  const bSub = badgeFor(parsed.products[2]);
  const bLocal = badgeFor(parsed.products[3]);

  assert.equal(bCsgo.state, 'owned-elsewhere', 'Verified catalog steam.type=app must match renamed Steam game as Owned elsewhere');
  assert.match(F.overlayLabel(bCsgo), /Owned elsewhere/iu);
  assert.equal(bConflict.state, 'possible', 'Conflicting verified AppID must degrade identical title to Possible');
  assert.equal(bSub.state, 'new', 'Negative control: steam.type=sub must NOT match renamed Steam game via AppID');
  assert.equal(bLocal.state, 'owned', 'Local Fanatical ownership must remain owned and not be overridden by GL');
  assert.equal(bLocal.provenance, 'fanatical');
});

import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import '../src/shared.js';
import '../src/purchase-snapshot.js';
import '../src/purchase-sync.js';

test('shared matching policy block matches Phase 1D 2026-12-19.1 pin', () => {
  const source = readFileSync(new URL('../src/shared.js', import.meta.url), 'utf8').replace(/\r\n/gu, '\n');
  const start = source.indexOf('// BEGIN SHARED MATCHING POLICY');
  const end = source.indexOf('// END SHARED MATCHING POLICY');
  assert.ok(start >= 0 && end > start);
  const block = source.slice(start, end + '// END SHARED MATCHING POLICY'.length);
  const hash = createHash('sha256').update(block, 'utf8').digest('hex');
  assert.equal(globalThis.LibraryMatchingPolicy.POLICY_VERSION, '2026-12-19.1');
  assert.equal(globalThis.LibraryMatchingPolicy.NORMALIZER_VERSION, 2);
  assert.equal(hash, 'f7304c4819a1d7759526c66eecd16b406e37c0da6305742fff8839da008f3c51');
});

test('Phase 1D S2 normalization handles trademark symbols, surname particles, and dotted game acronyms', () => {
  const P = globalThis.LibraryMatchingPolicy;
  assert.equal(P.fullTitleMatches('DOOM™', 'Doom', 'game'), true);
  assert.equal(P.fullTitleMatches('Hades®', 'Hades', 'game'), true);
  assert.equal(P.authorRelation(['Ursula K. Le Guin'], ['Le Guin, Ursula K.']), 'same');
  assert.equal(P.authorRelation(['L. van Beethoven'], ['Ludwig van Beethoven']), 'variant');
  const owned = [{ source: 'fanatical', sourceItemId: 'owned-001', title: 'STALKER: Shadow of Chernobyl', mediaType: 'game' }];
  const same = globalThis.FanaticalLibrary.classify({ sourceItemId: 'offer-001', title: 'S.T.A.L.K.E.R.: Shadow of Chernobyl', mediaType: 'game' }, owned);
  const sequel = globalThis.FanaticalLibrary.classify({ sourceItemId: 'offer-002', title: 'S.T.A.L.K.E.R. 2: Heart of Chornobyl', mediaType: 'game' }, owned);
  assert.equal(same.state, 'owned');
  assert.notEqual(sequel.state, 'owned');
});

test('MATCH_ITEMS v1 request shape excludes steamAppId and contradiction fields', () => {
  const items = globalThis.FanaticalLibrary.galacticRequestItems([
    {
      sourceItemId: 'game-001',
      title: 'Example Game',
      mediaType: 'game',
      externalIds: { steamAppId: '620', isbn: '9781234567890' },
      isbn: '9781234567890',
      publicationDate: '2011-04-18',
      developers: ['Valve'],
    },
  ]);
  assert.equal(items.length, 1);
  assert.ok(!Object.hasOwn(items[0], 'publicationDate'));
  assert.ok(!Object.hasOwn(items[0], 'developers'));
  assert.ok(!Object.hasOwn(items[0]?.identifiers ?? {}, 'steamAppId'));
});

test('purchase-sync.js exposes optional serialize hook compatible with FAN callers', () => {
  assert.equal(typeof globalThis.GalacticPurchaseSync.sharingPreferences, 'function');
  assert.equal(typeof globalThis.GalacticPurchaseSync.sharingAllowed, 'function');
  assert.equal(globalThis.GalacticPurchaseSync.sharingPreferences.length, 1);
  assert.equal(globalThis.GalacticPurchaseSync.sharingAllowed.length, 2);
});

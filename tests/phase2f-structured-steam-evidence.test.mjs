// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 Galactic Hamster
// Independent review finding 6: title-installment conflicts are resolved from
// structured, validated GL identity evidence (evidence.identityBasis), never from
// human-readable reason text. Older GL versions and responses without the exact
// evidence keep the conservative safeguard. Synthetic data only.
import test from 'node:test';
import assert from 'node:assert/strict';
import '../src/shared.js';

const F = globalThis.FanaticalLibrary;
const offer = (steam = { type: 'app', id: 730 }) => F.parseBundle({ _id: 'bnd-f6', name: 'F6 Bundle', slug: 'f6', bundles: [{ games: [{ _id: 'offer-f6', name: 'Counter-Strike: Global Offensive', type: 'game', steam }] }] }).products[0];
const record = (reason, evidence = {}) => ({ provider: 'steam', itemRef: '00000000-0000-4000-8000-000000000001', title: 'Counter-Strike 2', ownership: 'owned', confidence: 1, relationship: 'same-edition', reason,
  evidence: { isbn: [], authors: [], language: '', edition: '', series: [], run: '', unit: '', source: 'steam', checkedAt: null, ...evidence } });
const badge = (product, match) => F.resolveProduct(product, [], new Map(), () => ({ requestId: null, owned: true, confidence: 1, matches: [match], possibleMatches: [], partialMatches: [], coverage: null }));

test('review F6: verified structured evidence resolves the installment conflict regardless of wording', () => {
  for (const reason of ['Matching validated Steam AppID.', 'Same Steam app.', '', 'Exact normalized title with no conflicting edition evidence.'])
    assert.equal(badge(offer(), record(reason, { identityBasis: 'steam-app-id' })).state, 'owned-elsewhere', `wording: ${JSON.stringify(reason)}`);
});

test('review F6: reason text alone never bypasses the safeguard (older GL, conflict wording)', () => {
  // An older GL that says "Steam AppID" in its reason but sends no structured evidence.
  assert.notEqual(badge(offer(), record('Matching validated Steam AppID.')).state, 'owned-elsewhere');
  // A contradiction that mentions Steam AppID: the old text test treated this as verified.
  assert.notEqual(badge(offer(), record('Matching title has conflicting evidence (Steam AppID); compare editions before purchasing.')).state, 'owned-elsewhere');
});

test('review F6: absent or malformed evidence keeps the safeguard', () => {
  for (const identityBasis of [undefined, null, true, 'Steam AppID', 'steam-app-id ', 'STEAM-APP-ID', { kind: 'steam-app-id' }, ['steam-app-id']])
    assert.notEqual(badge(offer(), record('Matching validated Steam AppID.', identityBasis === undefined ? {} : { identityBasis })).state, 'owned-elsewhere', `identityBasis ${JSON.stringify(identityBasis)}`);
  // The basis cannot verify an offer without its own verified Steam AppID (package or untyped IDs).
  for (const steam of [{ type: 'sub', id: 730 }, { id: 730 }]) assert.notEqual(badge(offer(steam), record('x', { identityBasis: 'steam-app-id' })).state, 'owned-elsewhere');
});

test('review F6: genuine verified Steam identity through the real GL matcher (mixed: current GL)', async () => {
  const { createEmptyDatabase, normalizeProviderItem, validateDatabase } = await import('../../GalacticLibrary/src/lib/models.js');
  const { handleExternalApiRequest } = await import('../../GalacticLibrary/src/lib/external-api.js');
  const { newProviderProfile } = await import('../../GalacticLibrary/src/lib/provider-profiles.js');
  const db = createEmptyDatabase(), sp = newProviderProfile('steam', 'Main');
  db.providerProfiles[sp.profileId] = sp; db.providers.steam = { ...sp.state, connected: true, activeProfileId: sp.profileId, profileLabel: sp.nickname };
  const it = normalizeProviderItem({ provider: 'steam', profileId: sp.profileId, providerItemId: '730', title: 'Counter-Strike 2', mediaType: 'game', ownership: 'owned' }, '2026-12-20T00:00:00.000Z', { profileKeySpace: sp.keySpace });
  db.providerItems[it.id] = it;
  const library = validateDatabase(db), send = async request => handleExternalApiRequest(library, request);
  const caps = await F.galacticCapabilities(send), product = offer();
  const lookup = await F.queryGalacticItems(F.galacticRequestItems([product], true, { apiVersion: caps.matchApiVersion, identifiers: caps.identifiers }), send, 5000, { apiVersion: caps.matchApiVersion });
  const result = lookup.results.get(product.sourceItemId);
  assert.equal(result.matches[0].evidence.identityBasis, 'steam-app-id', 'GL sends the structured evidence');
  assert.equal(F.resolveProduct(product, [], new Map(), () => result).state, 'owned-elsewhere');
  // The same answer with the evidence stripped (an older GL) stays conservative.
  const older = { ...result, matches: result.matches.map(m => ({ ...m, evidence: { ...m.evidence, identityBasis: undefined } })) };
  assert.notEqual(F.resolveProduct(product, [], new Map(), () => older).state, 'owned-elsewhere');
});

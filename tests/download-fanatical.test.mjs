// Fanatical download adapter: page reading, admission, roles, equivalence with the reference mapping,
// account association, tab binding, and link requests (disabled in release; synthetic when enabled).
import test from 'node:test';
import assert from 'node:assert/strict';
import {copy} from './download-fixture.mjs';
import {fixture, filesOf} from './download-fanatical-reference.mjs';
import {projectOrderHistory} from '../src/projection.mjs';
import {ACCOUNT, USER, OTHER_USER, SOURCE, SEAM, RELEASE_HOST, digestOf, purchaseRef, adapter, page, reply, ordersFrom, savedState, memoryAssociation, pageRemote, browser} from './download-fanatical-harness.mjs';

const ctx = adapter(), F = ctx.FanaticalDownloads, D = ctx.LibraryDownloads, P = ctx.LibraryDownloadPaths;
const manifest = fixture('manifest.json');
const ORDERS = manifest.fixtures.filter(f => f.file !== 'observed-orders-list.json').map(f => fixture(f.file));
const ID = 'a'.repeat(32);

async function discover(orders, {association = memoryAssociation(), pg = page({respond: ordersFrom(orders)}), state = savedState(orders)} = {}) {
  const remote = pageRemote(F, pg), read = F.createReader({state: async () => state, association, remote, now: () => Date.parse('2026-12-13T00:00:00Z')});
  const records = [];
  for (const p of F.inventory(state).purchases) records.push({purchaseId: p.purchaseId, result: copy(await read(ACCOUNT, p.purchaseId))});
  return {records, remote, association, pg};
}
const essential = f => ({fileKey: f.fileKey, purchaseId: f.purchaseId, itemId: f.itemId, contentType: f.contentType, format: f.format, label: f.label, fileName: f.fileName,
  expectedSize: f.expectedSize, checksums: f.checksums, supplemental: f.supplemental, aggregate: f.aggregate ?? false, fileId: f.providerRef.fileId, downloadId: f.providerRef.downloadId});

test('the page reader returns only allowlisted order data and a one-way account digest', async () => {
  for (const order of ORDERS) {
    const pg = page({respond: ordersFrom([order])}), r = copy(await pg.run(F.readOrderInPage, order._id, 20000));
    assert.equal(r.ok, true, order._id);
    assert.equal(r.account, digestOf(USER));
    const text = JSON.stringify(r);
    for (const secret of ['SECRET-SESSION-TOKEN', 'SYNTHETIC-NOT-A-KEY', 'private@example.test', USER, '"payment"', '"report"', '"loc"', '"cover"', '"slug"'])
      assert.ok(!text.includes(secret), `${order._id}: ${secret}`);
    assert.deepEqual(Object.keys(r).sort(), ['account', 'emailConfirmed', 'ok', 'order']);
    assert.deepEqual(pg.requests.map(q => [q.path, q.init.credentials, q.init.redirect, q.init.headers.authorization]), [['/api/user/orders/' + order._id, 'same-origin', 'error', 'SECRET-SESSION-TOKEN']]);
  }
  const extras = copy(await page({respond: ordersFrom(ORDERS)}).run(F.readOrderInPage, '5f00000000000000000000c3', 20000));
  assert.deepEqual(extras.order.items.map(i => i.keyProduct), [true, true], 'a key is detected by presence, its value never returned');
});

test('the page reader maps sign-in, rate limits, missing orders, failures and timeouts to engine codes', async () => {
  const id = '5f00000000000000000000a1', run = (o, respond) => page({...o, respond}).run(F.readOrderInPage, id, 20000).then(copy);
  assert.equal((await run({token: null}, () => { throw Error('no request'); })).code, 'signin');
  assert.equal((await run({authenticated: false}, () => { throw Error('no request'); })).code, 'signin');
  assert.equal((await run({}, async () => reply({}, 401))).code, 'signin');
  assert.equal((await run({}, async () => reply({}, 403))).code, 'signin');
  assert.deepEqual([(await run({}, async () => reply({}, 429, {'retry-after': '7'}))).code, (await run({}, async () => reply({}, 429, {'retry-after': '7'}))).retryAfterMs], ['rate-limited', 7000]);
  assert.equal((await run({}, async () => reply({}, 404))).code, 'not-found');
  assert.equal((await run({}, async () => reply({}, 503))).code, 'transient');
  assert.equal((await run({}, async () => reply({}, 418))).code, 'incompatible');
  assert.equal((await run({}, async () => ({status: 200, ok: true, headers: new Headers(), json: async () => { throw SyntaxError('x'); }}))).code, 'incompatible');
  assert.equal((await run({}, async () => reply([1, 2]))).code, 'incompatible');
  assert.equal((await run({}, async () => { throw TypeError('network'); })).code, 'transient');
  const stalled = page({timers: {setTimeout: fn => { queueMicrotask(fn); return 1; }, clearTimeout: () => {}},
    respond: (path, init) => new Promise((_, reject) => init.signal.addEventListener('abort', () => reject(Object.assign(Error('abort'), {name: 'AbortError'}))))});
  assert.equal((await stalled.run(F.readOrderInPage, id, 20000)).code, 'transient');
  const bad = page({respond: () => { throw Error('no request'); }});
  for (const value of ['all', '../orders', '5F00000000000000000000A1', null]) assert.equal((await bad.run(F.readOrderInPage, value, 20000)).code, 'invalid-request');
  assert.equal(bad.requests.length, 0);
});

test('production admission matches the reference mapping on every fixture', async () => {
  // Each order is read on its own: the two version fixtures are one order read at different times.
  const records = [];
  for (const order of ORDERS) records.push(...(await discover([order])).records);
  assert.ok(records.every(r => r.result.ok), JSON.stringify(records.find(r => !r.result.ok)));
  const produced = records.flatMap(r => r.result.record.files).map(essential).sort((a, b) => a.fileKey.localeCompare(b.fileKey));
  // Admission adds one rule the mapping does not have: refunded or removed products are not accessible.
  const accessible = ORDERS.map(o => { const c = structuredClone(o); for (const i of c.items) { if (Array.isArray(i.bundles)) for (const b of i.bundles) b.games = b.games.filter(g => !['refunded', 'removed'].includes(g.status)); if (['refunded', 'removed'].includes(i.status)) i.downloads = []; } return c; });
  const expected = copy(accessible.flatMap(o => filesOf(o, {hash: P.hash})).map(f => D.normalizeFile(f))).map(essential).sort((a, b) => a.fileKey.localeCompare(b.fileKey));
  assert.equal(produced.length, expected.length);
  assert.deepEqual(produced, expected);
  assert.ok(records.flatMap(r => r.result.record.files).every(f => f.providerRef.account === digestOf(USER) && !('orderId' in f.providerRef)), 'no raw order ID in file records');
});

test('records saved by the real importer projection resolve to the same purchases', async () => {
  const observed = ['observed-comic-bundle.json', 'observed-direct-ebooks.json', 'observed-steam-games.json'].map(fixture);
  const projected = await projectOrderHistory(observed.map(o => ({_id: o._id, status: 'COMPLETE'})), observed);
  const state = {fanaticalAccountId: ACCOUNT, fanaticalLibraryItems: projected.items, fanaticalOrderNavigation: {[ACCOUNT]: Object.fromEntries(observed.map(o => [purchaseRef(o._id), o._id]))}};
  const fromImporter = copy(F.inventory(state)), fromFixture = copy(F.inventory(savedState(observed)));
  // The importer records Steam keys (key status, no downloadable format): those products are entitlements
  // redeemed elsewhere and never listed, without reading their order. Everything else resolves alike.
  const steam = new Set(observed[2].items.map(i => purchaseRef(observed[2]._id) + ':' + i._id));
  assert.ok(steam.size > 0 && fromFixture.purchases.some(p => steam.has(p.purchaseId)));
  assert.ok(!fromImporter.purchases.some(p => steam.has(p.purchaseId)), 'key-only products are not listed');
  // The directly bought ebooks were chosen in one pick-and-mix offer: one purchase, as a bundle is.
  const items = r => r.purchases.flatMap(p => p.items.map(i => [p.orderId, i.itemId])).sort((x, y) => (x[0] + x[1]).localeCompare(y[0] + y[1]));
  assert.deepEqual(items(fromImporter), items({purchases: fromFixture.purchases.filter(p => !steam.has(p.purchaseId))}), 'the same products, in the same orders');
  const offer = fromImporter.purchases.find(p => p.offer);
  assert.equal(offer.title, 'Synthetic Ebook Pick and Mix'); assert.equal(offer.items.length, observed[1].items.length);
  const {records} = await discover(observed, {state});
  assert.equal(records.flatMap(r => r.result.record.files).length, 15, '7 comic-bundle files and 8 ebook files');
});

test('resolutions: key products, refunds, missing products, unsaved products and samples', async () => {
  const {records} = await discover(ORDERS), items = records.flatMap(r => r.result.record.items), by = t => items.find(i => i.title === t);
  assert.equal(by('Synthetic Steam Game').resolution, 'no-direct-download');
  assert.equal(records.find(r => r.result.record.items.some(i => i.title === 'Synthetic Steam Game')).result.record.redeemElsewhere, 1);
  assert.equal(by('Synthetic Refunded Ebook').resolution, 'not-accessible');
  assert.equal(by('Synthetic Game With Extras').resolution, 'verified');
  // A saved product the order no longer lists, and a listed product the library has not saved.
  const order = structuredClone(fixture('observed-comic-bundle.json')), state = savedState([order]);
  order.items[0].bundles[0].games.splice(0, 1);
  order.items[0].bundles[1].games.push({...structuredClone(order.items[0].bundles[1].games[0]), _id: '5f0000000000000000000fff', name: 'Synthetic Unsaved Comic'});
  // Such an order cannot establish the account association; with one already established it is admitted.
  const unproven = await discover([order], {state});
  assert.equal(unproven.records[0].result.code, 'order-mismatch'); assert.equal(unproven.association.writes.length, 0);
  const changed = (await discover([order], {state, association: memoryAssociation({[ACCOUNT]: digestOf(USER)})})).records[0].result.record.items;
  assert.equal(changed.find(i => i.title === 'Synthetic Comic 1').resolution, 'missing-at-provider');
  assert.equal(changed.find(i => i.title === 'Synthetic Unsaved Comic').resolution, 'not-in-library');
  const samplesOnly = structuredClone(fixture('inferred-samples.json')); samplesOnly.items[0].downloads.splice(1, 1);
  assert.equal((await discover([samplesOnly])).records[0].result.record.items[0].resolution, 'no-direct-download');
});

test('a purchase without a saved order reference is unresolved without any provider request', async () => {
  const orders = [fixture('observed-direct-ebooks.json')], {records, remote} = await discover(orders, {state: savedState(orders, {navigation: false})});
  assert.equal(remote.calls.length, 0);
  assert.ok(records.every(r => r.result.ok && r.result.record.items.every(i => i.resolution === 'unresolved' && i.problems[0] === 'order-reference-missing')));
});

test('an order that is not the saved one, or not complete, is refused', async () => {
  const order = fixture('observed-direct-ebooks.json'), state = savedState([order]);
  const other = {...structuredClone(order), _id: '5f00000000000000000000a9'};
  const swapped = await discover([order], {state, pg: page({respond: async () => reply(other)})});
  assert.ok(swapped.records.every(r => r.result.code === 'order-mismatch'));
  const pending = await discover([order], {state, pg: page({respond: async () => reply({...structuredClone(order), status: 'PENDING'})})});
  assert.ok(pending.records.every(r => r.result.code === 'order-mismatch'));
});

test('the provider account is learned once from an owned order; another account is then refused', async () => {
  const orders = [fixture('observed-comic-bundle.json')], association = memoryAssociation();
  await discover(orders, {association});
  assert.deepEqual(association.writes, [[ACCOUNT, digestOf(USER)]]);
  const other = await discover(orders, {association, pg: page({user: OTHER_USER, respond: ordersFrom(orders)})});
  assert.equal(other.records[0].result.code, 'account');
  assert.equal(association.writes.length, 1);
  assert.deepEqual(copy(F.associate({saved: null, observed: digestOf(USER), ownsOrder: false})), {ok: false, code: 'account-unavailable'});
  assert.deepEqual(copy(F.associate({saved: digestOf(USER), observed: digestOf(OTHER_USER), ownsOrder: true})), {ok: false, code: 'account'});
  assert.equal(F.associate({saved: null, observed: 'short', ownsOrder: true}).code, 'account-unavailable');
  // A read for an account other than the active saved one is refused before any request.
  const read = F.createReader({state: async () => savedState(orders), association, remote: {call: () => { throw Error('no request'); }}});
  assert.equal((await read('99999999-2222-4333-8444-555555555555', 'x')).code, 'account');
});

test('page replies are rebuilt in the background: extra fields dropped, shapes and sizes enforced', () => {
  const tampered = {ok: true, account: digestOf(USER), emailConfirmed: true, token: 'SECRET', order: {id: '5f00000000000000000000a1', status: 'COMPLETE', date: 'x', raw: {payment: 1},
    items: [{id: '5f00000000000000000000b1', name: 'x'.repeat(5000), key: 'SECRET-KEY', products: [{id: 'not-an-id', downloads: [{id: '5f00000000000000000000b2', files: [{id: '5f00000000000000000000b3', path: 'p.pdf', md5: 'm', size: 1, url: 'https://x'}]}]}]}]}};
  const valid = copy(F.validOrderReply(tampered));
  const text = JSON.stringify(valid);
  for (const s of ['SECRET', 'payment', 'https://x', '"raw"']) assert.ok(!text.includes(s), s);
  assert.equal(valid.order.items[0].name.length, 300);
  assert.equal(valid.order.items[0].products[0].id, null);
  assert.equal(F.validOrderReply({...tampered, account: 'x'}), null);
  assert.equal(F.validOrderReply({...tampered, ok: false}), null);
  const huge = {...tampered, order: {...tampered.order, items: Array.from({length: 600}, () => ({id: null, products: Array.from({length: 10}, () => ({id: null}))}))}};
  assert.equal(F.validOrderReply(huge), null, 'oversized replies are refused');
});

test('tab binding: only registered Fanatical tabs in their own container, each with the expected account', async () => {
  const orders = [fixture('observed-direct-ebooks.json')], id = orders[0]._id;
  const pages = {
    11: {url: 'https://www.fanatical.com/en/orders', cookieStoreId: 'firefox-container-1', page: page({user: OTHER_USER, respond: ordersFrom(orders)})},
    12: {url: 'https://www.fanatical.com/en/bundle/x', cookieStoreId: 'firefox-default', page: page({respond: ordersFrom(orders)})},
    13: {url: 'https://www.fanatical.com/en/', cookieStoreId: null, page: page({respond: ordersFrom(orders)})}
  };
  const b = browser(pages), clock = {t: 0, waits: []};
  const remote = F.createRemote({tabs: b.tabs, scripting: b.scripting, session: b.session, now: () => clock.t, sleep: async ms => { clock.waits.push(ms); clock.t += ms; }});
  assert.equal(F.registrationOf({id: ID, url: 'https://evil.example/', frameId: 0, tab: {id: 1, url: 'https://evil.example/'}}, ID), null);
  assert.equal(F.registrationOf({id: ID, url: pages[11].url, frameId: 1, tab: {id: 11, url: pages[11].url}}, ID), null);
  assert.equal(F.registrationOf({id: 'b'.repeat(32), url: pages[11].url, frameId: 0, tab: {id: 11, url: pages[11].url}}, ID), null);
  for (const tabId of [12, 11]) assert.equal(await remote.register(copy(F.registrationOf({id: ID, url: pages[tabId].url, frameId: 0, tab: {id: tabId, url: pages[tabId].url, cookieStoreId: pages[tabId].cookieStoreId}}, ID))), true);
  // Tab 11 (another account in a container) is asked first and refused; tab 12 answers. Tab 13 was never registered.
  const r = copy(await remote.call(F.readOrderInPage, [id], digestOf(USER)));
  assert.equal(r.ok, true); assert.equal(r.tabId, 12);
  assert.deepEqual(b.executed.map(e => [e.tabId, e.world, e.frameIds.join()]), [[11, 'MAIN', '0'], [12, 'MAIN', '0']]);
  assert.ok(clock.waits.every(ms => ms > 0) && clock.waits.length === 1, 'requests are paced at least one second apart');
  // With no tab of the expected account, the account refusal is reported.
  pages[12].page = page({user: OTHER_USER, respond: ordersFrom(orders)});
  assert.equal((await remote.call(F.readOrderInPage, [id], digestOf(USER))).code, 'account');
  // A tab that moved to another container or site, or was discarded, is dropped without running anything.
  pages[11].cookieStoreId = 'firefox-container-2'; pages[12].discarded = true;
  const before = b.executed.length;
  assert.equal((await remote.call(F.readOrderInPage, [id], digestOf(USER))).code, 'provider-unavailable');
  assert.equal(b.executed.length, before); assert.equal(await remote.count(), 0);
});

test('without an associated account, a tab whose account cannot see the order defers to the next tab', async () => {
  const orders = [fixture('observed-direct-ebooks.json')];
  const pages = {21: {url: 'https://www.fanatical.com/en/orders', cookieStoreId: 'c1', page: page({user: OTHER_USER, respond: async () => reply({}, 404)})},
    22: {url: 'https://www.fanatical.com/en/orders', cookieStoreId: 'c2', page: page({respond: ordersFrom(orders)})}};
  const b = browser(pages), remote = F.createRemote({tabs: b.tabs, scripting: b.scripting, session: b.session, sleep: async () => {}});
  for (const tabId of [22, 21]) await remote.register({tabId, cookieStoreId: pages[tabId].cookieStoreId});
  const association = memoryAssociation(), state = savedState(orders);
  const read = F.createReader({state: async () => state, association, remote});
  const r = copy(await read(ACCOUNT, F.inventory(state).purchases[0].purchaseId));
  assert.equal(r.ok, true); assert.deepEqual(association.writes, [[ACCOUNT, digestOf(USER)]]);
  const hung = browser({31: {url: 'https://www.fanatical.com/', cookieStoreId: null, hang: true}});
  const slow = F.createRemote({tabs: hung.tabs, scripting: hung.scripting, session: hung.session, timeoutMs: 1, sleep: async () => {}});
  await slow.register({tabId: 31, cookieStoreId: null});
  assert.equal((await slow.call(F.readOrderInPage, ['5f00000000000000000000a2'], null)).code, 'transient', 'a page that never answers times out');
});

test('release code accepts links only on the observed Fanatical link host', async () => {
  assert.equal(SOURCE.split(SEAM).length, 2, 'the release seam is present exactly once and unchanged');
  assert.equal(F.LINK_REQUESTS.enabled, true); assert.deepEqual([...F.LINK_REQUESTS.hosts], [RELEASE_HOST]);
  assert.equal(F.allowUrl(new URL(`https://${RELEASE_HOST}/uploads/0123456789abcdef0123456789abcdef.Some%20Book.epub?X-Amz-Expires=3600&X-Amz-Signature=s`)), true);
  for (const u of [`http://${RELEASE_HOST}/f.pdf`, `https://${RELEASE_HOST}:8443/f.pdf`, `https://user:pw@${RELEASE_HOST}/f.pdf`, `https://${RELEASE_HOST}.example.test/f.pdf`, `https://x${RELEASE_HOST}/f.pdf`,
    'https://fan-dl-nyc.nyc3.cdn.digitaloceanspaces.com/f.pdf', 'https://lon1.cdn.digitaloceanspaces.com/f.pdf', 'https://www.fanatical.com/x', 'https://cdn.fanatical.com/f.pdf', 'https://d1.cloudfront.net/f.pdf'])
    assert.equal(F.allowUrl(new URL(u)), false, u);
});

test('link requests switched off: no download-link request and no link', async () => {
  const F = adapter({disarmed: true}).FanaticalDownloads;
  assert.equal(SOURCE.split('const TEST_ORIGINS = Object.freeze([]);').length, 2, 'release code admits no test link origin');
  assert.equal(SOURCE.split("ORIGIN = 'https://www.fanatical.com'").length, 2, 'release code talks only to Fanatical');
  assert.ok(!/download\/[^'"`]*\/all\//u.test(SOURCE) && !/\/all\/'/u.test(SOURCE), 'the order-wide endpoint never appears');
  const remote = {call: () => { throw Error('no request may be made'); }};
  const orders = [fixture('observed-direct-ebooks.json')], state = savedState(orders), association = memoryAssociation({[ACCOUNT]: digestOf(USER)});
  const {records} = await discover(orders, {association});
  const file = records[0].result.record.files[0];
  const provider = F.backgroundProvider({state: async () => state, association, remote});
  assert.deepEqual(copy(await provider.acquire({accountId: ACCOUNT, file})), {ok: false, code: 'validation-disarmed'});
  for (const u of ['https://www.fanatical.com/x', `https://${RELEASE_HOST}/f.pdf`, 'https://d1.cloudfront.net/f.pdf']) assert.equal(F.allowUrl(new URL(u)), false, u);
});

test('synthetic link requests: one file, the associated account, an allowed host and the requested file only', async () => {
  const S = adapter({links: ['dl.synthetic.invalid']}), G = S.FanaticalDownloads;
  const orders = [fixture('observed-direct-ebooks.json')], state = savedState(orders), association = memoryAssociation({[ACCOUNT]: digestOf(USER)});
  const read = G.createReader({state: async () => state, association, remote: pageRemote(G, page({respond: ordersFrom(orders)}))});
  const purchase = G.inventory(state).purchases[0], file = copy(await read(ACCOUNT, purchase.purchaseId)).record.files.find(f => f.format === 'epub');
  const link = (overrides = {}) => async path => {
    assert.equal(path, `/api/user/download/${orders[0]._id}/${file.providerRef.fileId}`);
    return reply({signedGetUrl: 'https://dl.synthetic.invalid/f/' + file.fileName + '?Expires=1&Signature=s', key: file.checksums.md5 + '.' + file.fileName, ...overrides});
  };
  const acquire = (respond, o = {}) => G.backgroundProvider({state: async () => state, association, remote: pageRemote(G, page({respond, ...o}))}).acquire({accountId: ACCOUNT, file, ...(o.item ?? {})}).then(copy);
  const ok = await acquire(link());
  assert.equal(ok.ok, true); assert.match(ok.url, /^https:\/\/dl\.synthetic\.invalid\//u);
  for (const signedGetUrl of ['http://dl.synthetic.invalid/f', 'https://dl.synthetic.invalid:8443/f', 'https://user:pw@dl.synthetic.invalid/f', 'https://evil-dl.synthetic.invalid/f',
    'https://dl.synthetic.invalid.evil.example/f', 'https://www.fanatical.com/f', 'not a url'])
    assert.equal((await acquire(link({signedGetUrl}))).code, 'incompatible', signedGetUrl);
  assert.equal((await acquire(link({key: 'ffffffffffffffffffffffffffffffff.another-file.pdf'}))).code, 'link-mismatch', 'a link for another file');
  assert.equal((await acquire(link(), {user: OTHER_USER})).code, 'account');
  // A tab signed in to another account sends no link request at all.
  const other = page({user: OTHER_USER, respond: () => { throw Error('no request'); }});
  assert.equal((await G.backgroundProvider({state: async () => state, association, remote: pageRemote(G, other)}).acquire({accountId: ACCOUNT, file})).code, 'account');
  assert.equal(other.requests.length, 0, 'no request under another account');
  assert.equal((await other.run(G.requestLinkInPage, orders[0]._id, file.providerRef.fileId, null, 20000)).code, 'invalid-request', 'a link request always names the expected account');
  assert.deepEqual(await acquire(link(), {emailConfirmed: false}), {ok: false, code: 'account-unavailable', reason: 'email-unverified'});
  assert.equal((await acquire(link(), {item: {file: {...file, providerRef: {...file.providerRef, productId: '5f0000000000000000000fff'}}}})).code, 'not-entitled');
  assert.equal((await acquire(link(), {item: {file: {...file, providerRef: {...file.providerRef, account: digestOf(OTHER_USER)}}}})).code, 'account');
  assert.equal((await acquire(async () => reply({}, 401))).code, 'signin');
  assert.throws(() => G.linkPath(orders[0]._id, 'all')); assert.throws(() => G.linkPath('all', file.providerRef.fileId));
  const pg = page({respond: () => { throw Error('no request'); }});
  for (const args of [['all', file.providerRef.fileId], [orders[0]._id, 'all'], [orders[0]._id, '../x']]) assert.equal((await pg.run(G.requestLinkInPage, ...args, digestOf(USER), 20000)).code, 'invalid-request');
  assert.equal(pg.requests.length, 0);
});

test('the stored association is learned once, never replaced by another account, and reset only explicitly', async () => {
  const {memoryArea} = await import('./download-fixture.mjs');
  const area = memoryArea({unrelated: 1}), association = F.storedAssociation(area), ref = purchaseRef('5f00000000000000000000a2');
  assert.equal(await association.get(ACCOUNT), null);
  assert.equal(await association.set(ACCOUNT, digestOf(USER), ref), true);
  assert.equal(await association.set(ACCOUNT, digestOf(OTHER_USER), ref), false, 'another account never replaces it');
  assert.equal(await association.set(ACCOUNT, digestOf(USER)), true, 'the same account is accepted');
  assert.equal(await association.get(ACCOUNT), digestOf(USER));
  assert.equal(area.data[F.ACCOUNTS_KEY][ACCOUNT].purchaseRef, ref);
  for (const [id, digest] of [['', digestOf(USER)], [ACCOUNT + '/', digestOf(USER)], ['other-account', 'short']]) assert.equal(await association.set(id, digest), false);
  // Concurrent first reads of two accounts' tabs: exactly one association results.
  const fresh = F.storedAssociation(memoryArea()), results = await Promise.all([fresh.set(ACCOUNT, digestOf(USER)), fresh.set(ACCOUNT, digestOf(OTHER_USER))]);
  assert.deepEqual(results, [true, false]);
  assert.equal(await association.remove(ACCOUNT), true); assert.equal(await association.get(ACCOUNT), null);
  assert.equal(area.data.unrelated, 1);
  // The inventory's scope names the stored association; files of another association never match it.
  const state = {...savedState([fixture('observed-direct-ebooks.json')]), [F.ACCOUNTS_KEY]: {[ACCOUNT]: {digest: digestOf(USER)}}};
  const scope = copy(F.inventory(state).scope);
  assert.deepEqual(scope, {account: digestOf(USER)});
  assert.equal(F.sameScope(scope, {account: digestOf(USER)}), true);
  assert.equal(F.sameScope(scope, {account: digestOf(OTHER_USER)}), false);
  assert.equal(F.sameScope({account: null}, {account: null}), false, 'no association matches nothing');
});

test('an order agrees with a purchase only by exact ID, saved reference, completion and full membership', async () => {
  const order = fixture('observed-comic-bundle.json'), state = savedState([order]), purchase = F.inventory(state).purchases[0];
  const valid = copy(F.validOrderReply(await page({respond: ordersFrom([order])}).run(F.readOrderInPage, order._id, 20000)));
  assert.deepEqual(copy(await F.orderAgreement(purchase, valid.order)), {order: true, members: true});
  assert.equal((await F.orderAgreement({...purchase, purchaseRef: purchaseRef('5f00000000000000000000ff')}, valid.order)).order, false, 'saved reference of another order');
  assert.equal((await F.orderAgreement({...purchase, orderId: '5f00000000000000000000ff'}, valid.order)).order, false);
  assert.equal((await F.orderAgreement(purchase, {...valid.order, status: 'PENDING'})).order, false);
  const missing = structuredClone(valid.order); missing.items[0].products.shift();
  assert.deepEqual(copy(await F.orderAgreement(purchase, missing)), {order: true, members: false});
  assert.deepEqual(copy(await F.orderAgreement({...purchase, parentId: '5f00000000000000000000ff'}, valid.order)), {order: true, members: false});
});

test('focusing a Fanatical tab uses a usable registered tab and never the focused tab', async () => {
  const pages = {41: {url: 'https://www.fanatical.com/en/', cookieStoreId: 'c1', page: page({respond: ordersFrom([])})}, 42: {url: 'https://www.fanatical.com/en/orders', cookieStoreId: 'c2', page: page({respond: ordersFrom([])})}};
  const b = browser(pages), updated = [], focused = [];
  const remote = F.createRemote({tabs: {...b.tabs, update: async (id, o) => { updated.push([id, o]); return {id, windowId: 5}; }}, windows: {update: async (id, o) => { focused.push([id, o]); }}, scripting: b.scripting, session: b.session});
  assert.equal(await remote.focus(), false, 'nothing registered');
  await remote.register({tabId: 41, cookieStoreId: 'c1'}); await remote.register({tabId: 42, cookieStoreId: 'c2'});
  pages[42].cookieStoreId = 'moved';
  assert.equal(await remote.focus(), true);
  assert.deepEqual(copy(updated), [[41, {active: true}]]); assert.deepEqual(copy(focused), [[5, {focused: true}]]);
  assert.equal(b.executed.length, 0, 'focusing runs nothing in the page');
});

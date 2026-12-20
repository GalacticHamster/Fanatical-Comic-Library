import assert from 'node:assert/strict';
import { createHash, webcrypto } from 'node:crypto';
import fs from 'node:fs';
import vm from 'node:vm';
import test from 'node:test';
import { localKeyReminders, REMINDER_REFRESH_COOLDOWN_MS } from '../src/library-data.mjs';
import { prepareWorker, workerSourceURL } from './helpers/worker-runtime.mjs';

const purchaseModules = ['purchase-snapshot.js', 'purchase-transfer.js', 'purchase-sync.js', 'purchase-adapters.js']
  .map(file => fs.readFileSync(new URL('../src/' + file, import.meta.url), 'utf8'))
  .join('\n');
const workerRuntime = await prepareWorker({ url: workerSourceURL() });
const sha = value => createHash('sha256').update(value).digest('hex');
const dispatch = (listeners, message, sender, respond) => {
  for (const fn of listeners) if (fn(message, sender, respond) === true) return;
  respond(null);
};

function makeHarness({ list, details, initial = {}, onSet, respond } = {}) {
  const stored = structuredClone({
    galacticPurchaseSharing: { version: 1, humble: false, fanatical: false },
    fanaticalAccountId: 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa',
    fanaticalProfileLabel: 'fixture',
    fanaticalProfileArchives: [],
    fanaticalLibraryItems: [],
    fanaticalScannedOrderFingerprints: [],
    fanaticalImportSummary: { importedAt: '2026-12-01T00:00:00.000Z', scanMode: 'full' },
    downloadManagerSettings: { enabled: true, root: 'Fanatical Library' },
    ...initial,
  });
  const paths = [];
  const listeners = [];
  const page = {
    TextEncoder,
    crypto: webcrypto,
    URL,
    AbortController,
    setTimeout,
    clearTimeout,
    localStorage: { getItem: () => JSON.stringify({ token: 'SYNTHETIC-TOKEN' }) },
    fetch: async (url) => {
      paths.push(url);
      const reply = respond
        ? await respond(url)
        : { status: 200, data: url === '/api/user/orders' ? list : details[url.split('/').at(-1)] };
      return {
        ok: reply.status >= 200 && reply.status < 300,
        status: reply.status,
        headers: new Headers(reply.headers),
        json: async () => structuredClone(reply.data),
      };
    },
  };
  const chrome = {
    runtime: { id: 'a'.repeat(32), getURL: () => `chrome-extension://${'a'.repeat(32)}/`, onMessage: { addListener(h) { listeners.push(h); } } },
    tabs: { query: async () => [{ id: 1, url: 'https://www.fanatical.com/en/orders' }] },
    storage: {
      local: {
        get: async defaults => ({ ...defaults, ...structuredClone(stored) }),
        remove: async keys => { for (const k of Array.isArray(keys) ? keys : [keys]) delete stored[k]; },
        set: async changes => { if (onSet) await onSet(changes, stored); Object.assign(stored, structuredClone(changes)); },
      },
    },
    scripting: {
      executeScript: async ({ func, args }) => {
        const mainWorld = vm.runInNewContext(`(${func.toString()})`, page);
        const result = await mainWorld(...args);
        return [{ result }];
      },
    },
  };
  workerRuntime.run({ chrome }, { prelude: purchaseModules });
  const send = (fullScan = false) => new Promise(resolve => dispatch(
    listeners,
    { type: 'FANATICAL_IMPORT_PURCHASES', fullScan, profileLabel: 'fixture', confirmed: true },
    { id: chrome.runtime.id, url: 'https://www.fanatical.com/en/orders', frameId: 0, tab: { id: 1, url: 'https://www.fanatical.com/en/orders' } },
    resolve,
  ));
  return { stored, paths, send };
}

const orderId = 'order-remind-001';
const orderRef = sha(orderId);
const summary = {
  _id: orderId,
  status: 'COMPLETE',
  date: '2026-10-01T00:00:00.000Z',
  items: [{ _id: 'bundle-remind-001', name: 'Synthetic Key Bundle', bundles: [{ games: [{ name: 'Synthetic Key Game' }] }] }],
};
const makeDetail = (leafExtra = {}) => ({
  _id: orderId,
  status: 'COMPLETE',
  date: '2026-10-01T00:00:00.000Z',
  items: [{
    _id: 'bundle-remind-001',
    name: 'Synthetic Key Bundle',
    bundles: [{
      games: [{
        _id: 'product-remind-001',
        name: 'Synthetic Key Game',
        type: 'game',
        display_type: 'game',
        status: 'fulfilled',
        drm: { steam: true },
        serialExpiry: null,
        ...leafExtra,
      }],
    }],
  }],
});

test('Quick update revisits old unrevealed purchase, updates reminder on reveal, enforces cooldown, and preserves DM state', async () => {
  const oldChecked = new Date(Date.now() - REMINDER_REFRESH_COOLDOWN_MS - 3600_000).toISOString();
  const initialItem = {
    source: 'fanatical',
    sourceItemId: 'product-remind-001',
    title: 'Synthetic Key Game',
    mediaType: 'game',
    bundle: { sourceItemId: 'bundle-remind-001', title: 'Synthetic Key Bundle' },
    purchaseDate: '2026-10-01T00:00:00.000Z',
    purchaseOrigins: [{
      purchaseRef: orderRef,
      bundle: { sourceItemId: 'bundle-remind-001', title: 'Synthetic Key Bundle' },
      purchaseDate: '2026-10-01T00:00:00.000Z',
      quantity: 1,
      keyStatus: 'unrevealed',
      keyCheckedAt: oldChecked,
      keyReview: { action: 'snoozed', basis: 'unrevealed', until: new Date(Date.now() - 60_000).toISOString(), updatedAt: oldChecked },
    }],
  };
  const h = makeHarness({
    list: [summary],
    details: { [orderId]: makeDetail({ key: 'REDACTED-NEVER-READ' }) },
    initial: { fanaticalLibraryItems: [initialItem], fanaticalScannedOrderFingerprints: [orderRef] },
  });

  // First Quick update revisits the old unrevealed order and sees the revealed key -> updates to 'unknown'.
  const first = await h.send(false);
  assert.equal(first.ok, true, first.error);
  assert.ok(h.paths.some(u => u.includes(orderId)), 'expected Quick update to fetch the unrevealed order detail');
  const reminders = localKeyReminders(h.stored.fanaticalLibraryItems);
  assert.equal(reminders.length, 1);
  assert.equal(reminders[0].status, 'unknown', 'revealed key must move to unknown (never claim Steam activation)');
  assert.equal(h.stored.fanaticalLibraryItems[0].purchaseOrigins[0].keyReview.action, 'snoozed', 'existing review preserved');
  assert.deepEqual(h.stored.downloadManagerSettings, { enabled: true, root: 'Fanatical Library' }, 'Download Manager state preserved');
  assert.ok(h.stored.fanaticalReminderRefreshAttempts['aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa'][orderRef] > 0);
  assert.ok(!JSON.stringify(h.stored).includes('REDACTED-NEVER-READ'), 'key value must never be stored');

  // Immediate second Quick update must NOT re-fetch the order (status is now unknown & cooldown recorded).
  h.paths.length = 0;
  await new Promise(r => setImmediate(r));
  const second = await h.send(false);
  assert.equal(second.ok, true, second.error);
  assert.ok(!h.paths.some(u => u.includes(orderId)), 'expected immediate repeat Quick update to skip order');
});

test('Quick update keeps unrevealed reminder on ambiguous evidence and enforces 2-hour cooldown on subsequent Quick', async () => {
  const oldChecked = new Date(Date.now() - REMINDER_REFRESH_COOLDOWN_MS - 3600_000).toISOString();
  const initialItem = {
    source: 'fanatical',
    sourceItemId: 'product-remind-001',
    title: 'Synthetic Key Game',
    mediaType: 'game',
    bundle: { sourceItemId: 'bundle-remind-001', title: 'Synthetic Key Bundle' },
    purchaseDate: '2026-10-01T00:00:00.000Z',
    purchaseOrigins: [{
      purchaseRef: orderRef,
      bundle: { sourceItemId: 'bundle-remind-001', title: 'Synthetic Key Bundle' },
      purchaseDate: '2026-10-01T00:00:00.000Z',
      quantity: 1,
      keyStatus: 'unrevealed',
      keyCheckedAt: oldChecked,
    }],
  };
  const h = makeHarness({
    list: [summary],
    details: { [orderId]: makeDetail({ drm: {} }) },
    initial: { fanaticalLibraryItems: [initialItem], fanaticalScannedOrderFingerprints: [orderRef] },
  });

  const first = await h.send(false);
  assert.equal(first.ok, true, first.error);
  assert.ok(h.paths.some(u => u.includes(orderId)));
  assert.equal(localKeyReminders(h.stored.fanaticalLibraryItems)[0].status, 'unrevealed', 'missing/ambiguous DRM must not resolve reminder');

  h.paths.length = 0;
  await new Promise(r => setImmediate(r));
  const second = await h.send(false);
  assert.equal(second.ok, true, second.error);
  assert.ok(!h.paths.some(u => u.includes(orderId)), 'cooldown must prevent immediate repeat request');
});

test('Quick update refuses concurrent scan and does not leak reminder cooldown across an account switch', async () => {
  const oldChecked = new Date(Date.now() - REMINDER_REFRESH_COOLDOWN_MS - 3600_000).toISOString();
  const initialItem = {
    source: 'fanatical',
    sourceItemId: 'product-remind-001',
    title: 'Synthetic Key Game',
    mediaType: 'game',
    bundle: { sourceItemId: 'bundle-remind-001', title: 'Synthetic Key Bundle' },
    purchaseDate: '2026-10-01T00:00:00.000Z',
    purchaseOrigins: [{
      purchaseRef: orderRef,
      bundle: { sourceItemId: 'bundle-remind-001', title: 'Synthetic Key Bundle' },
      purchaseDate: '2026-10-01T00:00:00.000Z',
      quantity: 1,
      keyStatus: 'unrevealed',
      keyCheckedAt: oldChecked,
    }],
  };
  let switched = false;
  const h = makeHarness({
    list: [summary],
    details: { [orderId]: makeDetail({ key: 'REDACTED' }) },
    initial: { fanaticalLibraryItems: [initialItem], fanaticalScannedOrderFingerprints: [orderRef] },
    onSet: async (changes, state) => {
      if (!switched && changes.fanaticalImportSummary) {
        switched = true;
        // Simulate another account becoming active before cooldown bookkeeping runs.
        setImmediate(() => { state.fanaticalAccountId = 'bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb'; });
      }
    },
  });
  const firstPromise = h.send(false);
  const concurrent = await h.send(false);
  assert.equal(concurrent.ok, false, 'concurrent scan must be refused');
  const first = await firstPromise;
  assert.equal(first.ok, true, first.error);
  const attempts = h.stored.fanaticalReminderRefreshAttempts ?? {};
  assert.equal(attempts['bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb'], undefined, 'cooldown must never be written to another account');
});

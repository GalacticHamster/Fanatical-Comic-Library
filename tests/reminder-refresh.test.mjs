import assert from 'node:assert/strict';
import test from 'node:test';
import {
  REMINDER_REFRESH_LIMIT,
  REMINDER_REFRESH_COOLDOWN_MS,
  selectReminderRefreshOrders,
  mergeReminderRefreshAttempts,
  mergeLibraryItems,
  mergeRestoreState,
  localKeyReminders,
} from '../src/library-data.mjs';

const ref = n => n.toString(16).padStart(64, '0');
const makeItem = (id, purchaseRef, { status = 'unrevealed', checkedAt, review } = {}) => ({
  source: 'fanatical',
  sourceItemId: id,
  title: `Game ${id}`,
  mediaType: 'game',
  bundle: { sourceItemId: `bundle-${id}`, title: `Bundle ${id}` },
  purchaseDate: '2026-01-01T00:00:00.000Z',
  purchaseOrigins: [
    {
      purchaseRef,
      bundle: { sourceItemId: `bundle-${id}`, title: `Bundle ${id}` },
      purchaseDate: '2026-01-01T00:00:00.000Z',
      quantity: 1,
      ...(status !== undefined && checkedAt !== undefined ? { keyStatus: status, keyCheckedAt: checkedAt } : {}),
      ...(review ? { keyReview: review } : {}),
    },
  ],
});

test('selectReminderRefreshOrders caps at 20 purchases and prioritizes oldest check first', () => {
  const now = Date.parse('2026-12-20T12:00:00.000Z');
  const items = [];
  for (let i = 1; i <= 25; i++) {
    const checked = new Date(now - (i + 3) * 3600_000).toISOString();
    items.push(makeItem(`p${i}`, ref(i), { status: 'unrevealed', checkedAt: checked }));
  }
  const selected = [...selectReminderRefreshOrders(items, {}, { now })];
  assert.equal(selected.length, REMINDER_REFRESH_LIMIT);
  assert.equal(selected[0], ref(25));
  assert.equal(selected[19], ref(6));
  assert.ok(!selected.includes(ref(1)));
  assert.ok(!selected.includes(ref(5)));
});

test('selectReminderRefreshOrders respects 2-hour cooldown from both keyCheckedAt and failed attempt timestamps', () => {
  const now = Date.parse('2026-12-20T12:00:00.000Z');
  const recentIso = new Date(now - REMINDER_REFRESH_COOLDOWN_MS + 60_000).toISOString();
  const oldIso = new Date(now - REMINDER_REFRESH_COOLDOWN_MS - 60_000).toISOString();
  const items = [
    makeItem('recent', ref(1), { status: 'unrevealed', checkedAt: recentIso }),
    makeItem('attempted', ref(2), { status: 'unrevealed', checkedAt: oldIso }),
    makeItem('eligible', ref(3), { status: 'unrevealed', checkedAt: oldIso }),
  ];
  const attempts = { [ref(2)]: now - 30 * 60_000 };
  const selected = selectReminderRefreshOrders(items, attempts, { now });
  assert.deepEqual([...selected], [ref(3)]);
});

test('selectReminderRefreshOrders skips dismissed, active snoozed, unknown, and legacy reminders; includes expired snoozes', () => {
  const now = Date.parse('2026-12-20T12:00:00.000Z');
  const oldIso = new Date(now - 24 * 3600_000).toISOString();
  const items = [
    makeItem('dismissed', ref(1), { status: 'unrevealed', checkedAt: oldIso, review: { action: 'dismissed', basis: 'unrevealed', updatedAt: oldIso } }),
    makeItem('snoozed', ref(2), { status: 'unrevealed', checkedAt: oldIso, review: { action: 'snoozed', basis: 'unrevealed', until: new Date(now + 3600_000).toISOString(), updatedAt: oldIso } }),
    makeItem('expired-snooze', ref(3), { status: 'unrevealed', checkedAt: oldIso, review: { action: 'snoozed', basis: 'unrevealed', until: new Date(now - 3600_000).toISOString(), updatedAt: oldIso } }),
    makeItem('unknown', ref(4), { status: 'unknown', checkedAt: oldIso }),
    makeItem('no-ref', undefined, { status: 'unrevealed', checkedAt: oldIso }),
    makeItem('active', ref(5), { status: 'unrevealed', checkedAt: oldIso }),
  ];
  const selected = selectReminderRefreshOrders(items, {}, { now });
  assert.deepEqual([...selected], [ref(3), ref(5)]);
});

test('mergeReminderRefreshAttempts isolates accounts and prunes resolved purchases', () => {
  const now = Date.parse('2026-12-20T12:00:00.000Z');
  const initial = {
    'account-a': { [ref(1)]: now - 5000, [ref(2)]: now - 4000 },
    'account-b': { [ref(9)]: now - 1000 },
  };
  const next = mergeReminderRefreshAttempts(initial, 'account-a', [ref(3)], new Set([ref(2), ref(3)]), now);
  assert.deepEqual(next['account-b'], { [ref(9)]: now - 1000 });
  assert.deepEqual(next['account-a'], { [ref(2)]: now - 4000, [ref(3)]: now });
});

test('mergeLibraryItems updates unrevealed to unknown on newer observation and keeps unrevealed on missing evidence', () => {
  const t1 = '2026-12-10T00:00:00.000Z';
  const t2 = '2026-12-20T00:00:00.000Z';
  const review = { action: 'snoozed', basis: 'unrevealed', until: '2026-12-25T00:00:00.000Z', updatedAt: t1 };
  const initial = makeItem('game-001', ref(1), { status: 'unrevealed', checkedAt: t1, review });

  // Negative control: missing/ambiguous evidence must NOT clear unrevealed status.
  const ambiguous = makeItem('game-001', ref(1), { status: undefined, checkedAt: undefined });
  const afterAmbiguous = mergeLibraryItems([initial, ambiguous]);
  assert.equal(afterAmbiguous[0].purchaseOrigins[0].keyStatus, 'unrevealed');
  assert.equal(afterAmbiguous[0].purchaseOrigins[0].keyCheckedAt, t1);

  // Newer revealed observation updates status to unknown (never claims Steam activation) and preserves review history.
  const revealed = makeItem('game-001', ref(1), { status: 'unknown', checkedAt: t2 });
  const afterRevealed = mergeLibraryItems([initial, revealed]);
  assert.equal(afterRevealed[0].purchaseOrigins[0].keyStatus, 'unknown');
  assert.equal(afterRevealed[0].purchaseOrigins[0].keyCheckedAt, t2);
  assert.equal(afterRevealed[0].purchaseOrigins[0].keyReview.action, 'snoozed');
  const reminders = localKeyReminders(afterRevealed, Date.parse(t2));
  assert.equal(reminders[0].status, 'unknown');
});

test('mergeRestoreState preserves identical items regardless of externalIds property order', () => {
  const baseA = { ...makeItem('game-001', ref(1), { status: 'unrevealed', checkedAt: '2026-12-01T00:00:00.000Z' }), externalIds: { isbn: '9781234567890', steamAppId: '620' } };
  const baseB = { ...makeItem('game-001', ref(1), { status: 'unrevealed', checkedAt: '2026-12-01T00:00:00.000Z' }), externalIds: { steamAppId: '620', isbn: '9781234567890' } };
  const current = { fanaticalAccountId: 'acct-1', fanaticalProfileLabel: 'Personal', fanaticalLibraryItems: [baseA], fanaticalHistoricalItems: [], fanaticalProfileArchives: [], fanaticalWishlistItems: [], mediaTypeOverrides: {}, rejectedPurchaseItems: [] };
  const restored = { ...current, fanaticalLibraryItems: [baseB] };
  const merged = mergeRestoreState(current, restored);
  assert.equal(merged.fanaticalLibraryItems.length, 1);
  assert.deepEqual(merged.fanaticalLibraryItems[0].externalIds, { steamAppId: '620', isbn: '9781234567890' });
});

import assert from 'node:assert/strict';
import test from 'node:test';

import {
  nextSellerHandoffAt,
  sellerHandoffRotation,
} from '../modules/n8n-integration/src/seller-handoff-rotation.js';

test('AGT-RR-01 commercial calendar opens Saturday and skips Sunday and holidays', () => {
  const dates = [
    ['2026-12-07T11:59:59.999Z', '2026-12-07T12:00:00.000Z'],
    ['2026-12-07T15:00:00.000Z', '2026-12-07T15:00:00.000Z'],
    ['2026-12-04T20:59:59.999Z', '2026-12-04T20:59:59.999Z'],
    ['2026-12-04T21:00:00.000Z', '2026-12-05T12:00:00.000Z'],
    ['2026-12-05T15:00:00.000Z', '2026-12-07T12:00:00.000Z'],
    ['2026-12-25T13:00:00.000Z', '2026-12-26T12:00:00.000Z'],
    ['2027-02-08T13:00:00.000Z', '2027-02-10T12:00:00.000Z'],
  ];
  for (const [at, opens] of dates) {
    assert.equal(nextSellerHandoffAt(new Date(at)).toISOString(), opens);
  }
});

test('AGT-RR-01 accepts three distinct opaque IDs in order', () => {
  assert.deepEqual(sellerHandoffRotation({}), []);
  assert.deepEqual(
    sellerHandoffRotation({ N8N_HANDOFF_SELLER_IDS: 'user-z, user-a, user-b' }),
    ['user-z', 'user-a', 'user-b'],
  );
  for (const value of [
    'user-a,user-b',
    'user-a,user-a,user-b',
    'user-a,user-b,invalid id',
  ]) {
    assert.throws(
      () => sellerHandoffRotation({ N8N_HANDOFF_SELLER_IDS: value }),
      TypeError,
    );
  }
});

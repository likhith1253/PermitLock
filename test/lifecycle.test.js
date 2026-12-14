import test from 'node:test';
import assert from 'node:assert/strict';
import * as life from '../src/core/lifecycle.js';

test('a pull cancels a pending handover', () => {
  let p = { key: 'P', status: 'active', signedOnBy: 'a', signedOnByName: 'A', approvedBy: 'z', audit: [] };
  p = life.offerHandover(p, { by: 'a', to: 'b', toName: 'B', note: 'n', now: 'x' });
  p = life.suspend(p, 'y', 'conflict');
  assert.equal(p.handoverTo, null);
});

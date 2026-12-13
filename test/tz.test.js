import { test } from 'node:test';
import assert from 'node:assert/strict';
import { toZoneInput, fromZoneInput, sameDayIn } from '../static/app/src/tz.js';

test('site timezone: wall time round-trips, including across a DST change', () => {
  // London summer (UTC+1) and winter (UTC+0), Kolkata (UTC+5:30, no DST).
  assert.equal(toZoneInput('2026-07-01T09:00:00.000Z', 'Europe/London'), '2026-07-01T10:00');
  assert.equal(fromZoneInput('2026-07-01T10:00', 'Europe/London'), '2026-07-01T09:00:00.000Z');
  assert.equal(fromZoneInput('2026-12-15T10:00', 'Europe/London'), '2026-12-15T10:00:00.000Z');
  assert.equal(fromZoneInput('2026-12-15T10:00', 'Asia/Kolkata'), '2026-12-15T04:30:00.000Z');
  // The morning after the clocks go back in London (25 Oct 2026).
  assert.equal(fromZoneInput('2026-10-26T07:00', 'Europe/London'), '2026-10-26T07:00:00.000Z');
  assert.equal(fromZoneInput('2026-10-24T07:00', 'Europe/London'), '2026-10-24T06:00:00.000Z');
  for (const iso of ['2026-03-29T00:30:00.000Z', '2026-12-31T23:59:00.000Z']) {
    assert.equal(fromZoneInput(toZoneInput(iso, 'America/New_York'), 'America/New_York'), iso);
  }
  assert.equal(sameDayIn('2026-12-15T23:30:00Z', '2026-12-16T00:10:00Z', 'Asia/Kolkata'), true);
  assert.equal(sameDayIn('2026-12-15T23:30:00Z', '2026-12-16T00:10:00Z', 'Europe/London'), false);
});

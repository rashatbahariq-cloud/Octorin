import { test } from 'node:test';
import assert from 'node:assert/strict';
import { dayIn } from '../src/server/config.ts';

// Regression: "today" must be the business-day in Asia/Baghdad (UTC+3, no DST), not the UTC date.
// Computed in UTC, the dashboard/report default range ended "yesterday" between 00:00 and 03:00 local time and hid new transactions.
test('dayIn: business day boundary is local midnight in Asia/Baghdad', () => {
  const tz = 'Asia/Baghdad';
  assert.equal(dayIn(tz, 0, Date.parse('2026-12-05T20:59:59Z')), '2026-12-05');
  assert.equal(dayIn(tz, 0, Date.parse('2026-12-05T21:00:00Z')), '2026-12-06'); // 00:00 local
  assert.equal(dayIn(tz, 0, Date.parse('2026-12-06T02:59:59Z')), '2026-12-06'); // 05:59 local
  assert.equal(dayIn('UTC', 0, Date.parse('2026-12-05T21:00:00Z')), '2026-12-05');
});

test('dayIn: relative offsets and month/year boundaries', () => {
  const tz = 'Asia/Baghdad';
  assert.equal(dayIn(tz, -13, Date.parse('2026-12-05T21:00:00Z')), '2026-11-23');
  assert.equal(dayIn(tz, 0, Date.parse('2026-12-31T21:30:00Z')), '2027-01-01');
  assert.equal(dayIn(tz, -30, Date.parse('2027-01-10T12:00:00Z')), '2026-12-11');
});

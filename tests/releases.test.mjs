import { test, beforeEach, after } from 'node:test';
import assert from 'node:assert/strict';
import { normalize } from '../js/schema.js';
import {
  countdown, daysFromToday, isUpcoming, outRecently, preorderOpen, preorderWindow, releaseKey, setClock,
} from '../js/releases.js';
import { parseRelease } from '../js/schema.js';

// Every test runs on Saturday 28 November 2026 (local time).
beforeEach(() => setClock(() => new Date(2026, 10, 28, 15, 0)));
after(() => setClock(null));

const item = (fields) => normalize({ name: 'Test', status: 'Wanted', ...fields });
const r = (s) => parseRelease(s);

test('isUpcoming: full dates from today on', () => {
  assert.equal(isUpcoming(item({ release_date: '2026-11-28' })), true, 'out today still counts');
  assert.equal(isUpcoming(item({ release_date: '2026-11-29' })), true);
  assert.equal(isUpcoming(item({ release_date: '2026-11-27' })), false);
  assert.equal(isUpcoming(item({ release_date: '2027-01-05' })), true);
});

test('isUpcoming: a month alone counts for the whole of that month', () => {
  assert.equal(isUpcoming(item({ release_date: '2026-11' })), true);
  assert.equal(isUpcoming(item({ release_date: '2026-12' })), true);
  assert.equal(isUpcoming(item({ release_date: '2026-10' })), false);
});

test('isUpcoming: a year alone counts if later, or this year and preordered', () => {
  assert.equal(isUpcoming(item({ release_year: 2027 })), true);
  assert.equal(isUpcoming(item({ release_year: 2026 })), false);
  assert.equal(isUpcoming(item({ release_year: 2026, status: 'Preordered' })), true);
  assert.equal(isUpcoming(item({ release_year: 2025 })), false);
  assert.equal(isUpcoming(item({})), false, 'no date at all');
});

test('countdown wording', () => {
  assert.equal(countdown(r('2026-11-28')), 'Out today');
  assert.equal(countdown(r('2026-11-29')), 'Tomorrow');
  assert.equal(countdown(r('2026-12-12')), 'in 14 days');
  assert.equal(countdown(r('2027-03-14')), 'in 4 months', 'far days switch to months');
  assert.equal(countdown(r('2026-11')), 'This month');
  assert.equal(countdown(r('2026-12')), 'Next month');
  assert.equal(countdown(r('2027-06')), 'in 7 months');
  assert.equal(countdown(r('2027')), 'Next year');
  assert.equal(countdown(r('2029')), 'in 2029');
});

test('daysFromToday counts across months and years', () => {
  assert.equal(daysFromToday(r('2026-12-01')), 3);
  assert.equal(daysFromToday(r('2026-11-20')), -8);
  assert.equal(daysFromToday(r('2027-11-28')), 365);
});

test('outRecently: released in the last 30 days and not bought', () => {
  assert.equal(outRecently(item({ release_date: '2026-11-14' })), true);
  assert.equal(outRecently(item({ release_date: '2026-10-29' })), true, '30 days ago');
  assert.equal(outRecently(item({ release_date: '2026-10-28' })), false, '31 days ago');
  assert.equal(outRecently(item({ release_date: '2026-11-28' })), false, 'today is upcoming, not out');
  assert.equal(outRecently(item({ release_date: '2026-10' })), true, 'last month');
  assert.equal(outRecently(item({ release_date: '2026-09' })), false);
  assert.equal(outRecently(item({ release_date: '2026-11-14', status: 'Owned' })), false);
  assert.equal(outRecently(item({ release_date: '2026-11-14', status: 'Preordered' })), false);
});

test('preorder windows: only for things still wanted, only full dates', () => {
  assert.deepEqual(preorderWindow(item({ preorder_closes: '2026-12-02' })).days, 4);
  assert.equal(preorderOpen(item({ preorder_closes: '2026-11-28' })), true, 'last day is still open');
  assert.equal(preorderOpen(item({ preorder_closes: '2026-11-27' })), false);
  assert.equal(preorderWindow(item({ preorder_closes: '2026-11-27' })).days, -1, 'closed windows still known');
  assert.equal(preorderWindow(item({ preorder_closes: '2026-12-02', status: 'Preordered' })), null);
  assert.equal(preorderWindow(item({ preorder_closes: '2026-12' })), null, 'a month is not a deadline');
  assert.equal(preorderWindow(item({})), null);
});

test('releaseKey sorts unknown months and days after known ones', () => {
  const keys = ['2027', '2027-12', '2027-12-31', '2027-01-01', '2026'].map((s) => releaseKey(r(s)));
  const sorted = [...keys].sort((a, b) => a - b);
  assert.deepEqual(sorted, [releaseKey(r('2026')), releaseKey(r('2027-01-01')), releaseKey(r('2027-12-31')),
    releaseKey(r('2027-12')), releaseKey(r('2027'))]);
  assert.equal(releaseKey(null), '');
});

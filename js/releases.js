// Release dates and preorder windows: what's coming up, what just came out, what closes soon.
// A release is { y, m, d, precision } from releaseInfo() in schema.js; m and d are 0 when unknown.
// No page code here, so the tests (tests/) can run it in Node.

import { parseRelease, releaseInfo } from './schema.js';

// "Now", swappable so tests can pretend it's any day.
let clock = () => new Date();
export function setClock(fn) { clock = fn || (() => new Date()); }

export function localToday() {
  const d = clock();
  return { y: d.getFullYear(), m: d.getMonth() + 1, d: d.getDate() };
}

export const MONTH_NAMES = [...Array(12)].map((_, i) =>
  new Date(Date.UTC(2000, i, 1)).toLocaleDateString(undefined, { month: 'long', timeZone: 'UTC' }));
export const MONTH_SHORT = [...Array(12)].map((_, i) =>
  new Date(Date.UTC(2000, i, 1)).toLocaleDateString(undefined, { month: 'short', timeZone: 'UTC' }));

export function fmtRelease(r) {
  if (!r) return '';
  if (r.precision === 'year') return String(r.y);
  const opts = r.precision === 'day' ? { day: 'numeric', month: 'short', year: 'numeric' } : { month: 'short', year: 'numeric' };
  return new Date(Date.UTC(r.y, r.m - 1, r.d || 1)).toLocaleDateString(undefined, { ...opts, timeZone: 'UTC' });
}

// Sorts by date; within a year, "month unknown" comes after December (and "day unknown" after the 31st).
export const releaseKey = (r) => (r ? r.y * 10000 + (r.m || 13) * 100 + (r.d || 32) : '');

// Not out yet. This month counts when the day isn't known; a year alone counts when it's a later
// year, or this year and preordered.
export function isUpcoming(item, r = releaseInfo(item)) {
  if (!r) return false;
  const t = localToday();
  if (r.y !== t.y) return r.y > t.y;
  if (r.precision === 'year') return item.status === 'Preordered';
  if (r.m !== t.m) return r.m > t.m;
  return r.precision === 'month' || r.d >= t.d;
}

// Days from today to a full date (negative = in the past).
export function daysFromToday(r) {
  const t = localToday();
  return Math.round((Date.UTC(r.y, r.m - 1, r.d) - Date.UTC(t.y, t.m - 1, t.d)) / 864e5);
}

export function countdown(r) {
  const t = localToday();
  if (r.precision === 'day') {
    const days = daysFromToday(r);
    if (days === 0) return 'Out today';
    if (days === 1) return 'Tomorrow';
    if (days < 45) return `in ${days} days`;
  }
  if (r.precision !== 'year') {
    const months = (r.y - t.y) * 12 + r.m - t.m;
    return months === 0 ? 'This month' : months === 1 ? 'Next month' : `in ${months} months`;
  }
  return r.y === t.y ? 'This year' : r.y === t.y + 1 ? 'Next year' : `in ${r.y}`;
}

// Not bought, not given up on: the only items a preorder deadline or "out now" nudge applies to.
export const STILL_WANTED = new Set(['Wanted', 'Hunting']);

// Came out in the last 30 days (or last month, when only the month is known), still not bought.
export function outRecently(item, r = releaseInfo(item)) {
  if (!r || !STILL_WANTED.has(item.status)) return false;
  if (r.precision === 'day') { const d = daysFromToday(r); return d < 0 && d >= -30; }
  if (r.precision === 'month') { const t = localToday(); return (t.y - r.y) * 12 + t.m - r.m === 1; }
  return false;
}

// The preorder window of a limited run: { r, days } while it matters, else null.
export function preorderWindow(item) {
  if (!STILL_WANTED.has(item.status)) return null;
  const r = parseRelease(item.preorder_closes);
  return r?.precision === 'day' ? { r, days: daysFromToday(r) } : null;
}
export const preorderOpen = (item) => (preorderWindow(item)?.days ?? -1) >= 0;

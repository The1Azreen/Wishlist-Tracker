import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { COLUMNS, newItem, normalize } from '../js/schema.js';
import { setClock } from '../js/releases.js';
import { buildCalendar, calendarEvents, icsFold, icsText } from '../js/calendar.js';
import { parseCsv, toCsv } from '../js/csv.js';

before(() => setClock(() => new Date(2026, 10, 28, 15, 0)));
after(() => setClock(null));

const item = (fields) => normalize(newItem({ status: 'Wanted', ...fields }));
const field = (lines, key) => lines.find((l) => l.startsWith(`${key}:`) || l.startsWith(`${key};`));

test('calendar: a release day, a release month and a preorder deadline', () => {
  const events = calendarEvents([
    item({ id: 'day', name: 'Day Game', format: 'PS5', release_date: '2026-12-12', status: 'Preordered', paid_price: 89, currency: 'SGD' }),
    item({ id: 'month', name: 'Month Fig', release_date: '2027-03' }),
    item({ id: 'po', name: 'LRG Game', format: 'Switch', preorder_closes: '2026-12-02', target_price: 55, link: 'https://example.com/x' }),
  ], 'SGD');
  assert.equal(events.length, 3);
  const [day, month, po] = events;
  assert.equal(field(day, 'UID'), 'UID:day-release@wishlist-tracker');
  assert.equal(field(day, 'DTSTART'), 'DTSTART;VALUE=DATE:20261212');
  assert.equal(field(day, 'DTEND'), 'DTEND;VALUE=DATE:20261213');
  assert.equal(field(day, 'SUMMARY'), 'SUMMARY:📦 Out today: Day Game (PS5)');
  assert.match(field(day, 'DESCRIPTION'), /Price: SGD 89/);
  assert.ok(day.includes('TRIGGER:-P1D'));

  assert.equal(field(month, 'DTSTART'), 'DTSTART;VALUE=DATE:20270301', 'a month alone goes on the 1st');
  assert.match(field(month, 'SUMMARY'), /Due this month/);
  assert.ok(!month.includes('BEGIN:VALARM'));

  assert.equal(field(po, 'UID'), 'UID:po-preorder@wishlist-tracker');
  assert.equal(field(po, 'DTSTART'), 'DTSTART;VALUE=DATE:20261202');
  assert.ok(po.includes('TRIGGER:-P3D') && po.includes('TRIGGER:-P1D'));
  assert.equal(field(po, 'URL'), 'URL:https://example.com/x');
  assert.match(field(po, 'DESCRIPTION'), /Price: SGD 55/, 'falls back to the default currency');
});

test('calendar leaves out owned, dropped, past, year-only and closed items', () => {
  const events = calendarEvents([
    item({ release_date: '2026-12-12', status: 'Owned' }),
    item({ release_date: '2026-12-12', status: 'Dropped' }),
    item({ release_date: '2026-11-01' }),
    item({ release_year: 2027 }),
    item({ preorder_closes: '2026-11-01' }),
  ]);
  assert.equal(events.length, 0);
  assert.equal(buildCalendar([]), null);
});

test('calendar month-end: an event on 31 Dec ends on 1 Jan', () => {
  const [ev] = calendarEvents([item({ name: 'NYE', release_date: '2026-12-31' })]);
  assert.equal(field(ev, 'DTEND'), 'DTEND;VALUE=DATE:20270101');
});

test('calendar file is wrapped, uses CRLF and folds long lines', () => {
  const cal = buildCalendar([item({ name: 'A very long name '.repeat(8), release_date: '2026-12-12' })]);
  assert.equal(cal.count, 1);
  assert.ok(cal.text.startsWith('BEGIN:VCALENDAR\r\n'));
  assert.ok(cal.text.endsWith('END:VCALENDAR\r\n'));
  const enc = new TextEncoder();
  for (const line of cal.text.split('\r\n')) assert.ok(enc.encode(line).length <= 75, `too long: ${line}`);
});

test('icsText escapes; icsFold never splits a character', () => {
  assert.equal(icsText('a,b;c\\d\ne'), 'a\\,b\\;c\\\\d\\ne');
  const folded = icsFold('SUMMARY:' + '📦'.repeat(40));
  const enc = new TextEncoder();
  for (const part of folded.split('\r\n')) assert.ok(enc.encode(part).length <= 75);
  assert.equal(folded.split('\r\n').map((p, i) => (i ? p.slice(1) : p)).join(''), 'SUMMARY:' + '📦'.repeat(40));
});

test('CSV round trip keeps commas, quotes, line breaks and every column', () => {
  const items = [
    item({ name: 'Persona 3, "FES"', notes: 'line 1\nline 2', price_log: '2026-11-12 | SGD 45 | Carousell, used\n2026-11-20 | SGD 52 | eBay' }),
    item({ name: 'Plain', target_price: 30 }),
  ];
  const text = '﻿' + toCsv(items);
  const back = parseCsv(text);
  assert.equal(back.length, 2);
  assert.deepEqual(Object.keys(back[0]), COLUMNS, 'header survives, BOM stripped');
  assert.equal(back[0].name, 'Persona 3, "FES"');
  assert.equal(back[0].notes, 'line 1\nline 2');
  assert.equal(back[0].price_log, items[0].price_log);
  assert.equal(normalize(back[1]).target_price, 30);
});

test('parseCsv skips blank rows and tolerates short rows', () => {
  assert.deepEqual(parseCsv('name,status\r\n\r\nA,Owned\nB\n'), [
    { name: 'A', status: 'Owned' },
    { name: 'B', status: '' },
  ]);
});

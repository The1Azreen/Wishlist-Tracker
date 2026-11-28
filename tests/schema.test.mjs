// Run all tests with:  node --test tests/
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  findSimilar, formatPriceLog, lowestSeen, nameKey, newItem, normalize, parsePriceLog, parseRelease, releaseInfo,
} from '../js/schema.js';

const day = (y, m, d) => ({ y, m, d, precision: 'day' });

test('parseRelease reads years, months and days in common forms', () => {
  assert.deepEqual(parseRelease('2027'), { y: 2027, m: 0, d: 0, precision: 'year' });
  assert.deepEqual(parseRelease(2015), { y: 2015, m: 0, d: 0, precision: 'year' });
  assert.deepEqual(parseRelease('2027-03'), { y: 2027, m: 3, d: 0, precision: 'month' });
  assert.deepEqual(parseRelease('Mar 2027'), { y: 2027, m: 3, d: 0, precision: 'month' });
  assert.deepEqual(parseRelease('March, 2027'), { y: 2027, m: 3, d: 0, precision: 'month' });
  for (const s of ['2027-03-14', '2027/3/14', '14 March 2027', 'March 14, 2027', '14th Mar 2027', '14/03/2027', '3/14/2027']) {
    assert.deepEqual(parseRelease(s), day(2027, 3, 14), s);
  }
});

test('parseRelease reads an ambiguous dd/mm/yyyy day first', () => {
  assert.deepEqual(parseRelease('05/04/2027'), day(2027, 4, 5));
  assert.deepEqual(parseRelease('31/12/2026'), day(2026, 12, 31));
});

test('parseRelease rejects what is not a real date', () => {
  for (const s of ['', '   ', 'soon', 'TBA', '2027-13', '2027-02-30', '13/13/2027', '1850', 'Smarch 2027']) {
    assert.equal(parseRelease(s), null, JSON.stringify(s));
  }
  assert.deepEqual(parseRelease('2028-02-29'), day(2028, 2, 29)); // leap year
  assert.equal(parseRelease('2027-02-29'), null);
});

test('normalize keeps a year alone in release_year and tidies dates', () => {
  const a = normalize({ name: 'A', release_date: '2027' });
  assert.equal(a.release_year, 2027);
  assert.equal(a.release_date, '');

  const b = normalize({ name: 'B', release_date: 'Mar 2027', release_year: 2020 });
  assert.equal(b.release_year, 2027, 'the date wins over an old year');
  assert.equal(b.release_date, '2027-03');

  const c = normalize({ name: 'C', release_date: '14/03/2027', preorder_closes: '1 Dec 2026' });
  assert.equal(c.release_date, '2027-03-14');
  assert.equal(c.preorder_closes, '2026-12-01');

  const d = normalize({ name: 'D', release_date: 'sometime', release_year: '2019' });
  assert.equal(d.release_date, 'sometime', 'text it cannot read is kept, not lost');
  assert.deepEqual(releaseInfo(d), { y: 2019, m: 0, d: 0, precision: 'year' });
});

test('normalize turns numbers into numbers and fills id and status', () => {
  const it = normalize({ name: ' X ', target_price: 'S$45.50', paid_price: '', release_year: '' });
  assert.equal(it.name, 'X');
  assert.equal(it.target_price, 45.5);
  assert.equal(it.paid_price, '');
  assert.equal(it.status, 'Wanted');
  assert.ok(it.id);
});

test('nameKey ignores case, accents, spaces and punctuation', () => {
  assert.equal(nameKey('Persona 3: FES'), nameKey('persona 3 fes'));
  assert.equal(nameKey('Pokémon'), nameKey('Pokemon'));
  assert.equal(nameKey('ペルソナ3'), 'ペルソナ3');
  assert.notEqual(nameKey('Persona 3'), nameKey('Persona 4'));
});

test('findSimilar splits likely duplicates from other formats', () => {
  const items = [
    newItem({ id: 'ps4', name: 'Astebreed', category: 'Game', format: 'PS4' }),
    newItem({ id: 'sw', name: 'Astebreed', category: 'Game', format: 'Switch' }),
    newItem({ id: 'ost', name: 'ASTEBREED', category: 'CD', format: 'Soundtrack' }),
    newItem({ id: 'nope', name: 'Astebreed 2', category: 'Game', format: 'PS4' }),
  ];
  const r = findSimilar(items, { name: 'astebreed', category: 'Game', format: 'ps4' });
  assert.deepEqual(r.same.map((i) => i.id), ['ps4']);
  assert.deepEqual(r.other.map((i) => i.id).sort(), ['ost', 'sw']);

  const blank = findSimilar(items, { name: 'Astebreed', category: 'Game', format: '' });
  assert.deepEqual(blank.same.map((i) => i.id).sort(), ['ps4', 'sw'], 'no format yet: every game of that name');

  const self = findSimilar(items, { id: 'ps4', name: 'Astebreed', category: 'Game', format: 'PS4' });
  assert.equal(self.same.length, 0, 'an item is not a duplicate of itself');
  assert.equal(findSimilar(items, { name: 'A', category: 'Game' }).same.length, 0, 'too short to compare');
});

test('price log reads, sorts newest first and writes back', () => {
  const text = '2026-11-12 | SGD 45 | Carousell, used\n\n2026-11-20 | 52.50 | eBay | sealed\nrubbish line\n | JPY 4,800 |';
  const log = parsePriceLog(text);
  assert.deepEqual(log, [
    { date: '2026-11-20', price: 52.5, currency: '', where: 'eBay | sealed' },
    { date: '2026-11-12', price: 45, currency: 'SGD', where: 'Carousell, used' },
    { date: '', price: 4800, currency: 'JPY', where: '' },
  ]);
  assert.deepEqual(parsePriceLog(formatPriceLog(log)), log, 'round trip');
  assert.equal(formatPriceLog([{ date: '', price: 10, currency: 'SGD', where: '' }]), ' | SGD 10');
  assert.deepEqual(parsePriceLog('2026-01-01 | 30 USD'), [{ date: '2026-01-01', price: 30, currency: 'USD', where: '' }]);
});

test('lowestSeen picks the cheapest in the item\'s currency', () => {
  const item = { currency: 'SGD', price_log: '2026-11-01 | SGD 60 | A\n2026-11-02 | 40 | B\n2026-11-03 | JPY 1000 | C' };
  const low = lowestSeen(item);
  assert.equal(low.price, 40);
  assert.equal(low.currency, 'SGD');
  assert.equal(low.where, 'B');
  assert.equal(low.count, 3);
  assert.equal(lowestSeen({ currency: 'SGD', price_log: '2026-11-03 | JPY 1000 | C' }).currency, 'JPY');
  assert.equal(lowestSeen({ price_log: '' }), null);
});

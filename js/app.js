// Wishlist Tracker: the page. Renders the list, filters, stats and the add/edit dialog, and hands
// every change to the Store (js/store.js), which saves it to this browser or your Google Sheet.

import { CONFIG } from './config.js';
import {
  AVAILABILITY, CATEGORIES, CATEGORY_NAMES, PHYSICAL_PUBLISHERS, COLUMNS, CONDITIONS, OPEN_STATUSES, PRIORITIES, PRIORITY_RANK, STATUSES,
  categoryOf, findSimilar, formatPriceLog, huntLinks, lowestSeen, newItem, normalize, parsePriceLog, parseRelease, platformColor,
  releaseInfo, safeUrl,
} from './schema.js';
import { Store } from './store.js';
import * as google from './google.js';
import { createBackup } from './backup.js';
import { loadSeed, markSeeded, seedPlan } from './seed.js';
import {
  MONTH_NAMES, MONTH_SHORT, countdown, fmtRelease, isUpcoming, localToday, outRecently, preorderOpen, preorderWindow, releaseKey,
} from './releases.js';
import { buildCalendar } from './calendar.js';
import { parseCsv, toCsv } from './csv.js';

const $ = (sel, el = document) => el.querySelector(sel);
const $$ = (sel, el = document) => [...el.querySelectorAll(sel)];
const ESC = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ESC[c]);
const today = () => new Date().toISOString().slice(0, 10);
const icon = (cat) => `assets/icons/${(CATEGORIES[cat] || CATEGORIES.Other).icon}.svg`;
const statusClass = (s) => `st-${String(s || 'Wanted').toLowerCase()}`;

// ---- Preferences (filters, view) remembered in this browser ----
const PREFS_KEY = 'wishlist.prefs';
const prefs = {
  category: 'All', status: 'open', priority: '', availability: '', group: 'year', sort: 'priority', view: 'cards', q: '',
  mode: 'list', relTab: 'upcoming', // mode: 'list' (the wishlist) or 'releases' (the release calendar)
  currency: CONFIG.defaultCurrency,
  ...safeParse(localStorage.getItem(PREFS_KEY)),
};
function savePrefs() {
  const { q, ...rest } = prefs; // the search box isn't remembered
  localStorage.setItem(PREFS_KEY, JSON.stringify(rest));
}
function safeParse(s) { try { return JSON.parse(s) || {}; } catch { return {}; } }

const store = new Store();
// Automatic copy in the repo's backups/ folder, when started with run.bat (see js/backup.js).
const backup = createBackup({ getItems: () => store.items, toCsv: (items) => '﻿' + toCsv(items), onChange: () => renderSync() });

// ---------------------------------------------------------------------------------------------
// Release chips (the date logic itself is in js/releases.js)

function soonChip(item) {
  const r = releaseInfo(item);
  if (outRecently(item, r)) return `<span class="chip out" title="Came out ${esc(fmtRelease(r))}">✨ Out now</span>`;
  if (item.status === 'Dropped' || !isUpcoming(item, r)) return ''; // no countdown for something you've given up on
  return `<span class="chip soon" title="Releases ${esc(fmtRelease(r))}">⏳ ${esc(countdown(r))}</span>`;
}

function preorderChip(item) {
  const p = preorderWindow(item);
  if (!p || p.days < -14) return ''; // a closed window stops mattering after two weeks
  const when = esc(fmtRelease(p.r));
  if (p.days < 0) return `<span class="chip closed" title="Preorders closed ${when}">Preorders closed</span>`;
  const left = p.days === 0 ? 'last day' : `${p.days} day${p.days === 1 ? '' : 's'} left`;
  return `<span class="chip closing${p.days <= 7 ? ' urgent' : ''}" title="Preorders close ${when}">⚠ Preorder: ${left}</span>`;
}

// What a group costs: the price paid, or the target price if not bought yet (Dropped left out).
function costTotal(list) {
  const rows = list.filter((i) => i.status !== 'Dropped')
    .map((i) => ({ currency: i.currency, cost: i.paid_price !== '' ? i.paid_price : i.target_price }));
  const s = sumByCurrency(rows, 'cost');
  return s === '-' ? '' : s;
}

// ---------------------------------------------------------------------------------------------
// Filtering, sorting, grouping

function matchesSearch(item, q) {
  if (!q) return true;
  const hay = [item.name, item.series, item.maker, item.physical_publisher, item.format, item.edition, item.region, item.notes,
    item.where, item.category, item.status, item.availability, availShort(item), item.release_year, item.release_date,
    fmtRelease(releaseInfo(item))].join(' ').toLowerCase();
  return q.toLowerCase().split(/\s+/).every((w) => hay.includes(w));
}

function passesStatus(item) {
  return prefs.status === 'all' || OPEN_STATUSES.has(item.status);
}

function visibleItems() {
  return store.items.filter((it) =>
    (prefs.category === 'All' || it.category === prefs.category)
    && passesStatus(it)
    && (!prefs.priority || it.priority === prefs.priority)
    && (!prefs.availability || it.availability === prefs.availability)
    && matchesSearch(it, prefs.q));
}

const byName = (a, b) => a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: 'base' });
const emptyLast = (a, b, f) => (a === '' ? 1 : 0) - (b === '' ? 1 : 0) || f();
const SORTS = {
  priority: (a, b) => (PRIORITY_RANK[a.priority] ?? 3) - (PRIORITY_RANK[b.priority] ?? 3) || byName(a, b),
  year: (a, b) => {
    const [ka, kb] = [releaseKey(releaseInfo(a)), releaseKey(releaseInfo(b))];
    return emptyLast(ka, kb, () => kb - ka) || byName(a, b);
  },
  name: byName,
  added: (a, b) => (b.added || '').localeCompare(a.added || '') || (b.updated || '').localeCompare(a.updated || ''),
  price: (a, b) => emptyLast(a.target_price, b.target_price, () => (b.target_price || 0) - (a.target_price || 0)) || byName(a, b),
};

const NONE = '\u0000'; // sorts "no value" groups last
const GROUPS = {
  year: { key: (i) => (releaseInfo(i) ? String(releaseInfo(i).y) : NONE), label: (k) => (k === NONE ? 'Year unknown' : k),
    order: (a, b) => (a === NONE) - (b === NONE) || Number(b) - Number(a) },
  category: { key: (i) => i.category || 'Other', label: (k) => k, ico: (k) => k,
    order: (a, b) => CATEGORY_NAMES.indexOf(a) - CATEGORY_NAMES.indexOf(b) },
  series: { key: (i) => i.series || NONE, label: (k) => (k === NONE ? 'No series' : k),
    order: (a, b) => (a === NONE) - (b === NONE) || a.localeCompare(b) },
  status: { key: (i) => i.status || 'Wanted', label: (k) => k,
    order: (a, b) => STATUSES.findIndex((s) => s.id === a) - STATUSES.findIndex((s) => s.id === b) },
  format: { key: (i) => i.format || NONE, label: (k) => (k === NONE ? 'No platform / format' : k),
    order: (a, b) => (a === NONE) - (b === NONE) || a.localeCompare(b) },
  availability: { key: (i) => i.availability || NONE, label: (k) => (k === NONE ? 'Not sure if in print' : k),
    order: (a, b) => (a === NONE) - (b === NONE) || AVAILABILITY.findIndex((x) => x.id === a) - AVAILABILITY.findIndex((x) => x.id === b) },
  none: { key: () => 'all', label: () => 'All items', order: () => 0 },
};

// ---------------------------------------------------------------------------------------------
// Rendering

function render() {
  renderTabs();
  renderGroups();
  renderStats();
  renderSeries();
  renderSync();
}

function renderTabs() {
  const pool = store.items.filter((it) => passesStatus(it) && matchesSearch(it, prefs.q));
  const count = (cat) => pool.filter((i) => cat === 'All' || i.category === cat).length;
  $('#cat-tabs').innerHTML = ['All', ...CATEGORY_NAMES].map((cat) => `
    <button class="button" role="tab" data-cat="${esc(cat)}" aria-selected="${prefs.category === cat}">
      ${cat === 'All' ? '' : `<img src="${icon(cat)}" alt="">`}${esc(cat)} <span class="n">${count(cat)}</span>
    </button>`).join('');
  renderRelTabs();
}

// ---- Releases: Upcoming, one tab per year (split into months), and items with no date ----

function releaseBuckets(items) {
  const upcoming = [], none = [], years = new Map();
  for (const it of items) {
    const r = releaseInfo(it);
    if (!r) { none.push(it); continue; }
    if (isUpcoming(it, r)) upcoming.push(it);
    if (!years.has(r.y)) years.set(r.y, []);
    years.get(r.y).push(it);
  }
  return { upcoming, none, years };
}

// The tab to show: the remembered one if it still has a place, else Upcoming.
function currentRelTab(b) {
  const t = String(prefs.relTab);
  return t === 'upcoming' || (t === 'none' && b.none.length) || b.years.has(Number(t)) ? t : 'upcoming';
}

function renderRelTabs() {
  const on = prefs.mode === 'releases';
  $('#rel-tabs').hidden = !on;
  for (const el of $$('[data-list-only]')) el.hidden = on;
  if (!on) return;
  const visible = visibleItems();
  const b = releaseBuckets(visible);
  const cur = currentRelTab(b);
  const closing = visible.filter(preorderOpen).length;
  const thisYear = localToday().y;
  const tab = (id, label, n, extra = '') => `
    <button class="button${extra}" role="tab" data-rel="${esc(id)}" aria-selected="${cur === String(id)}">${label} <span class="n">${n}</span></button>`;
  const warn = closing ? ` <span class="warn" title="${closing} preorder window${closing === 1 ? '' : 's'} still open">⚠${closing}</span>` : '';
  $('#rel-tabs').innerHTML = tab('upcoming', `⏳ Upcoming${warn}`, b.upcoming.length)
    + [...b.years.keys()].sort((x, y) => y - x)
      .map((y) => tab(y, String(y), b.years.get(y).length, y > thisYear ? ' future' : '')).join('')
    + (b.none.length ? tab('none', 'No date', b.none.length) : '');
}

const byRelease = (a, b) => releaseKey(releaseInfo(a)) - releaseKey(releaseInfo(b)) || byName(a, b);

function groupBody(list) {
  return prefs.view === 'list' ? listHtml(list) : `<div class="cards">${list.map(cardHtml).join('')}</div>`;
}

function renderReleases(host, items) {
  const b = releaseBuckets(items);
  const tab = currentRelTab(b);
  const windows = (groups) => groups.map(([id, title, list, order = byRelease]) =>
    windowHtml(title, 'calendar', groupBody(list.sort(order)), list.length, id, costTotal(list))).join('');

  if (tab === 'none') {
    host.innerHTML = windows([['rel-none', 'No release date', b.none]])
      + '<p class="hint rel-hint">Edit an item and fill in <b>Release date</b> (a day, a month or a year) to put it on the calendar.</p>';
    return;
  }

  if (tab === 'upcoming') {
    // First what needs doing now: preorder windows about to close, then releases you haven't bought.
    const closing = items.filter(preorderOpen);
    const recent = items.filter((i) => outRecently(i));
    const head = [];
    if (closing.length) {
      head.push(['rel-closing', '⚠ Preorders closing', closing,
        (x, y) => preorderWindow(x).days - preorderWindow(y).days || byName(x, y)]);
    }
    if (recent.length) head.push(['rel-out', '✨ Out now', recent]);
    if (!b.upcoming.length && !head.length) {
      host.innerHTML = windowHtml('Nothing coming up', 'calendar', `<div class="empty">
        <p>No upcoming releases${prefs.category !== 'All' ? ` in ${esc(prefs.category)}` : ''}.</p>
        <p class="hint">Give an item a release date in the future (a month like 2027-03 or a day like 2027-03-14) to see it here, with a countdown.</p>
      </div>`);
      return;
    }
    // One window per month, soonest first; "month not known yet" after that year's months.
    const months = new Map();
    for (const it of b.upcoming) {
      const r = releaseInfo(it);
      const k = r.m ? r.y * 100 + r.m : r.y * 100 + 13;
      if (!months.has(k)) months.set(k, []);
      months.get(k).push(it);
    }
    const total = costTotal(b.upcoming);
    const summary = `<div class="rel-total"><span>${b.upcoming.length ? `${b.upcoming.length} upcoming release${b.upcoming.length === 1 ? '' : 's'}${
      total ? ` · <b title="Price paid, or target price if not bought yet">${esc(total)}</b>` : ''}` : ''}</span>
      <button class="button small" data-act="export-ics" title="Release days and preorder deadlines as a calendar file">📅 Add to calendar</button></div>`;
    host.innerHTML = windows(head) + summary + windows([...months.keys()].sort((x, y) => x - y).map((k) => {
      const y = Math.floor(k / 100), m = k % 100;
      return [`rel-${k}`, m === 13 ? `${y} · month TBA` : `${MONTH_NAMES[m - 1]} ${y}`, months.get(k)];
    }));
    return;
  }

  // A year: a strip of its twelve months (jump to one), then a window per month that has items.
  const year = Number(tab);
  const months = new Map();
  for (const it of b.years.get(year)) {
    const m = releaseInfo(it).m || 13;
    if (!months.has(m)) months.set(m, []);
    months.get(m).push(it);
  }
  const t = localToday();
  const strip = `<nav class="month-strip" aria-label="Months of ${year}">${MONTH_SHORT.map((name, i) => {
    const n = months.get(i + 1)?.length || 0;
    const now = year === t.y && i + 1 === t.m ? ' now' : '';
    return `<button class="month${n ? '' : ' empty'}${now}" ${n ? `data-jump="rel-${year}-${i + 1}"` : 'disabled'}
      title="${esc(MONTH_NAMES[i])} ${year}: ${n} item${n === 1 ? '' : 's'}"><span>${esc(name)}</span><b>${n || '·'}</b></button>`;
  }).join('')}${months.has(13) ? `<button class="month tba" data-jump="rel-${year}-13" title="Month not known">
      <span>TBA</span><b>${months.get(13).length}</b></button>` : ''}</nav>`;
  host.innerHTML = strip + windows([...months.keys()].sort((x, y) => x - y).map((m) =>
    [`rel-${year}-${m}`, m === 13 ? `${year} · month TBA` : `${MONTH_NAMES[m - 1]} ${year}`, months.get(m)]));
}

function renderGroups() {
  const host = $('#groups');
  if (!store.items.length) {
    host.innerHTML = windowHtml('Nothing here yet', 'folder', `
      <div class="empty">
        <img src="assets/shared/icons/construction.svg" alt="">
        <p>Your wishlist is empty. Add the first thing you're hunting for.</p>
        <button class="button primary" data-act="add">+ Add item</button>
      </div>`);
    return;
  }
  const items = visibleItems().sort(SORTS[prefs.sort] || SORTS.priority);
  host.classList.toggle('flow', prefs.view !== 'list');
  if (!items.length) {
    host.innerHTML = windowHtml('No matches', 'folder', `
      <div class="empty">
        <p>Nothing matches these filters.</p>
        <button class="button" data-act="clear-filters">Clear filters</button>
      </div>`);
    return;
  }
  if (prefs.mode === 'releases') { renderReleases(host, items); return; }
  const g = GROUPS[prefs.group] || GROUPS.year;
  const groups = new Map();
  for (const it of items) {
    const k = g.key(it);
    if (!groups.has(k)) groups.set(k, []);
    groups.get(k).push(it);
  }
  host.innerHTML = [...groups.keys()].sort(g.order).map((k) => {
    const list = groups.get(k);
    return windowHtml(g.label(k), g.ico ? g.ico(k) : 'folder', groupBody(list), list.length);
  }).join('');
}

function windowHtml(title, ico, body, count, id, note) {
  // --n sets a window's width in the card flow; a price in a one-item window's title needs more room.
  const n = count ? Math.min(count, 4) + (note && count === 1 ? 0.6 : 0) : 0;
  return `<section${id ? ` id="${esc(id)}"` : ''}${n ? ` style="--n:${n}"` : ''}><div class="window">
    <div class="title" data-ico="${esc(ico)}"><span>${esc(title)}${count != null
      ? `<span class="count">· ${count} item${count === 1 ? '' : 's'}</span>` : ''}${note
      ? `<span class="count" title="Price paid, or target price if not bought yet">· ${esc(note)}</span>` : ''}</span></div>
    <div class="content group-content">${body}</div>
  </div></section>`;
}

function money(n, cur) {
  if (n === '' || n == null) return '';
  const code = (cur || prefs.currency || CONFIG.defaultCurrency || 'USD').toUpperCase();
  try {
    return new Intl.NumberFormat(undefined, { style: 'currency', currency: code, minimumFractionDigits: 0, maximumFractionDigits: 2 }).format(n);
  } catch { return `${code} ${n}`; }
}

function stars(p) {
  const n = { High: 3, Medium: 2, Low: 1 }[p] || 0;
  return `<span class="prio" title="${esc(p || 'No')} priority">${'★'.repeat(n)}<span class="off">${'★'.repeat(3 - n)}</span></span>`;
}

function fmtChip(item) {
  if (!item.format) return '';
  const c = item.category === 'Game' ? platformColor(item.format) : null;
  return `<span class="chip fmt"${c ? ` style="--fmt:${c}"` : ''}>${esc(item.format)}</span>`;
}

function availShort(item) { return AVAILABILITY.find((a) => a.id === item.availability)?.short || ''; }
function availChip(item) {
  const a = AVAILABILITY.find((x) => x.id === item.availability);
  if (!a) return '';
  return `<span class="chip avail${a.short === 'OOP' ? ' oop' : ''}" title="${esc(a.hint)}">${esc(a.short)}</span>`;
}

function priceHtml(item) {
  if (item.status === 'Owned' && item.paid_price !== '') return `<span class="paid" title="Paid">${esc(money(item.paid_price, item.currency))}</span>`;
  if (item.target_price !== '') return `<span title="Target price">${esc(money(item.target_price, item.currency))}</span>`;
  return '';
}

// "📉 Seen from S$45": the cheapest logged price, while you're still after it. Marked as a deal when
// it's at or under your target price.
function seenHtml(item) {
  if (!OPEN_STATUSES.has(item.status)) return '';
  const low = lowestSeen(item, prefs.currency || CONFIG.defaultCurrency);
  if (!low) return '';
  const deal = item.target_price !== '' && low.price <= item.target_price
    && low.currency === (item.currency || prefs.currency || CONFIG.defaultCurrency || '').toUpperCase();
  const title = `Lowest of ${low.count} price${low.count === 1 ? '' : 's'} logged${low.where ? `: ${low.where}` : ''}${
    low.date ? `, ${fmtRelease(parseRelease(low.date))}` : ''}${deal ? '. At or under your target price!' : ''}`;
  return `<span class="seen${deal ? ' deal' : ''}" title="${esc(title)}">📉 Seen from ${esc(money(low.price, low.currency))}${deal ? ' ✓' : ''}</span>`;
}

function huntHtml(item) {
  const links = huntLinks(item).map(([label, url]) =>
    `<a href="${esc(url)}" target="_blank" rel="noopener noreferrer">${esc(label)} ↗</a>`);
  const own = safeUrl(item.link);
  if (own) links.unshift(`<a href="${esc(own)}" target="_blank" rel="noopener noreferrer">Saved link ↗</a>`);
  return `<details class="hunt"><summary class="button small">Hunt ▾</summary><div class="hunt-menu">${links.join('')}</div></details>`;
}

function cardHtml(item) {
  const img = safeUrl(item.image);
  const sub = [item.maker, item.edition, item.region].filter(Boolean).map(esc).join(' · ');
  const sub2 = [item.series, fmtRelease(releaseInfo(item)), item.condition].filter(Boolean).map(esc).join(' · ');
  return `
  <article class="card ${statusClass(item.status)}" data-id="${esc(item.id)}">
    <div class="card-art" data-act="edit" title="Edit">
      ${img ? `<img class="cover" src="${esc(img)}" alt="" loading="lazy" referrerpolicy="no-referrer">`
            : `<img class="placeholder" src="${icon(item.category)}" alt="">`}
    </div>
    <div class="card-body">
      <h3>${esc(item.name || '(untitled)')}</h3>
      ${sub ? `<div class="sub">${sub}</div>` : ''}
      ${sub2 ? `<div class="sub2">${sub2}</div>` : ''}
      ${item.physical_publisher ? `<div class="sub2" title="Physical release by">💿 ${esc(item.physical_publisher)}</div>` : ''}
      ${item.where ? `<div class="sub2" title="Where to find it">📍 ${esc(item.where)}</div>` : ''}
      ${seenHtml(item) ? `<div class="sub2">${seenHtml(item)}</div>` : ''}
      <div class="row">
        <span class="chip status" title="${esc(STATUSES.find((s) => s.id === item.status)?.hint || '')}">${esc(item.status)}</span>
        ${fmtChip(item)}
        ${availChip(item)}
        ${soonChip(item)}
        ${preorderChip(item)}
        ${stars(item.priority)}
        <span class="price">${priceHtml(item)}</span>
      </div>
    </div>
    <div class="card-actions">
      <button class="button small" data-act="edit">Edit</button>
      ${item.status !== 'Owned' ? '<button class="button small" data-act="owned" title="Mark as owned">✓ Got it</button>' : ''}
      ${huntHtml(item)}
    </div>
  </article>`;
}

function listHtml(list) {
  return `<div class="list-wrap"><table class="list">
    <thead><tr><th>Name</th><th>Platform / format</th><th>Release</th><th>Status</th><th>Priority</th><th>Price</th><th></th></tr></thead>
    <tbody>${list.map((item) => `
      <tr class="${statusClass(item.status)}" data-id="${esc(item.id)}">
        <td class="name"><img class="ico" src="${icon(item.category)}" alt="${esc(item.category)}"> ${esc(item.name)}
          ${item.maker || item.edition ? `<small>${[item.maker, item.edition].filter(Boolean).map(esc).join(' · ')}</small>` : ''}
          ${item.physical_publisher ? `<small title="Physical release by">💿 ${esc(item.physical_publisher)}</small>` : ''}</td>
        <td>${fmtChip(item)} ${availChip(item)}</td>
        <td class="rel">${esc(fmtRelease(releaseInfo(item)))} ${soonChip(item)} ${preorderChip(item)}</td>
        <td><span class="chip status">${esc(item.status)}</span></td>
        <td>${stars(item.priority)}</td>
        <td class="price-cell">${priceHtml(item)}${seenHtml(item) ? `<small>${seenHtml(item)}</small>` : ''}</td>
        <td class="actions">
          <button class="button small" data-act="edit">Edit</button>
          ${item.status !== 'Owned' ? '<button class="button small" data-act="owned" title="Mark as owned">✓</button>' : ''}
        </td>
      </tr>`).join('')}</tbody>
  </table></div>`;
}

function sumByCurrency(list, field) {
  const sums = new Map();
  for (const it of list) {
    if (it[field] === '') continue;
    const cur = (it.currency || prefs.currency || CONFIG.defaultCurrency).toUpperCase();
    sums.set(cur, (sums.get(cur) || 0) + Number(it[field]));
  }
  return [...sums].map(([cur, n]) => money(n, cur)).join(' + ') || '-';
}

function renderStats() {
  const all = store.items;
  const counts = Object.fromEntries(STATUSES.map((s) => [s.id, 0]));
  for (const it of all) counts[it.status] = (counts[it.status] || 0) + 1;
  const open = all.filter((i) => OPEN_STATUSES.has(i.status));
  const owned = all.filter((i) => i.status === 'Owned');
  const year = String(new Date().getFullYear());
  $('#stats').innerHTML = `<dl class="stat-grid">
    <dt>Total tracked</dt><dd>${all.length}</dd>
    ${STATUSES.map((s) => `<dt><i style="--c:var(--st-${s.id.toLowerCase()})"></i>${s.id}</dt><dd>${counts[s.id] || 0}</dd>`).join('')}
    <div class="sep"></div>
    <dt>Still to buy</dt><dd>${esc(sumByCurrency(open.filter((i) => i.status !== 'Ordered'), 'target_price'))}</dd>
    <dt>Spent</dt><dd>${esc(sumByCurrency(owned.concat(all.filter((i) => i.status === 'Ordered')), 'paid_price'))}</dd>
    <dt>Got this year</dt><dd>${owned.filter((i) => (i.acquired || '').startsWith(year)).length}</dd>
    <dt><button class="linkish" data-act="show-upcoming" title="Open the release calendar">Coming up</button></dt>
    <dd>${open.filter((i) => isUpcoming(i)).length}</dd>
    <dt><button class="linkish" data-act="show-upcoming" title="Limited runs you can still order">Preorders closing</button></dt>
    <dd>${all.filter(preorderOpen).length}</dd>
  </dl>${nextUpHtml(open)}`;
}

// The next release and the nearest preorder deadline; click a name to open the item.
function nextUpHtml(open) {
  const soonest = (list, key) => list.reduce((best, i) => (best && key(best) <= key(i) ? best : i), null);
  const next = soonest(open.filter((i) => isUpcoming(i)), (i) => releaseKey(releaseInfo(i)));
  const order = soonest(store.items.filter(preorderOpen), (i) => preorderWindow(i).days);
  const line = (label, item, when) => `<p data-id="${esc(item.id)}"><span class="muted">${label}</span>
    <button class="linkish" data-act="edit" title="Open ${esc(item.name)}">${esc(item.name)}</button>
    <span class="when">${esc(when)}</span></p>`;
  if (!next && !order) return '';
  return `<div class="next-up">
    ${next ? line('Next release', next, `${fmtRelease(releaseInfo(next))} · ${countdown(releaseInfo(next))}`) : ''}
    ${order ? line('Order by', order, (({ r, days }) => `${fmtRelease(r)} · ${days === 0 ? 'last day' : `${days} day${days === 1 ? '' : 's'} left`}`)(preorderWindow(order))) : ''}
  </div>`;
}

function renderSeries() {
  const map = new Map();
  for (const it of store.items) {
    if (!it.series || it.status === 'Dropped') continue;
    const s = map.get(it.series) || { total: 0, owned: 0 };
    s.total++;
    if (it.status === 'Owned') s.owned++;
    map.set(it.series, s);
  }
  const rows = [...map].filter(([, s]) => s.total > 1)
    .sort((a, b) => b[1].total - a[1].total || a[0].localeCompare(b[0])).slice(0, 12);
  $('#series').innerHTML = rows.length ? rows.map(([name, s]) => `
    <div class="series-row">
      <button data-series="${esc(name)}" title="Show ${esc(name)}"><span>${esc(name)}</span><span>${s.owned}/${s.total}</span></button>
      <div class="bar"><i style="width:${Math.round((s.owned / s.total) * 100)}%"></i></div>
    </div>`).join('')
    : '<p class="hint">Give items a series (e.g. "Persona") to see how close each set is to complete.</p>';
}

function renderSync() {
  const st = store.status;
  const dot = `<span class="dot ${esc(st)}"></span>`;
  let html;
  if (store.isSheet) {
    html = `<div class="sync-state">${dot}<span>${esc(store.message || 'Google Sheets')}</span></div>
      <div class="btn-row">
        <a class="button" href="${esc(store.sheetUrl)}" target="_blank" rel="noopener">Open Sheet ↗</a>
        ${google.hasToken()
          ? '<button class="button" data-act="refresh" title="Pull changes made in the Sheet">Refresh</button>'
          : '<button class="button primary" data-act="reconnect">Reconnect</button>'}
        <button class="button" data-act="disconnect">Disconnect</button>
      </div>`;
  } else if (google.isConfigured()) {
    html = `<div class="sync-state">${dot}<span>${esc(store.message || 'Saved in this browser only')}</span></div>
      <button class="button primary" data-act="connect">Connect Google Drive</button>
      <p class="hint">Saves your list to a Google Sheet in your Drive, so you can edit it there or on any device.</p>`;
  } else {
    html = `<div class="sync-state">${dot}<span>Saved in this browser only</span></div>
      <p class="hint">To sync with Google Drive, put your Google Client ID in <code>js/config.js</code>. The README explains how.</p>`;
  }
  html += localCopyHtml();
  html += `<div class="btn-row">
    <button class="button small" data-act="export-json">Export JSON</button>
    <button class="button small" data-act="export-csv">Export CSV</button>
    <button class="button small" data-act="export-ics" title="Release days and preorder deadlines, for Google Calendar or your phone">📅 Calendar</button>
    <button class="button small" data-act="import">Import…</button>
  </div>`;
  $('#sync-panel').innerHTML = html;
  $('#sync-status').textContent = store.message;
}

function shortTime(iso) {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  const sameDay = d.toDateString() === new Date().toDateString();
  return sameDay ? d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
    : d.toLocaleDateString([], { day: 'numeric', month: 'short', year: 'numeric' });
}

function localCopyHtml() {
  const b = backup.state;
  if (!b.available) {
    const local = ['localhost', '127.0.0.1'].includes(location.hostname);
    return local ? '<p class="hint">Start the app with <code>run.bat</code> to also keep an automatic copy in the <code>backups</code> folder.</p>' : '';
  }
  const text = b.status === 'error' ? esc(b.error)
    : b.status === 'saving' ? 'Saving local copy…'
    : b.saved ? `Local copy saved ${esc(shortTime(b.saved))} · ${b.count} item${b.count === 1 ? '' : 's'}`
    : 'Local copy starts with your first item';
  const dotClass = { error: 'error', saving: 'saving', saved: 'saved' }[b.status] || '';
  const restore = !store.items.length && b.count
    ? `<button class="button small" data-act="restore-backup">Restore ${b.count} item${b.count === 1 ? '' : 's'} from local copy</button>` : '';
  return `<div class="local-copy" title="backups/wishlist.json in the app's folder (not committed to git)">
    <div class="sync-state"><span class="dot ${dotClass}"></span><span>${text}</span></div>
    <div class="hint"><code>backups/wishlist.json</code> · <code>.csv</code> · daily history</div>
    ${restore}
  </div>`;
}

// ---------------------------------------------------------------------------------------------
// Toasts

function toast(message, { error = false, actions = [], ms = 6000 } = {}) {
  const el = document.createElement('div');
  el.className = `toast${error ? ' error' : ''}`;
  el.setAttribute('role', error ? 'alert' : 'status');
  const text = document.createElement('span');
  text.textContent = message;
  el.append(text);
  for (const [label, fn] of actions) {
    const b = document.createElement('button');
    b.className = 'button small';
    b.textContent = label;
    b.addEventListener('click', () => { el.remove(); fn(); });
    el.append(b);
  }
  $('#toasts').append(el);
  // Keep at most three on screen; the oldest goes first.
  while ($('#toasts').children.length > 3) $('#toasts').firstElementChild.remove();
  setTimeout(() => el.remove(), error ? ms * 2 : ms);
}

// Runs a change; failures were already undone by the Store, so just say what happened.
async function attempt(fn) {
  try {
    await fn();
    return true;
  } catch (e) {
    if (e instanceof google.NeedsAuth) {
      toast('Google sign-in expired, so that change was undone. Reconnect and try again.', {
        error: true, actions: [['Reconnect', reconnect]],
      });
    } else {
      toast(e.message || String(e), { error: true });
    }
    return false;
  }
}

const reconnect = () => attempt(() => store.reconnect());

// ---------------------------------------------------------------------------------------------
// Editor dialog

const dialog = $('#editor');
const form = $('#editor-form');
let editing = null; // the item being edited, or null when adding

$('#status-select').innerHTML = STATUSES.map((s) => `<option value="${s.id}" title="${esc(s.hint)}">${s.id}</option>`).join('');
$('#availability-select').innerHTML += AVAILABILITY.map((a) => `<option value="${esc(a.id)}" title="${esc(a.hint)}">${esc(a.id)}</option>`).join('');
$('#f-availability').innerHTML += AVAILABILITY.map((a) => `<option value="${esc(a.id)}">${esc(a.id)}</option>`).join('');
$('#condition-select').innerHTML += CONDITIONS.map((c) => `<option>${esc(c)}</option>`).join('');
$('#cat-pick').innerHTML += CATEGORY_NAMES.map((c) => `
  <label><input type="radio" name="category" value="${esc(c)}"><img src="${icon(c)}" alt="">${esc(c)}</label>`).join('');

function fillDatalist(id, values) {
  const uniq = [...new Set(values.filter(Boolean).map(String))];
  $(`#${id}`).innerHTML = uniq.map((v) => `<option value="${esc(v)}"></option>`).join('');
}

function applyCategory(cat) {
  const c = CATEGORIES[cat] || CATEGORIES.Other;
  $('[data-label="maker"]', form).textContent = c.maker;
  $('[data-label="format"]', form).textContent = c.format;
  $('[data-label="region"]', form).textContent = c.region || 'Region';
  $('[data-field="region"]', form).hidden = !c.region;
  const same = store.items.filter((i) => i.category === cat);
  fillDatalist('dl-maker', same.map((i) => i.maker).sort());
  fillDatalist('dl-format', [...(c.formats || []), ...same.map((i) => i.format)]);
  fillDatalist('dl-edition', [...(c.editions || []), ...same.map((i) => i.edition)]);
  fillDatalist('dl-region', [...(c.regions || []), ...same.map((i) => i.region)]);
}

function updatePreview() {
  const url = safeUrl(form.elements.image.value);
  const box = $('#image-preview');
  box.hidden = !url;
  if (url) $('img', box).src = url;
}

function openEditor(item = null, defaults = {}) {
  editing = item;
  const data = item ? { ...item } : newItem({
    category: prefs.category !== 'All' ? prefs.category : 'Game',
    currency: prefs.currency,
    ...defaults,
  });
  $('#editor-title').textContent = item ? `Edit: ${item.name}` : 'Add item';
  $('#delete-btn').hidden = !item;
  for (const el of form.elements) {
    if (!el.name) continue;
    if (el.type === 'radio') el.checked = el.value === (CATEGORIES[data.category] ? data.category : 'Other');
    else el.value = data[el.name] ?? '';
  }
  // One field for the release: the date when there is one, else the year.
  form.elements.release_date.value = data.release_date || data.release_year || '';
  form.elements.release_date.setCustomValidity('');
  fillDatalist('dl-series', store.items.map((i) => i.series).sort());
  // Suggest each name already used on its own, as well as the common ones.
  const usedPhysical = store.items.flatMap((i) => (i.physical_publisher || '').split(',').map((s) => s.trim()));
  fillDatalist('dl-physical', [...usedPhysical.sort(), ...PHYSICAL_PUBLISHERS]);
  applyCategory(form.elements.category.value);
  updatePreview();
  priceLog = parsePriceLog(data.price_log);
  Object.assign($('#pl-date'), { value: today() });
  $('#pl-price').value = $('#pl-where').value = '';
  renderPriceLog();
  updateDuplicates();
  dialog.showModal();
  form.elements.name.focus();
}

// ---- "Already on your list?" ----

function updateDuplicates() {
  const draft = { id: editing?.id, name: form.elements.name.value, format: form.elements.format.value,
    category: form.elements.category.value };
  const { same, other } = findSimilar(store.items, draft);
  const box = $('#dup-warn');
  const desc = (i) => [i.format, i.edition, i.status].filter(Boolean).map(esc).join(' · ');
  const parts = [];
  if (same.length) {
    parts.push(`<p class="dup-same">⚠ Already on your list: ${same.map((i) => `<b>${esc(i.name)}</b>${desc(i) ? ` (${desc(i)})` : ''}
      <button type="button" class="button small" data-dup="${esc(i.id)}">Open that one</button>`).join(' ')}</p>`);
  }
  if (other.length) {
    parts.push(`<p class="dup-other">Also on your list as: ${other.map((i) =>
      `<button type="button" class="linkish" data-dup="${esc(i.id)}">${[i.category !== draft.category ? i.category : '', desc(i)]
        .filter(Boolean).join(' · ') || esc(i.name)}</button>`).join(', ')}</p>`);
  }
  box.innerHTML = parts.join('');
  box.hidden = !parts.length;
}
$('#dup-warn').addEventListener('click', (e) => {
  const b = e.target.closest('[data-dup]');
  const item = b && store.get(b.dataset.dup);
  if (item) { dialog.close(); openEditor(item); }
});
for (const n of ['name', 'format']) form.elements[n].addEventListener('input', updateDuplicates);

// ---- Price log ----

let priceLog = [];
function renderPriceLog() {
  const cur = (form.elements.currency.value || prefs.currency || CONFIG.defaultCurrency || '').toUpperCase();
  const low = priceLog.length ? Math.min(...priceLog.filter((e) => !e.currency || e.currency === cur).map((e) => e.price)) : null;
  $('#pl-list').innerHTML = priceLog.length ? priceLog.map((e, i) => `
    <li${e.price === low ? ' class="low" title="Lowest seen"' : ''}>
      <span class="pl-date">${esc(e.date ? fmtRelease(parseRelease(e.date)) : 'No date')}</span>
      <b>${esc(money(e.price, e.currency || cur))}</b>
      <span class="pl-where">${esc(e.where)}</span>
      <button type="button" class="button small" data-pl-del="${i}" title="Remove this price" aria-label="Remove">×</button>
    </li>`).join('') : '<li class="hint">Nothing logged yet.</li>';
  form.elements.price_log.value = formatPriceLog(priceLog);
}
function addPrice() {
  const price = parseFloat($('#pl-price').value);
  if (!Number.isFinite(price) || price < 0) { $('#pl-price').focus(); return; }
  priceLog.push({ date: $('#pl-date').value, price, currency: (form.elements.currency.value || '').toUpperCase(),
    where: $('#pl-where').value.replace(/\s*\|\s*/g, ' / ').trim() });
  priceLog = parsePriceLog(formatPriceLog(priceLog)); // re-sorted, newest first
  $('#pl-price').value = $('#pl-where').value = '';
  renderPriceLog();
  $('#pl-price').focus();
}
$('#pl-add').addEventListener('click', addPrice);
for (const id of ['pl-price', 'pl-where', 'pl-date']) {
  // Enter adds the price instead of saving the whole item.
  $(`#${id}`).addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); addPrice(); } });
}
$('#pl-list').addEventListener('click', (e) => {
  const b = e.target.closest('[data-pl-del]');
  if (b) { priceLog.splice(Number(b.dataset.plDel), 1); renderPriceLog(); }
});

form.addEventListener('change', (e) => {
  if (e.target.name === 'category') { applyCategory(e.target.value); updateDuplicates(); }
  if (e.target.name === 'currency') renderPriceLog();
  if (e.target.name === 'status' && e.target.value === 'Owned' && !form.elements.acquired.value) {
    form.elements.acquired.value = today();
  }
});
form.elements.image.addEventListener('input', updatePreview);
form.elements.release_date.addEventListener('input', (e) => {
  const v = e.target.value.trim();
  e.target.setCustomValidity(!v || parseRelease(v) ? '' : 'Use a day, a month or a year, e.g. 2027-03-14, 2027-03, Mar 2027 or 2027');
});
$('#image-preview img').addEventListener('error', () => { $('#image-preview').hidden = true; });

form.addEventListener('submit', async (e) => {
  e.preventDefault();
  if (!form.reportValidity()) return;
  const data = Object.fromEntries(new FormData(form));
  data.currency = (data.currency || '').toUpperCase();
  data.release_year = ''; // normalize() takes the year from release_date (a year alone moves back here)
  // The region field is hidden for some categories but keeps its value; that's fine (it's harmless).
  const item = normalize({ ...(editing || {}), ...data, id: editing?.id || newItem().id });
  if (!item.added) item.added = today();
  if (item.currency) { prefs.currency = item.currency; savePrefs(); }
  dialog.close();
  const wasNew = !editing;
  if (await attempt(() => store.save(item)) && wasNew) {
    const hidden = !visibleItems().some((i) => i.id === item.id);
    toast(`Added "${item.name}"${hidden ? ' (hidden by the current filters)' : ''}`, { ms: 3000 });
  }
});

$('#cancel-btn').addEventListener('click', () => dialog.close());
$('#delete-btn').addEventListener('click', () => {
  const item = editing;
  dialog.close();
  if (item) removeWithUndo(item);
});
// Click on the dimmed backdrop closes the dialog.
dialog.addEventListener('click', (e) => { if (e.target === dialog) dialog.close(); });

async function removeWithUndo(item) {
  if (await attempt(() => store.remove(item.id))) {
    toast(`Deleted "${item.name}"`, { actions: [['Undo', () => attempt(() => store.save(item))]], ms: 10000 });
  }
}

async function markOwned(item) {
  const updated = { ...item, status: 'Owned', acquired: item.acquired || today() };
  if (await attempt(() => store.save(updated))) {
    toast(`Got "${item.name}"! ★`, {
      actions: [
        ['Add price paid', () => openEditor(store.get(item.id))],
        ['Undo', () => attempt(() => store.save(item))],
      ],
      ms: 10000,
    });
  }
}

// ---------------------------------------------------------------------------------------------
// Import / export

function download(name, text, type) {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([text], { type }));
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}

function exportCalendar() {
  const cal = buildCalendar(store.items, prefs.currency || CONFIG.defaultCurrency);
  if (!cal) {
    toast('Nothing to add yet: no upcoming release months or days, and no open preorder windows.', { error: true });
    return;
  }
  download(`wishlist-calendar-${today()}.ics`, cal.text, 'text/calendar');
  toast(`Saved ${cal.count} event${cal.count === 1 ? '' : 's'}. Open the file, or import it in Google Calendar (Settings → Import). Importing a newer file again updates them.`, { ms: 9000 });
}

async function importFile(file) {
  const text = await file.text();
  let list;
  try {
    if (/\.json$/i.test(file.name) || text.trim().startsWith('[') || text.trim().startsWith('{')) {
      const data = JSON.parse(text);
      list = Array.isArray(data) ? data : data.items;
    } else {
      list = parseCsv(text);
    }
  } catch (e) {
    toast(`Couldn't read ${file.name}: ${e.message}`, { error: true });
    return;
  }
  list = (Array.isArray(list) ? list : []).filter((r) => r && String(r.name || '').trim());
  if (!list.length) { toast(`No items with a "name" found in ${file.name}.`, { error: true }); return; }
  if (!confirm(`Add ${list.length} item${list.length === 1 ? '' : 's'} from ${file.name} to your wishlist?`)) return;
  let n = 0;
  if (await attempt(async () => { n = await store.addMany(list); })) toast(`Imported ${n} item${n === 1 ? '' : 's'}.`);
}

// ---------------------------------------------------------------------------------------------
// Events

const actions = {
  add: () => openEditor(),
  edit: (item) => item && openEditor(item),
  owned: (item) => item && markOwned(item),
  'clear-filters': () => {
    Object.assign(prefs, { category: 'All', status: 'all', priority: '', availability: '', q: '' });
    syncControls(); savePrefs(); render();
  },
  connect: () => attempt(() => store.connect(async (localN, remoteN) => confirm(
    `You have ${localN} item${localN === 1 ? '' : 's'} saved in this browser`
    + (remoteN ? ` and ${remoteN} already in your Google Sheet` : '')
    + '.\n\nCopy the browser items into the Sheet?',
  ))).then((ok) => ok && toast('Connected. Your wishlist now lives in Google Sheets.')),
  reconnect,
  refresh: () => attempt(() => store.reload()),
  disconnect: async () => {
    if (!confirm('Stop syncing with Google Sheets? The Sheet stays in your Drive, and a copy of your list stays in this browser.')) return;
    await store.disconnect();
  },
  'export-json': () => download(`wishlist-${today()}.json`, JSON.stringify(store.items, null, 2), 'application/json'),
  'export-csv': () => download(`wishlist-${today()}.csv`, '﻿' + toCsv(store.items), 'text/csv'),
  'export-ics': exportCalendar,
  import: () => $('#import-file').click(),
  'show-upcoming': () => {
    Object.assign(prefs, { mode: 'releases', relTab: 'upcoming' });
    syncControls(); savePrefs(); render();
    $('#groups').scrollIntoView({ behavior: 'smooth', block: 'start' });
  },
  'restore-backup': () => attempt(async () => {
    const items = (await backup.readItems()).filter((r) => r && String(r.name || '').trim());
    if (!items.length || !confirm(`Restore ${items.length} item${items.length === 1 ? '' : 's'} from backups/wishlist.json?`)) return;
    const n = await store.addMany(items);
    toast(`Restored ${n} item${n === 1 ? '' : 's'} from your local copy.`);
  }),
};

document.addEventListener('click', (e) => {
  // Close any open "Hunt" menu when clicking elsewhere.
  for (const d of $$('details.hunt[open]')) if (!d.contains(e.target)) d.open = false;

  const btn = e.target.closest('[data-act]');
  if (btn && actions[btn.dataset.act]) {
    const id = btn.closest('[data-id]')?.dataset.id;
    actions[btn.dataset.act](id ? store.get(id) : undefined);
    return;
  }
  const tab = e.target.closest('[data-cat]');
  if (tab) { prefs.category = tab.dataset.cat; savePrefs(); render(); return; }
  const mode = e.target.closest('[data-mode]');
  if (mode) { prefs.mode = mode.dataset.mode; syncControls(); savePrefs(); render(); return; }
  const rel = e.target.closest('[data-rel]');
  if (rel) { prefs.relTab = rel.dataset.rel; savePrefs(); renderTabs(); renderGroups(); return; }
  const jump = e.target.closest('[data-jump]');
  if (jump) { document.getElementById(jump.dataset.jump)?.scrollIntoView({ behavior: 'smooth', block: 'start' }); return; }
  const view = e.target.closest('[data-view]');
  if (view) { prefs.view = view.dataset.view; syncControls(); savePrefs(); renderGroups(); return; }
  const series = e.target.closest('[data-series]');
  if (series) {
    Object.assign(prefs, { q: series.dataset.series, status: 'all', category: 'All' });
    syncControls(); render();
    $('#groups').scrollIntoView({ behavior: 'smooth', block: 'start' });
  }
});

// Broken cover image → show the category icon instead. ("error" doesn't bubble, so capture it.)
$('#groups').addEventListener('error', (e) => {
  const img = e.target;
  if (!(img instanceof HTMLImageElement) || !img.classList.contains('cover')) return;
  const item = store.get(img.closest('[data-id]')?.dataset.id);
  img.className = 'placeholder';
  img.src = icon(item?.category);
}, true);

$('#add-btn').addEventListener('click', () => openEditor());
$('#search').addEventListener('input', (e) => { prefs.q = e.target.value.trim(); renderTabs(); renderGroups(); });
for (const [id, key] of [['f-status', 'status'], ['f-priority', 'priority'], ['f-availability', 'availability'], ['group', 'group'], ['sort', 'sort']]) {
  $(`#${id}`).addEventListener('change', (e) => { prefs[key] = e.target.value; savePrefs(); render(); });
}
$('#import-file').addEventListener('change', (e) => {
  const file = e.target.files[0];
  e.target.value = '';
  if (file) importFile(file);
});

document.addEventListener('keydown', (e) => {
  if (dialog.open || e.ctrlKey || e.metaKey || e.altKey) return;
  if (e.target.closest('input, textarea, select')) {
    if (e.key === 'Escape' && e.target.id === 'search') { e.target.value = ''; prefs.q = ''; render(); }
    return;
  }
  if (e.key === '/') { e.preventDefault(); $('#search').focus(); }
  else if (e.key === 'n' || e.key === 'N') { e.preventDefault(); openEditor(); }
});

// Pull changes made in the Sheet when you come back to the tab (at most once a minute).
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState !== 'visible' || dialog.open) return;
  if (store.isSheet && google.hasToken() && Date.now() - store.lastLoad > 60_000 && store.status !== 'saving') {
    store.reload().catch(() => {});
  }
});

// Adds the queued items in js/seed.local.js (see js/seed.js) once the list has loaded properly (not from a stale cache,
// where the save would fail; they're added next time the Sheet loads).
async function addSeedItems() {
  if (!['idle', 'saved'].includes(store.status)) return;
  await loadSeed();
  const { add, fill, all } = seedPlan(store.items);
  const ok = await attempt(async () => {
    if (add.length) await store.addMany(add.map((s) => newItem(s)));
    for (const item of fill) await store.save(item);
  });
  if (!ok) return;
  markSeeded(all);
  if (add.length) toast(`Added to your wishlist: ${add.map((s) => s.name).join(', ')}`);
  if (fill.length) toast(`Filled in details for: ${fill.map((s) => s.name).join(', ')}`);
}

function syncControls() {
  $('#search').value = prefs.q;
  $('#f-status').value = prefs.status;
  $('#f-priority').value = prefs.priority;
  $('#f-availability').value = prefs.availability;
  $('#group').value = prefs.group;
  $('#sort').value = prefs.sort;
  for (const b of $$('[data-view]')) b.setAttribute('aria-pressed', String(b.dataset.view === prefs.view));
  for (const b of $$('[data-mode]')) b.setAttribute('aria-pressed', String(b.dataset.mode === prefs.mode));
}

function tickClock() {
  $('#clock').textContent = new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
}

// ---------------------------------------------------------------------------------------------
// Start

for (const id of ['logo-link', 'app-site']) $(`#${id}`).href = CONFIG.siteUrl;
$('#app-repo').href = CONFIG.repoUrl;
syncControls();
tickClock();
setInterval(tickClock, 30_000);

store.addEventListener('change', () => {
  render();
  // Copy the list to backups/ once it's settled (not mid-save, not a failed or stale state).
  if (store.status === 'idle' || store.status === 'saved') backup.schedule();
});
render();
store.init().catch(() => {}).finally(async () => {
  await addSeedItems();
  await backup.detect();
  backup.schedule();
});
// Load Google's sign-in script early, so the popup opens straight from your click.
if (google.isConfigured()) google.prepare().catch((e) => toast(e.message, { error: true }));

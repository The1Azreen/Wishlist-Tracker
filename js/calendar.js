// Calendar file (.ics) of release days and preorder deadlines, for Google Calendar, Apple Calendar
// or Outlook. All-day events; fixed UIDs, so importing a newer file updates events instead of doubling them.

import { OPEN_STATUSES, releaseInfo, safeUrl } from './schema.js';
import { isUpcoming, preorderOpen, preorderWindow } from './releases.js';

export const icsText = (s) => String(s).replace(/[\\;,]/g, (c) => `\\${c}`).replace(/\r?\n/g, '\\n');
const icsDate = (y, m, d) => `${y}${String(m).padStart(2, '0')}${String(d).padStart(2, '0')}`;
function icsNextDay(y, m, d) {
  const n = new Date(Date.UTC(y, m - 1, d + 1));
  return icsDate(n.getUTCFullYear(), n.getUTCMonth() + 1, n.getUTCDate());
}

// Lines longer than 75 bytes are folded (continued on the next line after a space), per RFC 5545.
const encoder = new TextEncoder();
export function icsFold(line) {
  const out = [];
  let cur = '', bytes = 0;
  for (const ch of line) {
    const b = encoder.encode(ch).length;
    if (bytes + b > (out.length ? 74 : 75)) { out.push(cur); cur = ''; bytes = 0; }
    cur += ch; bytes += b;
  }
  out.push(cur);
  return out.join('\r\n ');
}

// One all-day event. `alarms` are days before it to be reminded (apps that honour them: Apple,
// Outlook; Google Calendar uses your own default reminders for imported events).
function icsEvent({ uid, y, m, d, summary, description, url, alarms = [] }) {
  const stamp = new Date().toISOString().replace(/[-:]/g, '').replace(/\.\d+/, '');
  return ['BEGIN:VEVENT', `UID:${uid}`, `DTSTAMP:${stamp}`,
    `DTSTART;VALUE=DATE:${icsDate(y, m, d)}`, `DTEND;VALUE=DATE:${icsNextDay(y, m, d)}`,
    `SUMMARY:${icsText(summary)}`, description ? `DESCRIPTION:${icsText(description)}` : '', url ? `URL:${url}` : '',
    'TRANSP:TRANSPARENT',
    ...alarms.flatMap((days) => ['BEGIN:VALARM', 'ACTION:DISPLAY', `DESCRIPTION:${icsText(summary)}`,
      `TRIGGER:-P${days}D`, 'END:VALARM']),
    'END:VEVENT'].filter(Boolean);
}

// Everything still wanted or on its way: upcoming releases (a month alone goes on the 1st) and
// open preorder windows. Each event is an array of lines.
export function calendarEvents(items, defaultCurrency = '') {
  const events = [];
  for (const it of items) {
    if (!OPEN_STATUSES.has(it.status)) continue;
    const what = [it.name, it.format && `(${it.format})`].filter(Boolean).join(' ');
    const price = it.paid_price !== '' && it.paid_price != null ? it.paid_price : it.target_price;
    const cur = (it.currency || defaultCurrency || '').toUpperCase();
    const details = [it.edition, it.physical_publisher && `Physical release: ${it.physical_publisher}`, it.status,
      price !== '' && price != null && `Price: ${[cur, price].filter(Boolean).join(' ')}`, it.where]
      .filter(Boolean).join('\n');
    const url = safeUrl(it.link);
    const r = releaseInfo(it);
    if (r && r.precision !== 'year' && isUpcoming(it, r)) {
      events.push(icsEvent({
        uid: `${it.id}-release@wishlist-tracker`, y: r.y, m: r.m, d: r.d || 1,
        summary: r.precision === 'day' ? `📦 Out today: ${what}` : `📦 Due this month: ${what}`,
        description: details, url, alarms: r.precision === 'day' ? [1] : [],
      }));
    }
    if (preorderOpen(it)) {
      const { r: c } = preorderWindow(it);
      events.push(icsEvent({
        uid: `${it.id}-preorder@wishlist-tracker`, y: c.y, m: c.m, d: c.d,
        summary: `⚠ Last day to preorder: ${what}`, description: details, url, alarms: [3, 1],
      }));
    }
  }
  return events;
}

// The whole file, or null when there's nothing to put in it.
export function buildCalendar(items, defaultCurrency) {
  const events = calendarEvents(items, defaultCurrency);
  if (!events.length) return null;
  const lines = ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//Wishlist Tracker//EN', 'CALSCALE:GREGORIAN',
    'METHOD:PUBLISH', 'X-WR-CALNAME:Wishlist releases', ...events.flat(), 'END:VCALENDAR'];
  return { text: lines.map(icsFold).join('\r\n') + '\r\n', count: events.length };
}

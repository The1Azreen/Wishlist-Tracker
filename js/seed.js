// Items added to the wishlist automatically. Each has a fixed id: the app adds it if it isn't on
// the list yet, then remembers (in this browser) that it did, so deleting it later doesn't bring
// it back.
//
// The items live in js/seed.local.js, which git ignores, so what you queue never shows up on
// GitHub. Without that file (for example on GitHub Pages) nothing is queued. Its format:
//
//   export const SEED = [
//     { id: 'seed-some-game', rev: 1, name: 'Some Game', category: 'Game', format: 'PS5',
//       release_date: '2027-03-14', status: 'Wanted', priority: 'Medium' },
//   ];
//
// To add details to an entry that's already on the list, change it there and raise its `rev`: the
// app then fills in those fields once, but only where the item's field is still blank, so nothing
// you've typed is overwritten.

const DONE_KEY = 'wishlist.seeded';

let SEED = [];

// Loads js/seed.local.js if it's there. Call before seedPlan().
export async function loadSeed() {
  try {
    SEED = (await import('./seed.local.js')).SEED || [];
  } catch {
    SEED = [];
  }
  return SEED;
}

const SKIP = new Set(['id', 'rev', 'status', 'priority']); // never forced onto an existing item

function readDone() {
  try { return new Set(JSON.parse(localStorage.getItem(DONE_KEY)) || []); } catch { return new Set(); }
}
const tag = (s) => `${s.id}@${s.rev || 1}`;

// What to do for the list as it is: `add` = new items, `fill` = existing items with blanks filled in.
export function seedPlan(items) {
  const done = readDone();
  const byId = new Map(items.map((i) => [i.id, i]));
  const add = [];
  const fill = [];
  for (const s of SEED) {
    if (done.has(tag(s))) continue;
    const have = byId.get(s.id);
    const { rev, ...fields } = s;
    if (!have) {
      // Never added before (no rev of it done) → add; otherwise it was deleted on purpose.
      if (![...done].some((d) => d === s.id || d.startsWith(`${s.id}@`))) add.push(fields);
      continue;
    }
    const patch = {};
    for (const [k, v] of Object.entries(fields)) {
      if (!SKIP.has(k) && (have[k] === '' || have[k] == null)) patch[k] = v;
    }
    fill.push(Object.keys(patch).length ? { ...have, ...patch } : null);
  }
  return { add, fill: fill.filter(Boolean), all: SEED.filter((s) => !done.has(tag(s))) };
}

export function markSeeded(seeds) {
  const done = readDone();
  for (const s of seeds) done.add(tag(s));
  localStorage.setItem(DONE_KEY, JSON.stringify([...done]));
}

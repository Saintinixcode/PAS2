// Grid inventory: pure data and rules, no game state. A grid is a w x h board of cells; each entry
// occupies a rectangle (item size, swapped when rotated). Containers (backpack, vest, lootbag) own a grid.
//
// entry = { it, n, aff?, x, y, rot (0|1), grid? }   grid = { w, h, cells: Array(w*h) of entry|null, entries: [], owner: entry|null }
import { getTables } from '../core/data.js';

export function newGrid(w, h, owner = null) { return { w, h, cells: new Array(w * h).fill(null), entries: [], owner }; }

export function dims(it, rot) { const I = getTables().items; return rot ? [I.h[it], I.w[it]] : [I.w[it], I.h[it]]; }

// A fresh entry (not yet placed). Containers come with their own empty grid.
export function makeEntry(it, n = 1, aff) {
  const e = { it, n, x: 0, y: 0, rot: 0 };
  if (aff && aff.length) e.aff = aff;
  const c = getTables().items.raw[it].container;
  if (c) e.grid = newGrid(c.grid[0], c.grid[1], e);
  return e;
}

export function canPlace(g, it, x, y, rot, ignore = null) {
  const [w, h] = dims(it, rot);
  if (x < 0 || y < 0 || x + w > g.w || y + h > g.h) return false;
  for (let yy = y; yy < y + h; yy++) for (let xx = x; xx < x + w; xx++) { const c = g.cells[yy * g.w + xx]; if (c && c !== ignore) return false; }
  return true;
}

function paint(g, e, v) {
  const [w, h] = dims(e.it, e.rot);
  for (let yy = e.y; yy < e.y + h; yy++) for (let xx = e.x; xx < e.x + w; xx++) g.cells[yy * g.w + xx] = v;
}
export function place(g, e, x, y, rot = e.rot) {
  if (!canPlace(g, e.it, x, y, rot)) return false;
  e.x = x; e.y = y; e.rot = rot; paint(g, e, e); g.entries.push(e); e.parent = g;
  return true;
}
export function remove(g, e) {
  const i = g.entries.indexOf(e); if (i < 0) return false;
  paint(g, e, null); g.entries.splice(i, 1); e.parent = null; return true;
}

// first free spot, row by row; tries the rotated footprint too when allowed
export function findFit(g, it, allowRot = true) {
  const rots = allowRot && getTables().items.w[it] !== getTables().items.h[it] ? [0, 1] : [0];
  for (let y = 0; y < g.h; y++) for (let x = 0; x < g.w; x++) for (const r of rots) if (canPlace(g, it, x, y, r)) return { x, y, rot: r };
  return null;
}

// can this entry stack onto that one?
export function stacksWith(a, b) { const cap = getTables().items.stack[a.it]; return a !== b && a.it === b.it && cap > 1 && !a.aff && !b.aff && b.n < cap; }

// Add n of an item: top up partial stacks first, then new entries in free space. Returns how many did NOT fit.
export function addTo(g, it, n, aff) {
  const cap = getTables().items.stack[it];
  if (cap > 1 && !aff) for (const e of g.entries) { if (e.it === it && !e.aff && e.n < cap) { const t = Math.min(n, cap - e.n); e.n += t; n -= t; if (!n) return 0; } }
  while (n > 0) {
    const t = Math.min(n, cap), spot = findFit(g, it);
    if (!spot) return n;
    const e = makeEntry(it, t, aff); place(g, e, spot.x, spot.y, spot.rot); n -= t;
  }
  return 0;
}

export function countIn(g, it) { let n = 0; for (const e of g.entries) if (e.it === it) n += e.n; return n; }

// remove up to n of an item (smallest stacks first so big ones stay tidy); returns how many were removed
export function takeFrom(g, it, n) {
  const list = g.entries.filter((e) => e.it === it).sort((a, b) => a.n - b.n); let got = 0;
  for (const e of list) { const t = Math.min(n - got, e.n); e.n -= t; got += t; if (!e.n) remove(g, e); if (got >= n) break; }
  return got;
}

// ---- moving things around (what the popup will call) ----
export function owns(entry, g) { // would putting `entry` into `g` create a loop?
  for (let o = g.owner; o; o = o.parent ? o.parent.owner : null) if (o === entry) return true;
  return false;
}

// Move an entry (from whatever grid holds it) to (x, y) in `to`. Dropping onto a stack of the same item merges.
// Returns true/false; nothing changes on false.
export function move(entry, to, x, y, rot = entry.rot) {
  const from = entry.parent;
  if (owns(entry, to)) return false;
  const [w, h] = dims(entry.it, rot);
  // merge onto a compatible stack under the drop point
  if (x >= 0 && y >= 0 && x < to.w && y < to.h) {
    const under = to.cells[y * to.w + x];
    if (under && stacksWith(entry, under) && getTables().items.stack[entry.it] > 1) return merge(entry, under);
  }
  if (from) { // free our own footprint while testing so a nudge by one cell works
    paint(from, entry, null);
    const ok = canPlace(to, entry.it, x, y, rot);
    paint(from, entry, entry);
    if (!ok) return false;
    remove(from, entry);
  } else if (!canPlace(to, entry.it, x, y, rot)) return false;
  place(to, entry, x, y, rot);
  return true;
}

export function merge(src, dst) {
  const cap = getTables().items.stack[dst.it]; if (!stacksWith(src, dst)) return false;
  const t = Math.min(src.n, cap - dst.n); dst.n += t; src.n -= t;
  if (!src.n && src.parent) remove(src.parent, src);
  return true;
}

// Split n off a stack into a free spot of `to` (default: same grid). Returns the new entry or null.
export function split(entry, n, to = entry.parent) {
  if (n < 1 || n >= entry.n || entry.aff) return null;
  const spot = findFit(to, entry.it); if (!spot) return null;
  entry.n -= n; const e = makeEntry(entry.it, n); place(to, e, spot.x, spot.y, spot.rot); return e;
}

export function rotate(entry) { // rotate in place if the rotated footprint fits
  const g = entry.parent; if (!g || getTables().items.w[entry.it] === getTables().items.h[entry.it]) return false;
  paint(g, entry, null);
  const ok = canPlace(g, entry.it, entry.x, entry.y, entry.rot ^ 1);
  if (ok) entry.rot ^= 1;
  paint(g, entry, entry); return ok;
}

// ---- save / load (cells are rebuilt, nested container grids included) ----
export function serialize(g) {
  return { w: g.w, h: g.h, e: g.entries.map((e) => { const o = { i: getTables().items.ids[e.it], n: e.n, x: e.x, y: e.y }; if (e.rot) o.r = 1; if (e.aff) o.a = e.aff; if (e.grid) o.g = serialize(e.grid); return o; }) };
}
export function deserialize(d, owner = null) {
  const T = getTables().items, g = newGrid(d.w, d.h, owner);
  for (const o of d.e) {
    const it = T.index[o.i]; if (it === undefined) continue; // item removed from the catalogue: drop it silently
    const e = makeEntry(it, o.n, o.a); if (o.g && e.grid) { const sub = deserialize(o.g, e); e.grid = sub; }
    place(g, e, o.x, o.y, o.r || 0);
  }
  return g;
}
export function* walk(g) { for (const e of g.entries) yield e; }

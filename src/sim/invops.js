// Inventory actions the popup calls: drop, quick-move, loot containers (crates), hotbar. Pure game logic, no DOM.
import { getTables } from '../core/data.js';
import { newGrid, addTo, findFit, place, remove, makeEntry, move, merge, stacksWith, owns } from './inventory.js';
import { grids, equip, unequip, slotsFor } from './equipment.js';
import { rollTable } from './loot.js';
import { T } from '../tiles.js';

export const HOT_SLOTS = 4;

// where an entry lives: 'grid' (entry.parent set), or an equipment slot name
export const slotOf = (inv, entry) => { for (const s in inv.equip) if (inv.equip[s] === entry) return s; return null; };
const detach = (inv, entry) => { if (entry.parent) remove(entry.parent, entry); else { const s = slotOf(inv, entry); if (s) delete inv.equip[s]; } };

// A ground drop for an entry; containers keep their contents (the live grid travels with the drop)
export function dropFor(game, e, n, x, y, life = 300, held = 1) {
  const d = { x, y, it: e.it, n, aff: e.aff, life: e.grid ? Math.max(life, 3600) : life, held }; // loaded containers linger much longer
  if (e.grid) d.grid = e.grid;
  game.drops.push(d); return d;
}

export function dropToGround(game, entry, n = entry.n) {
  n = Math.min(n, entry.n);
  const p = game.p, ang = game.rng() * 6.283;
  if (game.loot && game.loot.entry === entry) game.loot = null; // dropping the bag you have open closes it
  dropFor(game, entry, n, p.x + Math.cos(ang) * 26, p.y + Math.sin(ang) * 26);
  if (n >= entry.n) { detach(game.p.inv, entry); game.refreshAfterInv(); } else entry.n -= n;
  return true;
}

// ---- the vicinity: ground items within reach, shown in the inventory so they can be taken on purpose ----
export const VICINITY = 96;
export function nearbyDrops(game, r = VICINITY) {
  const p = game.p, out = [];
  for (const d of game.drops) { const dx = d.x - p.x, dy = d.y - p.y; if (dx * dx + dy * dy <= r * r) out.push(d); }
  return out.sort((a, b) => (a.x - p.x) ** 2 + (a.y - p.y) ** 2 - (b.x - p.x) ** 2 - (b.y - p.y) ** 2);
}
const removeDrop = (game, d) => { const i = game.drops.indexOf(d); if (i >= 0) { game.drops[i] = game.drops[game.drops.length - 1]; game.drops.pop(); } };
// take a ground item into the first spot that fits (stacks top up); partial stacks leave the rest on the ground
export function takeDrop(game, d) {
  d.held = 0;
  const ok = game.pickup(d); if (ok) removeDrop(game, d);
  return ok;
}
export function takeAllNearby(game) { let n = 0; for (const d of nearbyDrops(game)) if (takeDrop(game, d)) n++; return n; }
// take a ground item and place it exactly at (x, y) of a grid (or merge there); false leaves it on the ground
export function takeDropTo(game, d, grid, x, y, rot = 0) {
  const T = getTables().items; if (T.flags[d.it] & 32) return takeDrop(game, d); // resources go to the counters
  const e = makeEntry(d.it, d.n, d.aff); if (d.grid) { e.grid = d.grid; d.grid.owner = e; }
  if (d.grid && owns(e, grid)) return false;
  const under = grid.cells[y * grid.w + x];
  if (under && stacksWith(e, under)) { merge(e, under); if (e.n > 0) { d.n = e.n; return false; } removeDrop(game, d); game.refreshAfterInv(); return true; }
  if (!place(grid, e, x, y, rot)) return false;
  removeDrop(game, d); game.refreshAfterInv(); return true;
}
export function takeDropToSlot(game, d, slot) {
  if (!slotsFor(d.it).includes(slot)) return false;
  const inv = game.p.inv, e = makeEntry(d.it, d.n, d.aff); if (d.grid) { e.grid = d.grid; d.grid.owner = e; }
  if (!equip(inv, e, slot)) return false;
  removeDrop(game, d); game.refreshAfterInv(); return true;
}

// ---- opening a loose container (lootbag, crate item) from the inventory ----
export function openBag(game, entry) {
  if (!entry.grid) return false;
  game.loot = { title: getTables().items.name[entry.it], grid: entry.grid, x: game.p.x, y: game.p.y, persistent: true, entry };
  return true;
}

// put an existing entry (contents intact) into the first grid with room; stackables top up existing stacks first
export function giveEntry(grs, entry) {
  const T = getTables().items;
  if (T.stack[entry.it] > 1 && !entry.aff && !entry.grid) {
    let left = entry.n;
    for (const g of grs) { left = addTo(g, entry.it, left); if (!left) break; }
    entry.n = left; if (!left && entry.parent) remove(entry.parent, entry);
    return left === 0;
  }
  for (const g of grs) {
    if (g.owner === entry) continue;
    const s = findFit(g, entry.it); if (s) { if (entry.parent) remove(entry.parent, entry); place(g, entry, s.x, s.y, s.rot); return true; }
  }
  return false;
}

// shift-click: loot <-> your grids when a loot container is open; otherwise equip/unequip, else hop between your grids
export function quickMove(game, entry) {
  const inv = game.p.inv, loot = game.loot, slot = slotOf(inv, entry);
  if (slot) { const ok = unequip(inv, slot); if (ok) game.refreshAfterInv(); return ok; }
  const mine = grids(inv);
  if (loot && entry.parent === loot.grid) { const ok = giveEntry(mine, entry); if (ok) game.refreshAfterInv(); return ok; }
  if (loot) return giveEntry([loot.grid], entry);
  if (getTables().items.raw[entry.it].slot) return !!game.equipEntry(entry);
  return giveEntry(mine.filter((g) => g !== entry.parent), entry);
}

// move an equipped item straight onto a grid cell
export function unequipTo(game, slot, to, x, y, rot = 0) {
  const inv = game.p.inv, e = inv.equip[slot]; if (!e || !to) return false;
  if (to.owner === e) return false;
  e.parent = null;
  if (!move(e, to, x, y, rot)) return false;
  delete inv.equip[slot]; game.refreshAfterInv(); return true;
}

// ---- loot containers: a crate opens as a second grid; whatever you leave behind is dropped when you walk away or close it ----
export function openLoot(game, title, entries, w = 8, h = 5) {
  const T = getTables().items, grid = newGrid(w, h), spill = [];
  for (const r of entries) { const left = addTo(grid, r.it, r.n, r.aff); if (left) spill.push({ it: r.it, n: left, aff: r.aff }); }
  game.loot = { title, grid, x: game.p.x, y: game.p.y };
  for (const s of spill) game.drops.push({ x: game.p.x, y: game.p.y + 14, it: s.it, n: s.n, aff: s.aff, life: 120, held: 1 });
  game.events.push({ type: 'openloot' });
  return grid;
}
// a player-built chest / locker: the live world grid is shown, and it stays put when closed
export function openStorage(game, x, y) {
  const grid = game.world.storageAt(x, y); if (!grid) return false;
  game.loot = { title: game.world.get(x, y) === T.LOCKER ? 'Locker' : 'Chest', grid, x: game.p.x, y: game.p.y, persistent: true };
  game.events.push({ type: 'openloot' });
  return true;
}
export function takeAll(game) {
  if (!game.loot) return 0;
  let moved = 0; const mine = grids(game.p.inv);
  for (const e of [...game.loot.grid.entries]) { const before = e.n; if (giveEntry(mine, e) || e.n < before) moved++; }
  if (moved) game.refreshAfterInv();
  return moved;
}
export function closeLoot(game) {
  const L = game.loot; if (!L) return;
  game.loot = null;
  if (L.persistent) return;
  for (const e of L.grid.entries) dropFor(game, e, e.n, L.x + (game.rng() - 0.5) * 30, L.y + (game.rng() - 0.5) * 30);
  if (L.grid.entries.length) game.say('You left some loot behind.');
}

// ---- hotbar: slots remember an item TYPE; using one consumes a matching stack from anywhere in your inventory ----
export function assignHot(game, i, it) { if (i < 0 || i >= HOT_SLOTS) return false; game.p.hot[i] = it; return true; }
export function useHot(game, i) {
  const it = game.p.hot[i]; if (it === undefined || it < 0) return false;
  const r = game.useItem(it); return !!r;
}
export function rollCrate(game, entries, tier) { return rollTable(game.rng, entries, tier, game.s.luck || 0); }

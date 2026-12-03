// Equipment slots and the player's whole inventory: pockets + equipped containers (belt, vest, backpack).
import { getTables } from '../core/data.js';
import { newGrid, makeEntry, addTo, countIn, takeFrom, place, remove, findFit, serialize, deserialize } from './inventory.js';

export const EQUIP_SLOTS = ['weapon1', 'weapon2', 'head', 'body', 'legs', 'hands', 'feet', 'accessory', 'vest', 'backpack', 'belt'];
export const POCKETS = [6, 4];
const ARMOR = ['head', 'body', 'legs', 'hands', 'feet'];

export function newInventory() { return { pockets: newGrid(POCKETS[0], POCKETS[1]), equip: {} }; }

// every grid items can live in right now, in the order new loot goes in
export function grids(inv) {
  const out = [inv.pockets];
  for (const s of ['belt', 'vest', 'backpack']) if (inv.equip[s] && inv.equip[s].grid) out.push(inv.equip[s].grid);
  return out;
}

export function slotsFor(it) {
  const I = getTables().items, s = I.raw[it].slot;
  if (!s) return [];
  return s === 'weapon' ? ['weapon1', 'weapon2'] : [s];
}

// ---- items in the whole inventory ----
export function invAdd(inv, it, n, aff) { // returns the count that did not fit
  for (const g of grids(inv)) { n = addTo(g, it, n, aff); if (!n) return 0; }
  return n;
}
export function invCount(inv, it) { let n = 0; for (const g of grids(inv)) n += countIn(g, it); return n; }
export function invTake(inv, it, n) {
  if (invCount(inv, it) < n) return false;
  for (const g of grids(inv)) { n -= takeFrom(g, it, n); if (!n) break; }
  return true;
}
export function invEntries(inv) { const out = []; for (const g of grids(inv)) for (const e of g.entries) out.push(e); return out; }
export function invCanFit(inv, it, n) { // dry run: copy-free check by trying a throwaway add on clones is overkill; count free space instead
  const I = getTables().items, cap = I.stack[it]; let room = 0;
  for (const g of grids(inv)) {
    for (const e of g.entries) if (e.it === it && !e.aff && cap > 1) room += cap - e.n;
    // whole free stacks that fit: greedy by probing a scratch copy of the occupancy
    const cells = g.cells.slice(), probe = { ...g, cells }; let k = 0;
    while (room + k * cap < n) { const spot = findFit(probe, it); if (!spot) break; const [w, h] = spot.rot ? [I.h[it], I.w[it]] : [I.w[it], I.h[it]]; for (let y = spot.y; y < spot.y + h; y++) for (let x = spot.x; x < spot.x + w; x++) cells[y * g.w + x] = 1; k++; }
    room += k * cap; if (room >= n) return true;
  }
  return room >= n;
}

// ---- equip / unequip ----
// Equip an entry that lives somewhere in the inventory. Whatever it replaces goes back where the entry came from.
// Returns the slot name or null (with a reason in game.say via the caller).
export function equip(inv, entry, slot) {
  const opts = slotsFor(entry.it); if (!opts.length) return null;
  slot = slot && opts.includes(slot) ? slot : opts.find((s) => !inv.equip[s]) || opts[0];
  const from = entry.parent, old = inv.equip[slot];
  if (from) remove(from, entry);
  if (old) {
    const spot = from && findFit(from, old.it);
    const target = spot ? from : grids(inv).find((g) => findFit(g, old.it));
    const s2 = spot || (target && findFit(target, old.it));
    if (!target || !s2) { if (from) place(from, entry, entry.x, entry.y, entry.rot); return null; } // nowhere to put the old item
    place(target, old, s2.x, s2.y, s2.rot);
  }
  inv.equip[slot] = entry; entry.parent = null; return slot;
}
export function unequip(inv, slot) {
  const e = inv.equip[slot]; if (!e) return false;
  // a container cannot go inside itself; try the other grids
  for (const g of grids(inv)) {
    if (g.owner === e) continue;
    const spot = findFit(g, e.it); if (spot) { delete inv.equip[slot]; place(g, e, spot.x, spot.y, spot.rot); return true; }
  }
  return false;
}

// ---- persistence ----
export function serializeInv(inv) {
  const T = getTables().items, eq = {};
  for (const s in inv.equip) { const e = inv.equip[s], o = { i: T.ids[e.it], n: e.n }; if (e.aff) o.a = e.aff; if (e.grid) o.g = serialize(e.grid); eq[s] = o; }
  return { pockets: serialize(inv.pockets), equip: eq };
}
export function deserializeInv(d) {
  const T = getTables().items, inv = { pockets: deserialize(d.pockets), equip: {} };
  for (const s in d.equip) {
    const o = d.equip[s], it = T.index[o.i]; if (it === undefined || !EQUIP_SLOTS.includes(s)) continue;
    const e = makeEntry(it, o.n, o.a); if (o.g && e.grid) e.grid = deserialize(o.g, e);
    inv.equip[s] = e;
  }
  return inv;
}
export { ARMOR };

// what the stats model sees: armor/accessories/containers plus the weapon in hand (so its affixes count)
export function gearList(inv, activeSlot) {
  const out = [];
  for (const s in inv.equip) if (s !== 'weapon1' && s !== 'weapon2') out.push(inv.equip[s]);
  if (inv.equip[activeSlot]) out.push(inv.equip[activeSlot]);
  return out;
}
export function starterInventory() {
  const T = getTables().items, inv = newInventory();
  inv.equip.weapon1 = makeEntry(T.index.makeshift_pistol); inv.equip.weapon2 = makeEntry(T.index.baseball_bat);
  addTo(inv.pockets, T.index.scrap_rounds, 48);
  return inv;
}

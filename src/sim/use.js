// The temporary inventory ("bag" of stacks), item use, potions and crafting.
// Step 4 replaces the bag with real grids; the rules below (use effects, recipes, caps) stay.
import { getTables } from '../core/data.js';
import { FLAG_USABLE, FLAG_RESOURCE } from '../core/items.js';
import { itemName } from './loot.js';

import { invAdd, invCount, invTake, invCanFit, grids } from './equipment.js';
import { makeEntry } from './inventory.js';
import { giveEntry } from './invops.js';
export const bagCount = (game, it) => invCount(game.p.inv, it);
export const bagTake = (game, it, n) => invTake(game.p.inv, it, n);
// Add to the inventory; anything that does not fit lands on the ground at the player's feet.
export function bagAdd(game, it, n, aff) {
  const left = invAdd(game.p.inv, it, n, aff);
  if (left > 0) { game.drops.push({ x: game.p.x, y: game.p.y + 10, it, n: left, aff, life: 120 }); game.say('Your pack is full. The rest was dropped.', 'warn'); }
  return left;
}

// Called when the player touches a ground drop.
// Called when the player touches a ground drop. Returns true when the whole stack was taken.
export function pickup(game, d) {
  const T = getTables().items, p = game.p, id = T.ids[d.it];
  if (T.flags[d.it] & FLAG_RESOURCE) p.res[id] += d.n;
  else if (d.grid) { // a container dropped with its contents: it comes back whole
    const e = makeEntry(d.it, 1, d.aff); e.grid = d.grid; d.grid.owner = e;
    if (!giveEntry(grids(p.inv), e)) { if ((game.fullT || 0) <= 0) { game.say('Your pack is full.', 'warn'); game.fullT = 3; } return false; }
    game.events.push({ type: 'pickup', it: d.it, n: 1 });
  } else {
    const got = d.n, left = invAdd(p.inv, d.it, d.n, d.aff);
    if (left > 0) {
      d.n = left;
      if (got === left) { if ((game.fullT || 0) <= 0) { game.say('Your pack is full.', 'warn'); game.fullT = 3; } return false; }
    }
    const took = got - left;
    if (T.rarity[d.it] >= 2) game.say(`+${took > 1 ? took + ' ' : ''}${itemName(d.it, d.aff)}`, T.rarity[d.it] >= 3 ? 'good' : undefined);
    game.events.push({ type: 'pickup', it: d.it, n: took });
    return left === 0;
  }
  game.events.push({ type: 'pickup', it: d.it, n: d.n });
  return true;
}

// Use one item from the bag. Returns a message string on success, or null (with game.say) on refusal.
export function useItem(game, it) {
  const T = getTables(), I = T.items, p = game.p, raw = I.raw[it];
  if (!(I.flags[it] & FLAG_USABLE) || bagCount(game, it) < 1) return null;
  const u = raw.use, id = I.ids[it];
  if (u.cd && (p.cd[id] || 0) > 0) { game.say(`${raw.name} is on cooldown (${Math.ceil(p.cd[id])} s).`); return null; }
  if (u.heal && !u.stat && p.hp >= game.s.maxHp) { game.say('Already at full health.'); return null; }
  let msg = `Used ${raw.name}.`;
  if (u.stat) {
    const cap = T.stats.potionCap; let gained = 0;
    for (const [a, n] of Object.entries(u.stat)) { const cur = p.pts[a] || 0, add = Math.min(n, cap - cur); if (add > 0) { p.pts[a] = cur + add; gained += add; } }
    if (!gained) { game.say('That attribute is already at its limit.'); return null; }
    msg = `${raw.name}: +${gained} ${Object.keys(u.stat).map((a) => a.toUpperCase()).join('/')}.`;
  }
  if (u.maxHp) { p.perm.maxHp = (p.perm.maxHp || 0) + u.maxHp; }
  if (u.lore && !p.lore.includes(u.lore)) p.lore.push(u.lore);
  if (u.buff) p.buffs.push({ k: u.buff.k, v: u.buff.v, t: u.buff.t });
  if (u.regen) p.buffs.push({ k: 'regenHp', v: u.regen.hp / u.regen.t, t: u.regen.t });
  if (u.cd) p.cd[id] = u.cd;
  bagTake(game, it, 1);
  game.recalc();
  if (u.heal) p.hp = Math.min(game.s.maxHp, p.hp + u.heal);
  if (u.xp) game.addXp(u.xp);
  game.say(msg, 'good');
  return msg;
}

export function canCraft(game, r) { return r.in.every(([it, n]) => bagCount(game, it) >= n); }
export function craft(game, recipeId) {
  const r = getTables().recipes.find((x) => x.id === recipeId);
  if (!r) return false;
  if (!canCraft(game, r)) { game.say('Missing ingredients.'); return false; }
  for (const [it, n] of r.in) bagTake(game, it, n);
  bagAdd(game, r.out, r.n);
  game.say(`Crafted ${r.n > 1 ? r.n + ' ' : ''}${getTables().items.name[r.out]}.`, 'good');
  return true;
}

// Cooldowns, timed buffs and regeneration buffs.
export function tickUse(game, dt) {
  const p = game.p; let changed = false;
  if (game.fullT > 0) game.fullT -= dt;
  for (const k in p.cd) { if (p.cd[k] > 0) p.cd[k] = Math.max(0, p.cd[k] - dt); }
  for (let i = p.buffs.length - 1; i >= 0; i--) {
    const b = p.buffs[i]; b.t -= dt;
    if (b.k === 'regenHp') p.hp = Math.min(game.s.maxHp, p.hp + b.v * dt);
    if (b.t <= 0) { p.buffs.splice(i, 1); changed = true; }
  }
  if (changed) game.recalc();
}

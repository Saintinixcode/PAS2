// The temporary inventory ("bag" of stacks), item use, potions and crafting.
// Step 4 replaces the bag with real grids; the rules below (use effects, recipes, caps) stay.
import { getTables } from '../core/data.js';
import { FLAG_USABLE, FLAG_RESOURCE } from '../core/items.js';
import { AMMO_CAP } from './constants.js';
import { itemName } from './loot.js';

export function bagCount(game, it) { let n = 0; for (const s of game.p.bag) if (s.it === it) n += s.n; return n; }

export function bagAdd(game, it, n, aff) {
  const T = getTables().items, bag = game.p.bag, cap = T.stack[it];
  if (aff || cap === 1) { for (let i = 0; i < n; i++) bag.push({ it, n: 1, aff }); return; }
  for (const s of bag) { if (s.it === it && !s.aff && s.n < cap) { const t = Math.min(n, cap - s.n); s.n += t; n -= t; if (!n) return; } }
  while (n > 0) { const t = Math.min(n, cap); bag.push({ it, n: t }); n -= t; }
}

export function bagTake(game, it, n) {
  if (bagCount(game, it) < n) return false;
  const bag = game.p.bag;
  for (let i = bag.length - 1; i >= 0 && n > 0; i--) {
    if (bag[i].it !== it) continue;
    const t = Math.min(n, bag[i].n); bag[i].n -= t; n -= t;
    if (!bag[i].n) bag.splice(i, 1);
  }
  return true;
}

// Called when the player touches a ground drop.
export function pickup(game, d) {
  const T = getTables().items, p = game.p, id = T.ids[d.it];
  if (id === 'scrap_rounds') p.ammo = Math.min(AMMO_CAP, p.ammo + d.n); // pistol ammo still lives in the counter until Step 4
  else if (T.flags[d.it] & FLAG_RESOURCE) p.res[id] += d.n;
  else bagAdd(game, d.it, d.n, d.aff);
  if (T.rarity[d.it] >= 2 && !(T.flags[d.it] & FLAG_RESOURCE)) game.say(`+${d.n > 1 ? d.n + ' ' : ''}${itemName(d.it, d.aff)}`, T.rarity[d.it] >= 3 ? 'good' : undefined);
  game.events.push({ type: 'pickup', it: d.it, n: d.n });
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
  for (const k in p.cd) { if (p.cd[k] > 0) p.cd[k] = Math.max(0, p.cd[k] - dt); }
  for (let i = p.buffs.length - 1; i >= 0; i--) {
    const b = p.buffs[i]; b.t -= dt;
    if (b.k === 'regenHp') p.hp = Math.min(game.s.maxHp, p.hp + b.v * dt);
    if (b.t <= 0) { p.buffs.splice(i, 1); changed = true; }
  }
  if (changed) game.recalc();
}

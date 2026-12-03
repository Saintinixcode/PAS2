import { TS } from '../tiles.js';
import { dist2 } from './constants.js';
import { UPGRADES } from './upgrades.js';
import { getTables } from '../core/data.js';
import { FLAG_AMMO } from '../core/items.js';
import { gearList, invCount, invAdd, invCanFit, invEntries } from './equipment.js';
import { applyStats } from './stats.js';

export function recalc(game) {
  const s = { rate: 0.55, damage: 10, count: 1, pierce: 0, range: 300, speed: 150, maxHp: 100, regen: 0, magnet: 70, harvest: 1, blades: 0 };
  for (const u of UPGRADES) for (let i = 0; i < (game.p.up[u.id] || 0); i++) u.apply(s);
  game.p.gear = gearList(game.p.inv, weaponSlot(game.p));
  applyStats(game.p, s); // attributes, gear, sets, buffs
  game.s = s;
  game.p.hp = Math.min(game.p.hp, s.maxHp);
}

// ---------- weapons: p.weapon is 0 or 1 = the weapon1 / weapon2 slot; stats come from the equipped item ----
const FISTS = { name: 'Fists', kind: 'melee', damage: 6, rate: 0.5, range: 34, arc: 1.7, knockback: 120, ammo: -1 };
export const weaponSlot = (p) => (p.weapon ? 'weapon2' : 'weapon1');
export function refreshWeapon(game) {
  const e = game.p.inv.equip[weaponSlot(game.p)];
  if (game.wdef && e === game.wentry) return false;
  const I = getTables().items;
  game.wentry = e;
  game.wdef = e ? { ...I.raw[e.it].weapon, name: I.name[e.it], ammo: I.ammo[e.it] } : FISTS;
  game.p.reload = 0; // switching cancels a reload
  return true;
}
export function setWeapon(game, i) {
  if (i !== 0 && i !== 1) return false;
  game.p.weapon = i; refreshWeapon(game); game.recalc();
  return true;
}
// loaded rounds live in p.mag; the reserve is whatever ammo of the right type is in the inventory
export function ammoCount(game) { const a = game.wdef.ammo; return a >= 0 ? invCount(game.p.inv, a) : 0; }

export function hurtPlayer(game, dmg, acid = false) {
  game.p.hp -= Math.max(1, dmg * game.s.dmgTaken * (acid ? game.s.acidMul : 1));
  game.events.push({ type: 'hurt' });
}

// TEMPORARY until the Crafting tab (Step 6): 5 scrap -> 5 rounds.
export function convertScrap(game) {
  const p = game.p, rounds = getTables().items.index.scrap_rounds;
  if (p.res.scrap < 5 || !invCanFit(p.inv, rounds, 5)) return false;
  p.res.scrap -= 5; invAdd(p.inv, rounds, 5);
  return true;
}

// ---------- death ----------
export function die(game) {
  game.dead = true; game.stats.deaths++;
  const r = game.p.res;
  for (const k in r) r[k] = Math.floor(r[k] / 2);
  const I = getTables().items; // half of every ammo stack is lost
  for (const e of invEntries(game.p.inv)) if (I.flags[e.it] & FLAG_AMMO) e.n = Math.max(1, Math.ceil(e.n / 2));
  game.p.reload = 0;
  game.events.push({ type: 'death' });
}

export function respawn(game) {
  const h = game.world.home;
  game.world.preload((h.x + 0.5) * TS, (h.y + 2.5) * TS);
  game.p.x = (h.x + 0.5) * TS; game.p.y = (h.y + 2.5) * TS; game.p.hp = game.s.maxHp;
  const hx = (h.x + 0.5) * TS, hy = (h.y + 0.5) * TS;
  for (const e of game.enemies) if (dist2(e.x, e.y, hx, hy) <= 500 * 500) { e.dead = true; e.vanish = true; }
  game.reap();
  for (const b of game.bullets) game.bulletPool.push(b);
  game.bullets.length = 0; game.dead = false;
}

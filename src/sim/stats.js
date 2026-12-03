// Character stats: five attributes (STR AGI END PER WIT) plus gear, affixes, set bonuses and buffs all
// reduce to one flat table of bonus keys (damagePct, speedPct, maxHp, armor ...), which recalc() applies.
import { getTables } from '../core/data.js';

// Stats of one item instance = its base stats + its affixes.
export function addItemStats(out, it, aff) {
  const T = getTables(), base = T.items.raw[it].stats;
  if (base) for (const k in base) out[k] = (out[k] || 0) + base[k];
  if (aff) for (const a of aff) { const st = T.affixes.list[a].stats; for (const k in st) out[k] = (out[k] || 0) + st[k]; }
  return out;
}

// Sum of everything the character gets that is not an attribute point: gear, set bonuses, buffs, permanent boosts.
export function bonuses(p) {
  const T = getTables(), cfg = T.stats, out = {}, sets = {};
  for (const g of p.gear) {
    addItemStats(out, g.it, g.aff);
    const set = T.items.raw[g.it].set; if (set) sets[set] = (sets[set] || 0) + 1;
  }
  for (const s in sets) { const def = cfg.sets[s]; if (def && sets[s] >= def.need) for (const k in def.bonus) out[k] = (out[k] || 0) + def.bonus[k]; }
  for (const b of p.buffs) if (b.k !== 'regenHp') out[b.k] = (out[b.k] || 0) + b.v;
  for (const k in p.perm) out[k] = (out[k] || 0) + p.perm[k];
  return out;
}

// Attribute totals = base + potion points + gear/affix points.
export function attributes(p, bon = bonuses(p)) {
  const cfg = getTables().stats, out = {};
  for (const a of cfg.attrs) out[a] = cfg.base + (p.pts[a] || 0) + (bon[a] || 0);
  return out;
}

// Applied on top of the upgrade-derived stat block `s` (see player.recalc).
export function applyStats(p, s) {
  const cfg = getTables().stats, bon = bonuses(p), attr = attributes(p, bon), b = { ...bon };
  for (const a of cfg.attrs) { const d = attr[a] - cfg.base, pp = cfg.perPoint[a]; for (const k in pp) b[k] = (b[k] || 0) + pp[k] * d; }
  const f = (k) => 1 + (b[k] || 0) / 100;
  s.attr = attr; s.bonus = b;
  s.damage *= f('damagePct'); s.meleeMul = f('meleePct'); // melee also gets damagePct through s.damage
  s.knockMul = f('knockbackPct'); s.speed *= Math.max(0.4, f('speedPct')); s.reloadMul = Math.max(0.3, f('reloadPct'));
  s.maxHp += b.maxHp || 0; s.magnet *= Math.max(0.3, f('pickupPct')); s.range *= Math.max(0.3, f('rangePct'));
  s.xpMul = f('xpPct'); s.luck = b.luckPct || 0; s.magMul = Math.max(0.3, f('magPct')); s.acidMul = Math.max(0, 1 - (b.acidResistPct || 0) / 100);
  const armor = Math.max(0, (b.armor || 0) * f('armorPct'));
  s.armor = armor; s.dmgTaken = Math.max(cfg.minDamageTaken, cfg.armorK / (armor + cfg.armorK));
}

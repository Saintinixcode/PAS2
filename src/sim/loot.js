// Loot rolling and the ground drops it creates. Loot tables are data (data/loot.json) compiled at load.
import { getTables } from '../core/data.js';
import { FLAG_AFFIXABLE } from '../core/items.js';
import { TS } from '../tiles.js';

export function pickFromPool(rng, pool, tier) {
  const cum = pool.cum[tier], n = cum.length; if (!n) return -1;
  const total = cum[n - 1]; if (total <= 0) return -1;
  const r = rng() * total;
  let lo = 0, hi = n - 1;
  while (lo < hi) { const mid = (lo + hi) >> 1; if (cum[mid] > r) hi = mid; else lo = mid + 1; }
  return pool.list[lo];
}

// Rolled at drop time and stored on the item instance: up to one prefix and one suffix.
export function rollAffixes(rng, it) {
  const T = getTables(), A = T.affixes;
  if (!(T.items.flags[it] & FLAG_AFFIXABLE)) return undefined;
  const r = T.items.rarity[it];
  if (rng() >= A.chance[r]) return undefined;
  const g = A.byGroup[T.items.group[it]], kinds = [];
  if (g.prefix.length) kinds.push('prefix'); if (g.suffix.length) kinds.push('suffix');
  if (!kinds.length) return undefined;
  const first = kinds[(rng() * kinds.length) | 0], out = [];
  out.push(g[first][(rng() * g[first].length) | 0]);
  if (kinds.length > 1 && rng() < A.two[r]) { const other = first === 'prefix' ? 'suffix' : 'prefix'; out.push(g[other][(rng() * g[other].length) | 0]); }
  return out;
}

// "Rusty Baseball Bat of the Bull"
export function itemName(it, aff) {
  const T = getTables(); let name = T.items.name[it];
  if (aff) for (const a of aff) { const x = T.affixes.list[a]; name = x.kind === 'prefix' ? `${x.name} ${name}` : `${name} ${x.name}`; }
  return name;
}

// Roll a compiled table. Returns [{it, n, aff}] without touching the world (pure given rng) so it can be tested.
export function rollTable(rng, entries, tier, luck = 0, out = []) {
  const T = getTables().items;
  for (let i = 0; i < entries.length; i++) {
    const e = entries[i];
    const chance = Math.min(1, e.chance * (1 + luck / 100) + tier * e.tierBonus);
    if (rng() >= chance) continue;
    const n = e.nMin + ((rng() * (e.nMax - e.nMin + 1)) | 0);
    if (e.item >= 0) { out.push({ it: e.item, n, aff: undefined }); continue; }
    for (let k = 0; k < n; k++) {
      const it = pickFromPool(rng, e.pool, tier); if (it < 0) continue;
      out.push({ it, n: 1, aff: rollAffixes(rng, it) });
    }
  }
  return out;
}

// Drop the result of a table on the ground around (x, y), split into stack-sized piles.
export function dropLoot(game, entries, x, y, tier, life, spread = 22) {
  const T = getTables().items, rng = game.rng;
  const rolled = rollTable(rng, entries, tier, game.s.luck || 0);
  for (const r of rolled) {
    let left = r.n; const cap = T.stack[r.it];
    while (left > 0) {
      const n = Math.min(left, cap); left -= n;
      game.drops.push({ x: x + (rng() - 0.5) * spread * 2, y: y + (rng() - 0.5) * spread * 2, it: r.it, n, aff: r.aff, life });
    }
  }
  return rolled.length;
}
export const tierAt = (game, px, py) => game.world.tier(px / TS, py / TS);

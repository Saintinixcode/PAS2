// Items, loot, recipes, affixes and attribute rules: validation and compilation to typed-array tables.
// Everything here runs once at boot; per-frame code reads the tables by integer item index.

const fail = (m) => { throw new Error(m); };
export const FLAG_WEAPON = 1, FLAG_AMMO = 2, FLAG_AFFIXABLE = 4, FLAG_USABLE = 8, FLAG_CONTAINER = 16, FLAG_RESOURCE = 32;
export const SLOTS = ['', 'head', 'body', 'legs', 'hands', 'feet', 'weapon', 'accessory', 'vest', 'backpack', 'belt'];
const AFFIXABLE_GROUPS = new Set(['melee', 'ranged', 'armor']);

export function validateItems(d) {
  if (!d || !Array.isArray(d.items) || !d.groups || !Array.isArray(d.rarities)) fail('items.json: needs groups, rarities and items');
  const ids = new Set();
  for (const it of d.items) {
    const w = `items.json: "${it.id}"`;
    if (typeof it.id !== 'string' || !it.id) fail('items.json: every item needs an id');
    if (ids.has(it.id)) fail(`${w} is duplicated`);
    ids.add(it.id);
    if (typeof it.name !== 'string') fail(`${w} needs a name`);
    if (!d.groups[it.group]) fail(`${w} has unknown group "${it.group}"`);
    if (!d.rarities.includes(it.rarity)) fail(`${w} has unknown rarity "${it.rarity}"`);
    if (!Array.isArray(it.size) || it.size.length !== 2 || it.size.some((v) => !Number.isInteger(v) || v < 1 || v > 8)) fail(`${w}.size must be [w,h] with 1..8`);
    if (!Number.isInteger(it.stack) || it.stack < 1) fail(`${w}.stack must be a positive integer`);
    if (it.slot !== undefined && !SLOTS.includes(it.slot)) fail(`${w} has unknown slot "${it.slot}"`);
    if (it.weapon) {
      const k = it.weapon.kind;
      if (k !== 'ranged' && k !== 'melee') fail(`${w}.weapon.kind must be ranged or melee`);
      for (const f of k === 'ranged' ? ['damage', 'rate', 'mag', 'reload', 'range', 'speed', 'spread'] : ['damage', 'rate', 'range', 'arc', 'knockback']) if (typeof it.weapon[f] !== 'number') fail(`${w}.weapon.${f} must be a number`);
      if (it.slot !== 'weapon') fail(`${w} is a weapon and must use slot "weapon"`);
    }
    if (it.container && !(Array.isArray(it.container.grid) && it.container.grid.length === 2)) fail(`${w}.container.grid must be [w,h]`);
  }
  for (const it of d.items) {
    if (it.ammoType && !ids.has(it.ammoType)) fail(`items.json: "${it.id}".ammoType "${it.ammoType}" is not an item`);
    if (it.baseItem && !ids.has(it.baseItem)) fail(`items.json: "${it.id}".baseItem "${it.baseItem}" is not an item`);
  }
}

export function compileItems(d, statsCfg) {
  const items = d.items, n = items.length, groupNames = Object.keys(d.groups), rarityNames = d.rarities;
  const T = {
    n, ids: items.map((i) => i.id), index: {}, name: items.map((i) => i.name), desc: items.map((i) => i.desc || ''), raw: items,
    groupNames, rarityNames, slotNames: SLOTS, groupGlyph: groupNames.map((g) => d.groups[g].glyph), groupLabel: groupNames.map((g) => d.groups[g].label),
    glyph: items.map((i) => i.glyph || d.groups[i.group].glyph),
    w: new Uint8Array(n), h: new Uint8Array(n), stack: new Uint16Array(n), rarity: new Uint8Array(n), group: new Uint8Array(n), slot: new Uint8Array(n),
    value: new Uint16Array(n), minTier: new Uint8Array(n), flags: new Uint8Array(n), ammo: new Int16Array(n).fill(-1), base: new Int16Array(n).fill(-1),
  };
  items.forEach((it, i) => {
    T.index[it.id] = i;
    T.w[i] = it.size[0]; T.h[i] = it.size[1]; T.stack[i] = it.stack; T.rarity[i] = rarityNames.indexOf(it.rarity); T.group[i] = groupNames.indexOf(it.group);
    T.slot[i] = SLOTS.indexOf(it.slot || ''); T.value[i] = it.value || 0; T.minTier[i] = it.minTier || 0;
    let f = 0;
    if (it.weapon) f |= FLAG_WEAPON;
    if (it.group === 'ammo') f |= FLAG_AMMO;
    if (AFFIXABLE_GROUPS.has(it.group) && it.rarity !== 'legendary') f |= FLAG_AFFIXABLE;
    if (it.use) f |= FLAG_USABLE;
    if (it.container) f |= FLAG_CONTAINER;
    if (it.group === 'resource') f |= FLAG_RESOURCE;
    T.flags[i] = f;
  });
  items.forEach((it, i) => { if (it.ammoType) T.ammo[i] = T.index[it.ammoType]; if (it.baseItem) T.base[i] = T.index[it.baseItem]; });
  // items by group, for tabs / codex / pools
  T.byGroup = groupNames.map((_, g) => { const a = []; for (let i = 0; i < n; i++) if (T.group[i] === g) a.push(i); return a; });
  // armor sets must exist in stats.json
  for (const it of items) if (it.set && !statsCfg.sets[it.set]) fail(`items.json: "${it.id}".set "${it.set}" has no entry in stats.json sets`);
  for (const it of items) if (it.use && it.use.stat) for (const a of Object.keys(it.use.stat)) if (!statsCfg.attrs.includes(a)) fail(`items.json: "${it.id}" boosts unknown attribute "${a}"`);
  return T;
}

export function validateStats(d) {
  if (!Array.isArray(d.attrs) || !d.perPoint) fail('stats.json: needs attrs and perPoint');
  for (const a of d.attrs) if (!d.perPoint[a] || !d.names[a]) fail(`stats.json: attribute "${a}" needs perPoint and names`);
  for (const k of ['base', 'potionCap', 'armorK', 'minDamageTaken']) if (typeof d[k] !== 'number') fail(`stats.json: "${k}" must be a number`);
}

export function validateLoot(d, T) {
  if (!Array.isArray(d.rarityWeights) || d.rarityWeights.length !== 4) fail('loot.json: rarityWeights needs one row per danger tier (4)');
  for (const row of d.rarityWeights) if (row.length !== T.rarityNames.length) fail('loot.json: each rarityWeights row needs one weight per rarity');
  for (const [name, es] of Object.entries(d.tables)) for (const e of es) {
    if (e.item === undefined && e.pool === undefined) fail(`loot.json: table "${name}" entry needs item or pool`);
    if (e.item !== undefined && T.index[e.item] === undefined) fail(`loot.json: table "${name}" references unknown item "${e.item}"`);
    if (e.pool !== undefined && !d.pools[e.pool]) fail(`loot.json: table "${name}" references unknown pool "${e.pool}"`);
    if (typeof e.chance !== 'number' || e.chance < 0 || e.chance > 1) fail(`loot.json: table "${name}" chance must be 0..1`);
    if (e.n && !(e.n.length === 2 && e.n[0] >= 1 && e.n[1] >= e.n[0])) fail(`loot.json: table "${name}" n must be [min,max]`);
  }
  for (const [name, p] of Object.entries(d.pools)) if (p.ids) for (const id of p.ids) if (T.index[id] === undefined) fail(`loot.json: pool "${name}" references unknown item "${id}"`);
}

// A loot table is a list of independent rolls. A pool roll picks one item by rarity weight for the zone tier.
export function compileLoot(d, T) {
  const pools = {}, poolList = [];
  for (const [name, p] of Object.entries(d.pools)) {
    const list = [];
    if (p.ids) for (const id of p.ids) list.push(T.index[id]);
    else for (let i = 0; i < T.n; i++) {
      if (p.groups && !p.groups.includes(T.groupNames[T.group[i]])) continue;
      if (p.rarities && !p.rarities.includes(T.rarityNames[T.rarity[i]])) continue;
      if (p.maxRarity && T.rarity[i] > T.rarityNames.indexOf(p.maxRarity)) continue;
      list.push(i);
    }
    const cum = [0, 1, 2, 3].map((tier) => {
      const c = new Float32Array(list.length); let acc = 0;
      list.forEach((it, k) => {
        const w = T.minTier[it] > tier ? 0 : p.ids || p.flat ? 1 : d.rarityWeights[tier][T.rarity[it]] * (T.raw[it].dropWeight || 1);
        acc += w; c[k] = acc;
      });
      return c;
    });
    pools[name] = { name, list: Int32Array.from(list), cum, idx: poolList.length }; poolList.push(pools[name]);
  }
  const tables = {};
  for (const [name, es] of Object.entries(d.tables)) {
    tables[name] = es.map((e) => ({
      item: e.item !== undefined ? T.index[e.item] : -1, pool: e.pool !== undefined ? pools[e.pool] : null,
      chance: e.chance, nMin: e.n ? e.n[0] : 1, nMax: e.n ? e.n[1] : 1, tierBonus: e.tierBonus || 0,
    }));
  }
  return { tables, pools, poolList };
}

export const RECIPE_TABS = ['potion', 'medical', 'ammo', 'gear'], STATIONS = ['workbench'];
export function validateRecipes(d, T) {
  const ids = new Set();
  for (const r of d.recipes) {
    if (ids.has(r.id)) fail(`recipes.json: duplicate recipe "${r.id}"`); ids.add(r.id);
    if (T.index[r.out] === undefined) fail(`recipes.json: "${r.id}" makes unknown item "${r.out}"`);
    if (!RECIPE_TABS.includes(r.tab)) fail(`recipes.json: "${r.id}".tab must be one of ${RECIPE_TABS.join(', ')}`);
    if (r.station !== undefined && !STATIONS.includes(r.station)) fail(`recipes.json: "${r.id}".station must be one of ${STATIONS.join(', ')}`);
    if (r.in && r.in[r.out]) fail(`recipes.json: "${r.id}" needs its own product as an input`);
    if (!r.in || !Object.keys(r.in).length) fail(`recipes.json: "${r.id}" needs inputs`);
    for (const [k, v] of Object.entries(r.in)) { if (T.index[k] === undefined) fail(`recipes.json: "${r.id}" needs unknown item "${k}"`); if (!(v >= 1)) fail(`recipes.json: "${r.id}" needs a positive count of "${k}"`); }
  }
}
export function compileRecipes(d, T) {
  return d.recipes.map((r) => ({ id: r.id, name: r.name, tab: r.tab, station: r.station || null, out: T.index[r.out], n: r.n || 1, in: Object.entries(r.in).map(([k, v]) => [T.index[k], v]) }));
}

export function validateAffixes(d, T) {
  for (const a of d.affixes) {
    if (a.kind !== 'prefix' && a.kind !== 'suffix') fail(`affixes.json: "${a.id}".kind must be prefix or suffix`);
    for (const g of a.for) if (!T.groupNames.includes(g)) fail(`affixes.json: "${a.id}" targets unknown group "${g}"`);
    if (!a.stats || !Object.keys(a.stats).length) fail(`affixes.json: "${a.id}" needs stats`);
  }
}
export function compileAffixes(d, T) {
  const byGroup = T.groupNames.map(() => ({ prefix: [], suffix: [] }));
  d.affixes.forEach((a, i) => { for (const g of a.for) byGroup[T.groupNames.indexOf(g)][a.kind].push(i); });
  return { list: d.affixes, byGroup, chance: T.rarityNames.map((r) => d.chance[r] || 0), two: T.rarityNames.map((r) => d.twoAffixChance[r] || 0), index: Object.fromEntries(d.affixes.map((a, i) => [a.id, i])) };
}

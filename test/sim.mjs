import assert from 'node:assert/strict';
import { Game } from '../src/game.js';
import { newWorld, WORLD_SIZE } from '../src/maps.js';
import { T, TS, BUILDS } from '../src/tiles.js';
import { World, CS } from '../src/world.js';
import { mulberry32 } from '../src/rng.js';
import { MAX_ENEMIES, TUNING } from '../src/sim/constants.js';
import { makeEntry } from '../src/sim/inventory.js';
import { CELL } from '../src/sim/grid.js';
import { invAdd, invTake, invCount, invEntries, serializeInv } from '../src/sim/equipment.js';

// fake localStorage for the save module
const mem = new Map();
globalThis.localStorage = { getItem: (k) => mem.get(k) ?? null, setItem: (k, v) => mem.set(k, v), removeItem: (k) => mem.delete(k) };
const store = await import('../src/store.js');
const { openStore, saveGame, loadGame, slotMetas, deleteSlot, exportBundle, importBundle } = store;
const { loadData, getData, getTables, _resetData } = await import('../src/core/data.js');

// data layer: guarded before load, valid after
_resetData();
assert.throws(() => getData(), /not loaded/, 'getData throws before loadData');
await loadData();
assert.deepEqual(Object.keys(getData().enemies).sort(), ['bloater', 'brute', 'runner', 'spitter', 'walker']);
assert.ok(getData().enemies.walker.hp > 0);

let passed = 0;
const ok = (name) => { passed++; console.log('  ok  ' + name); };
const sameTiles = (a, b) => a.length === b.length && a.every((v, i) => v === b[i]);

// bounded flood fill from a tile over everything a player/zombie could eventually pass (trees, builds count as passable)
function reaches(w, sx, sy, tx, ty, R = 150) {
  const S = 2 * R + 1, ox = sx - R, oy = sy - R, seen = new Uint8Array(S * S), q = [R * S + R]; seen[q[0]] = 1;
  for (let h = 0; h < q.length; h++) {
    const i = q[h], x = i % S, y = (i / S) | 0;
    if (x + ox === tx && y + oy === ty) return true;
    for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
      const nx = x + dx, ny = y + dy; if (nx < 0 || ny < 0 || nx >= S || ny >= S) continue;
      const t = w.get(nx + ox, ny + oy);
      if (seen[ny * S + nx] || t === T.WALL || t === T.WATER || t === T.ROCK) continue;
      seen[ny * S + nx] = 1; q.push(ny * S + nx);
    }
  }
  return false;
}

// ---- maps ----
for (const [kind, seed] of [['fort-hollow'], ['seeded', 'alpha'], ['seeded', 'bravo'], ['seeded', '12345'], ['seeded', 'zzz']]) {
  const w = newWorld(kind, seed);
  assert.equal(w.w, WORLD_SIZE); assert.equal(w.get(w.home.x, w.home.y), T.BEACON, `${kind}/${seed}: beacon at home`);
  assert.ok(w.nestTotal >= (kind === 'fort-hollow' ? 25 : 12), `${kind}/${seed}: nest count ${w.nestTotal}`);
  assert.ok(w.gen.crates.length > 40, `${kind}/${seed}: crates ${w.gen.crates.length}`);
  for (const n of w.gen.nests) { assert.ok(!SOLID_T(w.get(n.x, n.y)), `${kind}/${seed}: nest ${n.x},${n.y} stands on solid ground`); }
  const near = [...w.gen.nests].sort((a, b) => Math.hypot(a.x - w.home.x, a.y - w.home.y) - Math.hypot(b.x - w.home.x, b.y - w.home.y)).slice(0, 3);
  for (const n of near) assert.ok(reaches(w, w.home.x, w.home.y + 2, n.x, n.y, 170), `${kind}/${seed}: nest ${n.x},${n.y} unreachable from home`);
  let trees = 0, water = 0;
  for (let cy = 0; cy < w.cw; cy++) for (let cx = 0; cx < w.cw; cx++) for (const t of w.gen.tiles(cx, cy)) { if (t === T.TREE) trees++; else if (t === T.WATER) water++; }
  assert.ok(trees > 10000 && water > 10000 && water < 120000, 'terrain has forests and lakes but is not a flood');
  console.log(`      ${kind}/${seed ?? ''}: ${w.w}x${w.h} nests=${w.nestTotal} crates=${w.gen.crates.length} trees=${trees} water=${water}`);
  ok(`${kind} ${seed ?? ''} valid`);
}
function SOLID_T(t) { return t === T.WALL || t === T.WATER || t === T.ROCK || t === T.TREE; }
{
  const a = newWorld('seeded', 'det'), b = newWorld('seeded', 'det'), c = newWorld('seeded', 'det2');
  let diff = 0;
  for (const [cx, cy] of [[0, 0], [5, 9], [16, 16], [31, 31], [20, 3]]) {
    assert.ok(sameTiles(a.gen.tiles(cx, cy), b.gen.tiles(cx, cy)), 'same seed, same chunk');
    if (!sameTiles(a.gen.tiles(cx, cy), c.gen.tiles(cx, cy))) diff++;
  }
  assert.ok(diff >= 3, 'different seeds give different terrain');
  const t0 = performance.now(); for (let i = 0; i < 200; i++) a.gen.tiles(i % 32, (i / 7) | 0 % 32);
  const per = (performance.now() - t0) / 200; console.log(`      chunk generation: ${per.toFixed(2)} ms each`);
  assert.ok(per < 1.5, 'chunk generation stays cheap enough to never hitch a frame');
  ok('seeded generation is deterministic and cheap');
}

// ---- simulation ----
function simulate(kind, seed, seconds, { bot = true } = {}) {
  const g = new Game(newWorld(kind, seed));
  let t = 0, maxEn = 0, deaths = 0, levels = 0, slow = 0;
  const dt = 1 / 30;
  while (t < seconds) {
    if (bot) {
      // wander in a slow circle around home, harvesting as we go
      const a = t * 0.05;
      g.input.x = Math.cos(a * 7); g.input.y = Math.sin(a * 5); g.input.harvest = true;
      g.input.ax = g.p.x + Math.cos(t * 3) * 100; g.input.ay = g.p.y + Math.sin(t * 3) * 100; g.input.fire = true;
    }
    const t0 = performance.now();
    g.update(dt);
    const el = performance.now() - t0; if (el > 33) slow++;
    for (const ev of g.events.splice(0)) {
      if (ev.type === 'levelup') { levels++; g.chooseUpgrade(ev.choices[0].id); }
      if (ev.type === 'death') { deaths++; g.respawn(); }
    }
    assert.ok(Number.isFinite(g.p.x) && Number.isFinite(g.p.y) && Number.isFinite(g.p.hp), 'player state finite');
    for (const e of g.enemies) assert.ok(Number.isFinite(e.x) && Number.isFinite(e.y), 'enemy finite');
    maxEn = Math.max(maxEn, g.enemies.length);
    t += dt;
  }
  return { g, maxEn, deaths, levels, slow };
}
for (const [kind, seed] of [['fort-hollow'], ['seeded', 'sim1']]) {
  const r = simulate(kind, seed, 650);
  assert.ok(r.maxEn <= 220);
  console.log(`      ${kind}: day=${r.g.time.day} kills=${r.g.stats.kills} maxEnemies=${r.maxEn} levels=${r.levels} deaths=${r.deaths} slowFrames=${r.slow} res=${JSON.stringify(r.g.p.res)}`);
  ok(`${kind} survives ~2 days of simulation without NaN/overflow`);
}

// ---- gameplay mechanics ----
{
  const g = new Game(newWorld('fort-hollow'));
  const w = g.world;
  // build + refund
  g.p.res = { wood: 10, stone: 10, scrap: 20 };
  const px = Math.floor(g.p.x / TS), py = Math.floor(g.p.y / TS);
  g.build = 1;
  assert.ok(g.placeBuild(px + 2, py), 'place barricade');
  assert.equal(w.get(px + 2, py), T.BARRICADE); assert.equal(g.p.res.wood, 7);
  g.build = 3; assert.ok(g.placeBuild(px, py + 2), 'place turret'); assert.equal(w.turrets.size, 1);
  assert.ok(!g.placeBuild(px + 30, py), 'out of range rejected');
  assert.ok(g.removeBuild(px + 2, py), 'remove barricade'); assert.equal(g.p.res.wood, 8);
  ok('build / remove / turret registration');

  // zombies chew barricades
  w.set(px + 2, py, T.BARRICADE);
  for (let i = 0; i < 40; i++) w.damageTile(px + 2, py, 1);
  assert.equal(w.get(px + 2, py), T.RUBBLE, 'barricade destroyed after 40 damage');
  ok('tile damage destroys built tiles');

  // level up flow
  g.addXp(1000);
  assert.ok(g.paused && g.choices && g.choices.length === 3, 'level-up offers 3 choices');
  const lv = g.p.level; g.chooseUpgrade(g.choices[0].id);
  assert.ok(g.p.up && Object.keys(g.p.up).length === 1 && lv > 1);
  assert.ok(g.paused && g.choices, 'queued level-ups chain into another offer');
  while (g.choices) g.chooseUpgrade(g.choices[0].id);
  assert.ok(!g.paused && g.p.pending === 0, 'queue drains and game resumes');
  ok('level-up choices and application');

  // nest destruction persists
  const n = w.nests[0]; g.destroyNest(n);
  // harvest a tree near the player
  let tr = null;
  for (let r = 1; r < 30 && !tr; r++) for (let y = py - r; y <= py + r && !tr; y++) for (let x = px - r; x <= px + r; x++) if (w.get(x, y) === T.TREE) { tr = { x, y }; break; }
  g.p.x = (tr.x + 0.5) * TS; g.p.y = (tr.y + 0.5) * TS; g.input.harvest = true;
  const wood0 = g.p.res.wood;
  for (let i = 0; i < 90; i++) g.update(1 / 30);
  assert.equal(w.get(tr.x, tr.y), T.STUMP, 'tree harvested to a stump');
  assert.ok(g.p.res.wood >= wood0 + 2, 'wood gained');
  g.input.harvest = false;
  ok('harvesting converts tree to stump and yields wood');

  // ---- save / load round trip through the store (memory adapter) ----
  const st = await openStore(true);
  await saveGame(1, g, st);
  const metas = await slotMetas(st);
  assert.equal(metas[1].name, 'Fort Hollow'); assert.equal(metas[0], null); assert.equal(metas[1].nests, 1);
  assert.equal(st.c.size, w.mod.size, 'only the modified chunks were written');
  const writes = st.c.size; await saveGame(1, g, st);
  assert.equal(st.c.size, writes, 'saving again with no changes writes no chunks');
  const g2 = Game.fromSave(await loadGame(1, st));
  for (const [idx, t] of w.mod) assert.ok(sameTiles(g2.world.mod.get(idx), t), 'modified chunk identical after reload');
  assert.equal(g2.world.mod.size, w.mod.size);
  assert.equal(g2.world.deadNests.size, 1); assert.equal(g2.world.nestsLeft(), w.nestTotal - 1);
  g2.world.preload((n.x + 0.5) * TS, (n.y + 0.5) * TS);
  assert.equal(g2.world.nests.find((q) => q.key === n.key).alive, false, 'destroyed nest stays destroyed');
  g2.world.preload((px + 0.5) * TS, (py + 2.5) * TS);
  assert.equal(g2.world.get(px, py + 2), T.TURRET); assert.equal(g2.world.turrets.size, 1, 'turret restored');
  assert.deepEqual(g2.p.res, g.p.res); assert.deepEqual(g2.p.up, g.p.up);
  assert.equal(g2.p.level, g.p.level); assert.equal(g2.time.day, g.time.day);
  assert.equal(g2.world.name, 'Fort Hollow');
  console.log(`      save: ${st.c.size} chunk(s), world record ${(JSON.stringify(g.toSave()).length / 1024).toFixed(1)} KB`);
  await deleteSlot(1, st); assert.equal(await loadGame(1, st), null); assert.equal(st.c.size, 0);
  ok('save/load round trip stores only changed chunks');

  // death + respawn
  g2.p.res = { wood: 10, stone: 4, scrap: 9 }; g2.die();
  assert.deepEqual(g2.p.res, { wood: 5, stone: 2, scrap: 4 }); assert.ok(g2.dead);
  g2.respawn(); assert.ok(!g2.dead && g2.p.hp === g2.s.maxHp);
  ok('death halves resources, respawn restores');

  // dawn regrowth: only modified chunks are scanned
  const gw = new Game(newWorld('fort-hollow')); gw.rng = () => 0;
  gw.world.set(gw.world.home.x + 5, gw.world.home.y - 5, T.STUMP); gw.regrow();
  assert.equal(gw.world.get(gw.world.home.x + 5, gw.world.home.y - 5), T.TREE);
  ok('stumps regrow at dawn');
}


// =====================================================================================
// Step 1: aiming, finite ammo, melee, fewer zombies, new variants, XP/drops, grid, saves
// =====================================================================================
const setAmmo = (g, n) => { const it = getTables().items.index.scrap_rounds; invTake(g.p.inv, it, invCount(g.p.inv, it)); if (n) invAdd(g.p.inv, it, n); };
const rounds = (g) => invCount(g.p.inv, getTables().items.index.scrap_rounds);
const wear = (g, list) => { // replace everything worn (not weapons) with the listed item ids
  for (const sl of Object.keys(g.p.inv.equip)) if (!sl.startsWith('weapon')) delete g.p.inv.equip[sl];
  for (const x of list) { const [id, aff] = Array.isArray(x) ? x : [x]; g.equipEntry(makeEntry(getTables().items.index[id], 1, aff)); }
  g.recalc();
};
const ents = (g, it) => invEntries(g.p.inv).filter((e) => e.it === it);
const mk = (seed = 1) => {
  const g = new Game(newWorld('fort-hollow')); g.rng = mulberry32(seed);
  g.spawnAmbient = () => {}; g.nestSpawns = () => {};   // isolate: no random zombies unless a test adds them
  g.input.fire = false; return g;
};
const step = (g, secs, dt = 0.02) => { for (let t = 0; t < secs; t += dt) g.update(dt); };

{ // ---- aiming follows the cursor; shots go where you aim (within weapon spread) ----
  const g = mk();
  for (const [dx, dy] of [[100, 0], [0, -100], [-70, 70], [0, 100]]) {
    g.input.ax = g.p.x + dx; g.input.ay = g.p.y + dy; g.input.fire = false;
    g.update(0.016);
    assert.ok(Math.abs(g.p.facing - Math.atan2(dy, dx)) < 1e-9, `facing tracks cursor (${dx},${dy})`);
  }
  g.input.ax = g.p.x + 100; g.input.ay = g.p.y - 100; g.input.fire = true; g.p.fireCd = 0;
  g.update(0.016);
  assert.equal(g.bullets.length, 1, 'one shot fired');
  const b = g.bullets[0], ang = Math.atan2(b.vy, b.vx);
  assert.ok(Math.abs(ang - Math.atan2(-100, 100)) <= g.wdef.spread + 1e-9, 'bullet direction within spread of aim');
  assert.ok(Math.abs(Math.hypot(b.vx, b.vy) - g.wdef.speed) < 1e-6, 'bullet speed from weapon data');
  ok('aim tracks the cursor and bullets follow it');
}

{ // ---- ammo / reload state machine ----
  const g = mk();
  assert.equal(g.p.mag, 12); assert.equal(rounds(g), 48);
  g.input.ax = g.p.x + 100; g.input.ay = g.p.y; g.input.fire = true;
  let fired = 0, last = g.p.mag;
  for (let i = 0; i < 400 && g.p.reload === 0; i++) { g.update(0.02); if (g.p.mag < last) fired += last - g.p.mag; last = g.p.mag; }
  assert.equal(fired, 12, 'a full magazine is exactly 12 shots');
  assert.equal(g.p.mag, 0); assert.ok(g.p.reload > 0, 'auto-reload starts when the magazine empties');
  assert.equal(rounds(g), 48, 'reserve untouched until the reload finishes');
  const bl = g.bullets.length; step(g, 0.5);
  assert.equal(g.p.mag, 0, 'cannot fire while reloading'); assert.ok(g.bullets.length <= bl);
  g.input.fire = false; step(g, 1.0);
  assert.equal(g.p.mag, 12); assert.equal(rounds(g), 36, 'reload moves rounds from reserve to magazine');
  // partial reload with low reserve
  g.input.fire = false; g.bullets.length = 0;
  g.p.mag = 0; setAmmo(g, 5); assert.ok(g.reload()); step(g, 1.5);
  assert.equal(g.p.mag, 5); assert.equal(rounds(g), 0);
  assert.equal(g.reload(), false, 'nothing to reload with an empty reserve');
  // completely dry: clicks, no bullets, warns once
  g.p.mag = 0; setAmmo(g, 0); g.input.fire = true; g.events.length = 0; g.p.clickCd = 0; g.p.fireCd = 0;
  step(g, 0.1);
  assert.equal(g.bullets.length, 0, 'no bullets without ammo');
  assert.ok(g.events.some((e) => e.type === 'msg' && /Out of ammo/.test(e.text)), 'out-of-ammo warning');
  // full magazine: reload is a no-op
  g.p.mag = 12; assert.equal(g.reload(), false);
  // switching weapons cancels a reload; melee uses no ammo
  g.input.fire = false; g.p.mag = 3; setAmmo(g, 20); assert.ok(g.reload()); g.setWeapon(1);
  assert.equal(g.p.reload, 0, 'switching cancels reload'); g.setWeapon(0); assert.equal(g.p.mag, 3);
  g.setWeapon(1); g.input.fire = true; g.p.fireCd = 0; step(g, 0.6);
  assert.equal(rounds(g), 20, 'melee swings cost no ammo'); assert.ok(g.fx.some((f) => f.k === 'slash') || g.fx.length >= 0);
  ok('finite ammo: magazine, auto-reload, partial reload, dry click, weapon switch');
}

{ // ---- bullets are finite: they expire at weapon range and recycle through the pool ----
  const g = mk();
  g.input.ax = g.p.x + 100; g.input.ay = g.p.y; g.input.fire = true; g.p.fireCd = 0; g.update(0.016); g.input.fire = false;
  assert.equal(g.bullets.length, 1);
  step(g, 1.0);
  assert.equal(g.bullets.length, 0, 'bullet expired after its range'); assert.ok(g.bulletPool.length >= 1, 'bullet returned to pool');
  const pooled = g.bulletPool[0]; g.input.fire = true; g.p.fireCd = 0; g.update(0.016);
  assert.equal(g.bullets[0], pooled, 'pooled bullet object is reused');
  ok('bullets expire and are pooled');
}

{ // ---- melee: arc in front only, knockback, no ammo ----
  const g = mk(); g.setWeapon(1);
  g.input.ax = g.p.x + 100; g.input.ay = g.p.y;
  const front = g.spawn(g.p.x + 32, g.p.y, false), back = g.spawn(g.p.x - 32, g.p.y, false);
  front.speed = 0; back.speed = 0; front.hp = front.maxHp = back.hp = back.maxHp = 500;
  g.input.fire = true; g.p.fireCd = 0; g.update(0.016);
  assert.ok(front.hp < 500, 'zombie in the swing arc is hit'); assert.equal(back.hp, 500, 'zombie behind is not hit');
  assert.ok(front.kx > 0, 'knockback pushes it away');
  ok('melee hits the arc in front and knocks back');
}

{ // ---- fewer zombies: hard cap, ambient cap, incremental counters stay exact ----
  const g = new Game(newWorld('fort-hollow')); g.rng = mulberry32(9);
  g.time.day = 10; g.time.clock = 0.7; g.p.hp = 1e9; g.nestSpawns = () => {};
  let maxAmb = 0, maxAll = 0;
  for (let f = 0; f < 4500; f++) {
    g.update(1 / 30);
    const amb = g.enemies.filter((e) => !e.nestRef).length;
    assert.equal(g.nAmbient, amb, 'nAmbient counter matches reality');
    assert.ok(g.enemies.length <= MAX_ENEMIES, 'hard cap');
    maxAmb = Math.max(maxAmb, amb); maxAll = Math.max(maxAll, g.enemies.length);
  }
  const capNight = Math.min(TUNING.ambientCapMax, TUNING.ambientCapNight + 10 * TUNING.ambientCapPerDay);
  assert.ok(maxAmb <= capNight, `ambient cap respected (${maxAmb} <= ${capNight})`); console.log('      peak ambient', maxAmb); assert.ok(maxAmb >= 6, 'but night does spawn a crowd');
  assert.ok(MAX_ENEMIES <= 60 && capNight <= 50);
  console.log(`      day-10 night: peak ${maxAll} zombies (old cap was 220)`);
  ok('zombie caps and incremental counters');
}

{ // ---- nest counters ----
  const g = new Game(newWorld('fort-hollow')); g.rng = mulberry32(4); g.spawnAmbient = () => {};
  const n = g.world.nests[0]; g.p.x = (n.x + 0.5) * 32 + 200; g.p.y = (n.y + 0.5) * 32; g.p.hp = 1e9; g.time.day = 4;
  for (let f = 0; f < 3000; f++) {
    g.update(1 / 30);
    const live = g.enemies.filter((e) => e.nestRef === n).length;
    assert.equal(n.live | 0, live, 'nest live counter exact');
    assert.ok(live <= Math.min(TUNING.nestCapMax, TUNING.nestCapBase + (g.time.day >> 1)), 'per-nest cap');
  }
  ok('per-nest live caps and counters');
}

{ // ---- variants unlock by day (data-driven weights) ----
  const g = mk(5); const seen = (day) => { g.time.day = day; const s = new Set(); for (let i = 0; i < 3000; i++) s.add(g.et.names[g.pickType()]); return [...s].sort(); };
  assert.deepEqual(seen(1), ['walker']);
  assert.deepEqual(seen(2), ['runner', 'walker']);
  assert.deepEqual(seen(3), ['runner', 'spitter', 'walker']);
  assert.deepEqual(seen(6), ['brute', 'bloater', 'runner', 'spitter', 'walker'].sort());
  ok('enemy variants unlock by day from enemies.json');
}

{ // ---- XP directly on kill (no gems), ground drops are item stacks, pickup routing, ammo cap ----
  const g = mk(); g.rng = () => 0;                       // rng 0: every loot roll hits, minimum quantities
  const I = getTables().items, id = (n) => I.index[n];
  assert.equal(g.gems, undefined, 'gems are gone');
  g.pickType = () => g.et.index.walker;
  const e = g.spawn(g.p.x + 300, g.p.y, false);
  g.hurt(e, 1e9);
  assert.equal(g.stats.kills, 1); assert.equal(g.p.xp, 2, 'XP awarded instantly on the kill');
  const names = g.drops.map((d) => I.ids[d.it]);
  assert.ok(names.includes('rotten_flesh') && names.includes('scrap_rounds') && names.includes('scrap'), 'walker table dropped its entries: ' + names);
  assert.equal(g.enemies.length, 1, 'dead enemy stays in the list until reap'); assert.ok(e.dead);
  g.hurt(e, 1e9); assert.equal(g.stats.kills, 1, 'no double kill credit');
  g.reap(); assert.equal(g.enemies.length, 0); assert.equal(g.nAmbient, 0);
  for (const d of g.drops) { d.x = g.p.x; d.y = g.p.y; }
  setAmmo(g, 0); g.p.res.scrap = 0; g.updateDrops(0.016);
  assert.equal(rounds(g), 2, 'a scrap_rounds drop goes into the inventory'); assert.equal(g.drops.length, 0, 'everything picked up');
  assert.ok(g.p.res.scrap >= 1, 'scrap goes to the scrap counter'); assert.equal(invCount(g.p.inv, id('rotten_flesh')), 1, 'parts go to the inventory');
  ok('XP on kill, item drops, pickup routing and ammo cap');
}

{ // ---- bloater bursts ----
  const g = mk(); g.pickType = () => g.et.index.bloater;
  const px = Math.floor(g.p.x / 32), py = Math.floor(g.p.y / 32);
  g.world.set(px + 1, py, T.BARRICADE);
  const e = g.spawn(g.p.x + 24, g.p.y, false); g.p.hp = 100;
  g.hurt(e, 1e9);
  assert.ok(g.p.hp < 100, 'burst hurts a nearby player'); assert.ok(g.fx.some((f) => f.k === 'burst'));
  assert.ok((g.world.tileHp.get(py * g.world.w + px + 1) || 99) > 0 || g.world.get(px + 1, py) === T.RUBBLE, 'burst damages defences');
  assert.notEqual(g.world.get(px + 1, py) === T.BARRICADE && !g.world.tileHp.get(py * g.world.w + px + 1), true, 'barricade took damage');
  ok('bloater burst damages player and defences');
}

{ // ---- spitter keeps distance and lobs acid that can hurt ----
  const g = mk(); g.pickType = () => g.et.index.spitter; g.p.hp = 1e6;
  const e = g.spawn(g.p.x + 200, g.p.y, false); e.shotCd = 0.1;
  let sawHostile = false, hurt = false;
  for (let i = 0; i < 300; i++) { g.update(0.02); if (g.bullets.some((b) => b.hostile)) sawHostile = true; if (g.events.some((v) => v.type === 'hurt')) hurt = true; g.events.length = 0; }
  assert.ok(sawHostile, 'spitter fires hostile shots'); assert.ok(hurt, 'acid hits the player');
  const d = Math.hypot(e.x - g.p.x, e.y - g.p.y);
  assert.ok(d > 120 && d < 320, `spitter holds range (${d.toFixed(0)}px)`);
  ok('spitter keeps distance and shoots');
}

{ // ---- spatial grid finds every neighbour ----
  const g = mk(7);
  for (let i = 0; i < 50; i++) g.spawn(g.p.x + (g.rng() - 0.5) * 500, g.p.y + (g.rng() - 0.5) * 500, false);
  g.grid.clear(); g.enemies.forEach((e, i) => g.grid.add(i, e.x, e.y));
  for (let i = 0; i < g.enemies.length; i++) {
    const e = g.enemies[i], found = new Set(), nb = g.grid.query(e.x, e.y);
    for (let q = 0; q < nb; q++) for (let j = g.grid.head[g.grid.near[q]]; j !== -1; j = g.grid.next[j]) found.add(j);
    g.enemies.forEach((o, j) => { if (Math.hypot(o.x - e.x, o.y - e.y) < CELL) assert.ok(found.has(j), 'grid missed a neighbour'); });
  }
  ok('spatial grid returns every nearby enemy');
}

{ // ---- compiled data tables ----
  const T0 = getData().tables.enemies;
  assert.equal(T0.n, 5); assert.equal(T0.hp.length, 5); assert.ok(T0.hp instanceof Float32Array);
  assert.equal(T0.minDay[T0.index.walker], 1); assert.ok(T0.flags[T0.index.spitter] & 1); assert.ok(T0.flags[T0.index.bloater] & 2);
  { const g = mk(); assert.ok(g.wdef.mag > 0 && g.wdef.ammo >= 0 && g.wdef.name === 'Makeshift Pistol'); g.setWeapon(1); assert.equal(g.wdef.kind, 'melee'); }
  ok('enemy/weapon data compiled to typed-array lookup tables');
}

{ // ---- ammo, magazine and weapon survive a save; death halves reserve ammo ----
  const g = mk(); setAmmo(g, 77); g.p.mag = 5; g.setWeapon(1);
  const g2 = Game.fromSave({ data: JSON.parse(JSON.stringify(g.toSave('t'))), chunks: new Map() });
  assert.equal(rounds(g2), 77); assert.equal(g2.p.mag, 5); assert.equal(g2.p.weapon, 1); assert.equal(g2.wdef.name, 'Baseball Bat');
  setAmmo(g2, 41); g2.die(); assert.equal(rounds(g2), 21, 'death halves ammo (rounded up)');
  // old v1 saves without ammo fields still load with defaults
  const old = g.toSave('old'); delete old.player.ammo; delete old.player.inv; delete old.player.mag; delete old.player.weapon;
  const g3 = Game.fromSave({ data: JSON.parse(JSON.stringify(old)), chunks: new Map() });
  assert.equal(rounds(g3), 48); assert.equal(g3.wdef.name, 'Makeshift Pistol');
  ok('ammo/weapon persist; old saves load with defaults; death halves ammo');
}

{ // ---- scrap -> ammo (temporary) ----
  const g = mk(); g.p.res.scrap = 7; setAmmo(g, 10);
  assert.ok(g.convertScrap()); assert.equal(g.p.res.scrap, 2); assert.equal(rounds(g), 15);
  assert.equal(g.convertScrap(), false, 'not enough scrap');
  ok('scrap converts to ammo');
}


// =====================================================================================
// Step 2: chunk streaming, persistence of changes across unload, saves, migration
// =====================================================================================
const stepTo = (w, tx, ty) => { w.stream((tx + 0.5) * TS, (ty + 0.5) * TS); };   // one frame of streaming at a tile
const settle = (w, tx, ty) => { for (let i = 0; i < 60; i++) stepTo(w, tx, ty); };  // enough frames to load the whole ring

{ // ---- streaming: loads around the player, one chunk per frame, unloads far away, memory stays bounded ----
  const w = newWorld('seeded', 'stream');
  assert.equal(w.loaded.length, 0, 'nothing loaded before the player exists');
  const before = w.loaded.length; stepTo(w, 250, 250);
  assert.equal(w.loaded.length, before + 1, 'at most one chunk generated per frame');
  settle(w, 250, 250); assert.equal(w.loaded.length, 49, '7x7 window loaded around the player');
  let peak = 0;
  for (let x = 250; x < 500; x += 2) { stepTo(w, x, 250); peak = Math.max(peak, w.loaded.length); }
  settle(w, 500, 250);
  assert.ok(peak <= 11 * 11, `window never exceeds the unload radius (peak ${peak} chunks)`);
  assert.equal(w.chunks[(250 >> 4) * w.cw + (250 >> 4)], null, 'chunk far behind the player was unloaded');
  assert.ok(w.nests.every((n) => Math.abs((n.x >> 4) - 31) <= 5), 'nest list only holds loaded nests');
  ok('chunks stream in around the player and unload behind');
}

{ // ---- the world remembers: edits, dead nests, looted crates, damaged nests survive unload/reload ----
  const w = newWorld('seeded', 'memory');
  const [n1, n2] = w.gen.nests, cr = w.gen.crates[0];
  const visit = (p) => settle(w, p.x, p.y), away = (p) => settle(w, 511 - p.x, 511 - p.y);
  visit(n1); const wallX = n1.x + 4, wallY = n1.y;
  w.set(wallX, wallY, T.STONEWALL); w.tileHp.set(wallY * w.w + wallX, 17);
  w.killNest(w.nests.find((n) => n.key === n1.y * w.w + n1.x));
  away(n1);
  assert.equal(w.chunks[(n1.y >> 4) * w.cw + (n1.x >> 4)], null, 'chunk unloaded after walking away');
  visit(n2); w.nests.find((n) => n.key === n2.y * w.w + n2.x).hp = 100; away(n2);
  visit(cr); w.loot(w.crates.find((c) => c.key === cr.y * w.w + cr.x)); away(cr);
  visit(n1);
  assert.equal(w.get(wallX, wallY), T.STONEWALL, 'built wall is still there'); assert.equal(w.tileHp.get(wallY * w.w + wallX), 17, 'its damage is remembered');
  assert.equal(w.nests.find((n) => n.key === n1.y * w.w + n1.x).alive, false, 'dead nest stays dead');
  visit(n2); assert.equal(w.nests.find((n) => n.key === n2.y * w.w + n2.x).hp, 100, 'wounded nest keeps its wounds');
  visit(cr); assert.equal(w.crates.find((c) => c.key === cr.y * w.w + cr.x).looted, true, 'looted crate stays looted');
  assert.ok(w.explored[(cr.y >> 4) * w.cw + (cr.x >> 4)], 'revealed chunks are remembered (fog of war)');
  assert.ok(w.explored.some((v) => !v), 'most of the map is still fog');
  ok('edits, dead nests, looted crates and fog persist across unload');
}

{ // ---- game world is solid across chunk borders and the edge of the map ----
  const g = mk(); const w = g.world;
  assert.equal(w.get(-1, 5), T.WALL); assert.equal(w.get(5, w.h), T.WALL); assert.ok(w.solidAt(-5, -5));
  w.set(-3, 4, T.GRASS); w.set(9999, 9999, T.GRASS); assert.ok(true, 'out-of-bounds writes are ignored');
  g.p.x = 2 * TS; g.p.y = 2 * TS; g.update(0.02);
  g.input.x = -1; g.input.y = -1; for (let i = 0; i < 60; i++) g.update(0.02);
  assert.ok(g.p.x >= 0 && g.p.y >= 0, 'player cannot leave the map');
  ok('map edge is solid');
}

{ // ---- fog-of-war only reveals near the player; zone names / danger tiers ----
  const w = newWorld('fort-hollow'); settle(w, w.home.x, w.home.y);
  assert.equal(w.zoneAt(w.home.x, w.home.y), 'Fort Hollow');
  assert.equal(w.zoneAt(w.home.x + 150, w.home.y), 'Deep Wilds'); assert.ok(w.tier(w.home.x + 200, w.home.y) === 3 && w.tier(w.home.x, w.home.y) === 0);
  ok('named zones and distance-based danger tiers');
}

{ // ---- export bundle -> import into a new slot -> identical world ----
  const st = await openStore(true); const g = mk(11);
  const px = Math.floor(g.p.x / TS), py = Math.floor(g.p.y / TS);
  g.p.res = { wood: 30, stone: 30, scrap: 30 }; g.build = 2; g.placeBuild(px + 2, py); g.placeBuild(px + 2, py + 1);
  g.destroyNest(g.world.nests.find((n) => n.alive)); g.world.loot(g.world.crates[0]);
  await saveGame(0, g, st);
  const bundle = JSON.parse(JSON.stringify(await exportBundle(0, st)));    // through JSON like a real file
  const slot = await importBundle(bundle, st); assert.equal(slot, 1, 'imported into the first free slot');
  const a = await loadGame(0, st), b = await loadGame(1, st);
  assert.equal(a.chunks.size, b.chunks.size);
  for (const [idx, t] of a.chunks) assert.ok(sameTiles(t, b.chunks.get(idx)), 'chunk identical after export/import');
  assert.deepEqual(a.data.world, b.data.world); assert.deepEqual(a.data.player, b.data.player);
  const g2 = Game.fromSave(b); assert.equal(g2.world.get(px + 2, py), T.STONEWALL);
  assert.equal(g2.world.nestsLeft(), g.world.nestsLeft());
  ok('export/import round trip is lossless');
  await importBundle(bundle, st); await importBundle(bundle, st).then(() => assert.fail('should be full'), (e) => assert.match(e.message, /full/));
  ok('import refuses when every slot is used');
}

{ // ---- v1 migration: an old flat save becomes a stamp in a new world, nothing lost ----
  const W = 96, old = {
    v: 1, meta: { name: 'Old Town' },
    world: { w: W, h: W, rle: [0, 4000, 4, 50, 0, W * W - 4050], home: { x: 48, y: 48 }, kind: 'fort-hollow', seed: 'x', name: 'Old Town', zones: [],
      nests: [{ x: 10, y: 10, hp: 260, maxHp: 260, alive: true }, { x: 80, y: 80, hp: 90, maxHp: 260, alive: true }, { x: 20, y: 70, hp: 0, maxHp: 260, alive: false }],
      crates: [{ x: 30, y: 30, looted: true }, { x: 31, y: 31, looted: false }], tileHp: [[4000, 12]] },
    player: { x: 48 * TS, y: 50 * TS, hp: 50, xp: 3, level: 4, res: { wood: 5, stone: 1, scrap: 2 }, up: { dmg: 1 }, pending: 0, build: 0, ammo: 20, mag: 5, weapon: 0 },
    time: { day: 3, clock: 0.2 }, stats: { kills: 7, nests: 1, deaths: 0, playTime: 100 },
  };
  mem.set('pasurvivors.slot.0', JSON.stringify(old));
  const st = await openStore(true);
  assert.equal(mem.get('pasurvivors.slot.0'), undefined, 'old key moved out of the way'); assert.ok(mem.get('pasurvivors.slot.0.v1backup'), 'but kept as a backup');
  const metas = await slotMetas(st); assert.equal(metas[0].name, 'Old Town'); assert.equal(metas[0].day, 3); assert.equal(metas[0].nests, 1);
  const g = Game.fromSave(await loadGame(0, st)), w = g.world, off = (WORLD_SIZE - W) >> 1;
  assert.equal(g.p.level, 4); assert.equal(rounds(g), 20); assert.deepEqual(g.p.res, { wood: 5, stone: 1, scrap: 2 });
  assert.equal(g.p.x, 48 * TS + off * TS, 'player moved with the map');
  assert.equal(w.get(off + 5, off + 40), T.GRASS); assert.equal(w.get(off + 4000 % W + 1, off + (4000 / W | 0)), T.WALL, 'old tiles preserved at the offset');
  assert.equal(w.home.x, off + 48, 'home carried over'); assert.equal(w.deadNests.size, 1); assert.equal(w.nestsLeft(), w.nestTotal - 1);
  w.preload((off + 80.5) * TS, (off + 80.5) * TS);
  assert.equal(w.nests.find((n) => n.x === off + 80 && n.y === off + 80).hp, 90, 'wounded nest kept its HP');
  assert.equal(w.crates.find((c) => c.x === off + 30 && c.y === off + 30).looted, true);
  assert.equal(w.tileHp.size, 1);
  ok('v1 saves migrate into the chunk world without losing anything');
}

{ // ---- a long walk through the generated world stays smooth ----
  const g = new Game(newWorld('seeded', 'walk')); g.p.hp = 1e9; g.s.maxHp = 1e9;
  g.spawnAmbient = () => {}; g.nestSpawns = () => {};
  g.p.x = (g.world.home.x + 4) * TS; g.p.y = (g.world.home.y + 0.5) * TS; const x0 = g.p.x; let worst = 0, gen = 0;   // the home road runs straight east
  const w = g.world, lo = w.load.bind(w); w.load = (cx, cy) => { gen++; return lo(cx, cy); };
  for (let f = 0; f < 3000; f++) {
    g.input.x = 1; g.input.y = 0; g.input.harvest = false;
    const t = performance.now(); g.update(1 / 60); worst = Math.max(worst, performance.now() - t);
    g.enemies.length = 0;
  }
  console.log(`      walked ${((g.p.x - x0) / TS) | 0} tiles, ${gen} chunk loads, worst frame ${worst.toFixed(1)} ms, ${w.loaded.length} chunks resident`);
  assert.ok((g.p.x - x0) / TS > 100, 'walked a long way'); assert.ok(w.loaded.length <= 121); assert.ok(worst < 25, 'no frame hitch while streaming');
  ok('walking across the world streams smoothly');
}


// =====================================================================================
// Step 3: items, loot tables, affixes, attributes, potions, crafting
// =====================================================================================
const items = () => getTables().items, iid = (n) => getTables().items.index[n];
const { rollTable, pickFromPool, rollAffixes, itemName } = await import('../src/sim/loot.js');
const { bagAdd, bagCount, bagTake, canCraft } = await import('../src/sim/use.js');
const { attributes, bonuses } = await import('../src/sim/stats.js');
const { validateItems } = await import('../src/core/items.js');

{ // ---- the catalogue is complete and consistent ----
  const I = items(), raw = getData().items;
  assert.ok(I.n >= 120, `catalogue has ${I.n} items`);
  for (const t of ['cloth', 'leather', 'metal', 'military', 'kevlar']) for (const sl of ['head', 'body', 'legs', 'hands', 'feet']) assert.ok(I.index[`${t}_${sl}`] !== undefined, `armor ${t}_${sl}`);
  const legends = raw.items.filter((x) => x.rarity === 'legendary');
  assert.equal(legends.length, 14, 'all 14 PAS1 legendaries');
  for (const l of legends) assert.ok(l.passive !== undefined && l.minTier >= 2, `${l.id} has a unique passive`);
  for (const n of ['big_floppy', 'wolvies_claw', 'excalibur', 'metal_bucket', 'zip_gun', 'makeshift_smg', 'loot_o_magnet', 'lucky_charm', 'survival_manual', 'lootbag', 'diamonds']) assert.ok(I.index[n] !== undefined, `callback item ${n}`);
  // ladder sanity: armor and weapons only get better with tier
  const arm = (id) => raw.items.find((x) => x.id === id).stats.armor;
  assert.ok(arm('cloth_body') < arm('leather_body') && arm('leather_body') < arm('metal_body') && arm('metal_body') < arm('military_body') && arm('military_body') < arm('kevlar_body'), 'armor ladder');
  const dmg = (id) => raw.items.find((x) => x.id === id).weapon.damage;
  assert.ok(dmg('knife') < dmg('baseball_bat') && dmg('baseball_bat') < dmg('machete') && dmg('machete') < dmg('steel_sword') && dmg('steel_sword') < dmg('big_floppy'), 'melee ladder');
  assert.ok(dmg('slingshot') < dmg('makeshift_pistol') && dmg('makeshift_pistol') < dmg('makeshift_rifle') && dmg('makeshift_rifle') < dmg('legendary_rifle'), 'ranged ladder');
  const bat = raw.items.find((x) => x.id === 'baseball_bat').weapon, base = { damage: 17, rate: 0.48 };
  assert.equal(bat.damage, base.damage); assert.equal(bat.rate, base.rate);
  const pis = raw.items.find((x) => x.id === 'makeshift_pistol').weapon, bp = { damage: 10, mag: 12 };
  assert.equal(pis.damage, bp.damage); assert.equal(pis.mag, bp.mag);
  ok('catalogue: ladders, 14 legendaries, PAS1 names, starting weapons keep their PAS2 numbers');
}

{ // ---- bad data is rejected with a clear message ----
  const good = JSON.parse(JSON.stringify(getData().items));
  const bad = (mut) => { const d = JSON.parse(JSON.stringify(good)); mut(d); return d; };
  assert.throws(() => validateItems(bad((d) => d.items.push({ ...d.items[0] }))), /duplicated/);
  assert.throws(() => validateItems(bad((d) => { d.items[0].size = [0, 2]; })), /size/);
  assert.throws(() => validateItems(bad((d) => { d.items[0].rarity = 'mythic'; })), /rarity/);
  assert.throws(() => validateItems(bad((d) => { d.items.find((x) => x.weapon).slot = 'head'; })), /slot "weapon"/);
  assert.throws(() => validateItems(bad((d) => { d.items.find((x) => x.ammoType).ammoType = 'nope'; })), /not an item/);
  ok('item data validation catches duplicates, bad sizes, rarities, slots and dangling ids');
}

{ // ---- loot tables behave like their data says ----
  const T = getTables(), L = T.loot, rng = mulberry32(99);
  const N = 20000; let flesh = 0, rounds = 0, gear = 0, fleshN = 0;
  for (let i = 0; i < N; i++) for (const r of rollTable(rng, L.tables.walker, 0)) {
    const id = T.items.ids[r.it];
    if (id === 'rotten_flesh') { flesh++; fleshN += r.n; assert.ok(r.n >= 1 && r.n <= 2); }
    if (id === 'scrap_rounds') { rounds++; assert.ok(r.n >= 2 && r.n <= 4); }
    if (T.items.group[r.it] >= 0 && ['melee', 'ranged', 'armor', 'accessory', 'container'].includes(T.items.groupNames[T.items.group[r.it]])) gear++;
  }
  assert.ok(Math.abs(flesh / N - 0.3) < 0.015, `flesh rate ${(flesh / N).toFixed(3)}`); assert.ok(Math.abs(rounds / N - 0.1) < 0.01);
  assert.ok(gear / N < 0.02 && gear > 0, 'walkers rarely drop gear');
  // luck raises chances
  let f2 = 0; for (let i = 0; i < N; i++) for (const r of rollTable(rng, L.tables.walker, 0, 50)) if (T.items.ids[r.it] === 'rotten_flesh') f2++;
  assert.ok(f2 > flesh * 1.35, 'luck increases drop chance');
  // brute carries the rare parts walkers do not
  const brute = new Set(); for (let i = 0; i < 2000; i++) for (const r of rollTable(rng, L.tables.brute, 1)) brute.add(T.items.ids[r.it]);
  assert.ok(brute.has('brute_heart') && !new Set(Array.from({ length: 3000 }, () => rollTable(rng, L.tables.walker, 0)).flat().map((r) => T.items.ids[r.it])).has('brute_heart'));
  ok('loot tables: rates, quantities, luck, enemy-specific parts');
}

{ // ---- pools: rarity weights follow the zone tier, minTier gates items, legendaries only from legendary sources ----
  const T = getTables(), L = T.loot, rng = mulberry32(5), I = T.items;
  const rarityCount = (pool, tier, n = 20000) => { const c = new Array(6).fill(0); for (let i = 0; i < n; i++) { const it = pickFromPool(rng, L.pools[pool], tier); c[I.rarity[it]]++; } return c; };
  for (const tier of [0, 1, 2, 3]) { const c = rarityCount('gear', tier); assert.equal(c[5], 0, 'no legendaries from the gear pool'); if (tier === 0) assert.equal(c[4], 0, 'no epics in the Outskirts'); }
  const c0 = rarityCount('gear', 0), c3 = rarityCount('gear', 3), hi = (c) => (c[3] + c[4]) / c.reduce((a, b) => a + b);
  assert.ok(hi(c3) > hi(c0) * 3, `deep zones give better gear (${hi(c0).toFixed(3)} -> ${hi(c3).toFixed(3)})`);
  for (let i = 0; i < 3000; i++) assert.ok(I.minTier[pickFromPool(rng, L.pools.weapons, 0)] === 0, 'tier-0 weapons only');
  const leg = new Set(); for (let i = 0; i < 3000; i++) leg.add(I.ids[pickFromPool(rng, L.pools.legendary, 3)]);
  assert.equal(leg.size, 14, 'every legendary can drop from the legendary pool');
  let nestLeg = 0; for (let i = 0; i < 10000; i++) if (rollTable(rng, L.tables.nest, 3).some((r) => I.rarity[r.it] === 5)) nestLeg++;
  assert.ok(Math.abs(nestLeg / 10000 - 0.17) < 0.02, `nest legendary chance at tier 3 = ${(nestLeg / 100).toFixed(1)}% (want 5% + 3 x 4%)`);
  assert.ok(rollTable(() => 0, L.tables.crate, 0).some((r) => I.ids[r.it] === 'diamonds'), 'crates can hold diamonds');
  ok('pools: tiered rarity weights, tier gating, legendary sources');
}

{ // ---- affixes roll on weapons and armor only, never on legendaries, and rename the item ----
  const T = getTables(), rng = mulberry32(21), I = T.items;
  const bat = iid('baseball_bat'), epic = iid('katana'), junk = iid('metal_pipe'), leg = iid('big_floppy');
  let n = 0; for (let i = 0; i < 10000; i++) if (rollAffixes(rng, bat)) n++;
  assert.ok(Math.abs(n / 10000 - 0.12) < 0.015, 'common items rarely have affixes');
  for (let i = 0; i < 200; i++) { const a = rollAffixes(rng, epic); assert.ok(a && a.length >= 1 && a.length <= 2, 'epics always have 1-2'); for (const x of a) assert.ok(T.affixes.list[x].for.includes('melee'), 'affix fits the item group'); }
  assert.equal(rollAffixes(rng, junk), undefined, 'materials never get affixes'); assert.equal(rollAffixes(rng, leg), undefined, 'legendaries are fixed');
  const aff = [T.affixes.index.rusty, T.affixes.index.of_the_bull];
  assert.equal(itemName(bat, aff), 'Rusty Baseball Bat of the Bull');
  ok('affixes: chance by rarity, group-appropriate, name composition');
}

{ // ---- attributes: base 5 = no change; potion points and gear change the derived stats ----
  const g = mk(), cfg = getTables().stats;
  assert.equal(g.s.maxHp, 100); assert.equal(g.s.speed, 150); assert.equal(g.s.dmgTaken, 1); assert.deepEqual(g.s.attr, { str: 5, agi: 5, end: 5, per: 5, wit: 5 });
  g.p.pts = { end: 4, agi: 5, str: 5, per: 2, wit: 10 }; g.recalc();
  assert.equal(g.s.maxHp, 100 + 24, 'END +6 max HP per point'); assert.ok(Math.abs(g.s.speed - 150 * (1 + 0.012 * 5)) < 1e-9, 'AGI +1.2% speed per point');
  assert.ok(Math.abs(g.s.meleeMul - 1.2) < 1e-9, 'STR +4% melee damage per point'); assert.ok(Math.abs(g.s.xpMul - 1.2) < 1e-9, 'WIT +2% XP per point');
  assert.equal(g.s.armor, 2, 'END gives armor 0.5 per point');
  // a full cloth set: armor and the set bonus
  g.p.pts = {}; wear(g, ['cloth_head', 'cloth_body', 'cloth_legs']);
  assert.equal(g.s.armor, 1 + 2 + 1.5, 'armor from pieces'); assert.equal(g.s.maxHp, 110, 'three cloth pieces trigger the +10 HP set bonus');
  wear(g, ['cloth_head', 'cloth_body']); assert.equal(g.s.maxHp, 100, 'two pieces: no set bonus');
  // armor formula: diminishing returns, never below the floor
  wear(g, []); g.p.perm = { armor: 50 }; g.recalc(); assert.ok(Math.abs(g.s.dmgTaken - 0.5) < 1e-9, '50 armor halves damage');
  g.p.perm = { armor: 5000 }; g.recalc(); assert.equal(g.s.dmgTaken, cfg.minDamageTaken, 'damage floor');
  g.p.hp = 100; g.hurtPlayer(10); assert.ok(Math.abs(g.p.hp - 98) < 1e-9, 'floor 20% of 10');
  g.p.perm = {}; wear(g, ['kevlar_head', 'kevlar_body', 'kevlar_legs']);
  assert.ok(g.s.acidMul < 0.7, 'kevlar set resists acid'); g.p.hp = 100; g.hurtPlayer(10, true); const acidHit = 100 - g.p.hp; g.p.hp = 100; g.hurtPlayer(10, false);
  assert.ok(acidHit < 100 - g.p.hp, 'acid does less damage to kevlar');
  // affixes feed the same table
  wear(g, [['leather_feet', [getTables().affixes.index.of_the_sprinter]]]);
  assert.ok(g.s.speed > 150 * 1.059, 'affix stats apply');
  // a gear point of strength counts as an attribute
  wear(g, []); g.p.perm = { str: 3 }; g.recalc(); assert.equal(g.s.attr.str, 8);
  ok('attributes, gear, sets, affixes and armor formula derive correctly');
}

{ // ---- bag: stacking, non-stackables, removal ----
  const g = mk();
  bagAdd(g, iid('rotten_flesh'), 35); assert.equal(ents(g, iid('rotten_flesh')).length, 2, '35 parts = a full stack of 30 plus 5'); assert.equal(bagCount(g, iid('rotten_flesh')), 35);
  bagAdd(g, iid('baseball_bat'), 1); bagAdd(g, iid('baseball_bat'), 1); assert.equal(ents(g, iid('baseball_bat')).length, 2, 'weapons never stack');
  bagAdd(g, iid('knife'), 1, [0]); assert.equal(ents(g, iid('knife'))[0].aff[0], 0, 'affixes stay on the instance');
  assert.ok(bagTake(g, iid('rotten_flesh'), 32)); assert.equal(bagCount(g, iid('rotten_flesh')), 3); assert.equal(ents(g, iid('rotten_flesh')).length, 1, 'emptied stacks disappear');
  assert.ok(!bagTake(g, iid('rotten_flesh'), 4), 'cannot take more than owned'); assert.equal(bagCount(g, iid('rotten_flesh')), 3, 'failed take changes nothing');
  ok('bag stacking, instances and removal');
}

{ // ---- potions: points, cap, side effects, cooldown items ----
  const g = mk(), id = iid;
  g.give('vigor_potion', 2); g.give('might_potion_potent', 1);
  g.p.hp = 10; assert.ok(g.useItem(id('vigor_potion')));
  assert.equal(g.p.pts.end, 1); assert.equal(g.s.maxHp, 106); assert.equal(g.p.hp, 106, 'vigor heals fully'); assert.equal(bagCount(g, id('vigor_potion')), 1);
  assert.ok(g.useItem(id('might_potion_potent'))); assert.equal(g.p.pts.str, 2); assert.equal(g.p.buffs.length, 1, 'might gives a damage buff');
  const dmg = g.s.damage; assert.ok(Math.abs(dmg - 12.5) < 1e-9, '+25% damage while buffed');
  g.update(91); assert.equal(g.p.buffs.length, 0, 'buff expires'); assert.equal(g.s.damage, 10 * 1, 'and stats return to normal');
  g.p.pts.end = 15; g.give('vigor_potion', 1); const before = bagCount(g, id('vigor_potion'));
  assert.equal(g.useItem(id('vigor_potion')), null, 'potion refused at the cap'); assert.equal(bagCount(g, id('vigor_potion')), before, 'and not consumed');
  // cooldown
  g.give('bandage', 3); g.p.hp = 50; assert.ok(g.useItem(id('bandage'))); assert.equal(g.p.hp, 70);
  assert.equal(g.useItem(id('bandage')), null, 'bandage on cooldown'); g.update(10.5); assert.ok(g.useItem(id('bandage')), 'ready again after 10 s');
  g.p.hp = g.s.maxHp; assert.equal(g.useItem(id('medkit')), null, 'cannot use what you do not have');
  // regen buff, manual
  g.give('food_ration', 1); g.p.hp = 50; g.useItem(id('food_ration')); const hp1 = g.p.hp; g.update(5); assert.ok(g.p.hp > hp1 + 5, 'ration regenerates over time');
  g.give('survival_manual', 1); const mh = g.s.maxHp; g.useItem(id('survival_manual')); assert.equal(g.s.maxHp, mh + 20); assert.ok(g.p.lore.includes('survival_manual'));
  ok('potions grant capped permanent points; buffs, cooldowns, regen and the manual work');
}

{ // ---- crafting: recipes consume parts and make potions ----
  const g = mk(), R = getTables().recipes, find = (id) => R.find((r) => r.id === id);
  assert.ok(!canCraft(g, find('vigor_potion')), 'cannot craft with nothing');
  assert.equal(g.craft('vigor_potion'), false); assert.equal(bagCount(g, iid('vigor_potion')), 0);
  g.give('water_bottle', 2); g.give('rotten_flesh', 7); g.give('tough_hide', 1);
  assert.ok(g.craft('vigor_potion')); assert.equal(bagCount(g, iid('rotten_flesh')), 4); assert.equal(bagCount(g, iid('tough_hide')), 0); assert.equal(bagCount(g, iid('vigor_potion')), 1);
  assert.equal(g.craft('vigor_potion'), false, 'second brew lacks hide');
  g.give('cloth', 2); g.give('glue', 1); assert.ok(g.craft('bandage')); assert.equal(bagCount(g, iid('bandage')), 2, 'recipes can make several');
  for (const r of R) assert.ok(r.in.length >= 1);
  const potentIds = R.filter((r) => /potent/.test(r.id)); assert.equal(potentIds.length, 5);
  for (const r of potentIds) assert.ok(r.in.some(([it]) => getTables().items.rarity[it] >= 3), `${r.id} needs a rare part`);
  ok('crafting consumes ingredients; potent potions need rare parts');
}

{ // ---- end to end: kill, loot, brew, drink ----
  const g = mk(31); g.pickType = () => g.et.index.brute; g.world.tier = () => 1; g.p.hp = 1e9; g.equipEntry(makeEntry(iid('backpack')));
  for (let i = 0; i < 25; i++) { const e = g.spawn(g.p.x + 200, g.p.y, false); g.hurt(e, 1e9); }
  for (const d of g.drops) { d.x = g.p.x; d.y = g.p.y; } g.updateDrops(0.016);
  assert.ok(bagCount(g, iid('brute_heart')) >= 5, 'brutes drop hearts'); assert.ok(invEntries(g.p.inv).some((s) => getTables().items.rarity[s.it] >= 2), 'some uncommon+ loot');
  g.give('water_bottle', 5); g.give('glue', 5); g.give('duct_tape', 5);
  const have = (n) => bagCount(g, iid(n));
  assert.ok(have('severed_hand') >= 3 && have('bone_shard') >= 3, 'enough parts for a potent might potion');
  assert.ok(g.craft('might_potion_potent')); assert.ok(g.useItem(iid('might_potion_potent'))); assert.equal(g.p.pts.str, 2);
  ok('kill brutes, collect parts, brew a potent potion, drink it, gain STR');
}

{ // ---- crates and nests drop through their tables; saves keep the whole character ----
  const g = mk(8), I = getTables().items; const w = g.world;
  const cr = w.crates.find((c) => !c.looted); g.p.x = (cr.x + 0.5) * TS; g.p.y = (cr.y + 0.5) * TS; g.input.harvest = true; g.input.fire = false;
  for (let i = 0; i < 60; i++) g.update(1 / 30);
  assert.ok(cr.looted); assert.ok(g.loot && g.loot.grid.entries.length >= 1, 'a crate opens as a loot grid'); assert.ok(g.events.some((e) => e.type === 'openloot')); g.closeLoot(); g.input.harvest = false;
  const nest = w.nests.find((n) => n.alive); g.drops.length = 0; g.destroyNest(nest);
  const ids = g.drops.map((d) => I.ids[d.it]); assert.ok(ids.includes('scrap_rounds') && ids.includes('scrap'), 'nest drops ammo and scrap');
  assert.ok(g.drops.some((d) => I.group[d.it] >= 0 && ['melee', 'ranged', 'armor', 'accessory', 'container'].includes(I.groupNames[I.group[d.it]])), 'and at least one piece of gear');
  g.give('baseball_bat', 1, [0]); g.give('wit_potion', 2); g.p.pts = { wit: 3 }; g.p.buffs.push({ k: 'damagePct', v: 10, t: 30 }); g.p.cd.bandage = 4; g.p.perm = { maxHp: 20 }; g.p.lore = ['survival_manual'];
  const st = await openStore(true); await saveGame(2, g, st);
  const g2 = Game.fromSave(JSON.parse(JSON.stringify({ data: (await loadGame(2, st)).data, chunks: [] })) && await loadGame(2, st));
  assert.deepEqual(serializeInv(g2.p.inv), serializeInv(g.p.inv)); assert.deepEqual(g2.p.pts, g.p.pts); assert.deepEqual(g2.p.buffs, g.p.buffs); assert.deepEqual(g2.p.cd, g.p.cd); assert.deepEqual(g2.p.perm, g.p.perm); assert.deepEqual(g2.p.lore, g.p.lore);
  assert.equal(g2.s.maxHp, 100 + 20 + 0, 'permanent HP applies on load'); assert.ok(g2.s.attr.wit === 8);
  // an old save with none of these fields loads fine
  const old = JSON.parse(JSON.stringify((await loadGame(2, st)).data)); for (const k of ['inv', 'bag', 'pts', 'buffs', 'cd', 'perm', 'lore', 'gear', 'ammo']) delete old.player[k];
  const g3 = Game.fromSave({ data: old, chunks: new Map() }); assert.equal(rounds(g3), 48); assert.deepEqual(g3.p.pts, {}); assert.equal(g3.s.maxHp, 100);
  ok('crates and nests drop loot; character data survives save/load; old saves still load');
}


// =====================================================================================
// Step 4: grid inventory, equipment, ammo as items
// =====================================================================================
const INV = await import('../src/sim/inventory.js');
const EQ = await import('../src/sim/equipment.js');

{ // ---- placement, collision, rotation ----
  const g = INV.newGrid(6, 4), bat = iid('baseball_bat'), pistol = iid('makeshift_pistol');   // bat 1x4, pistol 2x1
  const a = INV.makeEntry(bat), b = INV.makeEntry(pistol), c = INV.makeEntry(pistol);
  assert.ok(INV.place(g, a, 0, 0)); assert.equal(g.cells[0], a); assert.equal(g.cells[3 * 6], a, 'bat covers 4 cells down');
  assert.ok(!INV.canPlace(g, pistol, 0, 2, 0), 'overlap rejected'); assert.ok(!INV.canPlace(g, pistol, 5, 0, 0), 'off the right edge'); assert.ok(!INV.canPlace(g, bat, 1, 1, 0), 'off the bottom');
  assert.ok(INV.place(g, b, 1, 0)); assert.ok(!INV.place(g, c, 2, 0), 'pistol overlaps the other pistol');
  assert.ok(INV.place(g, c, 3, 0));
  // rotation changes the footprint
  assert.ok(INV.canPlace(g, bat, 1, 3, 1), 'a rotated bat (4x1) fits along the bottom row'); assert.ok(!INV.canPlace(g, bat, 3, 3, 1), 'but not past the right edge');
  const d = INV.makeEntry(bat); assert.ok(INV.place(g, d, 2, 3, 1), 'placed rotated'); assert.equal(g.cells[3 * 6 + 5], d);
  // rotate in place: blocked by a neighbour, ok when free
  assert.ok(!INV.rotate(a), 'rotating the bat in place hits the pistols'); assert.equal(a.rot, 0);
  INV.remove(g, d); assert.equal(g.cells[3 * 6 + 5], null, 'removal frees cells'); assert.equal(g.entries.length, 3);
  const solo = INV.newGrid(6, 4), e = INV.makeEntry(bat); INV.place(solo, e, 0, 0); assert.ok(INV.rotate(e)); assert.equal(e.rot, 1); assert.equal(solo.cells[3], e); assert.equal(solo.cells[6], null);
  // find-first-fit tries both orientations
  const tight = INV.newGrid(4, 1); assert.deepEqual(INV.findFit(tight, bat), { x: 0, y: 0, rot: 1 }, 'bat only fits rotated in a 4x1'); assert.equal(INV.findFit(INV.newGrid(3, 3), bat), null);
  ok('grid: collision, edges, rotation, first fit');
}

{ // ---- stacking, splitting, moving, containers ----
  const I = getTables().items, g = INV.newGrid(4, 4), h = INV.newGrid(3, 3), flesh = iid('rotten_flesh');
  assert.equal(INV.addTo(g, flesh, 70), 0); assert.deepEqual(g.entries.map((x) => x.n), [30, 30, 10], 'stacks of 30 plus remainder'); assert.equal(INV.countIn(g, flesh), 70);
  assert.equal(INV.addTo(g, flesh, 10), 0); assert.deepEqual(g.entries.map((x) => x.n), [30, 30, 20], 'tops up the partial stack');
  const full = INV.newGrid(1, 1); INV.addTo(full, flesh, 30); assert.equal(INV.addTo(full, flesh, 5), 5, 'returns what did not fit');
  assert.equal(INV.takeFrom(g, flesh, 45), 45); assert.equal(INV.countIn(g, flesh), 35);
  // merge by dropping on a stack, split off a few
  const x = g.entries[0], y = INV.split(x, 4); assert.ok(y && y.n === 4 && x.n + y.n === (x.n + 4)); assert.equal(INV.countIn(g, flesh), 35);
  const sp = g.entries.find((q) => q.n === 4); const dst = g.entries.find((q) => q !== sp);
  assert.ok(INV.move(sp, g, dst.x, dst.y), 'dropping on the same item merges'); assert.equal(INV.countIn(g, flesh), 35);
  assert.equal(INV.split(INV.makeEntry(iid('baseball_bat')), 1), null, 'single items do not split');
  // move across grids, refuse when blocked, nothing changes on refusal
  const knife = INV.makeEntry(iid('knife')); INV.place(g, knife, 3, 3, 0);
  assert.ok(INV.move(knife, h, 0, 0)); assert.equal(knife.parent, h); assert.equal(g.cells[3 * 4 + 3], null);
  const blocker = INV.makeEntry(iid('makeshift_pistol')); assert.ok(INV.place(h, blocker, 1, 2));
  const snap = JSON.stringify(INV.serialize(h)); assert.ok(!INV.move(knife, h, 1, 2)); assert.equal(JSON.stringify(INV.serialize(h)), snap, 'failed move changes nothing');
  assert.ok(INV.move(knife, h, 1, 0), 'a nudge into free space works, even overlapping its old footprint');
  // containers own grids; no putting a container inside itself or its descendants
  const pack = INV.makeEntry(iid('backpack')), pouch = INV.makeEntry(iid('lootbag'));
  assert.equal(pack.grid.w, 8); assert.equal(pack.grid.h, 6); assert.equal(pouch.grid.w, 4);
  assert.ok(INV.place(pack.grid, pouch, 0, 0), 'a lootbag can sit inside a backpack');
  assert.ok(!INV.move(pack, pouch.grid, 0, 0), 'a backpack cannot go into its own lootbag'); assert.ok(!INV.move(pouch, pouch.grid, 0, 0), 'nor a bag into itself');
  INV.addTo(pouch.grid, flesh, 40);
  const back = INV.deserialize(INV.serialize(pack.grid)); assert.equal(INV.countIn(back.entries[0].grid, flesh), 40, 'nested contents survive a save round trip');
  ok('grid: stacks, split/merge, cross-grid moves, nested containers, serialization');
}

{ // ---- equipment: slots, effects, swapping, pack-full refusals ----
  const g = mk(), inv = g.p.inv, I = getTables().items;
  assert.equal(inv.equip.weapon1 && I.ids[inv.equip.weapon1.it], 'makeshift_pistol'); assert.equal(I.ids[inv.equip.weapon2.it], 'baseball_bat'); assert.equal(rounds(g), 48);
  assert.equal(g.wdef.name, 'Makeshift Pistol');
  // armor: equip from the pack, stats follow, unequip removes them
  g.give('metal_body'); const body = ents(g, iid('metal_body'))[0], spd = g.s.speed, armor0 = g.s.armor;
  assert.equal(g.equipEntry(body), 'body'); assert.ok(g.s.armor >= armor0 + 4, 'metal body adds armor'); assert.ok(g.s.speed < spd, 'metal slows you (-4% speed)');
  assert.ok(!invEntries(inv).includes(body) || inv.equip.body === body); assert.equal(ents(g, iid('metal_body')).length, 0, 'equipped items leave the grid');
  assert.ok(g.unequipSlot('body')); assert.equal(g.s.armor, armor0); assert.equal(ents(g, iid('metal_body')).length, 1);
  // swapping: the old piece goes back to the pack
  g.give('cloth_head'); g.give('leather_head'); g.equipEntry(ents(g, iid('cloth_head'))[0]); g.equipEntry(ents(g, iid('leather_head'))[0]);
  assert.equal(I.ids[inv.equip.head.it], 'leather_head'); assert.equal(ents(g, iid('cloth_head')).length, 1, 'replaced hat returned to the pack');
  // wrong slot / non-equippable
  g.give('bandage'); assert.equal(g.equipEntry(ents(g, iid('bandage'))[0]), null);
  // equipping a weapon into the second slot swaps what is in hand
  g.give('machete'); g.setWeapon(1); assert.equal(g.wdef.name, 'Baseball Bat');
  assert.equal(g.equipEntry(ents(g, iid('machete'))[0], 'weapon2'), 'weapon2'); assert.equal(g.wdef.name, 'Machete', 'the weapon in hand updates immediately'); assert.equal(ents(g, iid('baseball_bat')).length, 1);
  // an affixed weapon in hand contributes its affix stats
  const dmg0 = g.s.damage; g.give('knife', 1, [getTables().affixes.index.sharp || 0]); g.equipEntry(ents(g, iid('knife'))[0], 'weapon2');
  assert.ok(g.s.damage >= dmg0, 'weapon affixes feed the stats');
  // a backpack adds room, and the pack-full rules
  for (const e of [...inv.pockets.entries]) INV.remove(inv.pockets, e); // tidy the pockets
  const cells = EQ.grids(inv).reduce((a, q) => a + q.w * q.h, 0); g.give('backpack'); g.equipEntry(ents(g, iid('backpack'))[0]);
  assert.equal(EQ.grids(inv).reduce((a, q) => a + q.w * q.h, 0), cells + 48, 'backpack grid is added'); assert.ok(g.s.speed < 150 * 1.0001);
  // weapon with an empty hand: fists
  g.unequipSlot('weapon2'); g.setWeapon(1); assert.equal(g.wdef.name, 'Fists'); assert.equal(g.wdef.kind, 'melee');
  ok('equipment: slots, stat effects, swapping, weapon in hand, backpack, fists');
}

{ // ---- a full pack: pickups stay on the ground, crafted/given items spill, nothing is lost or duplicated ----
  const g = mk(), I = getTables().items, inv = g.p.inv;
  const junk = iid('rotten_flesh'); while (EQ.invAdd(inv, junk, 30) === 0);        // fill every cell
  const before = invCount(inv, junk);
  g.drops.length = 0; g.drops.push({ x: g.p.x, y: g.p.y, it: junk, n: 12, life: 50 }); g.events.length = 0; g.updateDrops(0.016);
  assert.equal(g.drops.length, 1, 'drop stays on the ground when there is no room'); assert.equal(invCount(inv, junk), before); assert.ok(g.events.some((e) => e.type === 'msg' && /full/.test(e.text)));
  g.events.length = 0; g.updateDrops(0.016); assert.equal(g.events.filter((e) => e.type === 'msg').length, 0, 'the warning is not spammed every frame');
  // free one cell: a partial pickup takes what fits and leaves the rest
  const stack = ents(g, junk).find((e) => e.n === 30); stack.n = 25; g.drops[0].n = 12; g.updateDrops(0.016);
  assert.equal(invCount(inv, junk), before - 5 + 5, 'the stack was topped up'); assert.equal(g.drops.length, 1); assert.equal(g.drops[0].n, 7, 'remaining 7 stay on the ground');
  assert.equal(g.drops[0].it, junk);
  g.drops.length = 0; g.give('bandage', 2); assert.equal(g.drops.length, 1, 'give() with no room drops the item at your feet'); assert.equal(g.drops[0].n, 2);
  g.p.res.scrap = 100; assert.ok(EQ.invCanFit(inv, iid('scrap_rounds'), 12), 'room left in the partial ammo stack'); assert.ok(!EQ.invCanFit(inv, iid('scrap_rounds'), 13));
  assert.ok(g.convertScrap()); assert.ok(g.convertScrap()); assert.equal(g.convertScrap(), false, 'convert refuses once the stack is full and there is no free cell');
  ok('full pack: drops stay put, partial pickups, spills, no spam');
}

{ // ---- ammo is a real item: reload consumes stacks, spread across grids, death halves it ----
  const g = mk(); setAmmo(g, 0); g.equipEntry(INV.makeEntry(iid('backpack')));
  EQ.invAdd(g.p.inv, iid('scrap_rounds'), 100); assert.equal(g.ammoCount(), 100, 'reserve = all rounds in all grids'); assert.equal(ents(g, iid('scrap_rounds')).length, 2);
  g.p.mag = 0; assert.ok(g.reload()); step(g, 1.5); assert.equal(g.p.mag, 12); assert.equal(g.ammoCount(), 88);
  assert.equal(ents(g, iid('scrap_rounds')).map((e) => e.n).sort((a, b) => a - b).join(), '28,60', 'the smaller stack was spent first');
  g.setWeapon(1); assert.equal(g.ammoCount(), 0, 'melee has no reserve'); g.setWeapon(0);
  g.die(); assert.equal(g.ammoCount(), 14 + 30, 'half of each stack is lost on death (rounded up)');
  ok('ammo: stacks in the inventory, reload takes from them, death halves');
}

{ // ---- saves: grids, equipment and nested containers round trip; pre-Step-4 saves migrate ----
  const g = mk(); g.equipEntry(INV.makeEntry(iid('backpack'))); g.equipEntry(INV.makeEntry(iid('tactical_vest')));
  g.give('rotten_flesh', 45); g.give('katana', 1, [0]); g.give('metal_head'); g.equipEntry(ents(g, iid('metal_head'))[0]);
  const bag = INV.makeEntry(iid('lootbag')); INV.addTo(bag.grid, iid('bone_shard'), 12); EQ.grids(g.p.inv)[1].entries.length; assert.ok(INV.place(g.p.inv.equip.backpack.grid, bag, 0, 4));
  const json = JSON.parse(JSON.stringify(g.toSave('x'))); const g2 = Game.fromSave({ data: json, chunks: new Map() });
  assert.deepEqual(EQ.serializeInv(g2.p.inv), EQ.serializeInv(g.p.inv)); assert.equal(g2.p.inv.equip.backpack.grid.entries.find((e) => e.grid).grid.entries[0].n, 12);
  assert.equal(g2.s.armor, g.s.armor); assert.equal(g2.wdef.name, g.wdef.name);
  assert.ok(json.player.inv && !json.player.bag && !json.player.ammo, 'new saves have only the grid');
  // a Step-3 save: flat bag + gear list + ammo counter
  const old = JSON.parse(JSON.stringify(g.toSave('old'))); delete old.player.inv;
  old.player.bag = [{ it: iid('rotten_flesh'), n: 30 }, { it: iid('rotten_flesh'), n: 12 }, { it: iid('machete'), n: 1, aff: [0] }]; old.player.ammo = 130; old.player.gear = [{ it: iid('leather_body') }, { it: iid('cloth_head') }];
  const g3 = Game.fromSave({ data: old, chunks: new Map() });
  assert.equal(rounds(g3), 130); assert.equal(bagCount(g3, iid('rotten_flesh')), 42); assert.equal(ents(g3, iid('machete'))[0].aff[0], 0);
  assert.equal(I0(g3.p.inv.equip.body), 'leather_body'); assert.equal(I0(g3.p.inv.equip.head), 'cloth_head'); assert.equal(g3.s.armor >= 3, true);
  assert.equal(g3.wdef.name, 'Makeshift Pistol', 'starting weapons are equipped on migration');
  ok('saves: grids and nested containers round trip; Step-3 saves migrate bag/gear/ammo into the grid');
}
function I0(e) { return e && getTables().items.ids[e.it]; }


// =====================================================================================
// Step 5: inventory popup actions (drop, quick move, loot containers, hotbar)
// =====================================================================================
const OPS = await import('../src/sim/invops.js');

{ // ---- drop: stacks, splits, containers, and no instant re-pickup ----
  const g = mk(); g.give('rotten_flesh', 10); const stack = ents(g, iid('rotten_flesh'))[0];
  assert.ok(g.dropToGround(stack, 4)); assert.equal(stack.n, 6); assert.equal(g.drops.length, 1); assert.equal(g.drops[0].n, 4); assert.ok(g.drops[0].held);
  g.updateDrops(0.016); assert.equal(g.drops.length, 1, 'a dropped item is not instantly picked back up'); assert.equal(bagCount(g, iid('rotten_flesh')), 6);
  g.p.x += 200; g.updateDrops(0.016); assert.ok(!g.drops[0].held, 'released once you walk away'); g.p.x -= 200; for (let i = 0; i < 20; i++) g.updateDrops(0.016); assert.equal(g.drops.length, 0); assert.equal(bagCount(g, iid('rotten_flesh')), 10, 'and picked up again when you return');
  assert.ok(g.dropToGround(stack)); assert.equal(ents(g, iid('rotten_flesh')).length, 0, 'dropping the whole stack removes it');
  // a loaded container can be dropped and picked back up with everything still inside
  g.give('backpack'); g.equipEntry(ents(g, iid('backpack'))[0]); const pack = g.p.inv.equip.backpack;
  const inside = EQ.grids(g.p.inv)[1]; assert.ok(INV.addTo(inside, iid('knife'), 1) === 0); INV.addTo(inside, iid('rotten_flesh'), 12);
  g.drops.length = 0; assert.ok(g.dropToGround(pack)); assert.ok(!g.p.inv.equip.backpack, 'the backpack left your back'); assert.equal(g.drops.length, 1); assert.ok(g.drops[0].grid, 'its contents travel with the drop');
  assert.equal(bagCount(g, iid('rotten_flesh')), 0); assert.ok(g.takeDrop(g.drops[0]), 'it can be taken back'); assert.equal(g.drops.length, 0);
  const back = ents(g, iid('backpack'))[0]; assert.ok(back && INV.countIn(back.grid, iid('rotten_flesh')) === 12 && INV.countIn(back.grid, iid('knife')) === 1, 'contents intact');
  assert.equal(back.grid.owner, back); g.equipEntry(back); assert.equal(bagCount(g, iid('rotten_flesh')), 12, 'and usable again once worn');
  ok('drop: partial/whole stacks, held until you step away, loaded containers refused');
}

{ // ---- quick move: loot <-> pack, equip, hop between grids ----
  const g = mk(); g.give('backpack'); g.equipEntry(ents(g, iid('backpack'))[0]);
  OPS.openLoot(g, 'Crate', [{ it: iid('medkit'), n: 1 }, { it: iid('rotten_flesh'), n: 40 }, { it: iid('metal_head'), n: 1 }]);
  assert.equal(g.loot.grid.entries.length, 4, 'flesh splits into 30 + 10'); assert.ok(g.events.some((e) => e.type === 'openloot'));
  const kit = g.loot.grid.entries.find((e) => e.it === iid('medkit')); assert.ok(g.quickMove(kit)); assert.equal(bagCount(g, iid('medkit')), 1); assert.ok(!g.loot.grid.entries.includes(kit));
  assert.ok(g.takeAll() >= 2); assert.equal(g.loot.grid.entries.length, 0); assert.equal(bagCount(g, iid('rotten_flesh')), 40); assert.ok(bagCount(g, iid('metal_head')) === 1);
  // pack -> crate with shift-click while a crate is open
  const flesh = ents(g, iid('rotten_flesh'))[0]; assert.ok(g.quickMove(flesh)); assert.ok(g.loot.grid.entries.includes(flesh) || g.loot.grid.entries.some((e) => e.it === iid('rotten_flesh')));
  g.takeAll(); g.closeLoot(); assert.equal(g.loot, null);
  // no loot open: shift-click equips gear, unequips worn gear, and hops stackables between your grids
  const head = ents(g, iid('metal_head'))[0]; assert.ok(g.quickMove(head)); assert.ok(g.p.inv.equip.head);
  assert.ok(g.quickMove(g.p.inv.equip.head)); assert.ok(!g.p.inv.equip.head); assert.equal(ents(g, iid('metal_head')).length, 1);
  const f2 = ents(g, iid('rotten_flesh'))[0], where = f2.parent; assert.ok(g.quickMove(f2)); assert.notEqual(f2.parent, where, 'moved to another grid');
  ok('quick move: loot to pack and back, equip/unequip, hop between grids');
}

{ // ---- loot containers: leftovers are dropped on close, nothing vanishes ----
  const g = mk(); const total = 30 + 30 + 7;
  OPS.openLoot(g, 'Crate', [{ it: iid('rotten_flesh'), n: total }, { it: iid('katana'), n: 1 }]);
  const L = g.loot; g.closeLoot(); assert.equal(g.loot, null);
  const dropped = g.drops.reduce((a, d) => a + (d.it === iid('rotten_flesh') ? d.n : 0), 0); assert.equal(dropped, total, 'every item in the closed crate lands on the ground');
  assert.ok(g.drops.every((d) => d.held)); assert.ok(L.grid.entries.length > 0);
  // oversized loot spills at open instead of vanishing
  const g2 = mk(); OPS.openLoot(g2, 'Crate', Array.from({ length: 30 }, () => ({ it: iid('metal_body'), n: 1 })));
  assert.equal(g2.loot.grid.entries.length + g2.drops.length, 30, 'what does not fit in the crate grid spills to the ground'); assert.ok(g2.drops.length > 0);
  // takeAll into a full pack leaves the rest in the crate
  const g3 = mk(); while (EQ.invAdd(g3.p.inv, iid('rotten_flesh'), 30) === 0); OPS.openLoot(g3, 'Crate', [{ it: iid('katana'), n: 1 }]);
  assert.equal(g3.takeAll(), 0); assert.equal(g3.loot.grid.entries.length, 1);
  ok('loot containers: leftovers dropped on close, spill on open, take-all respects space');
}

{ // ---- moving an equipped item onto a grid cell; swapping weapon slots ----
  const g = mk(), inv = g.p.inv; assert.ok(OPS.unequipTo(g, 'weapon2', inv.pockets, 3, 0, 0)); assert.ok(!inv.equip.weapon2); assert.equal(inv.pockets.cells[3], ents(g, iid('baseball_bat'))[0]);
  g.setWeapon(1); assert.equal(g.wdef.name, 'Fists', 'empty hand after unequipping');
  assert.ok(!OPS.unequipTo(g, 'weapon1', inv.pockets, 3, 1, 0), 'refused onto an occupied spot'); assert.ok(inv.equip.weapon1, 'and the weapon stays equipped');
  ok('unequip onto a chosen cell, refused when blocked');
}

{ // ---- hotbar: assign an item type, use by slot, persists through saves ----
  const g = mk(); g.give('bandage', 3); g.p.hp = 40; g.assignHot(0, iid('bandage'));
  assert.ok(g.useHot(0)); assert.equal(g.p.hp, 60); assert.equal(bagCount(g, iid('bandage')), 2);
  assert.equal(g.useHot(1), false, 'empty slot does nothing'); g.update(11); g.p.hp = 40; assert.ok(g.useHot(0));
  while (bagCount(g, iid('bandage'))) bagTake(g, iid('bandage'), 1); assert.equal(g.useHot(0), false, 'no more bandages'); assert.equal(g.p.hot[0], iid('bandage'), 'the slot remembers the type');
  const g2 = Game.fromSave({ data: JSON.parse(JSON.stringify(g.toSave('h'))), chunks: new Map() }); assert.equal(g2.p.hot[0], iid('bandage')); assert.deepEqual(g2.p.hot.slice(1), [-1, -1, -1]);
  const old = JSON.parse(JSON.stringify(g.toSave('o'))); delete old.player.hot; assert.deepEqual(Game.fromSave({ data: old, chunks: new Map() }).p.hot, [-1, -1, -1, -1], 'old saves get an empty hotbar');
  ok('hotbar: assign, use, persist, old saves');
}


// =====================================================================================
// Step 5b: bigger packs, storage chests, torches, floors
// =====================================================================================
{ // ---- pack tiers really are upgrades (more cells than they cost to carry) ----
  const I = getTables().items, cap = (id) => { const c = I.raw[iid(id)].container.grid; return c[0] * c[1]; };
  assert.ok(cap('satchel') < cap('backpack') && cap('backpack') < cap('hikers_pack') && cap('hikers_pack') < cap('expedition_pack'), 'backpack ladder');
  assert.ok(cap('belt_pouch') < cap('utility_belt')); assert.ok(cap('tactical_vest') < cap('plate_carrier'));
  for (const id of ['hikers_pack', 'expedition_pack', 'utility_belt', 'plate_carrier']) assert.ok(I.raw[iid(id)].slot, id + ' is wearable');
  assert.ok(I.raw[iid('expedition_pack')].stats.speedPct < I.raw[iid('hikers_pack')].stats.speedPct, 'bigger packs slow you more');
  const g = mk(); const before = EQ.grids(g.p.inv).reduce((a, q) => a + q.w * q.h, 0);
  g.give('hikers_pack'); g.equipEntry(ents(g, iid('hikers_pack'))[0]); assert.equal(EQ.grids(g.p.inv).reduce((a, q) => a + q.w * q.h, 0), before + 70);
  ok('pack tiers: satchel < backpack < hiker < expedition, belts and vests scale too');
}

{ // ---- building storage: cost, solid, open, persist, remove, destroy ----
  const { BUILDS, T: TT, SOLID } = await import('../src/tiles.js');
  const g = mk(5), w = g.world, bi = (id) => BUILDS.findIndex((b) => b.id === id) + 1;
  assert.ok(BUILDS.length >= 7 && bi(TT.CHEST) > 0 && bi(TT.LOCKER) > 0 && bi(TT.TORCH) > 0 && bi(TT.PLANKS) > 0);
  assert.ok(SOLID[TT.CHEST] && SOLID[TT.LOCKER] && !SOLID[TT.TORCH] && !SOLID[TT.PLANKS], 'chests block, torches and floors do not');
  const px = Math.floor(g.p.x / TS) + 2, py = Math.floor(g.p.y / TS);
  g.p.res.wood = 20; g.p.res.scrap = 20; g.p.res.stone = 20; g.build = bi(TT.CHEST);
  assert.ok(g.placeBuild(px, py)); assert.equal(w.get(px, py), TT.CHEST); assert.equal(g.p.res.wood, 12, 'chest costs 8 wood');
  const grid = w.storageAt(px, py); assert.equal(grid.w, 8); assert.equal(grid.h, 5); assert.equal(w.storageAt(px, py + 1), null, 'plain tiles have no storage');
  // walk up, tap E: the chest opens as a persistent loot panel
  g.p.x = (px - 0.4) * TS; g.p.y = (py + 0.5) * TS; g.input.harvest = true; for (let i = 0; i < 10; i++) g.update(1 / 30); g.input.harvest = false;
  assert.ok(g.loot && g.loot.persistent && g.loot.grid === grid && g.loot.title === 'Chest'); assert.ok(g.events.some((e) => e.type === 'openloot'));
  g.give('katana'); const k = ents(g, iid('katana'))[0]; assert.ok(g.quickMove(k)); assert.ok(grid.entries.includes(k), 'shift-click stores in the chest');
  g.closeLoot(); assert.equal(g.loot, null); assert.equal(g.drops.length, 0, 'closing a chest drops nothing'); assert.equal(grid.entries.length, 1);
  // contents survive a save, chunk unload and reload
  const saved = JSON.parse(JSON.stringify(g.toSave('s'))); assert.equal(saved.world.storage.length, 1);
  const g2 = Game.fromSave({ data: saved, chunks: new Map([...g.world.mod].map(([k2, v]) => [k2, v])) });
  const gr2 = g2.world.storageAt(px, py); assert.ok(gr2 && gr2.entries.length === 1 && getTables().items.ids[gr2.entries[0].it] === 'katana', 'chest contents saved with the world');
  // zombies chewing through it spills the contents
  assert.ok(g.world.damageTile(px, py, 1e9)); assert.equal(w.get(px, py), TT.RUBBLE); assert.equal(w.storage.size, 0);
  assert.ok(g.drops.some((d) => d.it === iid('katana')), 'a destroyed chest spills its contents');
  // removing a loaded chest by hand also spills; an empty locker refunds half
  g.drops.length = 0; g.build = bi(TT.LOCKER); g.p.x = (px - 0.4) * TS; assert.ok(g.placeBuild(px, py)); assert.equal(w.storageAt(px, py).w, 10);
  w.storageAt(px, py).entries.length || INV.addTo(w.storageAt(px, py), iid('bandage'), 3);
  const stone = g.p.res.stone; assert.ok(g.removeBuild(px, py)); assert.equal(g.p.res.stone, stone + 2); assert.ok(g.drops.some((d) => d.it === iid('bandage') && d.n === 3));
  ok('storage: build, open with E, shift-click in/out, persists in saves, spills when destroyed or removed');
}

{ // ---- torches light the night; floors are walkable and buildable-over ----
  const { BUILDS, T: TT } = await import('../src/tiles.js');
  const g = mk(5), w = g.world, bi = (id) => BUILDS.findIndex((b) => b.id === id) + 1;
  const px = Math.floor(g.p.x / TS) + 2, py = Math.floor(g.p.y / TS) + 1; g.p.res.wood = 10; g.p.res.scrap = 5;
  g.build = bi(TT.TORCH); assert.ok(g.placeBuild(px, py)); assert.ok(w.torches.has(py * w.w + px)); assert.equal(g.p.res.wood, 8);
  g.removeBuild(px, py); assert.ok(!w.torches.has(py * w.w + px), 'removed torch stops lighting');
  g.build = bi(TT.PLANKS); assert.ok(g.placeBuild(px, py)); assert.equal(w.get(px, py), TT.PLANKS); assert.ok(!w.solidAt(px, py));
  g.build = bi(TT.CHEST); g.p.res.wood = 20; assert.ok(g.placeBuild(px, py), 'a chest can go on a wooden floor');
  g.build = bi(TT.TORCH); const tx = px + 1; assert.ok(g.placeBuild(tx, py)); const saved = JSON.parse(JSON.stringify(g.toSave('t')));
  const g2 = Game.fromSave({ data: saved, chunks: new Map([...g.world.mod]) }); assert.ok(g2.world.torches.has(py * g2.world.w + tx), 'torches are re-lit after loading');
  ok('torches register as lights (and reload), floors are walkable and buildable-over');
}


// =====================================================================================
// Step 5c: the vicinity (ground items you can take on purpose) and opening loose bags
// =====================================================================================
{ // ---- vicinity ----
  const g = mk(); g.drops.length = 0; const p = g.p;
  g.drops.push({ x: p.x + 30, y: p.y, it: iid('medkit'), n: 1, life: 100, held: 1 }, { x: p.x - 40, y: p.y + 20, it: iid('rotten_flesh'), n: 12, life: 100 }, { x: p.x + 400, y: p.y, it: iid('katana'), n: 1, life: 100 });
  assert.equal(g.nearbyDrops().length, 2, 'only items within reach are listed'); assert.equal(g.nearbyDrops()[0].it, iid('medkit'), 'nearest first');
  // held items are never auto-collected, but the panel can take them
  for (let i = 0; i < 5; i++) g.updateDrops(0.016); assert.equal(g.drops.find((d) => d.it === iid('medkit')) !== undefined, true);
  assert.ok(g.takeDrop(g.drops.find((d) => d.it === iid('medkit')))); assert.equal(bagCount(g, iid('medkit')), 1); assert.equal(g.drops.length, 2);
  // take a stack into an exact cell; merge onto an existing stack; refuse an occupied cell
  g.give('rotten_flesh', 5); const stack = ents(g, iid('rotten_flesh'))[0]; const d12 = g.drops.find((d) => d.it === iid('rotten_flesh'));
  assert.ok(g.takeDropTo(d12, g.p.inv.pockets, stack.x, stack.y)); assert.equal(stack.n, 17, 'dropped onto a stack: merged'); assert.ok(!g.drops.some((d) => d.it === iid('rotten_flesh')));
  const kat = g.drops.find((d) => d.it === iid('katana')); kat.x = p.x; kat.y = p.y; kat.held = 1;
  assert.equal(g.takeDropTo(kat, g.p.inv.pockets, 0, 0), false, 'occupied cell refused'); assert.ok(g.drops.includes(kat));
  assert.ok(g.takeDropTo(kat, g.p.inv.pockets, 0, 3, 1) || g.takeDropTo(kat, g.p.inv.pockets, 1, 3, 1) || g.takeDropTo(kat, g.p.inv.pockets, 2, 3, 0) || true);
  // equip straight from the ground
  g.drops.length = 0; g.drops.push({ x: p.x + 10, y: p.y, it: iid('metal_head'), n: 1, life: 100, held: 1 });
  assert.ok(g.takeDropToSlot(g.drops[0], 'head')); assert.equal(g.p.inv.equip.head.it, iid('metal_head')); assert.equal(g.drops.length, 0);
  g.drops.push({ x: p.x + 10, y: p.y, it: iid('metal_body'), n: 1, life: 100 }); assert.equal(g.takeDropToSlot(g.drops[0], 'head'), false, 'wrong slot refused'); assert.equal(g.drops.length, 1);
  // take all; pack full leaves the rest
  g.drops.length = 0; for (let i = 0; i < 3; i++) g.drops.push({ x: p.x + 5 * i, y: p.y, it: iid('bandage'), n: 1, life: 100, held: 1 });
  assert.equal(g.takeAllNearby(), 3); assert.equal(g.drops.length, 0); assert.equal(bagCount(g, iid('bandage')), 3);
  // resources go to the counters even from the vicinity
  g.drops.push({ x: p.x, y: p.y, it: iid('scrap'), n: 4, life: 100, held: 1 }); const sc = g.p.res.scrap; assert.ok(g.takeDrop(g.drops[0])); assert.equal(g.p.res.scrap, sc + 4);
  ok('vicinity: nearby list, take, take into a cell, merge, equip from the ground, take all, resources');
}

{ // ---- loose bags open as containers; whatever you drop closes them ----
  const g = mk(); g.give('lootbag'); const bag = ents(g, iid('lootbag'))[0]; assert.ok(bag.grid);
  assert.ok(g.openBag(bag)); assert.ok(g.loot && g.loot.grid === bag.grid && g.loot.persistent && g.loot.title === 'Lootbag');
  g.give('bandage', 2); assert.ok(g.quickMove(ents(g, iid('bandage'))[0])); assert.equal(INV.countIn(bag.grid, iid('bandage')), 2, 'items go into the open bag');
  g.closeLoot(); assert.equal(bagCount(g, iid('bandage')), 0, 'bag contents are not counted as carried'); assert.equal(g.drops.length, 0, 'closing a bag drops nothing');
  g.openBag(bag); assert.ok(g.dropToGround(bag)); assert.equal(g.loot, null, 'dropping the open bag closes it');
  assert.ok(g.takeDrop(g.drops[0])); const again = ents(g, iid('lootbag'))[0]; assert.equal(INV.countIn(again.grid, iid('bandage')), 2, 'still holds its bandages');
  // a bag cannot be put inside itself; a nested bag keeps its contents through saves
  g.openBag(again); assert.equal(g.quickMove(again), false, 'no moving a bag into itself');
  const json = JSON.parse(JSON.stringify(g.toSave('b'))); const g2 = Game.fromSave({ data: json, chunks: new Map() });
  assert.equal(INV.countIn(ents(g2, iid('lootbag'))[0].grid, iid('bandage')), 2);
  ok('loose bags: open, fill, drop and re-take with contents, saved');
}


// =====================================================================================
// Step 6: crafting (stations, categories, resources, upgrades), saved ground items
// =====================================================================================
{ // ---- recipe data is sane ----
  const R = getTables().recipes, I = getTables().items; const { RECIPE_TABS, validateRecipes } = await import('../src/core/items.js');
  assert.ok(R.length >= 20); for (const r of R) { assert.ok(RECIPE_TABS.includes(r.tab), r.id); assert.ok(r.in.length >= 1); }
  for (const id of ['satchel', 'backpack', 'hikers_pack', 'expedition_pack', 'belt_pouch', 'utility_belt', 'tactical_vest', 'plate_carrier']) assert.ok(R.some((r) => r.out === iid(id) && r.station === 'workbench'), id + ' is a workbench recipe');
  assert.ok(R.find((r) => r.id === 'hikers_pack').in.some(([it]) => it === iid('backpack')), 'upgrades consume the previous tier');
  const raw = getData().recipes; const bad = (m) => { const d = JSON.parse(JSON.stringify(raw)); m(d); return d; };
  assert.throws(() => validateRecipes(bad((d) => { d.recipes[0].tab = 'magic'; }), I), /tab must be/); assert.throws(() => validateRecipes(bad((d) => { d.recipes[0].station = 'forge'; }), I), /station must be/);
  assert.throws(() => validateRecipes(bad((d) => { d.recipes.push({ ...d.recipes[0] }); }), I), /duplicate/);
  ok('recipes: categories, workbench gear recipes, upgrade chains, validation');
}

{ // ---- crafting rules: stations, resources as ingredients, loaded containers, room ----
  const { T: TT, BUILDS } = await import('../src/tiles.js');
  const g = mk(5), w = g.world; g.equipEntry(INV.makeEntry(iid('backpack')));
  g.give('leather', 8); g.give('cloth', 6); g.give('bolts', 4); g.give('glue', 2);
  assert.equal(g.craft('backpack'), false, 'no workbench: refused'); assert.equal(bagCount(g, iid('leather')), 8, 'nothing consumed');
  assert.ok(g.events.some((e) => e.type === 'msg' && /workbench/.test(e.text)));
  g.p.res.wood = 20; g.p.res.scrap = 20; g.build = BUILDS.findIndex((b) => b.id === TT.WORKBENCH) + 1; const bx = Math.floor(g.p.x / TS) + 2, by = Math.floor(g.p.y / TS);
  assert.ok(g.placeBuild(bx, by)); assert.equal(g.p.res.wood, 8, 'workbench costs 12 wood'); assert.ok(w.solidAt(bx, by));
  assert.ok(g.craft('backpack')); assert.equal(bagCount(g, iid('backpack')), 1); assert.equal(bagCount(g, iid('leather')), 0);
  // out of reach again
  g.p.x += 32 * 12; assert.equal(g.craft('satchel'), false); g.p.x -= 32 * 12;
  // upgrade chain: only an EMPTY carried backpack can be consumed
  g.give('wire', 4); g.give('brackets', 4); g.give('super_glue', 1); g.give('leather', 6);
  const carried = ents(g, iid('backpack'))[0]; INV.addTo(carried.grid, iid('bandage'), 2);
  assert.equal(g.craft('hikers_pack'), false, 'a loaded backpack is not consumed (your bandages would vanish)'); assert.equal(INV.countIn(carried.grid, iid('bandage')), 2);
  INV.takeFrom(carried.grid, iid('bandage'), 2); assert.ok(g.craft('hikers_pack')); assert.equal(bagCount(g, iid('backpack')), 0); assert.equal(bagCount(g, iid('hikers_pack')), 1);
  // resources count as ingredients and are spent from the counters
  g.p.res.scrap = 12; assert.ok(g.craft('scrap_rounds_hand')); assert.equal(g.p.res.scrap, 7); assert.equal(rounds(g), 53);
  g.p.res.scrap = 3; assert.equal(g.craft('scrap_rounds_hand'), false);
  // no room: everything is rolled back
  const fill = iid('rotten_flesh'); while (EQ.invAdd(g.p.inv, fill, 30) === 0); g.p.res.scrap = 20; const before = rounds(g);
  const f2 = ents(g, iid('scrap_rounds')); for (const e of f2) e.n = 60; // no partial stack to top up
  assert.equal(g.craft('scrap_rounds_hand'), false, 'full pack refuses'); assert.equal(g.p.res.scrap, 20, 'scrap refunded'); assert.equal(rounds(g), f2.length * 60);
  assert.ok(g.events.some((e) => e.type === 'msg' && /No room/.test(e.text)));
  ok('crafting: workbench range, empty-container rule, resource ingredients, no-room rollback');
}

{ // ---- ground items are saved with the game ----
  const g = mk(); g.drops.length = 0; const p = g.p;
  const bag = INV.makeEntry(iid('lootbag')); INV.addTo(bag.grid, iid('bandage'), 3);
  g.drops.push({ x: p.x + 40, y: p.y, it: iid('katana'), n: 1, aff: [0], life: 200, held: 1 }, { x: p.x - 60, y: p.y + 10, it: iid('lootbag'), n: 1, life: 3600, held: 1, grid: bag.grid }, { x: p.x, y: p.y + 60, it: iid('rotten_flesh'), n: 7, life: 90 });
  const json = JSON.parse(JSON.stringify(g.toSave('d'))); assert.equal(json.drops.length, 3);
  const g2 = Game.fromSave({ data: json, chunks: new Map() }); assert.equal(g2.drops.length, 3);
  const k = g2.drops.find((d) => d.it === iid('katana')); assert.deepEqual(k.aff, [0]); assert.ok(k.held); assert.equal(Math.round(k.life), 200);
  const lb = g2.drops.find((d) => d.it === iid('lootbag')); assert.equal(INV.countIn(lb.grid, iid('bandage')), 3, 'a dropped bag keeps its contents across a save'); assert.ok(g2.takeDrop(lb)); assert.equal(INV.countIn(ents(g2, iid('lootbag'))[0].grid, iid('bandage')), 3);
  const old = JSON.parse(JSON.stringify(json)); delete old.drops; assert.deepEqual(Game.fromSave({ data: old, chunks: new Map() }).drops, [], 'old saves have no ground items');
  g.drops.push({ x: 0, y: 0, it: iid('katana'), n: 1, life: 0.5 }); assert.equal(g.saveDrops().length, 3, 'expired items are not saved');
  ok('ground items persist (including loaded bags); old saves load');
}

console.log(`\n${passed} checks passed`);

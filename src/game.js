import { World } from './world.js';
import { buildSave } from './store.js';
import { TS, BUILDS } from './tiles.js';
import { DAY_LEN, NIGHT_START, FLOW_R, INF, MAX_ENEMIES, dist2 } from './sim/constants.js';
import { getTables } from './core/data.js';
import { Grid } from './sim/grid.js';
import * as collision from './sim/collision.js';
import * as flow from './sim/flow.js';
import * as spawn from './sim/spawn.js';
import * as enemies from './sim/enemies.js';
import * as combat from './sim/combat.js';
import * as progression from './sim/progression.js';
import * as gather from './sim/gather.js';
import * as build from './sim/build.js';
import * as player from './sim/player.js';
import * as loot from './sim/loot.js';
import * as use from './sim/use.js';
import * as equipment from './sim/equipment.js';
import * as invops from './sim/invops.js';
import { makeEntry, serialize as serializeGrid, deserialize } from './sim/inventory.js';

export { DAY_LEN, NIGHT_START } from './sim/constants.js';
export { UPGRADES } from './sim/upgrades.js';

export class Game {
  constructor(world, saved) {
    this.world = world;
    world.onStorageLost = (x, y, g) => { // contents (and anything inside carried containers) fall out around the tile
      for (const e of g.entries) invops.dropFor(this, e, e.n, (x + 0.5) * 32 + (this.rng() - 0.5) * 20, (y + 0.5) * 32 + (this.rng() - 0.5) * 20, 300, 0);
    };
    this.rng = Math.random;
    this.et = getTables().enemies;             // compiled enemy lookup tables
    this.enemies = []; this.bullets = []; this.bulletPool = []; this.drops = []; this.fx = [];
    this.grid = new Grid(MAX_ENEMIES + 8);     // reusable spatial hash
    this.dir = { x: 0, y: 0 };                 // scratch output for flowDir
    this.nAmbient = 0;                         // live ambient (non-nest) zombies, maintained incrementally
    this.events = [];       // consumed by the UI: {type, ...}
    // aim (ax, ay) is in WORLD coordinates; fire = mouse held
    this.input = { x: 0, y: 0, harvest: false, fire: false, ax: 0, ay: 0 };
    this.autoFire = false;
    this.paused = false; this.dead = false;
    this.time = { day: 1, clock: 0.05 };
    this.stats = { kills: 0, nests: 0, deaths: 0, playTime: 0 };
    this.build = 0; // 0 = not building, 1.. = BUILDS index + 1 (build mode)
    this.lastBuild = 1;
    this.flow = new Int16Array((FLOW_R * 2 + 1) ** 2).fill(INF);
    this.flowT = 0; this.flowOx = 0; this.flowOy = 0;
    this.spawnAcc = 0; this.bladeAng = 0; this.harvestT = 0; this.harvestKey = -1;
    this.p = {
      x: (world.home.x + 0.5) * TS, y: (world.home.y + 2.5) * TS, hp: 100, xp: 0, level: 1,
      res: { wood: 0, stone: 0, scrap: 0 }, up: {}, fireCd: 0, facing: 0, pending: 0,
      mag: 12, reload: 0, weapon: 0, clickCd: 0, flash: 0,
      inv: saved ? equipment.newInventory() : equipment.starterInventory(), // pockets + equipped items and containers
      hot: [-1, -1, -1, -1], pts: {}, buffs: [], cd: {}, perm: {}, lore: [], gear: [], // attribute points, timed buffs, cooldowns, permanent boosts, read lore, gear (derived)
    };
    const T = getTables();
    this.enemyLoot = T.enemies.names.map((n) => T.loot.tables[n]); this.crateLoot = T.loot.tables.crate; this.nestLoot = T.loot.tables.nest;
    if (saved) this.loadSaved(saved);
    world.preload(this.p.x, this.p.y);         // load the chunks around the player before the first frame
    this.wdef = null; this.wentry = null; this.p.weapon = this.p.weapon ? 1 : 0; player.refreshWeapon(this);
    this.input.ax = this.p.x + 100; this.input.ay = this.p.y;
    this.recalc();
    if (this.wdef.kind === 'ranged') this.p.mag = Math.min(this.p.mag, combat.magSize(this));
    if (!saved) this.p.hp = this.s.maxHp;
  }

  get isNight() { return this.time.clock >= NIGHT_START; }

  xpNeeded() { return 5 + this.p.level * 5; }


  // ---------- persistence ----------

  toSave(name) {
    const p = this.p;
    return buildSave(this.world, { x: p.x, y: p.y, hp: p.hp, xp: p.xp, level: p.level, res: p.res, up: p.up, pending: p.pending, build: this.build, mag: p.mag, weapon: p.weapon, inv: equipment.serializeInv(p.inv), hot: p.hot.map((i) => (i >= 0 ? getTables().items.ids[i] : '')), pts: p.pts, buffs: p.buffs, cd: p.cd, perm: p.perm, lore: p.lore }, this.time, this.stats, name, this.saveDrops());
  }

  // Loot on the ground is part of the world: dropped bags, spilled crates and unclaimed drops survive a reload.
  saveDrops() {
    const ids = getTables().items.ids;
    return this.drops.filter((d) => d.life > 1).slice(-400).map((d) => { const o = { i: ids[d.it], n: d.n, x: Math.round(d.x), y: Math.round(d.y), life: Math.round(d.life) }; if (d.aff) o.a = d.aff; if (d.held) o.held = 1; if (d.grid) o.g = serializeGrid(d.grid); return o; });
  }

  loadSaved(d) {
    const { inv, bag, gear, ammo, hot, ...rest } = d.player;
    Object.assign(this.p, rest);
    const ix = getTables().items.index; this.p.hot = [0, 1, 2, 3].map((i) => (hot && hot[i] && ix[hot[i]] !== undefined ? ix[hot[i]] : -1));
    this.p.inv = this.migrateInv(inv, bag, gear, ammo);
    this.build = d.player.build || 0;
    if (this.build) this.lastBuild = this.build;
    this.time = { ...d.time }; this.stats = { ...this.stats, ...d.stats };
    this.drops = (d.drops || []).filter((o) => ix[o.i] !== undefined).map((o) => ({ x: o.x, y: o.y, it: ix[o.i], n: o.n, aff: o.a, life: o.life, held: o.held || 0, grid: o.g ? deserialize(o.g) : undefined }));
  }

  // Saves before Step 4 had a flat bag, a gear list and an ammo counter: put them into real grids.
  migrateInv(inv, bag, gear, ammo) {
    if (inv) return equipment.deserializeInv(inv);
    const T = getTables().items, out = equipment.starterInventory();
    for (const s of ['weapon1', 'weapon2']) out.equip[s] = out.equip[s]; // starting weapons stay
    out.pockets = equipment.newInventory().pockets;                     // ammo is re-added from the old counter below
    equipment.invAdd(out, T.index.scrap_rounds, ammo === undefined ? 48 : ammo);
    for (const s of bag || []) equipment.invAdd(out, s.it, s.n, s.aff);
    for (const g of gear || []) { const e = makeEntry(g.it, 1, g.aff); if (!equipment.equip(out, e)) equipment.invAdd(out, g.it, 1, g.aff); }
    return out;
  }

  // `loaded` = { data, chunks } as returned by store.loadGame
  static fromSave(loaded) { return new Game(World.fromState(loaded.data.world, loaded.chunks), loaded.data); }

  say(text, kind = 'info') { this.events.push({ type: 'msg', text, kind }); }

  // Toggle build mode (B). Keeps the last selected piece.
  toggleBuild() {
    if (this.build) { this.lastBuild = this.build; this.build = 0; } else this.build = this.lastBuild || 1;
    return this.build;
  }

  // ---------- main update ----------

  update(dt) {
    if (this.paused || this.dead) return;
    const p = this.p, s = this.s, w = this.world;
    this.stats.playTime += dt;

    // clock
    this.time.clock += dt / DAY_LEN;
    if (this.time.clock >= 1) {
      this.time.clock -= 1; this.time.day++;
      for (const e of this.enemies) if (!e.nestRef) e.burn = true;
      this.regrow();
      this.say(`Dawn of day ${this.time.day}. The night-walkers burn away.`);
      this.events.push({ type: 'dawn' });
    } else if (this.time.clock >= NIGHT_START && this.time.clock - dt / DAY_LEN < NIGHT_START) {
      this.say('Night falls. The horde is coming.', 'warn');
    }

    // player movement
    let ix = this.input.x, iy = this.input.y;
    const il = Math.hypot(ix, iy);
    if (il > 0) { ix /= il; iy /= il; this.move(p, ix * s.speed * dt, iy * s.speed * dt, 9); }
    p.hp = Math.min(s.maxHp, p.hp + s.regen * dt);
    const hx = w.home.x * TS + TS / 2, hy = w.home.y * TS + TS / 2;
    if (dist2(p.x, p.y, hx, hy) < 90 * 90) p.hp = Math.min(s.maxHp, p.hp + 8 * dt);

    w.stream(p.x, p.y);
    this.flowT -= dt;
    if (this.flowT <= 0) { this.flowT = 0.4; this.buildFlow(); }

    this.nestSpawns(dt);
    this.spawnAmbient(dt);
    this.updateEnemies(dt);
    this.updateWeapon(dt);
    this.updateTurrets(dt);
    this.updateBlades(dt);
    this.updateBullets(dt);
    this.updateDrops(dt);
    this.tickUse(dt);
    this.updateHarvest(dt);
    this.updateFx(dt);
    this.reap();   // compact dead enemies once per frame (keeps grid indices valid all frame)

    if (p.hp <= 0) this.die();
  }

  updateFx(dt) {
    const f = this.fx;
    for (let i = f.length - 1; i >= 0; i--) {
      f[i].t -= dt;
      if (f[i].t <= 0) { f[i] = f[f.length - 1]; f.pop(); }
    }
  }

  // ---- delegated to src/sim/* ----
  blockedAt(...a) { return collision.blockedAt(this, ...a); }
  move(...a) { return collision.move(this, ...a); }
  passCost(...a) { return flow.passCost(this, ...a); }
  buildFlow(...a) { return flow.buildFlow(this, ...a); }
  flowDir(...a) { return flow.flowDir(this, ...a); }
  pickType(...a) { return spawn.pickType(this, ...a); }
  spawn(...a) { return spawn.spawn(this, ...a); }
  spawnAmbient(...a) { return spawn.spawnAmbient(this, ...a); }
  nestSpawns(...a) { return spawn.nestSpawns(this, ...a); }
  updateEnemies(...a) { return enemies.updateEnemies(this, ...a); }
  killEnemy(...a) { return enemies.killEnemy(this, ...a); }
  hurt(...a) { return enemies.hurt(this, ...a); }
  reap(...a) { return enemies.reap(this, ...a); }
  addBullet(...a) { return combat.addBullet(this, ...a); }
  reload(...a) { return combat.reload(this, ...a); }
  updateWeapon(...a) { return combat.updateWeapon(this, ...a); }
  updateTurrets(...a) { return combat.updateTurrets(this, ...a); }
  updateBlades(...a) { return combat.updateBlades(this, ...a); }
  updateBullets(...a) { return combat.updateBullets(this, ...a); }
  destroyNest(...a) { return combat.destroyNest(this, ...a); }
  updateDrops(...a) { return progression.updateDrops(this, ...a); }
  addXp(...a) { return progression.addXp(this, ...a); }
  offerUpgrades(...a) { return progression.offerUpgrades(this, ...a); }
  chooseUpgrade(...a) { return progression.chooseUpgrade(this, ...a); }
  findHarvest(...a) { return gather.findHarvest(this, ...a); }
  updateHarvest(...a) { return gather.updateHarvest(this, ...a); }
  regrow(...a) { return gather.regrow(this, ...a); }
  canBuildAt(...a) { return build.canBuildAt(this, ...a); }
  placeBuild(...a) { return build.placeBuild(this, ...a); }
  removeBuild(...a) { return build.removeBuild(this, ...a); }
  recalc(...a) { return player.recalc(this, ...a); }
  dropLoot(...a) { return loot.dropLoot(this, ...a); }
  pickup(...a) { return use.pickup(this, ...a); }
  useItem(...a) { return use.useItem(this, ...a); }
  craft(...a) { return use.craft(this, ...a); }
  tickUse(...a) { return use.tickUse(this, ...a); }
  give(id, n = 1, aff) { return use.bagAdd(this, getTables().items.index[id], n, aff); }
  setWeapon(...a) { return player.setWeapon(this, ...a); }
  refreshAfterInv() { player.refreshWeapon(this); this.recalc(); }
  dropToGround(...a) { return invops.dropToGround(this, ...a); }
  quickMove(...a) { const r = invops.quickMove(this, ...a); this.refreshAfterInv(); return r; }
  takeAll() { return invops.takeAll(this); }
  nearbyDrops() { return invops.nearbyDrops(this); }
  takeDrop(d) { return invops.takeDrop(this, d); }
  takeAllNearby() { return invops.takeAllNearby(this); }
  takeDropTo(...a) { return invops.takeDropTo(this, ...a); }
  takeDropToSlot(...a) { return invops.takeDropToSlot(this, ...a); }
  openBag(e) { return invops.openBag(this, e); }
  closeLoot() { invops.closeLoot(this); }
  assignHot(...a) { return invops.assignHot(this, ...a); }
  useHot(i) { return invops.useHot(this, i); }
  ammoCount() { return player.ammoCount(this); }
  equipEntry(entry, slot) { const r = equipment.equip(this.p.inv, entry, slot); if (r) { player.refreshWeapon(this); this.recalc(); } return r; }
  unequipSlot(slot) { const r = equipment.unequip(this.p.inv, slot); if (r) { player.refreshWeapon(this); this.recalc(); } return r; }
  hurtPlayer(...a) { return player.hurtPlayer(this, ...a); }
  convertScrap(...a) { return player.convertScrap(this, ...a); }
  die(...a) { return player.die(this, ...a); }
  respawn(...a) { return player.respawn(this, ...a); }
}

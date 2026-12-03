import { T, TS, STORAGE } from '../tiles.js';
import { openLoot, rollCrate, openStorage } from './invops.js';
import { dist2 } from './constants.js';

// ---------- harvesting / looting ----------
export function findHarvest(game) {
  const p = game.p, w = game.world, tx = Math.floor(p.x / TS), ty = Math.floor(p.y / TS);
  let best = null, bd = (TS * 1.7) ** 2;
  for (let y = ty - 2; y <= ty + 2; y++) for (let x = tx - 2; x <= tx + 2; x++) {
    const t = w.get(x, y);
    if (t !== T.TREE && t !== T.ROCK && !STORAGE[t]) continue;
    const d = dist2((x + 0.5) * TS, (y + 0.5) * TS, p.x, p.y);
    if (d < bd) { bd = d; best = { kind: STORAGE[t] ? 'storage' : 'tile', x, y, t }; }
  }
  for (const c of w.crates) {
    if (c.looted) continue;
    const d = dist2((c.x + 0.5) * TS, (c.y + 0.5) * TS, p.x, p.y);
    if (d < bd) { bd = d; best = { kind: 'crate', c }; }
  }
  return best;
}

export function updateHarvest(game, dt) {
  game.harvestTarget = game.findHarvest();
  if (!game.input.harvest || !game.harvestTarget) { game.harvestT = 0; game.harvestKey = -1; game.harvestProgress = 0; return; }
  const h = game.harvestTarget;
  const key = h.kind === 'crate' ? 'c' + h.c.x + ',' + h.c.y : h.x + ',' + h.y;
  if (key !== game.harvestKey) { game.harvestKey = key; game.harvestT = 0; }
  const need = h.kind === 'storage' ? 0.15 : h.kind === 'crate' ? 0.5 : h.t === T.ROCK ? 1.5 : 0.9;
  game.harvestT += dt * game.s.harvest;
  game.harvestProgress = game.harvestT / need;
  if (game.harvestT < need) return;
  game.harvestT = 0; game.harvestKey = -1;
  const r = game.p.res;
  if (h.kind === 'storage') {
    openStorage(game, h.x, h.y); game.input.harvest = false;
  } else if (h.kind === 'crate') {
    game.world.loot(h.c);
    const cx = (h.c.x + 0.5) * TS, cy = (h.c.y + 0.5) * TS;
    const rolled = rollCrate(game, game.crateLoot, game.world.tier(h.c.x, h.c.y));
    if (rolled.length) openLoot(game, 'Crate', rolled); else game.say('The crate is empty.', 'warn');
  } else if (h.t === T.TREE) {
    game.world.set(h.x, h.y, T.STUMP); r.wood += 2 + ((game.rng() * 2) | 0);
  } else {
    game.world.set(h.x, h.y, T.RUBBLE); r.stone += 2 + ((game.rng() * 2) | 0);
  }
}

// Woods slowly grow back, so the land is renewable but remembers what you did.
export function regrow(game) {
  game.world.regrow(game.rng, game.p.x / TS, game.p.y / TS);
}

// Inventory popup: paper doll, grids, drag and drop, context menu, tooltip, loot container, temporary craft tab.
// All real work happens in game logic (inventory.js / equipment.js / invops.js); this file only draws and routes input.
import { getTables } from '../core/data.js';
import { RARITY } from '../render.js';
import { itemName } from '../sim/loot.js';
import { canPlace, stacksWith, move, split, dims, owns } from '../sim/inventory.js';
import { grids, slotsFor } from '../sim/equipment.js';
import { slotOf, unequipTo, HOT_SLOTS, nearbyDrops } from '../sim/invops.js';
import { craftBlock, have, stationNear } from '../sim/use.js';

const CS = 32; // cell size in px
const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const SLOT_LABEL = { weapon1: 'Weapon 1', weapon2: 'Weapon 2', head: 'Head', body: 'Body', legs: 'Legs', hands: 'Hands', feet: 'Feet', accessory: 'Charm', vest: 'Vest', backpack: 'Pack', belt: 'Belt' };
const STAT_LABEL = { armor: 'Armor', maxHp: 'Max HP', speedPct: 'Speed %', damagePct: 'Damage %', magPct: 'Magazine %', luck: 'Luck', str: 'STR', agi: 'AGI', end: 'END', per: 'PER', wit: 'WIT', meleePct: 'Melee %', rangePct: 'Range %', reloadPct: 'Reload %', xpPct: 'XP %', magnetPct: 'Pickup range %', acidResistPct: 'Acid resist %', armorPct: 'Armor %', knockPct: 'Knockback %' };

export function createInventoryUI({ root, getGame, toast, onToggle }) {
  const st = { open: false, tab: 'gear', craftTab: 'all', drag: null, refs: [], gridRefs: [] };
  root.innerHTML = '<div class="invpanel" id="invp"></div><div id="sidecol"><div class="sidepanel hidden" id="lootp"></div><div class="sidepanel" id="nearp"></div></div><div id="tip" class="hidden"></div><div id="ctx" class="hidden"></div>';
  const P = root.querySelector('#invp'), L = root.querySelector('#lootp'), N = root.querySelector('#nearp'), tip = root.querySelector('#tip'), ctx = root.querySelector('#ctx');

  const T = () => getTables().items;
  const col = (it) => RARITY[T().rarity[it]] || '#ccc';

  // ---------- drawing ----------
  function tile(e, x, y, w, h, extra = '') {
    const I = T(), c = col(e.it), r = st.refs.push(e) - 1, name = itemName(e.it, e.aff);
    return `<div class="it ${extra}" data-r="${r}" style="left:${x}px;top:${y}px;width:${w}px;height:${h}px;border-color:${c};background:${c}26">
      <span class="gl">${esc(I.glyph[e.it])}</span>${w >= CS * 2 || h >= CS * 2 ? `<span class="nm" style="color:${c}">${esc(name)}</span>` : ''}${e.n > 1 ? `<span class="ct">${e.n}</span>` : ''}${e.grid && e.grid.entries.length ? '<span class="has">●</span>' : ''}</div>`;
  }
  function gridHtml(g, title) {
    const k = st.gridRefs.push(g) - 1;
    const used = g.cells.filter(Boolean).length;
    let h = `<div class="gt">${esc(title)} <small>${used}/${g.w * g.h}</small></div><div class="grid" data-g="${k}" style="width:${g.w * CS}px;height:${g.h * CS}px">`;
    for (const e of g.entries) { const [w, hh] = dims(e.it, e.rot); h += tile(e, e.x * CS, e.y * CS, w * CS, hh * CS); }
    return h + '</div>';
  }
  function dollHtml(game) {
    const inv = game.p.inv; let h = '<div class="doll">';
    for (const s of ['weapon1', 'head', 'weapon2', 'hands', 'body', 'accessory', 'belt', 'legs', 'vest', 'backpack', 'feet']) {
      const e = inv.equip[s], active = (s === 'weapon1' && game.p.weapon === 0) || (s === 'weapon2' && game.p.weapon === 1);
      h += `<div class="eq ${active ? 'active' : ''}" data-s="${s}" style="grid-area:${s}">`;
      if (e) { const c = col(e.it), r = st.refs.push(e) - 1; h += `<div class="it fill" data-r="${r}" style="border-color:${c};background:${c}26"><span class="gl">${esc(T().glyph[e.it])}</span><span class="nm" style="color:${c}">${esc(itemName(e.it, e.aff))}</span></div>`; }
      else h += `<span class="lbl">${SLOT_LABEL[s]}</span>`;
      h += '</div>';
    }
    return h + '</div>';
  }
  function statsLine(game) {
    const s = game.s, f = (v) => Math.round(v * 10) / 10;
    return `<div class="statline">HP ${f(game.p.hp)}/${f(s.maxHp)} · Armor ${f(s.armor)} (takes ${Math.round(s.dmgTaken * 100)}%) · Speed ${Math.round(s.speed)} · Dmg ×${f(s.damage)}</div>`;
  }
  function gearHtml(game) {
    const inv = game.p.inv, names = { belt: 'Belt', vest: 'Vest', backpack: 'Backpack' };
    let h = dollHtml(game) + statsLine(game) + gridHtml(inv.pockets, 'Pockets');
    for (const s of ['belt', 'vest', 'backpack']) if (inv.equip[s] && inv.equip[s].grid) h += gridHtml(inv.equip[s].grid, names[s]);
    return h;
  }
  const TAB_LABEL = { all: 'All', potion: 'Potions', medical: 'Medical', ammo: 'Ammo', gear: 'Gear' };
  function craftHtml(game) {
    const I = T(), R = getTables().recipes, bench = stationNear(game, 'workbench');
    let h = `<div class="chips">${Object.keys(TAB_LABEL).map((k) => `<button data-ctab="${k}" class="${st.craftTab === k ? 'on' : ''}">${TAB_LABEL[k]}</button>`).join('')}</div>`;
    h += `<div class="hint">${bench ? 'Workbench in reach.' : 'No workbench nearby: build one (B) to make gear.'}</div>`;
    R.forEach((r, i) => {
      if (st.craftTab !== 'all' && r.tab !== st.craftTab) return;
      const block = craftBlock(game, r), c = col(r.out);
      const need = r.in.map(([it, n]) => { const got = have(game, it); return `<span style="color:${got >= n ? '#9d9' : '#d99'}">${esc(I.name[it])} ${got}/${n}</span>`; }).join(' · ');
      const why = block === 'station' ? 'Needs a workbench' : block === 'ingredients' ? 'Missing ingredients' : '';
      h += `<div class="rec ${block ? 'off' : ''}"><div class="rg" style="border-color:${c};background:${c}26">${esc(I.glyph[r.out])}</div><div class="rm"><b style="color:${c}">${esc(I.name[r.out])}${r.n > 1 ? ' ×' + r.n : ''}</b>${r.station ? ' <small class="dim">[workbench]</small>' : ''}<br><small>${need}</small></div><button data-craft="${i}" ${block ? 'disabled' : ''} title="${why}">Craft</button></div>`;
    });
    return h;
  }
  function charHtml(game) {
    const cfg = getTables().stats, s = game.s, p = game.p, f = (v, d = 1) => Math.round(v * 10 ** d) / 10 ** d, pct = (m) => (m >= 1 ? '+' : '') + f((m - 1) * 100, 0) + '%';
    let h = `<div class="statline"><b>Level ${p.level}</b> · XP ${Math.floor(p.xp)}/${Math.floor(game.xpNeeded())} · Day ${game.time.day} · ${game.stats.kills} kills</div>`;
    h += '<div class="gt">Attributes</div>';
    for (const a of cfg.attrs) {
      const pts = p.pts[a] || 0, total = s.attr[a], gear = total - cfg.base - pts, eff = Object.entries(cfg.perPoint[a]).map(([k, v]) => `${v > 0 ? '+' : ''}${v}${cfg.text[k] || k}`).join(', ');
      h += `<div class="attr"><div class="an"><b>${esc(cfg.names[a])}</b><span class="av">${total}</span></div><div class="ab"><i style="width:${100 * pts / cfg.potionCap}%"></i></div><small class="dim">base ${cfg.base} + ${pts}/${cfg.potionCap} potions${gear ? ` ${gear > 0 ? '+' : ''}${gear} gear` : ''} · per point ${esc(eff)}</small></div>`;
    }
    h += '<div class="gt">Derived</div><div class="kv">';
    const row = (k, v) => { h += `<span>${k}</span><b>${v}</b>`; };
    row('Max HP', f(s.maxHp, 0)); row('Armor', `${f(s.armor)} (take ${Math.round(s.dmgTaken * 100)}% damage)`); row('Move speed', Math.round(s.speed));
    row('Damage', pct(s.damage / 10)); row('Melee', pct(s.meleeMul)); row('Knockback', pct(s.knockMul)); row('Reload', pct(s.reloadMul)); row('Magazine', pct(s.magMul));
    row('Range', pct(s.range / 300)); row('Pickup range', Math.round(s.magnet)); row('XP gain', pct(s.xpMul)); row('Luck', '+' + f(s.luck, 0) + '%'); row('Acid damage', Math.round(s.acidMul * 100) + '%');
    h += '</div>';
    if (p.buffs.length) { h += '<div class="gt">Active effects</div>'; for (const b of p.buffs) h += `<div class="drow"><span>${esc(STAT_LABEL[b.k] || b.k)} ${b.v > 0 ? '+' : ''}${b.v}</span><span class="dim">${Math.ceil(b.t)}s</span></div>`; }
    h += '<div class="gt">Equipped</div><div class="kv">';
    for (const sl of ['weapon1', 'weapon2', 'head', 'body', 'legs', 'hands', 'feet', 'accessory', 'vest', 'backpack', 'belt']) { const e = p.inv.equip[sl]; h += `<span>${SLOT_LABEL[sl]}</span><b style="color:${e ? col(e.it) : '#5d6377'}">${e ? esc(itemName(e.it, e.aff)) : 'empty'}</b>`; }
    return h + '</div>';
  }
  // ground items within reach: wrappers look like entries so tooltips, menus and dragging share one code path
  function nearHtml(game) {
    const list = nearbyDrops(game), I = T(); let h = `<div class="gt">On the ground <small>${list.length}</small></div><div class="near">`;
    for (const d of list) {
      const w = { drop: d, it: d.it, n: d.n, aff: d.aff, grid: d.grid }, c = col(d.it), r = st.refs.push(w) - 1;
      h += `<div class="it nt" data-r="${r}" title="" style="border-color:${c};background:${c}26"><span class="gl">${esc(I.glyph[d.it])}</span>${d.n > 1 ? `<span class="ct">${d.n}</span>` : ''}${d.grid && d.grid.entries.length ? '<span class="has">●</span>' : ''}</div>`;
    }
    if (!list.length) h += '<span class="hint">Nothing within reach. Drag items here to drop them.</span>';
    return h + `</div>${list.length ? '<div class="row"><button data-takenear class="primary">Take all</button></div>' : ''}`;
  }
  function render() {
    const game = getGame(); if (!game) return;
    st.refs = []; st.gridRefs = [];
    P.innerHTML = `<div class="tabs"><button data-tab="gear" class="${st.tab === 'gear' ? 'on' : ''}">Gear</button><button data-tab="char" class="${st.tab === 'char' ? 'on' : ''}">Character</button><button data-tab="craft" class="${st.tab === 'craft' ? 'on' : ''}">Crafting</button><span class="hint">Drag · R rotate · right-click menu · shift-click quick move · Tab/Esc close</span></div>` + (st.tab === 'gear' ? gearHtml(game) : st.tab === 'char' ? charHtml(game) : craftHtml(game));
    if (game.loot) {
      L.classList.remove('hidden');
      L.innerHTML = gridHtml(game.loot.grid, game.loot.title) + `<div class="row"><button data-takeall class="primary">Take all</button><button data-closeloot>Close</button></div>${game.loot.persistent ? '<div class="hint">Shift-click or drag items in and out. Contents stay here.</div>' : ''}`;
    } else L.classList.add('hidden');
    N.innerHTML = nearHtml(game);
    hideTip();
  }

  // ---------- tooltip ----------
  function tipHtml(e) {
    const I = T(), raw = I.raw[e.it], A = getTables().affixes;
    let h = `<b style="color:${col(e.it)}">${esc(itemName(e.it, e.aff))}</b><div class="dim">${I.rarityNames[I.rarity[e.it]]} ${esc(I.groupLabel[I.group[e.it]] || '')} · ${I.w[e.it]}×${I.h[e.it]}${e.n > 1 ? ' · ×' + e.n : ''}</div>`;
    if (raw.weapon) { const w = raw.weapon; h += `<div>Damage ${w.damage} · ${(1 / w.rate).toFixed(1)}/s · range ${w.range}${w.kind === 'ranged' ? ` · mag ${w.mag}` : ' · melee'}</div>`; }
    const stats = { ...(raw.stats || {}) };
    for (const a of e.aff || []) for (const k in A.list[a].stats || {}) stats[k] = (stats[k] || 0) + A.list[a].stats[k];
    for (const k in stats) h += `<div class="good">${stats[k] > 0 ? '+' : ''}${stats[k]} ${STAT_LABEL[k] || k}</div>`;
    if (raw.use && raw.use.heal) h += `<div class="good">Heals ${raw.use.heal}</div>`;
    if (raw.set) h += `<div class="dim">Set: ${esc(raw.set)}</div>`;
    if (raw.desc) h += `<div class="dim">${esc(raw.desc)}</div>`;
    if (e.grid) h += `<div class="dim">Holds ${e.grid.w}×${e.grid.h}${e.grid.entries.length ? ` · ${e.grid.entries.length} stacks inside` : ''}</div>`;
    return h + `<div class="dim">Value ${I.value[e.it]}</div>`;
  }
  function showTip(e, x, y) {
    tip.innerHTML = tipHtml(e); tip.classList.remove('hidden');
    const w = tip.offsetWidth, hh = tip.offsetHeight;
    tip.style.left = Math.max(6, Math.min(innerWidth - w - 6, x - w - 14)) + 'px'; tip.style.top = Math.max(6, Math.min(innerHeight - hh - 6, y + 10)) + 'px';
  }
  function hideTip() { tip.classList.add('hidden'); }

  // ---------- context menu ----------
  function menuFor(e, x, y) {
    const game = getGame(), I = T(), opts = [];
    if (e.drop) { // an item on the ground
      opts.push(['Take', () => { if (!game.takeDrop(e.drop)) toast('No room.', 'warn'); }]);
      if (slotsFor(e.it).length) opts.push(['Take and equip', () => { if (!game.takeDropToSlot(e.drop, slotsFor(e.it)[0])) toast('Cannot equip that now.', 'warn'); }]);
    } else {
      const slot = slotOf(game.p.inv, e), loose = I.raw[e.it].container && I.raw[e.it].container.loose;
      if (e.grid && loose) opts.push(['Open', () => game.openBag(e)]);
      if (I.flags[e.it] & 8) opts.push(['Use', () => game.useItem(e.it)]);
      if (slot) opts.push(['Unequip', () => { if (!game.unequipSlot(slot)) toast('No room in your pack.', 'warn'); }]);
      else if (slotsFor(e.it).length) opts.push(['Equip', () => { if (!game.equipEntry(e)) toast('No room to swap.', 'warn'); }]);
      if (!slot && game.loot) opts.push([e.parent === game.loot.grid ? 'Take' : 'Move to ' + game.loot.title.toLowerCase(), () => { if (!game.quickMove(e)) toast('No room.', 'warn'); }]);
      if (!slot && e.n > 1 && I.stack[e.it] > 1 && !e.aff) { opts.push(['Split half', () => { if (!split(e, Math.floor(e.n / 2))) toast('No room to split.', 'warn'); }]); opts.push(['Split 1', () => { if (!split(e, 1)) toast('No room to split.', 'warn'); }]); }
      if (I.flags[e.it] & 8) for (let i = 0; i < HOT_SLOTS; i++) opts.push([`Quick slot ${i + 3}`, () => { game.assignHot(i, e.it); toast(`${I.name[e.it]} → key ${i + 3}`); }]);
      if (!e.parent || e.parent !== (game.loot && game.loot.grid) || game.loot.persistent) opts.push(['Drop', () => game.dropToGround(e)]);
      if (e.n > 1 && !slot) opts.push(['Drop 1', () => game.dropToGround(e, 1)]);
    }
    ctx.innerHTML = opts.map(([t], i) => `<button data-o="${i}">${esc(t)}</button>`).join('');
    ctx.classList.remove('hidden'); ctx.style.left = Math.min(x, innerWidth - 140) + 'px'; ctx.style.top = Math.min(y, innerHeight - opts.length * 34 - 8) + 'px';
    ctx._opts = opts;
  }
  const closeMenu = () => ctx.classList.add('hidden');

  // ---------- drag and drop ----------
  const gridAt = (x, y) => { const el = document.elementFromPoint(x, y); return el && el.closest ? el.closest('.grid') : null; };
  function dropTarget(ev) { // returns { kind:'grid', g, x, y } | { kind:'slot', s } | { kind:'out' } | null
    const d = st.drag, el = document.elementFromPoint(ev.clientX, ev.clientY); if (!el) return { kind: 'out' };
    const ge = el.closest('.grid'), se = el.closest('.eq');
    if (ge) {
      const g = st.gridRefs[+ge.dataset.g], r = ge.getBoundingClientRect(), [w, h] = dims(d.entry.it, d.rot);
      const x = Math.round((ev.clientX - d.ox - r.left) / CS), y = Math.round((ev.clientY - d.oy - r.top) / CS);
      return { kind: 'grid', g, x: Math.max(0, Math.min(g.w - w, x)), y: Math.max(0, Math.min(g.h - h, y)), el: ge };
    }
    if (se) return { kind: 'slot', s: se.dataset.s, el: se };
    if (el.closest('#nearp')) return { kind: 'out' };   // the ground section is where things get dropped
    if (el.closest('.invpanel') || el.closest('.sidepanel') || el.closest('#ctx')) return null;
    return { kind: 'out' };
  }
  function validDrop(t) {
    const game = getGame(), d = st.drag, e = d.entry, inv = game.p.inv;
    if (!t) return false; if (t.kind === 'out') return true;
    if (t.kind === 'slot') return slotsFor(e.it).includes(t.s);
    if (owns(e, t.g)) return false;
    const under = t.g.cells[t.y * t.g.w + t.x];
    if (under && under !== e && stacksWith(e, under)) return true;
    return canPlace(t.g, e.it, t.x, t.y, d.rot, e.parent === t.g ? e : null);
  }
  function paintHl(t) {
    root.querySelectorAll('.hl').forEach((n) => n.remove()); root.querySelectorAll('.eq.ok,.eq.bad').forEach((n) => n.classList.remove('ok', 'bad'));
    if (!t || t.kind === 'out') return;
    const d = st.drag, ok = validDrop(t);
    if (t.kind === 'slot') { t.el.classList.add(ok ? 'ok' : 'bad'); return; }
    const [w, h] = dims(d.entry.it, d.rot), n = document.createElement('div');
    n.className = 'hl ' + (ok ? 'ok' : 'bad'); n.style.cssText = `left:${t.x * CS}px;top:${t.y * CS}px;width:${w * CS}px;height:${h * CS}px`; t.el.appendChild(n);
  }
  function startDrag(entry, ev, srcEl) {
    const r = srcEl.getBoundingClientRect(), ghost = srcEl.cloneNode(true);
    ghost.classList.add('ghost'); ghost.style.cssText = `position:fixed;width:${r.width}px;height:${r.height}px;left:${r.left}px;top:${r.top}px;pointer-events:none;z-index:50;opacity:.9`;
    root.appendChild(ghost); srcEl.classList.add('dim');
    st.drag = { entry, ghost, ox: ev.clientX - r.left, oy: ev.clientY - r.top, rot: entry.rot || 0, w0: r.width, h0: r.height, srcEl, hover: null };
    hideTip();
  }
  function rotateDrag() {
    const d = st.drag, I = T(); if (!d || I.w[d.entry.it] === I.h[d.entry.it]) return;
    d.rot ^= 1; const [w, h] = dims(d.entry.it, d.rot); d.ghost.style.width = w * CS + 'px'; d.ghost.style.height = h * CS + 'px';
    if (d.srcEl.closest('.eq')) d.ghost.style.width = w * CS + 'px';
    paintHl(d.hover);
  }
  function endDrag(ev, cancel) {
    const d = st.drag; if (!d) return;
    d.ghost.remove(); root.querySelectorAll('.hl').forEach((n) => n.remove());
    root.querySelectorAll('.eq.ok,.eq.bad').forEach((n) => n.classList.remove('ok', 'bad'));
    if (cancel) { st.drag = null; render(); return; }
    const game = getGame(), e = d.entry, inv = game.p.inv, t = dropTarget(ev), ok = validDrop(t), from = slotOf(inv, e);
    st.drag = null;
    if (t && !ok) toast(t.kind === 'slot' ? `That does not go in ${SLOT_LABEL[t.s]}.` : 'It does not fit there.', 'warn');
    else if (ok && e.drop) { // from the ground
      if (t.kind === 'grid') { if (!game.takeDropTo(e.drop, t.g, t.x, t.y, d.rot)) toast('No room there.', 'warn'); }
      else if (t.kind === 'slot') { if (!game.takeDropToSlot(e.drop, t.s)) toast('Cannot equip that now.', 'warn'); }
    }
    else if (ok && t.kind === 'out') game.dropToGround(e);
    else if (ok && t.kind === 'slot') {
      if (from && from !== t.s) { const other = inv.equip[t.s]; inv.equip[t.s] = e; if (other) inv.equip[from] = other; else delete inv.equip[from]; game.refreshAfterInv(); }
      else if (!from) game.equipEntry(e, t.s);
    } else if (ok && t.kind === 'grid') {
      if (from) unequipTo(game, from, t.g, t.x, t.y, d.rot); else move(e, t.g, t.x, t.y, d.rot);
      game.refreshAfterInv();
    }
    render();
  }

  // ---------- events ----------
  root.addEventListener('pointerdown', (ev) => {
    if (!st.open) return;
    if (!ev.target.closest('#ctx')) closeMenu();
    const it = ev.target.closest('.it'); if (!it || ev.button !== 0) return;
    const e = st.refs[+it.dataset.r]; if (!e) return;
    if (ev.shiftKey) { const game = getGame(); if (!(e.drop ? game.takeDrop(e.drop) : game.quickMove(e))) toast('No room.', 'warn'); render(); return; }
    st.press = { e, it, x: ev.clientX, y: ev.clientY };
    ev.preventDefault();
  });
  window.addEventListener('pointermove', (ev) => {
    if (!st.open) return;
    if (st.press && !st.drag && Math.hypot(ev.clientX - st.press.x, ev.clientY - st.press.y) > 5) { startDrag(st.press.e, ev, st.press.it); st.press = null; }
    if (st.drag) {
      const d = st.drag; d.ghost.style.left = ev.clientX - d.ox + 'px'; d.ghost.style.top = ev.clientY - d.oy + 'px';
      const t = dropTarget(ev); d.hover = t; paintHl(t); return;
    }
    const it = ev.target.closest && ev.target.closest('.it');
    if (it && !st.press) { const e = st.refs[+it.dataset.r]; if (e) showTip(e, ev.clientX, ev.clientY); } else hideTip();
  });
  window.addEventListener('pointerup', (ev) => {
    if (!st.open) return;
    if (st.drag) endDrag(ev, false);
    else if (st.press) { // plain click: double-use is on dblclick; a click just selects
      st.press = null;
    }
  });
  root.addEventListener('dblclick', (ev) => {
    const it = ev.target.closest('.it'); if (!it) return; const e = st.refs[+it.dataset.r]; if (!e) return;
    const game = getGame(), I = T();
    if (e.drop) { if (!game.takeDrop(e.drop)) toast('No room.', 'warn'); } else if (e.grid && I.raw[e.it].container.loose) game.openBag(e);
    else if (I.flags[e.it] & 8) game.useItem(e.it); else if (slotOf(game.p.inv, e)) game.unequipSlot(slotOf(game.p.inv, e)); else if (slotsFor(e.it).length) game.equipEntry(e);
    render();
  });
  root.addEventListener('contextmenu', (ev) => {
    ev.preventDefault(); if (!st.open || st.drag) return;
    const it = ev.target.closest('.it'); if (!it) { closeMenu(); return; }
    const e = st.refs[+it.dataset.r]; if (e) { hideTip(); menuFor(e, ev.clientX, ev.clientY); }
  });
  root.addEventListener('click', (ev) => {
    const b = ev.target.closest('button'); if (!b) return; const game = getGame();
    if (b.dataset.o !== undefined) { const o = ctx._opts[+b.dataset.o]; closeMenu(); if (o) o[1](); render(); return; }
    if (b.dataset.tab) { st.tab = b.dataset.tab; render(); }
    else if (b.dataset.ctab) { st.craftTab = b.dataset.ctab; render(); }
    else if (b.dataset.craft !== undefined) { game.craft(getTables().recipes[+b.dataset.craft].id); render(); }
    else if ('takeall' in b.dataset) { const n = game.takeAll(); if (!n && game.loot && game.loot.grid.entries.length) toast('No room for that.', 'warn'); if (game.loot && !game.loot.persistent && !game.loot.grid.entries.length) game.closeLoot(); render(); }
    else if ('takenear' in b.dataset) { if (!game.takeAllNearby()) toast('No room.', 'warn'); render(); }
    else if ('closeloot' in b.dataset) { game.closeLoot(); render(); }
  });
  window.addEventListener('keydown', (ev) => {
    if (!st.open) return;
    if (ev.code === 'KeyR' && st.drag) { rotateDrag(); ev.preventDefault(); ev.stopPropagation(); }
  }, true);

  // ---------- open / close ----------
  function open(tab) { const game = getGame(); if (!game) return; st.open = true; if (tab) st.tab = tab; root.classList.remove('hidden'); render(); onToggle(true); }
  function close() {
    const game = getGame(); if (st.drag) endDrag(null, true);
    st.open = false; root.classList.add('hidden'); closeMenu(); hideTip();
    if (game && game.loot) game.closeLoot();
    onToggle(false);
  }
  return { open, close, toggle: () => (st.open ? close() : open()), refresh: () => st.open && render(), get isOpen() { return st.open; } };
}

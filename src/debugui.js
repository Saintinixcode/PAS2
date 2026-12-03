// TEMPORARY Step 3 debug panel (key I): bag list, recipes, attributes. Replaced by the real grid in Step 4.
import { getTables } from './core/data.js';
import { RARITY } from './render.js';
import { itemName } from './sim/loot.js';
import { canCraft, bagCount } from './sim/use.js';
import { invEntries, grids, slotsFor, EQUIP_SLOTS } from './sim/equipment.js';

const esc = (s) => String(s).replace(/[&<>]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' }[c]));
export function renderDebug(game, root, onChange) {
  const T = getTables(), I = T.items, s = game.s, p = game.p;
  const col = (it) => RARITY[I.rarity[it]] || '#ccc';
  const all = invEntries(p.inv), groups = {};
  all.forEach((st, i) => { (groups[I.groupNames[I.group[st.it]]] ||= []).push([st, i]); });
  const gs = grids(p.inv), used = gs.reduce((a, g) => a + g.cells.filter(Boolean).length, 0), cap = gs.reduce((a, g) => a + g.w * g.h, 0);
  let h = `<h2>Backpack (debug)</h2><div class="dbg">`;
  h += `<div class="dcol"><h3>Items <small>(${used}/${cap} cells)</small></h3><div class="dg">equipped</div>`;
  for (const sl of EQUIP_SLOTS) { const e = p.inv.equip[sl]; if (e) h += `<div class="drow"><span><small>${sl}</small> <span style="color:${col(e.it)}">${esc(itemName(e.it, e.aff))}</span></span><button data-un="${sl}">Unequip</button></div>`; }
  for (const g of Object.keys(groups)) {
    h += `<div class="dg">${g}</div>`;
    for (const [st, i] of groups[g]) {
      const use = I.flags[st.it] & 8 ? `<button data-use="${i}">Use</button>` : '', eq = slotsFor(st.it).length ? `<button data-eq="${i}">Equip</button>` : '';
      h += `<div class="drow"><span style="color:${col(st.it)}">${esc(itemName(st.it, st.aff))} <small>${I.w[st.it]}×${I.h[st.it]}</small></span><span>×${st.n} ${use}${eq}</span></div>`;
    }
  }
  if (!all.length) h += '<div class="small">Empty. Kill things and pick up the drops.</div>';
  h += `</div><div class="dcol"><h3>Recipes</h3>`;
  T.recipes.forEach((r, i) => {
    const need = r.in.map(([it, n]) => `<span style="color:${bagCount(game, it) >= n ? '#9d9' : '#d99'}">${esc(I.name[it])} ${bagCount(game, it)}/${n}</span>`).join(', ');
    h += `<div class="drow"><span>${esc(I.name[r.out])}${r.n > 1 ? ' ×' + r.n : ''}<br><small>${need}</small></span><button data-craft="${i}" ${canCraft(game, r) ? '' : 'disabled'}>Craft</button></div>`;
  });
  h += `</div><div class="dcol"><h3>Stats</h3>`;
  for (const k of ['str', 'agi', 'end', 'per', 'wit']) h += `<div class="drow"><span>${k.toUpperCase()}</span><span>${s.attr[k]} <small>(${p.pts[k] || 0}/${T.stats.potionCap} potion)</small></span></div>`;
  const f = (v) => (Math.round(v * 100) / 100);
  h += `<div class="drow"><span>Max HP</span><span>${f(s.maxHp)}</span></div><div class="drow"><span>Armor</span><span>${f(s.armor)} (takes ${Math.round(s.dmgTaken * 100)}%)</span></div>`;
  h += `<div class="drow"><span>Speed</span><span>${f(s.speed)}</span></div><div class="drow"><span>Damage ×</span><span>${f(s.damage)}</span></div><div class="drow"><span>Luck</span><span>${f(s.luck)}</span></div>`;
  h += `<div class="drow"><span>XP ×</span><span>${f(s.xpMul)}</span></div>`;
  if (p.buffs.length) h += `<div class="dg">buffs</div>` + p.buffs.map((b) => `<div class="drow"><span>${b.k} +${b.v}%</span><span>${Math.ceil(b.t)}s</span></div>`).join('');
  h += `</div></div><p class="small">Press I or Esc to close.</p>`;
  root.innerHTML = h;
  root.querySelectorAll('[data-use]').forEach((b) => { b.onclick = () => { const st = all[+b.dataset.use]; if (st) game.useItem(st.it); onChange(); }; });
  root.querySelectorAll('[data-eq]').forEach((b) => { b.onclick = () => { const st = all[+b.dataset.eq]; if (st && !game.equipEntry(st)) game.say('No room to swap.', 'warn'); onChange(); }; });
  root.querySelectorAll('[data-un]').forEach((b) => { b.onclick = () => { if (!game.unequipSlot(b.dataset.un)) game.say('No room in your pack.', 'warn'); onChange(); }; });
  root.querySelectorAll('[data-craft]').forEach((b) => { b.onclick = () => { game.craft(T.recipes[+b.dataset.craft].id); onChange(); }; });
}

import { sfx } from './audio.js';

const $ = (id) => document.getElementById(id);
const pct = (v) => `${v > 0 ? '+' : ''}${Math.round(v * 100)}%`;
const STAT_TEXT = {
  max_health: (v) => `${v > 0 ? '+' : ''}${v} max HP`,
  damage_reduction: (v) => `${Math.round(v * 100)}% damage reduction`,
  move_speed: (v) => `${pct(v)} move speed`,
  reload_speed: (v) => `${pct(v)} reload speed`,
  damage_mult: (v) => `${pct(v)} damage`,
  crit_chance: (v) => `${Math.round(v * 100)}% crit chance`,
  utility_capacity: (v) => `+${v} utility capacity`,
  ammo_mult: (v) => `${pct(v)} reserve ammo`,
  health_regen: (v) => `+${v} HP/s regen`,
  lifesteal: (v) => `${Math.round(v * 100)}% lifesteal`,
  fire_rate: (v) => `${pct(v)} fire rate`,
  jump_boost: (v) => `${pct(v)} jump height`,
  kill_heal: (v) => `+${v} HP per kill`,
  explosive_power: (v) => `${pct(v)} explosive damage`,
  money_bonus: (v) => `${pct(v)} round pay`,
};
const SLOTS = ['gun', 'belt', 'helmet', 'armor', 'ring', 'amulet', 'boots'];

const r1 = (v) => +Number(v).toFixed(1);

function describe(it) {
  if (it.gun) {
    const g = it.gun;
    return [
      `${r1(g.damage)}${g.pellets > 1 ? ` x${g.pellets}` : ''} dmg`,
      `${r1(g.fire_rate)}/s ${g.auto ? 'auto' : 'semi'}`,
      `${g.mag} mag, ${r1(g.reload)}s reload`,
      `spread ${r1(g.spread)}°`,
      g.infinite ? 'infinite ammo' : `${Math.round(g.mag * (g.reserve_mags ?? 6))} reserve`,
    ];
  }
  if (it.slot === 'utility') return [`x${it.quantity} per purchase`, it.desc];
  return Object.entries(it.stats || {}).map(([k, v]) => STAT_TEXT[k]?.(v) ?? `${k}: ${v}`);
}

export class Shop {
  constructor(game) {
    this.g = game;
    this.el = $('shop');
    this.el.addEventListener('click', (e) => {
      const btn = e.target.closest('[data-act]');
      if (performance.now() < (this.lockUntil || 0)) return;
      if (btn && !btn.disabled) this.act(btn.dataset.act, btn.dataset.id);
    });
  }

  price(it) {
    if (it.price_scaling) return Math.round(it.price * Math.pow(1 + it.price_scaling, Math.max(0, this.g.level - 1)));
    return Math.round(it.price * (1 + this.g.data.shop.price_growth_per_level * this.g.level));
  }

  open(summary) {
    this.summary = summary;
    this.rerolls = 0;
    // offers the player paid to hold last round come back first
    const kept = (this.carry || []).map((id) => this.g.itemById[id]).filter((it) => it
      && !(it.slot === 'relic' ? this.g.relics.has(it.id) : it.slot !== 'utility' && this.g.owned.has(it.id)))
      .map((it) => ({ it, sold: false, held: false, carried: true }));
    this.carry = [];
    this.roll(kept);
    this.render();
    this.el.hidden = false;
    // Ignore clicks briefly so frantic firing at the end of a round can't hit a shop button.
    this.lockUntil = performance.now() + 1000;
    this.el.classList.add('locked');
    clearTimeout(this.lockT);
    this.lockT = setTimeout(() => this.el.classList.remove('locked'), 1000);
  }

  // keptOffers: existing offer objects to keep in place; the rest are rolled fresh.
  roll(keptOffers = []) {
    const { shop, items } = this.g.data;
    const L = this.g.level;
    const weightOf = (it) => shop.rarity_weights[it.rarity] * (1 + (shop.rarity_level_boost[it.rarity] || 0) * L);
    const candidates = items.filter((it) => !it.starter && it.price > 0 && it.slot !== 'relic' && !(it.slot !== 'utility' && this.g.owned.has(it.id)));
    const relicPool = items.filter((it) => it.slot === 'relic' && !this.g.relics.has(it.id));
    const picks = keptOffers.map((o) => o.it);
    const draw = (pool) => {
      const total = pool.reduce((a, it) => a + weightOf(it), 0);
      let r = Math.random() * total;
      for (const it of pool) { r -= weightOf(it); if (r <= 0) return it; }
      return pool[pool.length - 1];
    };
    const take = (pool) => {
      const avail = pool.filter((it) => !picks.includes(it));
      if (avail.length) picks.push(draw(avail));
    };
    const hasUtil = picks.some((it) => it.slot === 'utility');
    if (!hasUtil) take(candidates.filter((it) => it.slot === 'utility')); // always at least one utility
    while (picks.length < shop.offers && picks.length < candidates.length) take(candidates);
    // rare chance for non-utility offers to become a relic
    const relicChance = Math.min(0.4, shop.relic_chance * (1 + shop.relic_level_boost * L));
    const usedRelics = picks.filter((it) => it.slot === 'relic');
    // never swap kept offers or the guaranteed utility
    for (let i = keptOffers.length + (hasUtil ? 0 : 1); i < picks.length; i++) {
      const pool = relicPool.filter((r) => !usedRelics.includes(r));
      if (!pool.length || Math.random() >= relicChance) continue;
      const total = pool.reduce((a, r) => a + shop.relic_weights[r.rarity], 0);
      let x = Math.random() * total, pick = pool[0];
      for (const r of pool) { x -= shop.relic_weights[r.rarity]; if (x <= 0) { pick = r; break; } }
      usedRelics.push(pick);
      picks[i] = pick;
    }
    this.offers = [...keptOffers, ...picks.slice(keptOffers.length).map((it) => ({ it, sold: false, held: false }))];
  }

  // Half the item's price plus half of everything spent upgrading it.
  sellValue(it) {
    const spent = this.g.upgradeSpent[it.id] || 0;
    return Math.round((this.price(it) + spent) * this.g.data.shop.sell_fraction);
  }

  // The last owned gun can't be sold (you always need a weapon).
  canSell(it) {
    if (it.slot !== 'gun') return true;
    return [...this.g.owned].filter((id) => this.g.itemById[id].slot === 'gun').length > 1;
  }

  upgradePrice(key, gunId) {
    const u = this.g.data.upgrades[key], sh = this.g.data.shop;
    const lvl = (this.g.gunUpgrades[gunId] || {})[key] || 0;
    return Math.round(u.base_price * (1 + sh.upgrade_price_growth * lvl) * (1 + sh.price_growth_per_level * this.g.level));
  }

  armorUpgradePrice(key, armorId) {
    const u = this.g.data.armorUpgrades[key], sh = this.g.data.shop;
    const lvl = (this.g.armorUpgrades[armorId] || {})[key] || 0;
    return Math.round(u.base_price * (1 + sh.upgrade_price_growth * lvl) * (1 + sh.price_growth_per_level * this.g.level));
  }

  armorUpgradeHtml() {
    const g = this.g, armorId = g.loadout.armor;
    if (!armorId) return '<h2>Armor upgrades</h2><p class="hint">Equip an armor piece to upgrade it.</p>';
    const armor = g.itemById[armorId];
    const total = g.upgradeLevels(armorId);
    const cards = Object.entries(g.data.armorUpgrades).map(([key, u]) => {
      const lvl = (g.armorUpgrades[armorId] || {})[key] || 0;
      const cost = this.armorUpgradePrice(key, armorId);
      const eff = STAT_TEXT[u.stat](+u.per_level.toFixed(3));
      return `<div class="card upg"><h3>${u.name}</h3><div class="rar">Level ${lvl}</div><ul><li>${eff} per level</li></ul>
        <button data-act="armor_upgrade" data-id="${key}" ${g.money < cost ? 'disabled' : ''}>Upgrade $${cost}</button></div>`;
    }).join('');
    return `<h2>Armor upgrades <small>${armor.name} · ${total} upgrade${total === 1 ? '' : 's'} · no limit</small></h2><div class="cards upgrades">${cards}</div>`;
  }

  upgradeHtml() {
    const g = this.g, gunId = g.loadout.gun, gun = g.itemById[gunId];
    const total = g.upgradeLevels(gunId);
    const cards = Object.entries(g.data.upgrades).map(([key, u]) => {
      const lvl = (g.gunUpgrades[gunId] || {})[key] || 0;
      const cost = this.upgradePrice(key, gunId);
      const na = key === 'ammo' && gun.gun.infinite;
      const eff = key === 'accuracy' ? `-${Math.round(u.per_level * 100)}% spread` : key === 'mag' ? `+${Math.round(u.per_level * 100)}% mag (min +1)` : `+${Math.round(u.per_level * 100)}% ${u.name.toLowerCase()}`;
      return `<div class="card upg"><h3>${u.name}</h3><div class="rar">Level ${lvl}</div><ul><li>${eff} per level</li></ul>
        <button data-act="upgrade" data-id="${key}" ${na || g.money < cost ? 'disabled' : ''}>${na ? 'N/A (infinite ammo)' : `Upgrade $${cost}`}</button></div>`;
    }).join('');
    return `<h2>Weapon upgrades <small>${gun.name} · ${total} upgrade${total === 1 ? '' : 's'} · no limit</small></h2><div class="cards upgrades">${cards}</div>`;
  }

  act(act, id) {
    const g = this.g, it = g.itemById[id];
    const sh = g.data.shop;
    if (act === 'armor_upgrade') {
      const armorId = g.loadout.armor;
      if (!armorId || !g.data.armorUpgrades[id]) return;
      const cost = this.armorUpgradePrice(id, armorId);
      if (g.money < cost) return;
      g.money -= cost;
      g.upgradeSpent[armorId] = (g.upgradeSpent[armorId] || 0) + cost;
      const up = (g.armorUpgrades[armorId] ||= {});
      up[id] = (up[id] || 0) + 1;
      sfx.buy();
      this.render();
      return;
    }
    if (act === 'upgrade') {
      const gunId = g.loadout.gun, cost = this.upgradePrice(id, gunId);
      if (!g.data.upgrades[id] || g.money < cost) return;
      g.money -= cost;
      g.upgradeSpent[gunId] = (g.upgradeSpent[gunId] || 0) + cost;
      const up = (g.gunUpgrades[gunId] ||= {});
      up[id] = (up[id] || 0) + 1;
      sfx.buy();
      this.render();
      return;
    }
    if (act === 'buy') {
      const offer = this.offers.find((o) => o.it.id === id);
      const cost = this.price(it);
      if (!offer || offer.sold || g.money < cost) return;
      if (it.slot === 'utility') {
        const have = g.utilities[id] || 0;
        const cap = g.utilCapFor(it);
        if (have >= cap) return;
        const added = Math.min(cap, have + it.quantity) - have;
        if (it.power_per_cost) { // blast power is fixed by what was paid; mixed stacks average out
          g.utilPower[id] = ((g.utilPower[id] || 0) * have + cost * it.power_per_cost * added) / (have + added);
        }
        g.utilities[id] = have + added;
      } else if (it.slot === 'relic') {
        g.relics.add(id);
        offer.sold = true;
      } else {
        g.owned.add(id);
        g.equip(id); // auto-equip if a slot is free
        offer.sold = true;
      }
      g.money -= cost;
      sfx.buy();
    } else if (act === 'equip') {
      g.equip(id);
    } else if (act === 'unequip') {
      g.unequip(id);
    } else if (act === 'sell') {
      if (!g.owned.has(id) || !this.canSell(it)) return;
      const value = this.sellValue(it); // before upgrade records are cleared
      g.unequip(id);
      g.owned.delete(id);
      if (g.loadout.gun === id) g.loadout.gun = [...g.owned].find((o) => g.itemById[o].slot === 'gun');
      delete g.gunUpgrades[id];
      delete g.armorUpgrades[id];
      delete g.upgradeSpent[id];
      g.money += value;
      sfx.buy();
    } else if (act === 'reroll') {
      const cost = sh.reroll_cost + sh.reroll_increase * this.rerolls;
      if (g.money < cost) return;
      g.money -= cost;
      this.rerolls++;
      this.roll(this.offers.filter((o) => o.held && !o.sold)); // held offers survive rerolls
    } else if (act === 'hold') {
      const o = this.offers.find((x) => x.it.id === id);
      if (!o || o.sold) return;
      if (o.held) { o.held = false; g.money += sh.hold_cost; } // release = refund
      else { if (g.money < sh.hold_cost) return; g.money -= sh.hold_cost; o.held = true; }
      sfx.buy();
    } else if (act === 'next') {
      this.carry = this.offers.filter((o) => o.held && !o.sold).map((o) => o.it.id);
      this.el.hidden = true;
      g.startRound();
      return;
    }
    this.render();
  }

  card(o) {
    const g = this.g, it = o.it;
    const cost = this.price(it), hold = g.data.shop.hold_cost;
    let label = `Buy $${cost}`, disabled = g.money < cost;
    if (o.sold) { label = 'SOLD'; disabled = true; }
    else if (it.slot === 'utility' && (g.utilities[it.id] || 0) >= g.utilCapFor(it)) { label = 'FULL'; disabled = true; }
    const info = describe(it);
    if (it.power_per_cost) info.push(`Blast damage ${Math.round(cost * it.power_per_cost)} each`);
    const lines = info.map((l) => `<li>${l}</li>`).join('');
    return `<div class="card ${it.rarity}${o.sold ? ' sold' : ''}${o.held ? ' held' : ''}">
      <div class="slot">${it.slot === 'relic' ? 'relic · permanent' : it.slot}${o.carried ? ' · held from last round' : ''}</div><h3>${it.name}</h3><div class="rar">${it.rarity}</div>
      <ul>${lines}</ul>
      <button data-act="buy" data-id="${it.id}" ${disabled ? 'disabled' : ''}>${label}</button>
      <button class="hold ${o.held ? 'on' : ''}" data-act="hold" data-id="${it.id}" ${o.sold || (!o.held && g.money < hold) ? 'disabled' : ''}>${o.held ? `Held for next round (refund $${hold})` : `Hold for next round $${hold}`}</button></div>`;
  }

  loadoutHtml() {
    const g = this.g;
    const stats = g.computeStats();
    const eqHtml = (id) => {
      const eq = g.itemById[id];
      return `<div class="eq ${eq.rarity}"><b>${eq.name}${g.upgradeLevels(id) ? ` (+${g.upgradeLevels(id)})` : ''}</b><br><small>${describe(eq.gun ? { ...eq, gun: g.effectiveGun(id) } : eq).join(' · ')}</small>
        ${eq.slot !== 'gun' ? `<button data-act="unequip" data-id="${id}">Remove</button>` : ''}
        <button data-act="sell" data-id="${id}" ${this.canSell(eq) ? '' : 'disabled title="You need at least one gun"'}>Sell $${this.sellValue(eq)}</button></div>`;
    };
    const rows = SLOTS.map((slot) => {
      const cur = g.loadout[slot];
      const worn = Array.isArray(cur) ? cur : [cur];
      const full = Array.isArray(cur) && !cur.includes(null);
      const wornHtml = worn.map((id) => (id ? eqHtml(id) : '<div class="eq none"><i>empty</i></div>')).join('');
      const spare = [...g.owned].map((id) => g.itemById[id]).filter((it) => it.slot === slot && !g.isEquipped(it.id));
      const spareHtml = spare.map((it) => `<div class="spare">${it.name}
        <button data-act="equip" data-id="${it.id}" ${full ? 'disabled title="All slots full - remove one first"' : ''}>Equip</button>
        <button data-act="sell" data-id="${it.id}" ${this.canSell(it) ? '' : 'disabled title="You need at least one gun"'}>Sell $${this.sellValue(it)}</button></div>`).join('');
      const count = Array.isArray(cur) ? ` (${cur.filter(Boolean).length}/${cur.length})` : '';
      return `<div class="lrow"><div class="slot">${slot}${count}</div>${wornHtml}${spareHtml}</div>`;
    }).join('');
    const relicList = [...g.relics].map((id) => `<div class="eq ${g.itemById[id].rarity}"><b>${g.itemById[id].name}</b><br><small>${describe(g.itemById[id]).join(' · ')}</small></div>`).join('') || '<div class="eq none"><i>none yet</i></div>';
    const utils = Object.entries(g.utilities).map(([id, n]) => `${g.itemById[id].name} x${n}/${g.utilCapFor(g.itemById[id])}`).join(', ') || 'none';
    return `${rows}
      <div class="lrow"><div class="slot">relics (permanent, ${g.relics.size})</div>${relicList}</div>
      <div class="lrow"><div class="slot">utility</div><div class="eq">${utils}</div></div>
      <div class="sum">HP ${stats.maxHealth} · Armor ${Math.round(stats.dr * 100)}% · Speed ${stats.speed.toFixed(1)} · Dmg ${pct(stats.dmg)} · Crit ${Math.round(stats.crit * 100)}%</div>`;
  }

  render() {
    const g = this.g, sh = g.data.shop;
    const cost = sh.reroll_cost + sh.reroll_increase * this.rerolls;
    const lines = this.summary.lines.map((l) => `<tr><td>${l.label}</td><td>+$${l.amount}</td></tr>`).join('');
    this.el.innerHTML = `<div class="shop-inner">
      <header><h1>ROUND ${g.level} CLEARED</h1><div class="money">$${g.money}</div></header>
      <div class="cols">
        <section class="left">
          <h2>Rewards</h2>
          <table>${lines}<tr class="tot"><td>Total</td><td>+$${this.summary.total}</td></tr></table>
          <h2>Loadout</h2>${this.loadoutHtml()}
        </section>
        <section class="right">
          <h2>Shop <button data-act="reroll" ${g.money < cost ? 'disabled' : ''}>Reroll $${cost}</button></h2>
          ${this.upgradeHtml()}
          ${this.armorUpgradeHtml()}
          <h2>Random offers</h2>
          <div class="cards">${this.offers.map((o) => this.card(o)).join('')}</div>
          <button class="go" data-act="next">Start round ${g.level + 1} ▶</button>
        </section>
      </div></div>`;
  }
}

// Loads YAML data files and computes level-scaled enemy stats.
/* global jsyaml */

async function loadYaml(url) {
  const res = await fetch(url, { cache: 'no-store' });
  if (!res.ok) throw new Error(`Failed to load ${url}: ${res.status}`);
  return jsyaml.load(await res.text());
}

export async function loadData() {
  const [enemyDoc, itemDoc] = await Promise.all([
    loadYaml('data/enemies.yaml'),
    loadYaml('data/items.yaml'),
  ]);
  return {
    waves: enemyDoc.waves,
    enemies: enemyDoc.enemies,
    items: itemDoc.items,
    shop: itemDoc.shop,
    combat: itemDoc.combat,
    upgrades: itemDoc.upgrades,
    armorUpgrades: itemDoc.armor_upgrades,
    economy: itemDoc.economy,
  };
}

// Compound scaling: stat * (1 + rate)^(level-1)
export function scaleEnemy(def, level, waves) {
  const n = Math.max(0, level - 1);
  const s = def.scaling || {};
  const mult = (k) => Math.pow(1 + (s[k] || 0), n);
  const b = def.base;
  const out = { ...b };
  out.health = b.health * mult('health');
  out.damage = b.damage * mult('damage');
  out.speed = b.speed * Math.min(mult('speed'), waves.speed_multiplier_cap ?? 99);
  out.attack_cooldown = b.attack_cooldown / Math.min(mult('attack_rate'), 2);
  return out;
}

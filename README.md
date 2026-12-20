# Monster Arena

A basic arena first-person shooter that runs in the browser (Three.js). Fight
increasingly difficult rounds in the same arena, earn money based on how well
you do, and spend it in a shop between rounds.

## Running

Requires Python 3 (any static file server works). Dependencies are already
vendored in `vendor/`, so no install or internet connection is needed.

```bash
npm start            # or: python3 -m http.server 8000
```

Then open <http://localhost:8000> and click **Start**. The game must be served
over HTTP; opening `index.html` directly will not work because the YAML data is
loaded with `fetch`.

To refresh the vendored libraries: `npm install`, then copy
`node_modules/three/build/three.module.min.js` and
`node_modules/js-yaml/dist/js-yaml.min.js` into `vendor/`.

## Controls

| Key | Action |
| --- | --- |
| W A S D | Move |
| Mouse | Look; left click to fire (hold for automatic guns) |
| Space | Jump (crates can be climbed) |
| R | Reload |
| Right click (or G) | Throw grenade |
| H | Use medpack |
| V | Use stim shot (+50% speed and fire rate for 8s) |
| M | Toggle music |
| Esc | Pause |

Headshots and crits each deal double damage; a shot that is both deals 5x
(`combat` in `data/items.yaml`).

## How it works

- **Rounds:** Every round takes place in the same style of arena. The arena grows
  after each boss round (60m wide for rounds 1-5, then +16m after every boss round
  up to 120m; more cover and shelters are added in the new space; see
  `waves.arena` in `data/enemies.yaml`). Each level has a spawn
  budget; enemies are drawn from the types unlocked at that level until the
  budget is spent. A boss (Warlord) joins every 5th round.
- **Death explosions:** Monsters burst into a fireball and flying chunks when
  killed (cosmetic only; bigger monsters make bigger explosions).
- **Rewards:** After each round you are paid for clearing it, for finishing
  quickly (against a par time), for taking little damage, and per kill. Money you save (don't spend) earns 15% interest each round.
- **Shop:** Eight random offers (always at least one utility) with rarer items
  becoming more likely at higher levels. You can pay $50 to hold an offer
  for the next round (it survives rerolls; release it before leaving for a
  refund), reroll, equip, remove and sell
  any gear you own, equipped or not (selling returns half the item's price plus half of
  everything you spent upgrading it; you must always keep at least one gun).
- **Weapon upgrades:** The shop always offers upgrades for the equipped gun
  (damage, fire rate, magazine, reload speed, accuracy, reserve ammo). There is
  no level limit; each level costs more than the last. Upgrades stay with that gun.
- **Armor upgrades:** Likewise for the equipped armor piece (plating, vitality,
  regeneration, mobility), also unlimited and increasingly expensive.
- **Equipment slots:** gun, belt, helmet, armor and boots, up to 5 rings and
  2 amulets (`shop.slot_counts` in `data/items.yaml`), plus
  one-time-use utilities (grenades, medpacks, stims). Grenades come in packs of 5
  and stack up to 10 (deal 3-4x damage to bosses). Their shop price grows 15% per level and blast damage is set by the price you paid, so later packs hit harder but cost more; belts raise utility capacity.
- **Relics:** Rare shop finds that give permanent bonuses for the rest of the
  run. They take no slot, you can own unlimited relics, and each can only be
  bought once (rare, epic and legendary).
- **Death:** Dying ends the run; you can restart from round 1.

## Configuration (YAML)

Game balance lives in `data/` and can be edited without touching code. Reload
the page after changes.

### `data/enemies.yaml`

- `enemies.<id>.base` holds level 1 stats (health, speed, damage, attack range
  and cooldown, plus projectile settings for ranged enemies).
- `enemies.<id>.scaling` holds per-level growth rates. At level `L`, a scaled
  stat is `base * (1 + rate)^(L-1)`. Supported keys: `health`, `damage`,
  `speed` (capped by `waves.speed_multiplier_cap`) and `attack_rate`.
- `enemies.<id>.spawn` sets `min_level`, `weight` and budget `cost`. A weight of
  0 means the enemy only appears as a boss.
- `waves` sets the spawn budget (`budget_base`, `budget_per_level`), the maximum
  simultaneous enemies, spawn interval, par clear time and boss schedule.

To add an enemy, copy an existing entry and give it a new id. Use
`behavior: melee` or `behavior: ranged`.

### `data/items.yaml`

- `items` lists all gear, relics and utilities (slot, rarity, price, stats). See the
  comment at the top of the file for supported stats.
- `economy` defines round rewards.
- `shop` defines offer count, reroll cost, price growth, sell value, rarity
  weights, and the relic chance (`relic_chance`, `relic_weights`).

## Project layout

```
index.html, style.css    Page, HUD and shop styling
data/                    enemies.yaml, items.yaml
src/main.js              Bootstrap and title screen
src/game.js              Game loop, player, enemies, weapons, rounds, HUD
src/arena.js             Arena layout and collision helpers
src/shop.js              Shop, loadout and inventory UI
src/data.js              YAML loading and enemy stat scaling
src/audio.js             Simple sound effects
src/music.js             Procedural metal soundtrack (WebAudio)
vendor/                  Three.js and js-yaml
```

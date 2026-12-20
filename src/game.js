import * as THREE from 'three';
import {
  buildArena, disposeArena, arenaHalf, resolveHorizontal, groundAt, ceilingAt, isFree, segmentBlocked,
  BASE_HALF, PLAYER_RADIUS, PLAYER_HEIGHT,
} from './arena.js';
import { scaleEnemy } from './data.js';
import { sfx } from './audio.js';
import { music } from './music.js';
import { Shop } from './shop.js';

const EYE = 1.6;
const GRAVITY = 22;
const JUMP_V = 8.8; // apex ~1.76m: clears the 1.4m cover walls
const $ = (id) => document.getElementById(id);
const rand = (a, b) => a + Math.random() * (b - a);
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));

export class Game {
  constructor(data) {
    this.data = data;
    this.itemById = Object.fromEntries(data.items.map((i) => [i.id, i]));
    this.state = 'menu'; // menu | countdown | playing | paused | shop | dead
    this.resumeState = null;

    // --- three.js setup ---
    const container = $('game');
    this.renderer = new THREE.WebGLRenderer({ antialias: true });
    this.renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
    this.renderer.setSize(innerWidth, innerHeight);
    container.appendChild(this.renderer.domElement);
    this.scene = new THREE.Scene();
    this.scene.background = new THREE.Color(0x14161c);
    this.scene.fog = new THREE.Fog(0x14161c, 25, 85);
    this.camera = new THREE.PerspectiveCamera(75, innerWidth / innerHeight, 0.05, 200);
    this.camera.rotation.order = 'YXZ';
    this.scene.add(this.camera);
    this.scene.add(new THREE.HemisphereLight(0xcfd8ff, 0x404048, 1.5));
    const sun = new THREE.DirectionalLight(0xffffff, 1.6);
    sun.position.set(20, 40, 10);
    this.scene.add(sun);

    this.loadArena(BASE_HALF);
    this.raycaster = new THREE.Raycaster();

    // viewmodel
    this.gunMesh = new THREE.Mesh(
      new THREE.BoxGeometry(0.1, 0.12, 0.55),
      new THREE.MeshLambertMaterial({ color: 0x888888, depthTest: false }),
    );
    this.gunMesh.renderOrder = 999;
    this.gunBase = new THREE.Vector3(0.28, -0.24, -0.55);
    this.gunMesh.position.copy(this.gunBase);
    this.camera.add(this.gunMesh);

    // --- persistent run state ---
    this.player = {
      pos: new THREE.Vector3(0, 0, 24), vel: new THREE.Vector3(),
      vy: 0, onGround: true, yaw: 0, pitch: 0, hp: 100,
    };
    this.keys = new Set();
    this.fireHeld = false;
    this.shotSinceDown = false;
    this.enemies = [];
    this.enemyParts = [];
    this.projectiles = [];
    this.grenades = [];
    this.fx = [];
    this.floaters = [];
    this.gibs = [];
    this.gibGeo = new THREE.BoxGeometry(1, 1, 1);
    this.gibMats = {};
    this.geoCache = {};
    this.clock = new THREE.Clock();

    this.shop = new Shop(this);
    this.bindEvents();
    this.resetRun();
    this.updateHUD();
    this.renderer.setAnimationLoop(() => this.frame());
  }

  // (Re)build the arena at the given half-size.
  loadArena(half) {
    if (this.arena && this.arena.half === half) return;
    if (this.arena) disposeArena(this.scene, this.arena);
    this.arena = buildArena(this.scene, half);
    this.half = half;
    this.colliders = this.arena.colliders;
    this.solids = this.arena.solids;
    this.scene.fog.far = Math.max(85, half * 2.4);
  }

  // ------------------------------------------------------------------ run
  resetRun() {
    this.level = 0;
    this.money = this.data.economy.starting_money;
    this.owned = new Set(['pistol']);
    // Multi-slot gear (rings, amulets) is an array with one entry per slot.
    this.loadout = { gun: 'pistol', belt: null, helmet: null, armor: null, ring: null, amulet: null, boots: null };
    for (const [slot, n] of Object.entries(this.data.shop.slot_counts || {})) this.loadout[slot] = Array(n).fill(null);
    this.relics = new Set();
    if (this.shop) this.shop.carry = []; // held shop offers don't survive a new run
    this.gunUpgrades = {}; // gunId -> { upgradeKey: level } (unlimited levels)
    this.armorUpgrades = {}; // armorId -> { upgradeKey: level } (unlimited levels)
    this.upgradeSpent = {};  // itemId -> money spent on its upgrades (adds to its sell value)
    this.utilities = { util_med: 1, util_frag: 3 };
    this.utilPower = { util_frag: 250 }; // grenade id -> blast damage per grenade (set by price paid)
    this.totalKills = 0;
    this.clearWorld();
  }

  clearWorld() {
    for (const e of this.enemies) this.scene.remove(e.group);
    for (const p of this.projectiles) this.scene.remove(p.mesh);
    for (const g of this.grenades) this.scene.remove(g.mesh);
    for (const f of this.fx) this.scene.remove(f.obj);
    this.enemies = []; this.enemyParts = []; this.projectiles = [];
    this.grenades = []; this.fx = [];
    for (const f of this.floaters || []) f.el.remove();
    this.floaters = [];
    for (const gb of this.gibs || []) this.scene.remove(gb.mesh);
    this.gibs = [];
  }

  computeStats() {
    const s = {
      maxHealth: 100, speed: 7, dr: 0, reload: 0, dmg: 0, crit: 0,
      utilCap: this.data.shop.base_utility_capacity, ammo: 0, regen: 0, lifesteal: 0,
      fireRate: 0, jump: 0, killHeal: 0, explosive: 0, money: 0,
    };
    const sources = [...Object.values(this.loadout).flat(), ...this.relics].filter(Boolean)
      .map((id) => this.itemById[id].stats);
    // upgrades on the worn armor piece
    const armorId = this.loadout.armor;
    if (armorId) {
      const extra = {};
      for (const [key, lvl] of Object.entries(this.armorUpgrades[armorId] || {})) {
        const u = this.data.armorUpgrades[key];
        if (u) extra[u.stat] = (extra[u.stat] || 0) + u.per_level * lvl;
      }
      sources.push(extra);
    }
    for (const st of sources) {
      if (!st) continue;
      s.maxHealth += st.max_health || 0;
      s.speed *= 1 + (st.move_speed || 0);
      s.dr += st.damage_reduction || 0;
      s.reload += st.reload_speed || 0;
      s.dmg += st.damage_mult || 0;
      s.crit += st.crit_chance || 0;
      s.utilCap += st.utility_capacity || 0;
      s.ammo += st.ammo_mult || 0;
      s.regen += st.health_regen || 0;
      s.lifesteal += st.lifesteal || 0;
      s.fireRate += st.fire_rate || 0;
      s.jump += st.jump_boost || 0;
      s.killHeal += st.kill_heal || 0;
      s.explosive += st.explosive_power || 0;
      s.money += st.money_bonus || 0;
    }
    s.dr = Math.min(s.dr, 0.75);
    return s;
  }

  isEquipped(id) {
    return Object.values(this.loadout).flat().includes(id);
  }

  // Equip into the item's slot; returns false if a multi-slot group is full.
  equip(id) {
    const slot = this.itemById[id].slot, cur = this.loadout[slot];
    if (Array.isArray(cur)) {
      if (cur.includes(id)) return true;
      const i = cur.indexOf(null);
      if (i < 0) return false;
      cur[i] = id;
      return true;
    }
    this.loadout[slot] = id;
    return true;
  }

  unequip(id) {
    for (const [slot, cur] of Object.entries(this.loadout)) {
      if (Array.isArray(cur)) { const i = cur.indexOf(id); if (i >= 0) cur[i] = null; }
      else if (cur === id && slot !== 'gun') this.loadout[slot] = null;
    }
  }

  // Max stack size for a utility item (item `capacity` overrides the base).
  utilCapFor(it) {
    const s = this.computeStats();
    const base = this.data.shop.base_utility_capacity;
    return (it.capacity ?? base) + (s.utilCap - base);
  }

  // ---------------------------------------------------------------- rounds
  startRound() {
    this.level += 1;
    this.stats = this.computeStats();
    const P = this.player;
    this.clearWorld();
    this.loadArena(arenaHalf(this.level, this.data.waves.arena, this.data.waves.boss?.every ?? 5));
    P.pos.set(0, 0, this.half - 3); P.vel.set(0, 0, 0); P.vy = 0; P.yaw = 0; P.pitch = 0;
    P.hp = this.stats.maxHealth;
    this.setupGun();
    this.buffT = 0;
    this.damageTaken = 0;
    this.kills = 0;
    this.roundTime = 0;
    this.timerRunning = false;
    this.spawnT = 0;
    this.startDelay = 2.5;
    this.queue = this.buildSpawnQueue();
    this.totalEnemies = this.queue.length;
    this.state = 'countdown';
    const boss = this.data.waves.boss && this.level % this.data.waves.boss.every === 0;
    music.setMode(boss ? 'boss' : 'combat', this.level);
    this.banner(`ROUND ${this.level}`, 2200);
    $('overlay').hidden = true;
    $('shop').hidden = true;
    $('hud').hidden = false;
    this.updateHUD();
    this.lock();
  }

  buildSpawnQueue() {
    const { waves, enemies } = this.data;
    const L = this.level;
    let budget = waves.budget_base + waves.budget_per_level * (L - 1);
    const pool = Object.entries(enemies).filter(
      ([, d]) => d.spawn.min_level <= L && d.spawn.weight > 0 && d.spawn.cost <= budget + 0.001,
    );
    const q = [];
    if (waves.boss && L % waves.boss.every === 0) q.push(waves.boss.enemy);
    let guard = 500;
    while (guard-- > 0) {
      const afford = pool.filter(([, d]) => d.spawn.cost <= budget + 0.001);
      if (!afford.length) break;
      const total = afford.reduce((a, [, d]) => a + d.spawn.weight, 0);
      let r = Math.random() * total;
      let pick = afford[0];
      for (const e of afford) { r -= e[1].spawn.weight; if (r <= 0) { pick = e; break; } }
      q.push(pick[0]);
      budget -= pick[1].spawn.cost;
    }
    return q;
  }

  parTime() {
    const w = this.data.waves;
    return w.par_seconds_base + w.par_seconds_per_level * this.level;
  }

  endRound() {
    const eco = this.data.economy, L = this.level;
    const par = this.parTime();
    const t = this.roundTime;
    const timeRatio = clamp((2 * par - t) / par, 0, 1);
    const dmgRatio = clamp(1 - this.damageTaken / (this.stats.maxHealth * 1.2), 0, 1);
    const lines = [
      { label: 'Round clear', amount: Math.round(eco.round_base + eco.round_per_level * L) },
      { label: `Speed (${t.toFixed(1)}s, par ${par}s)`, amount: Math.round((eco.time_bonus.base + eco.time_bonus.per_level * L) * timeRatio) },
      { label: `Damage taken (${Math.round(this.damageTaken)})`, amount: Math.round((eco.no_damage_bonus.base + eco.no_damage_bonus.per_level * L) * dmgRatio) },
      { label: `Kills (${this.kills})`, amount: Math.round((eco.kill_bonus.base + eco.kill_bonus.per_level * L) * this.kills) },
    ];
    if (this.stats.money > 0) {
      const base = lines.reduce((a, l) => a + l.amount, 0);
      lines.push({ label: `Gear bonus (+${Math.round(this.stats.money * 100)}%)`, amount: Math.round(base * this.stats.money) });
    }
    const saved = this.money; // what the player carried into the round
    const interest = Math.round(saved * (eco.interest_rate || 0));
    if (interest > 0) lines.push({ label: `Interest (${Math.round(eco.interest_rate * 100)}% of $${saved} saved)`, amount: interest });
    const total = lines.reduce((a, l) => a + l.amount, 0);
    this.money += total;
    this.state = 'shop';
    music.setMode('calm');
    sfx.win();
    document.exitPointerLock?.();
    $('hud').hidden = true;
    this.shop.open({ lines, total });
  }

  gameOver() {
    this.state = 'dead';
    music.setMode('off');
    document.exitPointerLock?.();
    sfx.hurt();
    $('hud').hidden = true;
    this.showOverlay(
      'YOU DIED',
      `<p>You reached <b>round ${this.level}</b> with ${this.totalKills} total kills.</p>`,
      'Try again',
      () => { this.resetRun(); this.startRound(); },
      1200, // brief lockout so a fire-click doesn't instantly restart
    );
  }

  // ------------------------------------------------------------------- gun
  // Gun stats with the player's upgrades applied.
  effectiveGun(id) {
    const base = this.itemById[id].gun;
    const up = this.gunUpgrades[id] || {};
    const U = this.data.upgrades;
    const n = (k) => up[k] || 0;
    const def = { ...base };
    def.damage = base.damage * (1 + U.damage.per_level * n('damage'));
    def.fire_rate = base.fire_rate * (1 + U.fire_rate.per_level * n('fire_rate'));
    def.mag = Math.max(base.mag + n('mag'), Math.round(base.mag * (1 + U.mag.per_level * n('mag'))));
    def.reload = base.reload / (1 + U.reload.per_level * n('reload'));
    def.spread = base.spread * Math.pow(1 - U.accuracy.per_level, n('accuracy'));
    def.reserve_mags = (base.reserve_mags ?? 6) * (1 + U.ammo.per_level * n('ammo'));
    return def;
  }

  upgradeLevels(id) {
    const up = this.gunUpgrades[id] || this.armorUpgrades[id] || {};
    return Object.values(up).reduce((a, b) => a + b, 0);
  }

  setupGun() {
    const def = this.effectiveGun(this.loadout.gun);
    const reserve = def.infinite ? Infinity
      : Math.round(def.mag * (def.reserve_mags ?? 6) * (1 + this.stats.ammo));
    this.gun = { def, ammo: def.mag, reserve, cd: 0, reloadT: 0 };
    this.gunMesh.material.color.set(this.itemById[this.loadout.gun].color || '#888');
  }

  startReload() {
    const g = this.gun;
    if (g.reloadT > 0 || g.ammo >= g.def.mag || g.reserve <= 0) return;
    g.reloadT = g.def.reload / (1 + this.stats.reload);
    sfx.reload();
  }

  tryShoot() {
    const g = this.gun, d = g.def;
    if (g.cd > 0 || g.reloadT > 0) return;
    if (g.ammo <= 0) { this.startReload(); return; }
    if (!d.auto && this.shotSinceDown) return;
    this.shotSinceDown = true;
    g.ammo -= 1;
    const stim = this.buffT > 0 ? 1.5 : 1;
    g.cd = 1 / (d.fire_rate * stim * (1 + this.stats.fireRate));
    sfx.shoot(d.pellets > 1 ? 2 : d.damage > 50 ? 1.6 : 1);
    this.gunMesh.position.z += 0.08;
    this.player.pitch += 0.004 + (d.damage > 50 ? 0.012 : 0);

    const origin = this.camera.getWorldPosition(new THREE.Vector3());
    const muzzle = this.gunMesh.localToWorld(new THREE.Vector3(0, 0, -0.35));
    const targets = this.solids.concat(this.enemyParts);
    const spread = Math.tan((d.spread * Math.PI) / 180);
    for (let i = 0; i < d.pellets; i++) {
      const dir = new THREE.Vector3(rand(-1, 1) * spread, rand(-1, 1) * spread, -1)
        .applyQuaternion(this.camera.quaternion).normalize();
      this.raycaster.set(origin, dir);
      this.raycaster.far = 120;
      const hit = this.raycaster.intersectObjects(targets, false)[0];
      const end = hit ? hit.point : origin.clone().addScaledVector(dir, 80);
      if (i < 3) this.addTracer(muzzle, end);
      const enemy = hit && hit.object.userData.enemy;
      if (enemy) {
        const head = !!hit.object.userData.head;
        const crit = Math.random() < this.stats.crit;
        const C = this.data.combat;
        const mult = head && crit ? C.headshot_crit_multiplier
          : head ? C.headshot_multiplier : crit ? C.crit_multiplier : 1;
        const dmg = d.damage * (1 + this.stats.dmg) * mult;
        this.damageEnemy(enemy, dmg, { head, crit, pos: hit.point });
      }
    }
    if (g.ammo <= 0) this.startReload();
  }

  addTracer(a, b) {
    const geo = new THREE.BufferGeometry().setFromPoints([a, b]);
    const line = new THREE.Line(geo, new THREE.LineBasicMaterial({ color: 0xffee99, transparent: true }));
    this.scene.add(line);
    this.fx.push({ obj: line, life: 0.06, max: 0.06, type: 'tracer' });
  }

  // ---------------------------------------------------------------- enemies
  enemyGeo(key, def) {
    if (!this.geoCache[key]) {
      this.geoCache[key] = {
        body: new THREE.CylinderGeometry(def.radius, def.radius, def.height * 0.75, 10),
        head: new THREE.SphereGeometry(def.radius * 0.6, 10, 8),
      };
    }
    return this.geoCache[key];
  }

  spawnEnemy(key) {
    const def = this.data.enemies[key];
    const stats = scaleEnemy(def, this.level, this.data.waves);
    // choose a free spawn point away from the player
    let x = 0, z = 0;
    for (let i = 0; i < 60; i++) {
      const edge = Math.random() < 0.5;
      const H = this.half;
      x = edge ? rand(-(H - 3), H - 3) : (Math.random() < 0.5 ? -1 : 1) * rand(H - 6, H - 2);
      z = edge ? (Math.random() < 0.5 ? -1 : 1) * rand(H - 6, H - 2) : rand(-(H - 3), H - 3);
      const far = Math.hypot(x - this.player.pos.x, z - this.player.pos.z) > 18;
      if (far && isFree(x, z, def.radius + 0.5, this.colliders)) break;
    }
    const geo = this.enemyGeo(key, def);
    const group = new THREE.Group();
    const bodyMat = new THREE.MeshLambertMaterial({ color: def.color });
    const headMat = new THREE.MeshLambertMaterial({ color: def.head_color });
    const body = new THREE.Mesh(geo.body, bodyMat);
    body.position.y = def.height * 0.375;
    const head = new THREE.Mesh(geo.head, headMat);
    head.position.y = def.height * 0.75 + def.radius * 0.4;
    group.add(body, head);
    const e = {
      key, def, stats, group, body, head, bodyMat, headMat,
      pos: group.position, hp: stats.health, maxHp: stats.health,
      cd: rand(0.3, stats.attack_cooldown), flash: 0, stuck: 0, avoid: 0, avoidDir: 1,
      strafe: Math.random() < 0.5 ? -1 : 1, strafeT: rand(1, 3),
    };
    body.userData = { enemy: e, head: false };
    head.userData = { enemy: e, head: true };
    // health bar
    const bar = new THREE.Group();
    const bg = new THREE.Mesh(new THREE.PlaneGeometry(1, 0.1), new THREE.MeshBasicMaterial({ color: 0x220000 }));
    const fg = new THREE.Mesh(new THREE.PlaneGeometry(1, 0.1), new THREE.MeshBasicMaterial({ color: 0x33dd44 }));
    fg.position.z = 0.002;
    bar.add(bg, fg);
    bar.position.y = def.height + def.radius * 0.4 + 0.5;
    bar.scale.setScalar(Math.max(1, def.radius * 1.6));
    group.add(bar);
    e.bar = bar; e.barFg = fg;
    group.position.set(x, 0, z);
    this.scene.add(group);
    this.enemies.push(e);
    this.enemyParts.push(body, head);
  }

  // opts: { head, crit, pos } - pos is the world point for the damage number.
  damageEnemy(e, dmg, opts = {}) {
    if (e.dead) return; // later pellets / blasts can reach an enemy that already died
    const { head = false, crit = false } = opts;
    e.hp -= dmg;
    e.flash = 0.08;
    if (this.stats.lifesteal > 0) this.healPlayer(dmg * this.stats.lifesteal, true);
    const hm = $('hitmarker');
    hm.classList.toggle('strong', head || crit);
    hm.classList.toggle('ultra', head && crit);
    hm.classList.remove('show'); void hm.offsetWidth; hm.classList.add('show');
    if (crit) {
      const ch = $('crosshair');
      ch.classList.remove('crit'); void ch.offsetWidth; ch.classList.add('crit');
    }
    this.showDamage(e, dmg, opts);
    if (e.hp <= 0) this.killEnemy(e);
    else if (crit) sfx.crit();
    else sfx.hit();
  }

  // Floating damage numbers. Crits/headshots get big, loud text; plain hits on
  // the same enemy within a moment (shotgun pellets) merge into one number.
  showDamage(e, dmg, { head = false, crit = false, pos } = {}) {
    const kind = head && crit ? 'both' : crit ? 'crit' : head ? 'head' : 'plain';
    const label = (k, n) => `${n}`; // numbers only; the kind is shown by color and size
    if (kind === 'plain' && e.plainFloat && e.plainFloat.age < 0.25 && !e.plainFloat.dead) {
      const f = e.plainFloat;
      f.dmg += dmg;
      f.el.textContent = label('plain', Math.round(f.dmg));
      return;
    }
    const el = document.createElement('div');
    el.className = `floater ${kind}`;
    el.textContent = label(kind, Math.round(dmg));
    $('floaters').appendChild(el);
    const p = (pos ? pos.clone() : new THREE.Vector3(e.pos.x, e.def.height, e.pos.z));
    p.x += rand(-0.3, 0.3); p.z += rand(-0.3, 0.3);
    const f = { el, pos: p, age: 0, kind, dmg };
    this.floaters.push(f);
    if (kind === 'plain') e.plainFloat = f;
    if (this.floaters.length > 60) { this.floaters.shift().el.remove(); }
  }

  updateFloaters(dt) {
    const w = innerWidth, h = innerHeight;
    for (const f of this.floaters) {
      f.age += dt;
      f.pos.y += dt * (f.kind === 'plain' ? 1.0 : 1.6);
      const v = f.pos.clone().project(this.camera);
      if (f.age > 1.1 || v.z > 1) { f.dead = true; f.el.remove(); continue; }
      const pop = f.kind === 'plain' ? 1 : 1 + 0.8 * Math.max(0, 1 - f.age / 0.18);
      const fade = f.age > 0.7 ? 1 - (f.age - 0.7) / 0.4 : 1;
      f.el.style.opacity = fade;
      f.el.style.transform = `translate(${(v.x * 0.5 + 0.5) * w}px, ${(-v.y * 0.5 + 0.5) * h}px) translate(-50%, -50%) scale(${pop})`;
    }
    this.floaters = this.floaters.filter((f) => !f.dead);
  }

  killEnemy(e) {
    if (e.dead) return;
    e.dead = true;
    sfx.kill();
    this.kills++; this.totalKills++;
    this.scene.remove(e.group);
    e.bodyMat.dispose(); e.headMat.dispose();
    this.enemies = this.enemies.filter((x) => x !== e);
    this.enemyParts = this.enemyParts.filter((p) => p.userData.enemy !== e);
    const g = this.gun;
    if (isFinite(g.reserve)) g.reserve += Math.max(1, Math.round(g.def.mag * 0.12));
    if (this.stats.killHeal > 0) this.healPlayer(this.stats.killHeal, true);
    this.explodeEnemy(e);
  }

  // Visual death explosion: a fireball plus chunks of the monster flying outward.
  // (Cosmetic only - it does no damage.)
  explodeEnemy(e) {
    const r = e.def.radius, big = !!e.def.boss || r > 0.7;
    const c = new THREE.Vector3(e.pos.x, e.def.height * 0.5, e.pos.z);
    this.spawnBurst(c, '#ff9a2a', 1.6 + r * 3, true);
    this.spawnBurst(c, '#fff2b0', 0.8 + r * 1.6, true);
    sfx.pop(big);
    const count = Math.round(10 + r * 14 * (e.def.boss ? 2 : 1));
    const colors = [e.def.color, e.def.color, e.def.head_color, '#ff8a1f', '#ffd34d'];
    for (let i = 0; i < count; i++) {
      const col = colors[Math.floor(Math.random() * colors.length)];
      const mat = (this.gibMats[col] ||= new THREE.MeshBasicMaterial({ color: col }));
      const size = rand(0.12, 0.3) * (0.7 + r);
      const mesh = new THREE.Mesh(this.gibGeo, mat);
      mesh.scale.setScalar(size);
      mesh.position.set(c.x + rand(-r, r) * 0.5, c.y + rand(-0.5, 0.5) * e.def.height * 0.5, c.z + rand(-r, r) * 0.5);
      this.scene.add(mesh);
      const a = Math.random() * Math.PI * 2, sp = rand(3, 9) * (0.8 + r * 0.4);
      this.gibs.push({
        mesh, size, life: rand(0.8, 1.4), max: 1.4,
        vel: new THREE.Vector3(Math.cos(a) * sp, rand(3, 9), Math.sin(a) * sp),
        spin: new THREE.Vector3(rand(-12, 12), rand(-12, 12), rand(-12, 12)),
      });
    }
    while (this.gibs.length > 260) this.scene.remove(this.gibs.shift().mesh);
  }

  updateGibs(dt) {
    for (const gb of this.gibs) {
      gb.life -= dt;
      gb.vel.y -= GRAVITY * dt;
      const m = gb.mesh;
      m.position.addScaledVector(gb.vel, dt);
      m.rotation.x += gb.spin.x * dt; m.rotation.y += gb.spin.y * dt; m.rotation.z += gb.spin.z * dt;
      if (m.position.y < gb.size / 2) { // bounce / slide on the floor
        m.position.y = gb.size / 2;
        gb.vel.y = Math.abs(gb.vel.y) * 0.35;
        gb.vel.x *= 0.7; gb.vel.z *= 0.7; gb.spin.multiplyScalar(0.6);
      }
      if (gb.life < 0.3) m.scale.setScalar(Math.max(0.001, gb.size * (gb.life / 0.3))); // shrink away
      if (gb.life <= 0) { this.scene.remove(m); gb.dead = true; }
    }
    this.gibs = this.gibs.filter((g) => !g.dead);
  }

  updateEnemy(e, dt) {
    const p = this.player.pos;
    const s = e.stats, def = e.def;
    const dx = p.x - e.pos.x, dz = p.z - e.pos.z;
    const dist = Math.hypot(dx, dz) || 0.001;
    let fx = dx / dist, fz = dz / dist;
    let move = 0, strafe = 0;
    e.cd -= dt;

    if (def.behavior === 'melee') {
      move = dist > s.attack_range * 0.7 ? 1 : 0;
      if (dist <= s.attack_range + PLAYER_RADIUS && e.cd <= 0) {
        e.cd = s.attack_cooldown;
        this.hurtPlayer(s.damage);
      }
    } else {
      const eye = { x: e.pos.x, y: def.height * 0.8, z: e.pos.z };
      const target = { x: p.x, y: p.y + EYE, z: p.z };
      const los = !segmentBlocked(eye, target, this.colliders);
      const pref = s.preferred_range;
      if (!los || dist > pref + 3) move = 1;
      else if (dist < pref - 4) move = -1;
      else {
        strafe = e.strafe;
        e.strafeT -= dt;
        if (e.strafeT <= 0) { e.strafe *= -1; e.strafeT = rand(1, 3); }
      }
      if (los && dist < s.attack_range && e.cd <= 0) {
        e.cd = s.attack_cooldown;
        this.enemyShoot(e, eye, target);
      }
    }

    // steering around obstacles when blocked
    if (e.avoid > 0) {
      e.avoid -= dt;
      const a = e.avoidDir * 1.2, c = Math.cos(a), sn = Math.sin(a);
      [fx, fz] = [fx * c - fz * sn, fx * sn + fz * c];
    }
    let mx = fx * move + -fz * strafe, mz = fz * move + fx * strafe;
    const ml = Math.hypot(mx, mz);
    if (ml > 0) { mx /= ml; mz /= ml; }
    const before = { x: e.pos.x, z: e.pos.z };
    e.pos.x += mx * s.speed * dt;
    e.pos.z += mz * s.speed * dt;
    resolveHorizontal(e.pos, def.radius, 0, def.height, this.colliders);
    if (ml > 0) {
      const moved = Math.hypot(e.pos.x - before.x, e.pos.z - before.z);
      if (moved < s.speed * dt * 0.3) {
        e.stuck += dt;
        if (e.stuck > 0.25) { e.avoid = 0.8; e.avoidDir = Math.random() < 0.5 ? -1 : 1; e.stuck = 0; }
      } else e.stuck = Math.max(0, e.stuck - dt);
    }
    e.group.rotation.y = Math.atan2(dx, dz);

    // visuals
    e.flash = Math.max(0, e.flash - dt);
    const f = e.flash > 0 ? 0xffffff : 0x000000;
    e.bodyMat.emissive.setHex(f); e.headMat.emissive.setHex(f);
    const ratio = clamp(e.hp / e.maxHp, 0, 1);
    e.barFg.scale.x = Math.max(0.001, ratio);
    e.barFg.position.x = -0.5 * (1 - ratio);
    e.barFg.material.color.setHex(ratio > 0.5 ? 0x33dd44 : ratio > 0.25 ? 0xddcc33 : 0xdd3333);
    e.bar.lookAt(this.camera.getWorldPosition(new THREE.Vector3()));
  }

  enemyShoot(e, from, to) {
    sfx.enemyShot();
    const n = e.stats.projectiles || 1;
    const base = new THREE.Vector3(to.x - from.x, to.y - from.y, to.z - from.z).normalize();
    for (let i = 0; i < n; i++) {
      const a = e.stats.spread_deg * Math.PI / 180;
      const spreadOffset = n > 1 ? (i - (n - 1) / 2) * (a / (n - 1) * 2) : rand(-a, a);
      const dir = base.clone();
      const c = Math.cos(spreadOffset), sn = Math.sin(spreadOffset);
      dir.set(base.x * c - base.z * sn, base.y, base.x * sn + base.z * c);
      const r = e.def.radius > 0.9 ? 0.28 : 0.18;
      const mesh = new THREE.Mesh(
        new THREE.SphereGeometry(r, 8, 6),
        new THREE.MeshBasicMaterial({ color: e.def.head_color }),
      );
      mesh.position.set(from.x, from.y, from.z);
      this.scene.add(mesh);
      this.projectiles.push({
        mesh, vel: dir.multiplyScalar(e.stats.projectile_speed), damage: e.stats.damage, life: 5, r,
      });
    }
  }

  updateProjectiles(dt) {
    const P = this.player;
    for (const pr of this.projectiles) {
      pr.life -= dt;
      const m = pr.mesh.position;
      m.addScaledVector(pr.vel, dt);
      let dead = pr.life <= 0 || m.y < 0;
      if (!dead) {
        for (const c of this.colliders) {
          if (m.x > c.minX && m.x < c.maxX && m.z > c.minZ && m.z < c.maxZ && m.y > c.y0 && m.y < c.y1) { dead = true; break; }
        }
      }
      if (!dead) {
        const dx = m.x - P.pos.x, dz = m.z - P.pos.z;
        if (dx * dx + dz * dz < (PLAYER_RADIUS + pr.r) ** 2 && m.y > P.pos.y && m.y < P.pos.y + PLAYER_HEIGHT) {
          this.hurtPlayer(pr.damage);
          dead = true;
        }
      }
      if (dead) { this.scene.remove(pr.mesh); pr.dead = true; }
    }
    this.projectiles = this.projectiles.filter((p) => !p.dead);
  }

  // ---------------------------------------------------------------- player
  hurtPlayer(raw) {
    if (this.state !== 'playing') return;
    const dmg = raw * (1 - this.stats.dr);
    this.player.hp -= dmg;
    this.damageTaken += dmg;
    sfx.hurt();
    const v = $('vignette');
    v.classList.remove('show'); void v.offsetWidth; v.classList.add('show');
    if (this.player.hp <= 0) { this.player.hp = 0; this.gameOver(); }
  }

  healPlayer(amount, quiet) {
    this.player.hp = Math.min(this.stats.maxHealth, this.player.hp + amount);
    if (!quiet) sfx.heal();
  }

  utilStrength(id) { return this.utilPower[id] ?? this.itemById[id].power ?? 0; }

  bestUtility(use) {
    const ids = Object.keys(this.utilities)
      .filter((id) => this.utilities[id] > 0 && this.itemById[id].use === use)
      .sort((a, b) => this.utilStrength(b) - this.utilStrength(a));
    return ids[0];
  }

  useUtility(use) {
    if (this.state !== 'playing' && this.state !== 'countdown') return;
    const id = this.bestUtility(use);
    if (!id) return;
    const it = this.itemById[id];
    if (use === 'heal') {
      if (this.player.hp >= this.stats.maxHealth) return;
      this.healPlayer(it.power);
    } else if (use === 'stim') {
      this.buffT = it.power; sfx.heal();
    } else if (use === 'grenade') {
      const pos = this.camera.getWorldPosition(new THREE.Vector3());
      const dir = new THREE.Vector3(0, 0.25, -1).applyQuaternion(this.camera.quaternion).normalize();
      const mesh = new THREE.Mesh(new THREE.SphereGeometry(0.2, 8, 6), new THREE.MeshLambertMaterial({ color: 0x225522 }));
      mesh.position.copy(pos);
      this.scene.add(mesh);
      this.grenades.push({ mesh, vel: dir.multiplyScalar(17).add(new THREE.Vector3(0, 2, 0)), t: 1.6, it, power: this.utilPower[id] || 0 });
    }
    this.utilities[id]--;
    if (this.utilities[id] <= 0) { delete this.utilities[id]; delete this.utilPower[id]; }
  }

  updateGrenades(dt) {
    for (const g of this.grenades) {
      g.t -= dt;
      g.vel.y -= GRAVITY * dt;
      const m = g.mesh.position;
      m.addScaledVector(g.vel, dt);
      if (m.y < 0.2) {
        m.y = 0.2;
        g.vel.y = Math.abs(g.vel.y) * 0.35;
        g.vel.x *= 0.7; g.vel.z *= 0.7;
        if (g.vel.y < 1) g.vel.y = 0;
      }
      for (const c of this.colliders) {
        const r = 0.2;
        if (m.x > c.minX - r && m.x < c.maxX + r && m.z > c.minZ - r && m.z < c.maxZ + r && m.y > c.y0 - r && m.y < c.y1 + r) {
          const pens = [
            [m.x - (c.minX - r), 'x', -1], [(c.maxX + r) - m.x, 'x', 1],
            [m.z - (c.minZ - r), 'z', -1], [(c.maxZ + r) - m.z, 'z', 1],
            [(c.y1 + r) - m.y, 'y', 1],
          ];
          pens.sort((a, b) => a[0] - b[0]);
          const [, axis, sign] = pens[0];
          if (axis === 'x') { m.x = sign < 0 ? c.minX - r : c.maxX + r; g.vel.x *= -0.5; }
          else if (axis === 'z') { m.z = sign < 0 ? c.minZ - r : c.maxZ + r; g.vel.z *= -0.5; }
          else { m.y = c.y1 + r; g.vel.y = Math.abs(g.vel.y) * 0.3; g.vel.x *= 0.8; g.vel.z *= 0.8; }
        }
      }
      if (g.t <= 0) { this.explode(g); g.dead = true; this.scene.remove(g.mesh); }
    }
    this.grenades = this.grenades.filter((g) => !g.dead);
  }

  explode(g) {
    const { radius } = g.it;
    const scaled = g.power; // set when bought: shop price * power_per_cost
    const c = g.mesh.position;
    sfx.explode();
    this.spawnBurst(c, '#ffaa33', radius, true);
    for (const e of [...this.enemies]) {
      const d = Math.hypot(e.pos.x - c.x, e.pos.z - c.z, Math.max(0, c.y - e.def.height));
      if (d < radius + e.def.radius) {
        const bossMult = e.def.boss ? (g.it.boss_multiplier ?? 1) : 1;
        this.damageEnemy(e, bossMult * scaled * (1 - 0.6 * clamp(d / radius, 0, 1)) * (1 + this.stats.dmg) * (1 + this.stats.explosive), {
          pos: new THREE.Vector3(e.pos.x, e.def.height + 0.3, e.pos.z),
        });
      }
    }
    const P = this.player.pos;
    const d = Math.hypot(P.x - c.x, P.y + 1 - c.y, P.z - c.z);
    if (d < radius) this.hurtPlayer((g.it.self_damage ?? 0) * (1 - 0.6 * d / radius));
  }

  spawnBurst(pos, color, size, big = false) {
    const mesh = new THREE.Mesh(
      new THREE.SphereGeometry(1, 12, 8),
      new THREE.MeshBasicMaterial({ color, transparent: true, opacity: 0.8 }),
    );
    mesh.position.copy(pos);
    if (!big) mesh.position.y += 1;
    this.scene.add(mesh);
    this.fx.push({ obj: mesh, life: big ? 0.45 : 0.3, max: big ? 0.45 : 0.3, type: 'burst', size });
  }

  updateFx(dt) {
    for (const f of this.fx) {
      f.life -= dt;
      const k = 1 - Math.max(0, f.life) / f.max;
      if (f.type === 'burst') {
        f.obj.scale.setScalar(0.2 + f.size * k);
        f.obj.material.opacity = 0.8 * (1 - k);
      } else f.obj.material.opacity = 1 - k;
      if (f.life <= 0) {
        this.scene.remove(f.obj);
        f.obj.geometry.dispose(); f.obj.material.dispose();
        f.dead = true;
      }
    }
    this.fx = this.fx.filter((f) => !f.dead);
  }

  updatePlayer(dt) {
    const P = this.player;
    const k = this.keys;
    const sin = Math.sin(P.yaw), cos = Math.cos(P.yaw);
    let ix = (k.has('KeyD') ? 1 : 0) - (k.has('KeyA') ? 1 : 0);
    let iz = (k.has('KeyW') ? 1 : 0) - (k.has('KeyS') ? 1 : 0);
    const il = Math.hypot(ix, iz) || 1;
    ix /= il; iz /= il;
    const speed = this.stats.speed * (this.buffT > 0 ? 1.5 : 1);
    const wx = (ix * cos - iz * sin) * speed;
    const wz = (-ix * sin - iz * cos) * speed;
    const accel = P.onGround ? 14 : 3.5;
    const a = Math.min(1, accel * dt);
    P.vel.x += (wx - P.vel.x) * a;
    P.vel.z += (wz - P.vel.z) * a;
    P.pos.x += P.vel.x * dt;
    P.pos.z += P.vel.z * dt;
    resolveHorizontal(P.pos, PLAYER_RADIUS, P.pos.y, PLAYER_HEIGHT, this.colliders);

    if (k.has('Space') && P.onGround) { P.vy = JUMP_V * (1 + this.stats.jump); P.onGround = false; }
    P.vy -= GRAVITY * dt;
    const prevFeet = P.pos.y;
    P.pos.y += P.vy * dt;
    if (P.vy > 0) {
      const ceil = ceilingAt(P.pos, PLAYER_RADIUS, prevFeet + PLAYER_HEIGHT, this.colliders);
      if (P.pos.y + PLAYER_HEIGHT > ceil) { P.pos.y = ceil - PLAYER_HEIGHT; P.vy = 0; }
    }
    const ground = groundAt(P.pos, PLAYER_RADIUS, prevFeet, this.colliders);
    if (P.pos.y <= ground && P.vy <= 0) { P.pos.y = ground; P.vy = 0; P.onGround = true; }
    else if (P.pos.y > ground + 0.02) P.onGround = false;

    if (this.stats.regen > 0) this.healPlayer(this.stats.regen * dt, true);
    this.buffT = Math.max(0, this.buffT - dt);
  }

  // ----------------------------------------------------------------- loop
  // three.js stops its animation loop for good if a frame throws, which looks like
  // a freeze. Catch errors per step so the game keeps rendering, and surface them.
  reportError(err) {
    console.error(err);
    const msg = String(err && err.message || err);
    if (msg === this.lastError) return;
    this.lastError = msg;
    this.banner(`Error: ${msg}`, 6000);
  }

  frame() {
    const dt = Math.min(this.clock.getDelta(), 0.05);
    try {
      if (this.state === 'countdown' || this.state === 'playing') this.update(dt);
    } catch (err) { this.reportError(err); }
    this.camera.position.set(this.player.pos.x, this.player.pos.y + EYE, this.player.pos.z);
    this.camera.rotation.set(this.player.pitch, this.player.yaw, 0);
    this.gunMesh.position.lerp(this.gunBase, Math.min(1, dt * 14));
    this.camera.updateMatrixWorld();
    try {
      this.updateFloaters(dt);
      if (this.state !== 'paused') this.updateGibs(dt);
    } catch (err) { this.reportError(err); }
    this.renderer.render(this.scene, this.camera);
  }

  update(dt) {
    const P = this.player;
    P.pitch = clamp(P.pitch, -1.5, 1.5);
    this.updatePlayer(dt);

    const g = this.gun;
    g.cd = Math.max(0, g.cd - dt);
    if (g.reloadT > 0) {
      g.reloadT -= dt;
      if (g.reloadT <= 0) {
        const take = isFinite(g.reserve) ? Math.min(g.def.mag - g.ammo, g.reserve) : g.def.mag - g.ammo;
        g.ammo += take;
        if (isFinite(g.reserve)) g.reserve -= take;
      }
    }
    if (this.fireHeld) this.tryShoot();

    if (this.state === 'countdown') {
      this.startDelay -= dt;
      if (this.startDelay <= 0) { this.state = 'playing'; this.timerRunning = true; }
    }
    if (this.state === 'playing') {
      if (this.timerRunning) this.roundTime += dt;
      this.spawnT -= dt;
      if (this.queue.length && this.spawnT <= 0 && this.enemies.length < this.data.waves.max_alive) {
        this.spawnEnemy(this.queue.shift());
        this.spawnT = this.data.waves.spawn_interval;
      }
      for (const e of this.enemies) this.updateEnemy(e, dt);
      this.separateEnemies();
      this.updateProjectiles(dt);
      this.updateGrenades(dt);
      if (this.state === 'playing' && !this.queue.length && !this.enemies.length) {
        this.updateHUD();
        this.endRound();
        return;
      }
    }
    this.updateFx(dt);
    this.updateHUD();
  }

  separateEnemies() {
    const list = this.enemies;
    for (let i = 0; i < list.length; i++) {
      for (let j = i + 1; j < list.length; j++) {
        const a = list[i], b = list[j];
        const dx = b.pos.x - a.pos.x, dz = b.pos.z - a.pos.z;
        const min = a.def.radius + b.def.radius;
        const d2 = dx * dx + dz * dz;
        if (d2 < min * min && d2 > 1e-6) {
          const d = Math.sqrt(d2), push = (min - d) / 2;
          a.pos.x -= (dx / d) * push; a.pos.z -= (dz / d) * push;
          b.pos.x += (dx / d) * push; b.pos.z += (dz / d) * push;
        }
      }
    }
    for (const e of list) resolveHorizontal(e.pos, e.def.radius, 0, e.def.height, this.colliders);
  }

  // ------------------------------------------------------------------ UI
  banner(text, ms) {
    const b = $('banner');
    b.textContent = text;
    b.classList.add('show');
    clearTimeout(this.bannerT);
    this.bannerT = setTimeout(() => b.classList.remove('show'), ms);
  }

  updateHUD() {
    if (!this.stats) this.stats = this.computeStats();
    const hpPct = (this.player.hp / this.stats.maxHealth) * 100;
    $('hp-fill').style.width = `${clamp(hpPct, 0, 100)}%`;
    $('hp-text').textContent = `${Math.ceil(this.player.hp)} / ${this.stats.maxHealth}`;
    $('round').textContent = `ROUND ${this.level}` + (this.half ? ` · ${this.half * 2}m arena` : '');
    $('enemies').textContent = `Enemies: ${this.enemies.length + (this.queue ? this.queue.length : 0)}`;
    $('time').textContent = `${(this.roundTime || 0).toFixed(1)}s (par ${this.level ? this.parTime() : 0}s)`;
    $('money').textContent = `$${this.money}`;
    if (this.gun) {
      const g = this.gun;
      $('gun-name').textContent = this.itemById[this.loadout.gun].name;
      $('ammo').textContent = g.reloadT > 0 ? 'RELOADING' : `${g.ammo} / ${isFinite(g.reserve) ? g.reserve : '∞'}`;
    }
    const util = (use, key, label) => {
      const id = this.bestUtility(use);
      const n = Object.keys(this.utilities).filter((i) => this.itemById[i].use === use)
        .reduce((a, i) => a + this.utilities[i], 0);
      return `<div class="util ${n ? '' : 'empty'}"><b>${key}</b> ${label} <span>x${n}</span>${id ? `<small>${this.itemById[id].name}</small>` : ''}</div>`;
    };
    const html = util('grenade', 'RMB', 'Grenade') + util('heal', 'H', 'Heal') + util('stim', 'V', this.buffT > 0 ? `Stim ${this.buffT.toFixed(0)}s` : 'Stim');
    if (html !== this._utilHtml) { $('utils').innerHTML = html; this._utilHtml = html; }
  }

  showOverlay(title, body, buttonText, onClick, lockMs = 0) {
    const o = $('overlay');
    o.hidden = false;
    o.innerHTML = `<div class="panel"><h1>${title}</h1>${body}<button id="overlay-btn">${buttonText}</button></div>`;
    const btn = $('overlay-btn');
    btn.onclick = onClick;
    if (lockMs > 0) {
      btn.disabled = true;
      setTimeout(() => { btn.disabled = false; }, lockMs);
    }
  }

  lock() {
    this.renderer.domElement.requestPointerLock?.();
  }

  bindEvents() {
    addEventListener('resize', () => {
      this.camera.aspect = innerWidth / innerHeight;
      this.camera.updateProjectionMatrix();
      this.renderer.setSize(innerWidth, innerHeight);
    });
    document.addEventListener('pointerlockchange', () => {
      const locked = document.pointerLockElement === this.renderer.domElement;
      if (!locked && (this.state === 'playing' || this.state === 'countdown')) {
        this.resumeState = this.state;
        this.state = 'paused';
        this.fireHeld = false;
        music.pause();
        this.showOverlay('PAUSED', '<p>Click to resume.</p>', 'Resume', () => this.lock());
      } else if (locked && this.state === 'paused') {
        this.state = this.resumeState;
        music.resume();
        $('overlay').hidden = true;
      }
    });
    addEventListener('mousemove', (e) => {
      if (document.pointerLockElement !== this.renderer.domElement) return;
      this.player.yaw -= e.movementX * 0.0022;
      this.player.pitch -= e.movementY * 0.0022;
    });
    addEventListener('mousedown', (e) => {
      if (document.pointerLockElement !== this.renderer.domElement) return;
      if (e.button === 2) { this.useUtility('grenade'); return; }
      if (e.button !== 0) return;
      this.fireHeld = true;
      this.shotSinceDown = false;
    });
    addEventListener('contextmenu', (e) => e.preventDefault());
    addEventListener('mouseup', (e) => { if (e.button === 0) this.fireHeld = false; });
    addEventListener('keydown', (e) => {
      if (e.repeat) return;
      this.keys.add(e.code);
      if (e.code === 'KeyM') this.banner(music.toggleMute() ? 'MUSIC OFF' : 'MUSIC ON', 900);
      if (this.state !== 'playing' && this.state !== 'countdown') return;
      if (e.code === 'KeyR') this.startReload();
      if (e.code === 'KeyG') this.useUtility('grenade');
      if (e.code === 'KeyH') this.useUtility('heal');
      if (e.code === 'KeyV') this.useUtility('stim');
    });
    addEventListener('keyup', (e) => this.keys.delete(e.code));
    addEventListener('blur', () => this.keys.clear());
  }
}

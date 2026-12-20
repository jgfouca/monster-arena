import * as THREE from 'three';

export const BASE_HALF = 30; // half-size of the level-1 arena (the hand-built core layout)
export const PLAYER_RADIUS = 0.4;
export const PLAYER_HEIGHT = 1.7;

// Arena half-size for a level, from the `arena` block in enemies.yaml. The arena
// only grows after a boss round has been cleared (bossEvery = waves.boss.every).
export function arenaHalf(level, cfg, bossEvery = 5) {
  const bossRoundsCleared = Math.floor((level - 1) / bossEvery);
  const h = cfg.base_half_size + cfg.per_boss_round * bossRoundsCleared;
  return Math.round(Math.min(cfg.max_half_size, h) * 2) / 2;
}

function mulberry32(a) {
  return () => {
    a |= 0; a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// Free the GPU resources of an arena built by buildArena.
export function disposeArena(scene, arena) {
  scene.remove(arena.group);
  arena.group.traverse((o) => {
    o.geometry?.dispose();
    o.material?.dispose();
  });
}

// Builds the arena for a given half-size. The hand-built core (tower, cover, huts,
// crates) is always present; larger arenas get extra obstacles placed
// deterministically (same size => same layout) in the added space.
export function buildArena(scene, half = BASE_HALF) {
  const group = new THREE.Group();
  scene.add(group);
  const colliders = []; // { minX,maxX,minZ,maxZ,y0,y1 }
  const solids = [];    // meshes

  function box(cx, cz, w, d, h, color, y0 = 0) {
    const mesh = new THREE.Mesh(
      new THREE.BoxGeometry(w, h, d),
      new THREE.MeshLambertMaterial({ color }),
    );
    mesh.position.set(cx, y0 + h / 2, cz);
    group.add(mesh);
    solids.push(mesh);
    colliders.push({
      minX: cx - w / 2, maxX: cx + w / 2,
      minZ: cz - d / 2, maxZ: cz + d / 2,
      y0, y1: y0 + h,
    });
  }

  // floor + grid
  const floor = new THREE.Mesh(
    new THREE.PlaneGeometry(half * 2, half * 2),
    new THREE.MeshLambertMaterial({ color: 0x3a3d44 }),
  );
  floor.rotation.x = -Math.PI / 2;
  group.add(floor);
  solids.push(floor);
  const grid = new THREE.GridHelper(half * 2, half, 0x555a66, 0x474b55);
  grid.position.y = 0.01;
  group.add(grid);

  // perimeter walls
  const t = 1, H = 8, wallColor = 0x60646e;
  box(0, -half - t / 2, half * 2 + t * 2, t, H, wallColor);
  box(0, half + t / 2, half * 2 + t * 2, t, H, wallColor);
  box(-half - t / 2, 0, t, half * 2, H, wallColor);
  box(half + t / 2, 0, t, half * 2, H, wallColor);
  const walls = colliders.length;

  // central tower
  box(0, 0, 5, 5, 6, 0x7a6a58);
  box(0, 0, 2, 2, 8, 0x8c7a66);

  // L-shaped cover in each quadrant
  const cover = 0x8a7f6a;
  for (const [sx, sz] of [[1, 1], [1, -1], [-1, 1], [-1, -1]]) {
    const cx = sx * 11, cz = sz * 11;
    box(cx, cz, 8, 1, 1.4, cover);
    box(cx - sx * 3.5, cz + sz * 3.5, 1, 8, 1.4, cover);
  }

  // shelters: roofed huts open on one side
  function hut(cx, cz, dx, dz) {
    const roofC = 0x4d6a8a, wallC = 0x44566e, s = 3.5;
    box(cx, cz, 7.4, 7.4, 0.4, roofC, 2.6); // roof
    const p = 0.6;
    for (const [ox, oz] of [[-1, -1], [-1, 1], [1, -1], [1, 1]]) {
      box(cx + ox * (s - p / 2), cz + oz * (s - p / 2), p, p, 2.6, wallC);
    }
    // back wall
    if (dx !== 0) box(cx + dx * (s - 0.2), cz, 0.4, 7, 2.6, wallC);
    else box(cx, cz + dz * (s - 0.2), 7, 0.4, 2.6, wallC);
  }
  hut(-21, 0, -1, 0);
  hut(21, 0, 1, 0);
  hut(0, -21, 0, -1);
  hut(0, 21, 0, 1);

  // crates (1m tall: jumpable, can be stood on)
  const crate = 0xa07a3c;
  const crates = [
    [6, 6], [-6, 6], [6, -6], [-6, -6],
    [15, 15], [-15, 15], [15, -15], [-15, -15],
    [8, 20], [-8, -20], [24, -9], [-24, 9], [20, 10], [-20, -10],
  ];
  for (const [x, z] of crates) box(x, z, 1.4, 1.4, 1.0, crate);
  box(6.2, 7.4, 1.4, 1.4, 1.0, crate);
  box(6.2, 7.4, 1.4, 1.4, 1.0, crate, 1.0); // stacked pair (needs a crate jump)

  // Extra obstacles for the added space in bigger arenas.
  if (half > BASE_HALF) {
    const rng = mulberry32(7919 + Math.round(half * 2));
    const count = Math.round((half * half - BASE_HALF * BASE_HALF) / 50);
    const GAP = 1.6; // half the minimum gap kept between obstacles
    const rects = colliders.slice(walls).map((c) => ({ ...c })); // everything placed so far
    const types = ['cover', 'cover', 'cover', 'crate', 'crate', 'pillar', 'hut', 'hut'];
    const limit = half - 6;
    for (let placed = 0, tries = 0; placed < count && tries < count * 60; tries++) {
      const kind = types[Math.floor(rng() * types.length)];
      const alongX = rng() < 0.5;
      let w, d;
      if (kind === 'cover') { w = alongX ? 8 : 1; d = alongX ? 1 : 8; }
      else if (kind === 'crate') { w = 1.4; d = 1.4; }
      else if (kind === 'pillar') { w = 2; d = 2; }
      else { w = 7.4; d = 7.4; }
      const x = (rng() * 2 - 1) * limit, z = (rng() * 2 - 1) * limit;
      if (Math.max(Math.abs(x), Math.abs(z)) < BASE_HALF - 6) continue;       // keep to the new ring
      if (Math.abs(x) < 6 && z > half - 14) continue;                          // player spawn area
      const r = { minX: x - w / 2 - GAP, maxX: x + w / 2 + GAP, minZ: z - d / 2 - GAP, maxZ: z + d / 2 + GAP };
      if (rects.some((c) => r.minX < c.maxX && r.maxX > c.minX && r.minZ < c.maxZ && r.maxZ > c.minZ)) continue;
      if (kind === 'cover') box(x, z, w, d, 1.4, cover);
      else if (kind === 'crate') {
        box(x, z, w, d, 1.0, crate);
        if (rng() < 0.3) box(x, z, w, d, 1.0, crate, 1.0);
      } else if (kind === 'pillar') box(x, z, w, d, 4, 0x7a6a58);
      else {
        const dir = Math.floor(rng() * 4);
        hut(x, z, [-1, 1, 0, 0][dir], [0, 0, -1, 1][dir]);
      }
      rects.push({ minX: x - w / 2, maxX: x + w / 2, minZ: z - d / 2, maxZ: z + d / 2 });
      placed++;
    }
  }

  return { group, colliders, solids, half };
}

// Push a vertical cylinder (centre p, radius r) out of any box it overlaps.
export function resolveHorizontal(p, r, feet, height, colliders) {
  let hit = false;
  for (const c of colliders) {
    if (feet >= c.y1 - 0.05 || feet + height <= c.y0) continue;
    const nx = Math.max(c.minX, Math.min(p.x, c.maxX));
    const nz = Math.max(c.minZ, Math.min(p.z, c.maxZ));
    const dx = p.x - nx, dz = p.z - nz;
    const d2 = dx * dx + dz * dz;
    if (d2 >= r * r) continue;
    if (d2 > 1e-8) {
      const d = Math.sqrt(d2);
      p.x = nx + (dx / d) * r;
      p.z = nz + (dz / d) * r;
    } else {
      const l = p.x - c.minX, rt = c.maxX - p.x, tp = p.z - c.minZ, bt = c.maxZ - p.z;
      const m = Math.min(l, rt, tp, bt);
      if (m === l) p.x = c.minX - r;
      else if (m === rt) p.x = c.maxX + r;
      else if (m === tp) p.z = c.minZ - r;
      else p.z = c.maxZ + r;
    }
    hit = true;
  }
  return hit;
}

function overlapsXZ(c, p, r) {
  const nx = Math.max(c.minX, Math.min(p.x, c.maxX));
  const nz = Math.max(c.minZ, Math.min(p.z, c.maxZ));
  const dx = p.x - nx, dz = p.z - nz;
  return dx * dx + dz * dz < r * r;
}

// Highest surface at/below `feet` that the cylinder is above.
export function groundAt(p, r, feet, colliders) {
  let g = 0;
  for (const c of colliders) {
    if (c.y1 <= feet + 0.05 && c.y1 > g && overlapsXZ(c, p, r)) g = c.y1;
  }
  return g;
}

// Lowest ceiling above `head` (underside of boxes), or Infinity.
export function ceilingAt(p, r, head, colliders) {
  let ceil = Infinity;
  for (const c of colliders) {
    if (c.y0 >= head - 0.05 && c.y0 < ceil && overlapsXZ(c, p, r)) ceil = c.y0;
  }
  return ceil;
}

// Is a ground-level spot free for something of radius r?
export function isFree(x, z, r, colliders) {
  const p = { x, z };
  for (const c of colliders) {
    if (c.y0 < 1.8 && overlapsXZ(c, p, r)) return false;
  }
  return true;
}

// Segment vs. boxes (slab test). True if any box blocks the line.
export function segmentBlocked(a, b, colliders) {
  const dx = b.x - a.x, dy = b.y - a.y, dz = b.z - a.z;
  for (const c of colliders) {
    let t0 = 0, t1 = 1;
    const slabs = [
      [a.x, dx, c.minX, c.maxX],
      [a.y, dy, c.y0, c.y1],
      [a.z, dz, c.minZ, c.maxZ],
    ];
    let ok = true;
    for (const [o, d, lo, hi] of slabs) {
      if (Math.abs(d) < 1e-9) {
        if (o < lo || o > hi) { ok = false; break; }
      } else {
        let ta = (lo - o) / d, tb = (hi - o) / d;
        if (ta > tb) [ta, tb] = [tb, ta];
        t0 = Math.max(t0, ta);
        t1 = Math.min(t1, tb);
        if (t0 > t1) { ok = false; break; }
      }
    }
    if (ok) return true;
  }
  return false;
}

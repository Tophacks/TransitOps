// Scene streaming for the continuous railway: a floating origin (float32 precision stays centimetric 100 km from the datum), track
// tiles built on demand at three levels of detail (full / near / simplified far) and kept in an LRU cache, an always-on overview line,
// and a distance-keyed loader for station environments. Tiles are built from the spatial index (region/spatial.js), never from the
// whole graph. Which tiles are wanted is planned from every focus point (view target, camera, look-ahead along a followed train's
// route), and a missing tile close to one of them is built the same frame whatever the budget: track never vanishes under a train.
import * as THREE from "three";
import { TILE, LOD, LOD_RANGE, planTiles } from "../region/spatial.js";
import { loadGLB } from "./env.js";

/** Floating origin. Everything positioned in the world is a child of a group whose position is re-derived when the origin moves. */
export class Frame {
  constructor(x, y) { this.ox = x; this.oy = y; this.listeners = new Set(); this.rebases = 0; }
  P(x, y, h = 0, out = new THREE.Vector3()) { return out.set(x - this.ox, h, -(y - this.oy)); }
  /** Move the origin; every anchored object is re-positioned (positions inside an anchored group are local, so nothing else changes). */
  rebase(x, y) { this.ox = x; this.oy = y; this.rebases++; for (const f of this.listeners) f(); }
  /** Keep `obj` at world (x, y, h) whatever the origin is. */
  anchor(obj, x, y, h = 0) { const f = () => this.P(x, y, h, obj.position); f(); this.listeners.add(f); return () => this.listeners.delete(f); }
}

const noiseTexture = (size, base, spread, seed = 12345) => {
  const c = document.createElement("canvas"); c.width = c.height = size; const g = c.getContext("2d"), img = g.createImageData(size, size); let s = seed;
  const r = () => ((s = (s * 1103515245 + 12345) >>> 0) / 4294967296);
  for (let i = 0; i < size * size; i++) { const k = 1 + (r() - 0.5) * spread; img.data[i * 4] = base[0] * k; img.data[i * 4 + 1] = base[1] * k; img.data[i * 4 + 2] = base[2] * k; img.data[i * 4 + 3] = 255; }
  g.putImageData(img, 0, 0); const t = new THREE.CanvasTexture(c); t.wrapS = t.wrapT = THREE.RepeatWrapping; t.colorSpace = THREE.SRGBColorSpace; t.anisotropy = 4; return t;
};

/** Ground plane that follows the view, snapped to the texture period so the texture never swims. */
export class Ground {
  constructor(scene) {
    const tex = noiseTexture(256, [96, 112, 78], 0.28), size = 12000, period = 10; tex.repeat.set(size / period, size / period);
    this.mesh = new THREE.Mesh(new THREE.PlaneGeometry(size, size), new THREE.MeshStandardMaterial({ map: tex, roughness: 1, metalness: 0 }));
    this.mesh.rotation.x = -Math.PI / 2; this.mesh.position.y = -0.62; this.mesh.receiveShadow = true; this.mesh.name = "ground"; scene.add(this.mesh); this.period = period;
  }
  follow(F, tx, ty) {                      // tx, ty: view target in world coordinates
    const gx = Math.round(tx / this.period) * this.period, gy = Math.round(ty / this.period) * this.period;
    F.P(gx, gy, -0.62, this.mesh.position);
  }
}

// ------------------------------------------------------------------ track tiles
function ribbon(out, pts, profile, ox, oy) {   // pts local to the tile origin (ox, oy); profile [[lateral, height]...]
  const base = out.pos.length / 3, k = profile.length;
  for (const p of pts) { const nx = -Math.sin(p.h), ny = Math.cos(p.h); for (const [lat, y] of profile) out.pos.push(p.x - ox + nx * lat, y, -(p.y - oy + ny * lat)); }
  for (let i = 0; i < pts.length - 1; i++) for (let j = 0; j < k - 1; j++) { const a = base + i * k + j, b = a + 1, c = a + k, d = c + 1; out.idx.push(a, c, b, b, c, d); }
}
const BALLAST = [[-2.15, -0.5], [-1.55, -0.14], [1.55, -0.14], [2.15, -0.5]];
const railProfile = (c) => [[c - 0.045, 0], [c + 0.045, 0], [c + 0.045, -0.16], [c + 0.1, -0.16]];

/** Ribbon sample spacing (m) per level of detail. */
export const LOD_STEP = { [LOD.FAR]: 40, [LOD.NEAR]: 10, [LOD.FULL]: 2 };
/** A wanted tile that is not resident and lies within this distance of a focus point is built immediately, outside the budget. */
export const MUST_RANGE = 1500;

export class TrackStreamer {
  constructor(scene, F, world, index, { maxTiles = 160 } = {}) {
    this.scene = scene; this.F = F; this.world = world; this.index = index; this.maxTiles = maxTiles;
    this.tiles = new Map(); this.queue = []; this.stats = { built: 0, evicted: 0, buildMs: 0, ties: 0, forced: 0 };
    this.mats = {
      ballast: new THREE.MeshStandardMaterial({ color: 0x8b8a85, roughness: 1, side: THREE.DoubleSide }),
      rail: new THREE.MeshStandardMaterial({ color: 0x9aa0a6, roughness: 0.35, metalness: 0.85, side: THREE.DoubleSide }),
      tie: new THREE.MeshStandardMaterial({ color: 0x5d544c, roughness: 0.95 }),
    };
    this.tieGeo = new THREE.BoxGeometry(0.26, 0.17, 2.6);
    this.overview = this._overview();
  }
  _overview() {                             // the whole line as one thin polyline (always drawn; visible from far away)
    const net = this.world.net, axis = net.line ?? net.main, L = axis.length, g = new THREE.BufferGeometry();
    const o = [], cx = (axis.at(0).x + axis.at(L).x) / 2, cy = (axis.at(0).y + axis.at(L).y) / 2;
    for (let s = 0; s <= L; s += 40) { const p = axis.at(s); o.push(p.x - cx, 4, -(p.y - cy)); }
    g.setAttribute("position", new THREE.Float32BufferAttribute(o, 3));
    const line = new THREE.Line(g, new THREE.LineBasicMaterial({ color: 0xe9c46a, fog: false, transparent: true, opacity: 0.9 }));
    line.frustumCulled = false; line.renderOrder = 5; this.scene.add(line); this.F.anchor(line, cx, cy, 0);
    return line;
  }
  _key(ix, iy) { return `${ix},${iy}`; }
  /** Desired level of detail for a tile seen from a single point (kept for callers and tests; update() plans from every focus point). */
  lodFor(ix, iy, tx, ty) { return planTiles({ tilesNear: () => [[ix, iy]] }, [{ x: tx, y: ty }]).get(this._key(ix, iy))?.lod ?? LOD.NONE; }
  /**
   * Stream track around the view. tx, ty: view target (world m). opts (or a number = budget):
   *   cam {x, y}   camera ground point - track near the camera is wanted even when the target is kilometres away
   *   ahead [{x,y}] look-ahead points along a followed train's route - approaching tiles are preloaded
   *   farRange     how far simplified track is kept (the view passes min(camera far, fog)), budget / msBudget per-frame build limits
   */
  update(tx, ty, opts = {}) {
    if (typeof opts === "number") opts = { budget: opts };
    const { budget = 2, msBudget = 4, cam = null, ahead = [], farRange = LOD_RANGE.FAR } = opts;
    const focus = [{ x: tx, y: ty }, ...(cam ? [cam] : []), ...ahead];
    const range = { ...LOD_RANGE, FAR: Math.max(LOD_RANGE.NEAR, farRange) };
    const want = planTiles(this.index, focus, { range, current: (k) => this.tiles.get(k)?.lod ?? LOD.NONE });
    // missing tiles first (an empty tile is a hole; a lower level is only a lesser picture), then nearest first
    const todo = [...want.values()].filter((w) => this.tiles.get(w.k)?.lod !== w.lod).sort((a, b) => (this.tiles.has(a.k) - this.tiles.has(b.k)) || a.d - b.d);
    const t0 = performance.now(); let n = 0, forced = 0;
    for (const w of todo) {
      const resident = this.tiles.has(w.k);
      if (!resident && w.d < MUST_RANGE) { this._build(w.ix, w.iy, Math.min(w.lod, LOD.NEAR)); forced++; continue; }   // never a hole near a focus point
      if (n >= budget || performance.now() - t0 > msBudget) continue;
      this._build(w.ix, w.iy, w.lod); n++;
    }
    this._clock = (this._clock ?? 0) + 1;
    for (const [k, t] of this.tiles) { const w = want.get(k); t.group.visible = !!w; if (w) t.used = this._clock; }
    if (this.tiles.size > this.maxTiles) {      // evict least recently wanted
      const old = [...this.tiles].filter(([k]) => !want.has(k)).sort((a, b) => a[1].used - b[1].used);
      for (const [k, t] of old.slice(0, this.tiles.size - this.maxTiles)) this._drop(k, t);
    }
    this.overview.visible = true;
    this.stats.forced += forced; this.last = { wanted: want.size, resident: this.tiles.size, built: n, forced, pending: todo.length - n - forced };
    return this.last;
  }
  _drop(k, t) {
    this.scene.remove(t.group); t.off?.(); t.group.traverse((o) => { if (o.isMesh && o.geometry !== this.tieGeo) o.geometry.dispose(); if (o.isInstancedMesh) o.dispose(); });
    this.tiles.delete(k); this.stats.evicted++;
  }
  _build(ix, iy, lod) {
    const t0 = performance.now(), k = this._key(ix, iy), old = this.tiles.get(k); if (old) this._drop(k, old);
    const net = this.world.net, ox = (ix + 0.5) * TILE, oy = (iy + 0.5) * TILE, runs = this.index.runs(ix, iy);
    const step = LOD_STEP[lod] ?? 10, ballast = { pos: [], idx: [] }, rails = { pos: [], idx: [] }, ties = [];
    for (const r of runs) {
      const E = net.edges[r.edge], L = r.u1 - r.u0, n = Math.max(2, Math.ceil(L / step) + 1), pts = [];
      for (let i = 0; i < n; i++) { const p = E.geom.at(Math.min(E.length, Math.max(0, r.u0 + (i / (n - 1)) * L))); pts.push({ x: p.x, y: p.y, h: p.heading }); }
      ribbon(ballast, pts, BALLAST, ox, oy);
      for (const side of [-1, 1]) ribbon(rails, pts, railProfile(side * 0.7175), ox, oy);
      if (lod === LOD.FULL) for (let s = Math.ceil(r.u0 / 0.62) * 0.62; s < r.u1; s += 0.62) { const p = E.geom.at(Math.min(Math.max(s, 0), E.length)); ties.push(p.x - ox, p.y - oy, p.heading); }
    }
    const group = new THREE.Group(); group.name = `tile:${k}`;
    const mk = (g, mat, shadow) => { const geo = new THREE.BufferGeometry(); geo.setAttribute("position", new THREE.Float32BufferAttribute(g.pos, 3)); geo.setIndex(g.idx); geo.computeVertexNormals(); const m = new THREE.Mesh(geo, mat); m.receiveShadow = true; m.castShadow = shadow; group.add(m); return m; };
    if (ballast.pos.length) { mk(ballast, this.mats.ballast, false); mk(rails, this.mats.rail, false); }
    if (ties.length) {                                  // GPU instancing: one draw call for every tie of the tile
      const n = ties.length / 3, im = new THREE.InstancedMesh(this.tieGeo, this.mats.tie, n), M = new THREE.Matrix4(), q = new THREE.Quaternion(), up = new THREE.Vector3(0, 1, 0), v = new THREE.Vector3(), one = new THREE.Vector3(1, 1, 1);
      for (let i = 0; i < n; i++) { q.setFromAxisAngle(up, ties[i * 3 + 2]); v.set(ties[i * 3], -0.2, -ties[i * 3 + 1]); im.setMatrixAt(i, M.compose(v, q, one)); }
      im.receiveShadow = true; im.frustumCulled = true; group.add(im); this.stats.ties += n;
    }
    group.frustumCulled = true; this.scene.add(group);
    const off = this.F.anchor(group, ox, oy, 0);
    this.tiles.set(k, { group, lod, off, used: this._clock ?? 0 });
    this.stats.built++; this.stats.buildMs += performance.now() - t0;
  }
  dispose() { for (const [k, t] of [...this.tiles]) this._drop(k, t); this.scene.remove(this.overview); }
}

// ------------------------------------------------------------------ station environments
/** Loads a station's GLB at the level of detail its distance justifies and drops it when far. GLBs are cached by loadGLB (shared). */
export class StationLayer {
  constructor(scene, F, world) { this.scene = scene; this.F = F; this.world = world; this.items = []; }
  /** def: {id, cp, glb(lod)->path, surroundings?:path, matrix:[16], hx, hy (anchor world point), near, far, sur?:{x,y,heading,shiftU}} */
  add(def) { this.items.push({ def, state: null, lod: -1, holder: null, sur: null, loading: false }); return this.items.at(-1); }
  async _load(it, lod) {
    if (it.loading) return; it.loading = true;
    try {
      const d = it.def, mod = await loadGLB(d.glb(lod));
      if (!it.holder) { it.holder = new THREE.Group(); it.holder.name = `station:${d.id}`; this.scene.add(it.holder); it.off = this.F.anchor(it.holder, d.hx, d.hy, 0); }
      if (it.model) it.holder.remove(it.model);
      const wrap = new THREE.Group(), m = mod.clone(true); wrap.add(m); wrap.matrixAutoUpdate = false;
      const mt = d.matrix.slice(); mt[12] -= d.hx; mt[14] += d.hy; wrap.matrix.fromArray(mt);                 // model -> glTF world, relative to the anchor
      wrap.traverse((o) => { if (o.isMesh) { o.castShadow = lod < 2; o.receiveShadow = true; } });
      it.holder.add(wrap); it.model = wrap; it.lod = lod;
    } finally { it.loading = false; }
  }
  async _loadSur(it) {
    const d = it.def; if (!d.surroundings || it.sur || it.surLoading) return; it.surLoading = true;
    try {
      const g = await loadGLB(d.surroundings), inner = g.clone(true), sg = new THREE.Group();
      inner.position.x = -d.sur.shiftU; sg.add(inner); sg.rotation.y = d.sur.heading; sg.traverse((o) => { if (o.isMesh) o.receiveShadow = true; });
      if (!it.holder) { it.holder = new THREE.Group(); this.scene.add(it.holder); it.off = this.F.anchor(it.holder, d.hx, d.hy, 0); }
      // the anchor is the CP origin: the surroundings' frame origin (u = 0) sits there, rotated by the window heading
      sg.position.set(d.sur.x - d.hx, 0, -(d.sur.y - d.hy)); it.holder.add(sg); it.sur = sg; it.surInner = inner;
    } finally { it.surLoading = false; }
  }
  update(tx, ty) {
    for (const it of this.items) {
      const d = it.def, dist = Math.hypot(d.hx - tx, d.hy - ty), want = dist < d.near ? 0 : dist < d.far ? 2 : -1;
      if (want >= 0 && it.lod !== want) this._load(it, want);
      if (want < 0 && it.holder) it.holder.visible = false; else if (it.holder) it.holder.visible = true;
      if (dist < d.near * 1.3) this._loadSur(it); else if (it.sur) it.sur.visible = false;
      if (it.sur && dist < d.near * 1.3) it.sur.visible = true;
      it.near = dist < d.near * 1.3; it.distance = dist;
    }
  }
}

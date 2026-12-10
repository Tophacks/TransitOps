// Track streaming for the whole unified network. Requirements it is built around:
//   * the track is NEVER absent: a lightweight skeleton (instanced ballast, one draw call per 4 km chunk, whole network) is built once and
//     stays resident; detailed tiles are drawn on top of it and can come and go without ever opening a gap;
//   * distance-based LOD per 1 km tile - 0 skeleton only, 1 ballast + rails, 2 adds sleepers - with hysteresis;
//   * predictive loading: tiles under every train, along every train's planned path (scaled by the simulation speed) and ahead of the
//     moving camera are requested before they are on screen; camera flights and place changes preload their destination;
//   * a tile keeps drawing its current geometry until the replacement is built; the swap is a screen-door (dithered) cross-fade in which
//     the outgoing and incoming layers are exact complements, so there is no frame where either is missing or doubled;
//   * overlap: chord segments are cut from one polyline per (edge, lod) that does not depend on the tile, every segment is longer than its
//     chord by a pad, and a tile also instantiates the segments that merely straddle its border (12 m margin);
//   * rails, ballast and sleepers are GPU-instanced (a unit mesh + one matrix per segment / sleeper), shared geometry for all tiles.
import * as THREE from "three";
import { mergeGeometries } from "three/addons/utils/BufferGeometryUtils.js";
import { TILE, tileOf } from "../region/spatial.js";
import { EdgeCache, LOD_SPEC, tileSegments, tileSleepers, runsAround, nodeBridges, bridgeSegments, BALLAST_HALF, RAIL_OFFSET } from "./trackgeo.js";

export const SKELETON_CHUNK = 4;                         // tiles per skeleton chunk side
export const LOD_RADIUS = { full: 650, mid: 3400 };      // metres (camera / focus to tile square); downgrade happens 25 % further out
const FADE_S = 0.45, LINGER_S = 3, LOOK_HZ = 4;
const SKELETON_Y = -0.05;                                // the skeleton sits 5 cm under the detailed layers

// ---------------------------------------------------------------- shared unit geometry (one allocation for the whole network)
function quad(pos, nor, a, b, c, d, n) { for (const v of [a, b, c, a, c, d]) { pos.push(...v); nor.push(...n); } }
function ballastGeometry() {                               // unit length along +x, trapezoid section, top at -0.14, base at -0.5
  const pos = [], nor = [], t = BALLAST_HALF - 0.6, b = BALLAST_HALF, yt = -0.14, yb = -0.5, k = Math.hypot(0.36, 0.6), s = [0, 0.6 / k, 0.36 / k];
  quad(pos, nor, [-0.5, yt, -t], [-0.5, yt, t], [0.5, yt, t], [0.5, yt, -t], [0, 1, 0]);
  quad(pos, nor, [-0.5, yt, t], [-0.5, yb, b], [0.5, yb, b], [0.5, yt, t], s);
  quad(pos, nor, [0.5, yt, -t], [0.5, yb, -b], [-0.5, yb, -b], [-0.5, yt, -t], [0, s[1], -s[2]]);
  const g = new THREE.BufferGeometry(); g.setAttribute("position", new THREE.Float32BufferAttribute(pos, 3)); g.setAttribute("normal", new THREE.Float32BufferAttribute(nor, 3)); return g;
}
function railGeometry() {                                  // both rails of one track as one unit-length piece
  const one = (z) => new THREE.BoxGeometry(1, 0.16, 0.09).translate(0, -0.08, z);
  return mergeGeometries([one(-RAIL_OFFSET), one(RAIL_OFFSET)].map((g) => { g.deleteAttribute("uv"); return g; }));
}
const tieGeometry = () => { const g = new THREE.BoxGeometry(0.26, 0.17, 2.6); g.deleteAttribute("uv"); return g; };

// ---------------------------------------------------------------- dithered cross-fade material
// u.fade: 0..1 share of pixels shown; u.inv: 0 = the incoming layer (visible where noise < fade), 1 = the outgoing layer (the complement).
const NOISE = "float rnFadeNoise(vec2 p){ return fract(52.9829189 * fract(dot(p, vec2(0.06711056, 0.00583715)))); }";
function fadeMaterial(params, u) {
  const m = new THREE.MeshStandardMaterial(params);
  m.onBeforeCompile = (sh) => {
    sh.uniforms.uFade = u.fade; sh.uniforms.uInv = u.inv;
    sh.fragmentShader = sh.fragmentShader.replace("#include <common>", `#include <common>\nuniform float uFade; uniform float uInv;\n${NOISE}`)
      .replace("void main() {", "void main() {\n  { float n = rnFadeNoise(gl_FragCoord.xy); if (uInv > 0.5) { if (n < uFade) discard; } else if (n >= uFade) discard; }");
  };
  m.customProgramCacheKey = () => "railops-trackfade-v1";
  return m;
}
const MAT = {
  ballast: { color: 0x8b8a85, roughness: 1, side: THREE.DoubleSide },
  rail: { color: 0x9aa0a6, roughness: 0.35, metalness: 0.85, side: THREE.DoubleSide },
  tie: { color: 0x5d544c, roughness: 0.95 },
};

// ---------------------------------------------------------------- instance writers
/** Fill the matrices of an InstancedMesh from chord segments [cx, cy, yaw, len]: unit mesh stretched along its own x. */
function writeSegments(mesh, segs, ox, oy, y, pad) {
  const a = mesh.instanceMatrix.array, n = segs.length / 4;
  for (let i = 0; i < n; i++) {
    const cx = segs[4 * i], cy = segs[4 * i + 1], h = segs[4 * i + 2], len = segs[4 * i + 3] + pad, c = Math.cos(h), s = Math.sin(h), o = 16 * i;
    a[o] = c * len; a[o + 1] = 0; a[o + 2] = -s * len; a[o + 3] = 0; a[o + 4] = 0; a[o + 5] = 1; a[o + 6] = 0; a[o + 7] = 0;
    a[o + 8] = s; a[o + 9] = 0; a[o + 10] = c; a[o + 11] = 0; a[o + 12] = cx - ox; a[o + 13] = y; a[o + 14] = -(cy - oy); a[o + 15] = 1;
  }
  mesh.instanceMatrix.needsUpdate = true;
}
function writeSleepers(mesh, ties, ox, oy, y) {
  const a = mesh.instanceMatrix.array, n = ties.length / 3;
  for (let i = 0; i < n; i++) {
    const h = ties[3 * i + 2], c = Math.cos(h), s = Math.sin(h), o = 16 * i;
    a[o] = c; a[o + 1] = 0; a[o + 2] = -s; a[o + 3] = 0; a[o + 4] = 0; a[o + 5] = 1; a[o + 6] = 0; a[o + 7] = 0;
    a[o + 8] = s; a[o + 9] = 0; a[o + 10] = c; a[o + 11] = 0; a[o + 12] = ties[3 * i] - ox; a[o + 13] = y; a[o + 14] = -(ties[3 * i + 1] - oy); a[o + 15] = 1;
  }
  mesh.instanceMatrix.needsUpdate = true;
}
const instanced = (geo, mat, n, radius) => {
  const m = new THREE.InstancedMesh(geo, mat, Math.max(1, n)); m.count = n; m.receiveShadow = true; m.castShadow = false;
  m.boundingSphere = new THREE.Sphere(new THREE.Vector3(), radius); m.frustumCulled = true; return m;
};
const rectDist = (x, y, ix, iy) => { const dx = Math.max(ix * TILE - x, 0, x - (ix + 1) * TILE), dy = Math.max(iy * TILE - y, 0, y - (iy + 1) * TILE); return Math.hypot(dx, dy); };

export class TrackStreamer {
  constructor(scene, F, world, index, { maxTiles = 160, budgetMs = 5 } = {}) {
    this.scene = scene; this.F = F; this.world = world; this.index = index; this.maxTiles = maxTiles; this.budgetMs = budgetMs;
    this.cache = new EdgeCache(world.net);
    this.geo = { ballast: ballastGeometry(), rail: railGeometry(), tie: tieGeometry() };
    this.tiles = new Map(); this.hints = []; this.look = new Map(); this.clock = 0; this.lastFocus = null; this.fv = { x: 0, y: 0 };
    this.stats = { built: 0, builtByLod: [0, 0, 0], evicted: 0, faded: 0, buildMs: 0, buildMsMax: 0, ties: 0, instances: 0, synced: 0, queued: 0, deferred: 0, critical: 0, skeletonMs: 0, skeletonInstances: 0, skeletonChunks: 0, gaps: 0 };
    this.skel = new Map(); this._skeleton();
    this.overview = this._overview();
  }

  // ------------------------------------------------------------ skeleton: the whole network, always resident
  _skeleton() {
    const t0 = performance.now(), net = this.world.net, chunks = new Map(), S = SKELETON_CHUNK * TILE;
    this.bridges = nodeBridges(net); this.stats.bridges = this.bridges.length;
    const lists = [...Object.keys(net.edges).map((id) => this.cache.segments(id, 0)), bridgeSegments(this.bridges)];
    for (const segs of lists) {
      for (let i = 0; i < segs.length; i += 4) {
        const kx = Math.floor(segs[i] / S), ky = Math.floor(segs[i + 1] / S), k = `${kx},${ky}`;
        let c = chunks.get(k); if (!c) chunks.set(k, c = { kx, ky, a: [] });
        c.a.push(segs[i], segs[i + 1], segs[i + 2], segs[i + 3]);
      }
    }
    const mat = new THREE.MeshStandardMaterial({ color: 0x7d7c76, roughness: 1, side: THREE.DoubleSide, polygonOffset: true, polygonOffsetFactor: 2, polygonOffsetUnits: 2 });
    this.skelMat = mat;
    for (const [k, c] of chunks) {
      const ox = (c.kx + 0.5) * S, oy = (c.ky + 0.5) * S, segs = Float64Array.from(c.a), n = segs.length / 4;
      const group = new THREE.Group(); group.name = `skeleton:${k}`;
      const m = instanced(this.geo.ballast, mat, n, S * 0.75 + 100); writeSegments(m, segs, ox, oy, SKELETON_Y, LOD_SPEC[0].pad); group.add(m);
      this.scene.add(group); const off = this.F.anchor(group, ox, oy, 0);
      this.skel.set(k, { group, off, ox, oy, rects: rectsOf(segs, ox, oy, LOD_SPEC[0].pad) });
      this.stats.skeletonInstances += n;
    }
    this.stats.skeletonChunks = chunks.size; this.stats.skeletonMs = performance.now() - t0;
  }
  _overview() {                              // long-range locator for the main line (beyond the fog); thin, drawn above the skeleton
    const net = this.world.net, main = net.main; if (!main) return null;
    const L = main.length, o = [], cx = (main.at(0).x + main.at(L).x) / 2, cy = (main.at(0).y + main.at(L).y) / 2;
    for (let s = 0; s <= L; s += 80) { const p = main.at(s); o.push(p.x - cx, 1.5, -(p.y - cy)); }
    const g = new THREE.BufferGeometry(); g.setAttribute("position", new THREE.Float32BufferAttribute(o, 3));
    const line = new THREE.Line(g, new THREE.LineBasicMaterial({ color: 0xe9c46a, fog: false, transparent: true, opacity: 0.55 }));
    line.frustumCulled = false; line.renderOrder = 5; this.scene.add(line); this.F.anchor(line, cx, cy, 0);
    return line;
  }

  // ------------------------------------------------------------ interest: which tile wants which lod, and how urgently
  _lodFor(d, cur) {
    const grow = (l) => (cur >= l ? 1.25 : 1);
    return d < LOD_RADIUS.full * grow(2) ? 2 : d < LOD_RADIUS.mid * grow(1) ? 1 : 0;
  }
  /** Ask for geometry around a point for the next `ttl` seconds (camera flights, place changes). Highest priority after "under a train". */
  hint(x, y, { ttl = 6, r2 = 900, r1 = 3400 } = {}) {
    const h = this.hints.find((q) => Math.hypot(q.x - x, q.y - y) < 150 && q.r2 === r2 && q.r1 === r1);
    if (h) h.until = Math.max(h.until, this.clock + ttl); else this.hints.push({ x, y, r2, r1, until: this.clock + ttl });
  }
  _lookahead(tr) {
    const c = this.look.get(tr.id);
    if (c && this.clock - c.t < 1 / LOOK_HZ && c.n === tr.path) return c.pts;
    const net = this.world.net, pts = [], path = tr.path, v = tr.v ?? 0, dir = v < -0.2 ? -1 : 1;
    const reach = Math.min(15000, Math.max(1500, Math.max(Math.abs(v), 5) * Math.max(1, this.world.scale ?? 1) * 8)) + (tr.L ?? 0);
    let s = tr.s ?? 0;
    for (let d = -(tr.L ?? 0); d <= reach; d += 250) { const q = path.at(Math.min(path.length, Math.max(0, s + dir * d))); pts.push({ x: q.x, y: q.y, d }); if (dir * d + s > path.length && dir > 0) break; }
    if (dir > 0 && s + reach > path.length && path.steps?.length) {            // the planned path ends before the horizon: carry on over the graph (normal legs)
      let [e, dd] = path.steps.at(-1), left = s + reach - path.length;
      for (let k = 0; k < 40 && left > 0; k++) {
        const nx = net.nextEndsAny([e, dd > 0 ? "end" : "start"])[0]; if (!nx) break;
        e = nx[0]; dd = nx[1] === "start" ? 1 : -1; const E = net.edges[e];
        for (let u = 0; u <= E.length; u += 250) { const q = E.geom.at(dd > 0 ? u : E.length - u); pts.push({ x: q.x, y: q.y, d: reach - left + u }); }
        left -= E.length;
      }
    }
    this.look.set(tr.id, { t: this.clock, pts, n: tr.path }); return pts;
  }
  _interest(fx, fy, cam, pinned) {
    const want = new Map(), idx = this.index;
    const need = (ix, iy, lod, prio, d = 0) => {
      const k = `${ix},${iy}`; if (!idx.tiles.has(k)) return;
      let w = want.get(k); if (!w) want.set(k, w = { ix, iy, lod: 0, prio: 9, d: 1e12 });
      if (lod > w.lod) w.lod = lod; if (prio < w.prio) w.prio = prio; if (d < w.d) w.d = d;
    };
    // 1. distance from the camera and from what it looks at
    const seen = new Set();
    for (const [x, y] of [[fx, fy], [cam.x, cam.y]]) for (const [ix, iy] of idx.tilesNear(x, y, LOD_RADIUS.mid * 1.25 + TILE)) {
      const k = `${ix},${iy}`; if (seen.has(k)) continue; seen.add(k);
      const dF = rectDist(fx, fy, ix, iy), dC = Math.hypot(rectDist(cam.x, cam.y, ix, iy), cam.h), d = Math.min(dC, dF + 60);
      const cur = this.tiles.get(k)?.base?.lod ?? 0, l = this._lodFor(d, cur);
      if (l) need(ix, iy, l, d < 150 ? 0 : 3, dF);
    }
    // 2. camera that is moving: where it will be in 3 s
    const px = fx + this.fv.x * 3, py = fy + this.fv.y * 3;
    if (Math.hypot(this.fv.x, this.fv.y) > 2) for (const [ix, iy] of idx.tilesNear(px, py, LOD_RADIUS.mid)) { const d = rectDist(px, py, ix, iy); const l = d < LOD_RADIUS.full ? 2 : d < LOD_RADIUS.mid ? 1 : 0; if (l) need(ix, iy, l, 1, d); }
    // 3. hints (flights, place changes)
    this.hints = this.hints.filter((h) => h.until > this.clock);
    for (const h of this.hints) for (const [ix, iy] of idx.tilesNear(h.x, h.y, h.r1)) { const d = rectDist(h.x, h.y, ix, iy), l = d < h.r2 ? 2 : d < h.r1 ? 1 : 0; if (l) need(ix, iy, l, 0.5, d); }
    // 4. trains: under the whole body (always), and along the planned path as far as it can travel in ~8 real seconds
    for (const tr of this.world.trains.values()) {
      if (tr.phase === "gone" || !tr.path) continue;
      const front = tr.path.at(tr.s), near = pinned.has(tr.id) || Math.hypot(front.x - fx, front.y - fy) < 2500;
      for (const f of [0, 0.25, 0.5, 0.75, 1]) { const q = tr.path.at(Math.min(tr.path.length, Math.max(0, tr.s - f * tr.L))); const [ix, iy] = tileOf(q.x, q.y); need(ix, iy, near ? 2 : 1, 0, 0); }
      for (const q of this._lookahead(tr)) { const [ix, iy] = tileOf(q.x, q.y); need(ix, iy, near && q.d < 700 ? 2 : 1, q.d < 1500 ? 1 : 2, q.d); }
    }
    for (const id of this.look.keys()) if (!this.world.trains.has(id)) this.look.delete(id);
    return want;
  }

  // ------------------------------------------------------------ building layers
  _buildLayer(ix, iy, lod) {
    const t0 = performance.now(), runs = runsAround(this.index, ix, iy), ox = (ix + 0.5) * TILE, oy = (iy + 0.5) * TILE;
    const segs = tileSegments(this.cache, runs, ix, iy, lod), n = segs.length / 4, pad = LOD_SPEC[lod].pad, R = TILE * 0.8;
    const u = { fade: { value: 1 }, inv: { value: 0 } }, group = new THREE.Group(); group.name = `tile:${ix},${iy}:L${lod}`;
    const mats = [fadeMaterial(MAT.ballast, u), fadeMaterial(MAT.rail, u)]; if (lod === 2) mats.push(fadeMaterial(MAT.tie, u));
    const b = instanced(this.geo.ballast, mats[0], n, R); writeSegments(b, segs, ox, oy, 0, pad);
    const r = instanced(this.geo.rail, mats[1], n, R); writeSegments(r, segs, ox, oy, 0, pad);
    group.add(b, r); let nt = 0;
    if (lod === 2) { const ties = tileSleepers(this.cache, runs, ix, iy); nt = ties.length / 3; const tm = instanced(this.geo.tie, mats[2], nt, R); writeSleepers(tm, ties, ox, oy, -0.2); group.add(tm); this.stats.ties += nt; }
    this.scene.add(group); const off = this.F.anchor(group, ox, oy, 0);
    const ms = performance.now() - t0; this.stats.built++; this.stats.builtByLod[lod]++; this.stats.buildMs += ms; this.stats.buildMsMax = Math.max(this.stats.buildMsMax, ms); (this.recent ??= []).push(ms); if (this.recent.length > 256) this.recent.shift(); this.stats.instances += 2 * n + nt;
    return { lod, group, mats, u, off, n, rects: rectsOf(segs, ox, oy, pad), ox, oy };
  }
  _free(layer) {
    if (!layer) return;
    this.scene.remove(layer.group); layer.off?.();
    layer.group.traverse((o) => { if (o.isInstancedMesh) o.dispose(); }); for (const m of layer.mats) m.dispose();
  }
  _setFade(layer, f, inv) { layer.u.fade.value = f; layer.u.inv.value = inv; }
  /** Install a layer. `instant`: replace at once (first frame, camera cuts). Otherwise the layer fades in over the retained one (if any). */
  _install(tile, layer, instant) {
    if (instant) { this._free(tile.inc); this._free(tile.base); tile.base = layer; tile.inc = null; tile.out = false; this._setFade(layer, 1, 0); return; }
    tile.inc = layer; tile.out = false; tile.t = 0; this._setFade(layer, 0, 0);          // with no base the skeleton shows through the dither
    if (tile.base) this._setFade(tile.base, 0, 1);
  }
  _tile(ix, iy) { const k = `${ix},${iy}`; let t = this.tiles.get(k); if (!t) this.tiles.set(k, t = { key: k, ix, iy, base: null, inc: null, out: false, t: 0, needed: this.clock }); return t; }
  _advance(dt) {
    for (const [k, tile] of this.tiles) {
      if (!tile.inc && !tile.out) continue;
      tile.t = Math.min(1, tile.t + dt / FADE_S); const f = tile.t * tile.t * (3 - 2 * tile.t);
      if (tile.inc) this._setFade(tile.inc, f, 0);
      if (tile.base) this._setFade(tile.base, f, 1);
      if (tile.t >= 1) {
        if (tile.inc) { this._free(tile.base); tile.base = tile.inc; tile.inc = null; this._setFade(tile.base, 1, 0); }
        else if (tile.out) { this._free(tile.base); this.tiles.delete(k); }
        tile.out = false; this.stats.faded++;
      }
    }
  }

  // ------------------------------------------------------------ per frame
  /** fx, fy: view target (world); o.cam: {x, y, h} camera in world coordinates; o.dt: frame seconds; o.pinned: Set of train ids drawn in full. */
  update(fx, fy, o = {}) {
    const dt = o.dt ?? 1 / 60, cam = o.cam ?? { x: fx, y: fy, h: 100 }; this.clock += dt;
    if (this.lastFocus) { const jx = fx - this.lastFocus.x, jy = fy - this.lastFocus.y, j = Math.hypot(jx, jy); if (j < 3000) { const k = Math.min(1, dt * 4); this.fv.x += (jx / dt - this.fv.x) * k; this.fv.y += (jy / dt - this.fv.y) * k; } else this.fv.x = this.fv.y = 0; }
    this.lastFocus = { x: fx, y: fy };
    this._advance(dt);
    const want = this._interest(fx, fy, cam, o.pinned ?? new Set()), todo = [];
    for (const [k, w] of want) {
      const tile = this.tiles.get(k); if (tile) tile.needed = this.clock;
      const cur = tile?.inc ? tile.inc.lod : tile?.out ? 0 : tile?.base?.lod ?? 0;
      if (tile && (tile.inc || tile.out)) continue;                                      // a transition is running: let it finish
      if (w.lod !== cur) todo.push(w);
    }
    for (const [k, tile] of this.tiles) {                                                // no longer wanted at all: linger, then fade back to the skeleton
      if (!tile.base && !tile.inc && !tile.out) { this.tiles.delete(k); continue; }       // a request that never produced geometry
      if (want.has(k) || tile.inc || tile.out || !tile.base) continue;
      if (this.clock - tile.needed > LINGER_S) { tile.out = true; tile.t = 0; this._setFade(tile.base, 0, 1); }
    }
    todo.sort((a, b) => a.prio - b.prio || a.d - b.d); this.stats.queued = todo.length;
    const t0 = performance.now(); let built = 0, deferred = 0;
    for (const w of todo) {
      const tile = this._tile(w.ix, w.iy), critical = w.prio === 0 && !tile.base;
      if (built > 0 && !critical && performance.now() - t0 > this.budgetMs) { deferred++; continue; }
      if (critical) this.stats.critical++;
      this._swap(tile, w.lod); built++;
    }
    this.stats.deferred = deferred;
    this._trim(want);
    return { wanted: want.size, resident: this.tiles.size, queued: todo.length, built };
  }
  _swap(tile, lod) {
    if (lod === 0) { if (tile.base) { tile.out = true; tile.t = 0; this._setFade(tile.base, 0, 1); } return; }
    let layer; try { layer = this._buildLayer(tile.ix, tile.iy, lod); } catch (e) { console.error("track tile build failed; keeping the previous geometry", tile.key, e); return; }   // the old layer stays
    this._install(tile, layer, false);
  }
  _trim(want) {
    if (this.tiles.size <= this.maxTiles) return;
    const old = [...this.tiles].filter(([k, t]) => !want.has(k) && !t.inc && !t.out).sort((a, b) => a[1].needed - b[1].needed);
    for (const [k, t] of old.slice(0, this.tiles.size - this.maxTiles)) { this._free(t.base); this.tiles.delete(k); this.stats.evicted++; }
  }
  /** Build everything within reach of (x, y) now and show it at full opacity: the first frame and instant camera cuts. */
  sync(x, y, { r2 = 450, r1 = 1600 } = {}) {
    for (const [ix, iy] of this.index.tilesNear(x, y, r1)) {
      const d = rectDist(x, y, ix, iy), lod = d < r2 ? 2 : d < r1 ? 1 : 0; if (!lod) continue;
      const tile = this._tile(ix, iy), cur = Math.max(tile.base?.lod ?? 0, tile.inc?.lod ?? 0);
      if (cur >= lod && !tile.out) continue;
      const layer = this._buildLayer(ix, iy, lod); this._free(tile.inc); tile.inc = null; tile.out = false; this._free(tile.base); tile.base = layer; this._setFade(layer, 1, 0); tile.needed = this.clock; this.stats.synced++;
    }
  }

  /** 95th percentile of the last 256 layer builds (ms): the max alone is dominated by one-off GC / CPU contention spikes. */
  buildP95() { const a = [...(this.recent ?? [])].sort((x, y) => x - y); return a.length ? a[Math.min(a.length - 1, Math.floor(a.length * 0.95))] : 0; }

  // ------------------------------------------------------------ audit (tests, and the view's own diagnostics)
  /** What is drawn at a world point: skeleton coverage and the best detailed lod covering it (a layer that is fading out still counts). */
  probe(x, y) {
    const S = SKELETON_CHUNK * TILE, kx = Math.floor(x / S), ky = Math.floor(y / S), out = { skeleton: false, detail: 0, fade: 0 };
    // a skeleton segment belongs to the chunk of its midpoint, so a point near a chunk border may be drawn by the neighbour's segment
    const bx = (x - kx * S < 70 ? -1 : (kx + 1) * S - x < 70 ? 1 : 0), by = (y - ky * S < 70 ? -1 : (ky + 1) * S - y < 70 ? 1 : 0);
    const around = [[0, 0]]; if (bx) around.push([bx, 0]); if (by) around.push([0, by]); if (bx && by) around.push([bx, by]);
    for (const [dx, dy] of around) { const sk = this.skel.get(`${kx + dx},${ky + dy}`); if (sk && covers(sk.rects, x - sk.ox, y - sk.oy)) { out.skeleton = true; break; } }
    const tile = this.tiles.get(`${Math.floor(x / TILE)},${Math.floor(y / TILE)}`);
    if (tile) for (const L of [tile.base, tile.inc]) if (L && covers(L.rects, x - L.ox, y - L.oy)) { if (L.lod > out.detail) { out.detail = L.lod; out.fade = L.u.fade.value; } }
    return out;
  }
  dispose() {
    for (const t of this.tiles.values()) { this._free(t.base); this._free(t.inc); } this.tiles.clear();
    for (const c of this.skel.values()) { this.scene.remove(c.group); c.off?.(); c.group.traverse((o) => o.isInstancedMesh && o.dispose()); } this.skel.clear();
    for (const g of Object.values(this.geo)) g.dispose(); this.skelMat?.dispose(); if (this.overview) this.scene.remove(this.overview);
  }
}

// ---------------------------------------------------------------- probe rectangles (tile-local float32; only for audits)
function rectsOf(segs, ox, oy, pad) {
  const n = segs.length / 4, r = new Float32Array(n * 4);
  for (let i = 0; i < n; i++) { r[4 * i] = segs[4 * i] - ox; r[4 * i + 1] = segs[4 * i + 1] - oy; r[4 * i + 2] = segs[4 * i + 2]; r[4 * i + 3] = (segs[4 * i + 3] + pad) / 2; }
  return r;
}
function covers(r, x, y, half = BALLAST_HALF) {
  for (let i = 0; i < r.length; i += 4) {
    const dx = x - r[i], dy = y - r[i + 1]; if (Math.abs(dx) > r[i + 3] + half || Math.abs(dy) > r[i + 3] + half) continue;
    const c = Math.cos(r[i + 2]), s = Math.sin(r[i + 2]), along = dx * c + dy * s, lat = -dx * s + dy * c;
    if (Math.abs(along) <= r[i + 3] && Math.abs(lat) <= half) return true;
  }
  return false;
}

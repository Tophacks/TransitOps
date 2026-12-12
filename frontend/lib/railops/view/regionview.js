// RegionView: the single full-screen 3D scene for the whole line. A client of the persistent RegionRuntime: it never creates, resets or
// steps vehicles itself (the runtime advances time; this only draws and reports interaction). Disposing a view and creating another one
// (switching the rendered environment) therefore cannot touch the simulation.
//   streaming  - track tiles (3 LODs, LRU), station environments by distance, signals/switches near the view only
//   instancing - ties per tile, distant trains as one instanced mesh
//   interpolation - vehicles are drawn between the last two 10 Hz physics states
import * as THREE from "three";
import { OrbitControls } from "three/addons/controls/OrbitControls.js";
import { makeStage, makeRenderer, setEnvironment, assetHealth, loadGLB, buildSwitchOne, buildSignalOne, updateSwitchOne, updateSignalOne, disposeSwitchOne, disposeSignalOne } from "./env.js";
import { Actors } from "./actors.js";
import { Frame, Ground, TrackStreamer, StationLayer } from "./stream.js";
import { CrowdLayer } from "./crowdview.js";
import { StationEnvLayer } from "./stationview.js";
import { buildYardBuildings } from "./yardview.js";
import { ShunterLayer } from "./shunterview.js";
import { SpatialIndex } from "../region/spatial.js";
import { PLATFORM_CENTRE_U } from "../sim/geo.js";
import { actionFor, isTypingTarget, moveVector, moveSpeed, clampHeight, pushOutOfBox, lightingFor, hourOfWorld, planShots } from "./controls.js";
import { pickMime } from "./capture.js";

const ACCENT = 0x2dd4a8;
const HIT_MAT = new THREE.MeshBasicMaterial({ visible: false });
const HIT_GEO = { mast: new THREE.BoxGeometry(1.4, 6, 1.4), dwarf: new THREE.BoxGeometry(1.4, 2, 1.4), switch: new THREE.BoxGeometry(7, 1.6, 4.5) };   // shared pick volumes
// Resilience: how long to wait for the browser to restore a lost WebGL context before replacing the renderer outright; simulation
// budget per frame; adaptive quality levels (pixel ratio, sun shadows) stepped down when frames are slow and back up when they are fast.
const RESTORE_WAIT_MS = 2500, SIM_BUDGET_MS = 8;
export const QUALITY = [
  { name: "high", pixelRatio: 2, shadows: true, shadowSize: 2048 },
  { name: "medium", pixelRatio: 1.5, shadows: true, shadowSize: 1024 },
  { name: "low", pixelRatio: 1, shadows: false, shadowSize: 1024 },
  { name: "minimal", pixelRatio: 0.75, shadows: false, shadowSize: 512 },
];
/** Adaptive quality decision (pure): given the current level and recent frame interval (ms), the next level. */
export function nextQuality(level, frameMs, { slowMs = 30, fastMs = 17, fastFor = 0, fastNeeded = 3 } = {}) {
  if (frameMs > slowMs && level < QUALITY.length - 1) return level + 1;
  if (frameMs < fastMs && fastFor >= fastNeeded && level > 0) return level - 1;
  return level;
}
const LINESIDE_R = 1400, LINESIDE_KEEP = 300, LINESIDE_CELL = 500;     // build signals/switches inside R (m), free them beyond R + KEEP
const NEAR_TRAIN = 1300, FAR_TRAIN = 1800;                     // m from the view target: full GLB cars inside, instanced boxes outside
const RELEASE_TRAIN = 4500;                                    // a hidden full-detail train this far away is released (rebuilt from the shared GLBs if it comes back)
const LOOKAHEAD_S = 25, LOOKAHEAD_MIN = 600, LOOKAHEAD_MAX = 4000; // track preload ahead of a followed train: real seconds of travel, clamped (m)

/** Points along a train's own route ahead of its front (s grows in the direction of travel): where track must exist next. */
export function lookAheadPoints(tr, scale = 1, { seconds = LOOKAHEAD_S, min = LOOKAHEAD_MIN, max = LOOKAHEAD_MAX } = {}) {
  if (!tr?.path || tr.phase === "gone") return [];
  const reach = Math.min(max, Math.max(min, Math.abs(tr.v ?? 0) * Math.max(1, scale) * seconds)), L = tr.path.length, out = [];
  for (const f of [0.34, 0.67, 1]) { const s = Math.min(L, Math.max(0, tr.s + reach * f)); const p = tr.path.at(s); out.push({ x: p.x, y: p.y }); }
  return out;
}

class RegionActors extends Actors {
  constructor(scene, world, F, pickRoot) { super(scene, world, F, pickRoot); this.far = null; this.pinned = new Set(); }
  initFar(max = 64) {
    const g = new THREE.BoxGeometry(1, 1, 1), m = new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.6, metalness: 0.2 });
    this.far = new THREE.InstancedMesh(g, m, max * 6); this.far.count = 0; this.far.frustumCulled = false; this.far.instanceColor = new THREE.InstancedBufferAttribute(new Float32Array(max * 6 * 3), 3);
    this.far.boundingSphere = new THREE.Sphere(new THREE.Vector3(), 1e7); this.far.userData.pickInst = (id) => this.farMap[id] ?? null; this.farMap = [];
    this.scene.add(this.far); this.pickRoot.push(this.far);
  }
  /** One call per frame: trains near the view get full cars (door leaves animated), the rest are instanced boxes. alpha = interpolation fraction. */
  updateTrainsLOD(tx, ty, alpha) {
    const { world, F } = this, seen = new Set(), doorsMod = world.RA.modules.doors, M = new THREE.Matrix4(), q = new THREE.Quaternion(), up = new THREE.Vector3(0, 1, 0), sc = new THREE.Vector3(), pos = new THREE.Vector3(), col = new THREE.Color();
    let n = 0; this.farMap.length = 0; this.nearCount = 0;
    for (const tr of world.trains.values()) {
      if (tr.phase === "gone") continue;
      seen.add(tr.id);
      const poses = tr.carPosesAt(alpha), mid = poses[Math.floor(poses.length / 2)], dist = Math.hypot(mid.x - tx, mid.y - ty);
      let tv = this.trains.get(tr.id);
      const near = this.pinned.has(tr.id) || dist < (tv?.near ? FAR_TRAIN : NEAR_TRAIN);
      if (near) {
        if (!tv) { tv = this.makeTrain(tr); this.trains.set(tr.id, tv); }
        if (!tv.near) { tv.root.visible = true; for (const c of tv.cars) this.pickRoot.push(c.hit); tv.near = true; }
        this.nearCount++;
        for (let i = 0; i < poses.length; i++) {
          const p = poses[i], c = tv.cars[i];
          F.P(p.x, p.y, 0, c.g.position); c.g.rotation.y = p.yaw;
          if (c.leaves.length) for (const { n: node, lf, li, doors } of c.leaves) node.position.fromArray(doorsMod.doorTranslation(doors, lf, tr.doorPs?.[i]?.[li] ?? tr.doorP[i] ?? 0));
        }
      } else {
        if (tv?.near) { tv.root.visible = false; for (const c of tv.cars) { const k = this.pickRoot.indexOf(c.hit); if (k >= 0) this.pickRoot.splice(k, 1); } tv.near = false; }
        if (tv && dist > RELEASE_TRAIN) { this._releaseTrain(tr.id, tv); tv = null; }
        if (n + poses.length > this.far.instanceMatrix.count) this._needFar = n + poses.length;
        for (let i = 0; i < poses.length && n < this.far.instanceMatrix.count; i++, n++) {
          const p = poses[i], car = tr.cars[i];
          F.P(p.x, p.y, 2.0, pos); q.setFromAxisAngle(up, p.yaw); sc.set(car.length - 0.3, 3.8, 3.0);
          this.far.setMatrixAt(n, M.compose(pos, q, sc)); this.far.setColorAt(n, col.setHex(car.glb?.startsWith("go") ? (car.kind === "loco" ? 0x2f6b3b : 0x3d8b4f) : car.kind === "coach" ? 0xcfd6dd : 0x1d4e89)); this.farMap[n] = { kind: "car", train: tr.id, car: i };
        }
      }
    }
    this.far.count = n; this.far.instanceMatrix.needsUpdate = true; if (this.far.instanceColor) this.far.instanceColor.needsUpdate = true;
    for (const [id, tv] of this.trains) if (!seen.has(id)) this._releaseTrain(id, tv);
    if (this._needFar) { this._growFar(this._needFar); this._needFar = 0; }
  }
  /** Remove a train's full-detail model and free what it owns (pick boxes; car geometry and materials are shared with the GLB templates). */
  _releaseTrain(id, tv) {
    this.scene.remove(tv.root); for (const c of tv.cars) { const k = this.pickRoot.indexOf(c.hit); if (k >= 0) this.pickRoot.splice(k, 1); c.hit.geometry.dispose(); }
    this.trains.delete(id);
  }
  /** Distant trains are instanced boxes; the instance buffer grows (doubling) instead of silently not drawing trains past its capacity. */
  _growFar(need) {
    const old = this.far, cap = Math.max(need, old.instanceMatrix.count * 2), m = new THREE.InstancedMesh(old.geometry, old.material, cap);
    m.count = 0; m.frustumCulled = false; m.instanceColor = new THREE.InstancedBufferAttribute(new Float32Array(cap * 3), 3);
    m.boundingSphere = old.boundingSphere; m.userData.pickInst = old.userData.pickInst; m.position.copy(old.position);
    this.scene.remove(old); old.dispose(); this.scene.add(m); const k = this.pickRoot.indexOf(old); if (k >= 0) this.pickRoot[k] = m; else this.pickRoot.push(m);
    this.far = m; this.farGrowths = (this.farGrowths ?? 0) + 1;
  }
}

export class RegionView {
  constructor(host, rt, { onSelect, onAnchor, onReady, onHealth, onContext, onCommand, quality = "auto" } = {}) {
    this.host = host; this.rt = rt; this.world = rt.world; this.onSelect = onSelect ?? (() => {}); this.onAnchor = onAnchor ?? (() => {}); this.onReady = onReady; this.onHealth = onHealth ?? (() => {}); this.onContext = onContext ?? (() => {}); this.onCommand = onCommand ?? (() => {});
    // view health: everything here is about the picture; the simulation, clock and fleet live in the runtime and are never reset by it
    this.health = { frameErrors: 0, lastFrameError: null, gpuLost: false, contextLosses: 0, contextRestores: 0, rendererRebuilds: 0, quality: "high", qualityMode: quality, level: 0 };
    const ott = this.world.RA.data.ott.station;
    this.F = new Frame(ott.cp_origin[0], ott.cp_origin[1]);
    this.pickRoot = []; this.sel = null; this.following = null; this.disposed = false; this.keys = new Set(); this.fly = null; this.viewMode = "free"; this._blend = null; this._cine = null; this.tod = "day"; this._todT = 0; this.recording = null;
    Object.assign(this, makeStage(host));
    this.controls = new OrbitControls(this.camera, this.renderer.domElement);
    const c = this.controls; c.enableDamping = true; c.dampingFactor = 0.08; c.screenSpacePanning = false; c.maxPolarAngle = Math.PI / 2 - 0.015; c.minDistance = 3; c.maxDistance = 6000;
    c.mouseButtons = { LEFT: THREE.MOUSE.ROTATE, MIDDLE: THREE.MOUSE.ROTATE, RIGHT: THREE.MOUSE.PAN };   // left click selects (a drag also looks around, for trackpads); right-drag pans, middle-drag rotates; the wheel zooms
    c.zoomSpeed = 0.9; c.rotateSpeed = 0.8; c.panSpeed = 1.0; c.touches = { ONE: THREE.TOUCH.ROTATE, TWO: THREE.TOUCH.DOLLY_PAN };
    this.ray = new THREE.Raycaster(); this.ray.far = 9000;
    this.marker = this._makeMarker(); this.perfAcc = { frames: 0, ms: 0, worst: 0, last: 0 }; this.timing = []; this._bind(); this.resize();
    if (quality !== "auto") this.setQuality(quality);
  }

  // ---------------------------------------------------------------- resilience: GPU context, renderer replacement, adaptive quality
  _watchContext(el) {
    const H = this.health;
    this._on(el, "webglcontextlost", (e) => {
      e.preventDefault(); if (el !== this.renderer.domElement) return;           // allow the browser to restore it
      H.gpuLost = true; H.contextLosses++; H.lostAt = Date.now(); this._emitHealth("Graphics interrupted - restoring. The simulation keeps running.");
      clearTimeout(this._restoreTimer); this._restoreTimer = setTimeout(() => { if (H.gpuLost && !this.disposed && el === this.renderer.domElement) this._rebuildRenderer("context not restored"); }, RESTORE_WAIT_MS);
    });
    this._on(el, "webglcontextrestored", () => {
      if (el !== this.renderer.domElement) return;
      clearTimeout(this._restoreTimer); H.gpuLost = false; H.contextRestores++; this._afterGpuReset(); this._emitHealth("Graphics restored.");
    });
  }
  /** GPU-only state to recreate after a reset: render-target textures have no CPU copy (image-based lighting); everything else re-uploads. */
  _afterGpuReset() { setEnvironment(this.scene, this.renderer); for (const b of this.boardTex ?? []) b.tx.needsUpdate = true; this._applyQuality(); }
  /** Replace the renderer (new canvas, new context) when the browser does not restore the old one. The scene graph keeps its CPU data and
   *  is re-uploaded on the next render; the simulation is not touched. */
  _rebuildRenderer(reason = "") {
    const old = this.renderer, H = this.health, q = QUALITY[H.level];
    old.setAnimationLoop(null); try { old.dispose(); } catch { /* the old context is gone anyway */ } old.domElement.remove();
    const r = makeRenderer(this.host, { pixelRatio: Math.min(window.devicePixelRatio || 1, q.pixelRatio) }); this.renderer = r;
    this.controls.disconnect(); this.controls.domElement = r.domElement; this.controls.connect();
    this._bindCanvas(r.domElement); this.resize(); this._afterGpuReset();
    H.gpuLost = false; H.rendererRebuilds++; H.rebuildReason = reason; this.last = performance.now();
    r.setAnimationLoop((t) => this._frame(t)); this._emitHealth("Graphics restarted. The simulation kept running.");
  }
  _emitHealth(message) { try { this.onHealth({ ...this.health, message }); } catch { /* a UI callback must not break the view */ } }
  /** "auto" (adaptive) or a fixed level: "high" | "medium" | "low" | "minimal". View state only. */
  setQuality(mode) {
    const H = this.health; H.qualityMode = mode; const i = QUALITY.findIndex((q) => q.name === mode);
    if (i >= 0) H.level = i; this._applyQuality(); this._emitHealth();
  }
  _applyQuality() {
    const H = this.health, q = QUALITY[H.level], r = this.renderer; H.quality = q.name;
    const pr = Math.min(window.devicePixelRatio || 1, q.pixelRatio); if (r.getPixelRatio() !== pr) { r.setPixelRatio(pr); this.resize(); }
    this.sun.castShadow = q.shadows;                                             // changes the lights state: programs follow automatically
    if (this.sun.shadow.mapSize.x !== q.shadowSize) { this.sun.shadow.mapSize.set(q.shadowSize, q.shadowSize); this.sun.shadow.map?.dispose(); this.sun.shadow.map = null; }
  }
  _adaptQuality(frameIntervalMs) {
    const H = this.health; if (H.qualityMode !== "auto") return;
    const now = performance.now(); if (now - (this._qT ?? 0) < 2000) return; this._qT = now;
    this._fastFor = frameIntervalMs < 17 ? (this._fastFor ?? 0) + 1 : 0;
    const next = nextQuality(H.level, frameIntervalMs, { fastFor: this._fastFor });
    if (next !== H.level) { H.level = next; this._fastFor = 0; this._applyQuality(); this._emitHealth(); }
  }

  async init() {
    const { scene, world, F } = this;
    this.index = new SpatialIndex(world.net);
    this.ground = new Ground(scene);
    this.tracks = new TrackStreamer(scene, F, world, this.index);
    this.stations = new StationLayer(scene, F, world);
    this._stationDefs();
    this.yardBuildings = buildYardBuildings(scene, world, F); this.shunterLayer = new ShunterLayer(scene, world, F);
    this.stationEnv = world.D.stationEnv ? new StationEnvLayer(scene, F, world) : null;
    this.crowd = world.riders ? new CrowdLayer(scene, F, world) : null;
    this.switches = new Map(); this.signals = new Map();
    this.actors = new RegionActors(scene, world, F, this.pickRoot);
    await this.actors.load(); this.actors.initFar();
    await Promise.all([loadGLB("exports/glb/track/signal.generic-mast-3.lod2.glb").then((g) => (this.mastGLB = g)), loadGLB("exports/glb/track/signal.generic-dwarf-2.lod1.glb").then((g) => (this.dwarfGLB = g))]);
    this._homeCamera(); this.last = performance.now(); this.boardT = 0;
    const fr = this._focusWorld(); this.tracks.update(fr.x, fr.y, { budget: 6, cam: this._camWorld() });   // first frame is not empty
    this.renderer.setAnimationLoop((t) => this._frame(t));
    this.onReady?.();
  }
  _stationDefs() {
    const D = this.world.D, mk = (cp, id, glbBase, surGlb, shiftU) => {
      const st = D.cps[cp].station, [hx, hy] = st.cp_origin;
      return this.stations.add({ id, cp, hx, hy, matrix: st.gltf_matrix, glb: (lod) => st.glb.replace("{lod}", lod), surroundings: surGlb, sur: { x: hx, y: hy, heading: st.cp_heading, shiftU }, near: 520, far: 3200 });
    };
    this.ottStation = mk("OTT", "OTT", null, "exports/glb/surroundings/corridor.OTT.glb", PLATFORM_CENTRE_U);
    if (D.cps.FF?.station) mk("FF", "FF", null, "exports/glb/surroundings/corridor.FF.glb", 0);
    if (D.cps.SF?.station) mk("SF", "SF", null, "exports/glb/surroundings/corridor.SF.glb", 0);
  }

  // ---------------------------------------------------------------- camera / locations (view state only)
  _focusWorld() { const t = this.controls.target, F = this.F; return { x: t.x + F.ox, y: -t.z + F.oy }; }
  _camWorld() { const c = this.camera.position, F = this.F; return { x: c.x + F.ox, y: -c.z + F.oy }; }
  /** Track streaming focus besides the target: the camera's ground point and look-ahead along the followed train's route. */
  _streamFocus() {
    const tr = this.following ? this.world.trains.get(this.following) : null;
    return { cam: this._camWorld(), ahead: tr ? lookAheadPoints(tr, this.world.scale) : [], farRange: Math.min(this.camera.far, this.scene.fog.far + 400) };
  }
  _setFocusWorld(x, y, h = 0) { this.F.P(x, y, h, this.controls.target); }
  _homeCamera() { this.goTo({ x: this.world.geo.navToWorld(1000, 22)[0], y: this.world.geo.navToWorld(1000, 22)[1], heading: this.world.geo.heading }, { instant: true, dist: 95 }); }
  /** Move the camera to a place. The simulation is not touched: this is the whole of "changing location". */
  goTo(p, { instant = false, dist = 70 } = {}) {
    this.following = null; this.followObj = null;
    const h = (p.heading ?? 0) - Math.PI / 2, off = { x: Math.cos(h + 0.4) * dist, y: Math.sin(h + 0.4) * dist };
    const target = { x: p.x, y: p.y }, cam = { x: p.x + off.x, y: p.y + off.y };
    if (instant) { this._rebaseTo(p.x, p.y); this._setFocusWorld(target.x, target.y, 1.5); this.F.P(cam.x, cam.y, dist * 0.35 + 6, this.camera.position); this.controls.update(); return; }
    const f = this._focusWorld(), d = Math.hypot(p.x - f.x, p.y - f.y);
    this.fly = { from: f, to: target, cam, dist, t: 0, dur: Math.min(3.2, 0.9 + Math.sqrt(d) / 70), camFrom: null };
  }
  /** Camera presentation: "free" (orbit), "overhead" (looking down), "platform" (standing beside the track), "cab" (driver's eye of the followed
   *  train) or "cinematic" (automatic shots). Changes glide (the camera's offset decays), never jump. View state only. Returns { ok, reason }. */
  setViewMode(mode) {
    if (mode !== "cinematic" && this._cine) this.stopCinematic(false);
    if ((mode === "cab" || mode === "platform") && !this.following) {
      const car = this.sel?.kind === "car" ? this.sel.train : null;
      if (!car) return { ok: false, reason: "Select a train first (click it), then choose this view." };
      this.follow(car);
    }
    if (mode === "cinematic") return this.startCinematic();
    this._beginBlend(0.9); this.viewMode = mode; this._plat = null; const t = this.controls.target, c = this.camera.position;
    if (mode === "overhead") { c.set(t.x + 0.01, t.y + Math.max(120, c.distanceTo(t) * 1.4), t.z + 6); this.controls.minPolarAngle = 0; }
    else if (mode === "platform") { /* placed each frame beside the followed train */ }
    else if (mode === "free") { const d = Math.max(60, c.distanceTo(t)); c.set(t.x + d * 0.6, t.y + d * 0.35, t.z + d * 0.6); this.controls.minPolarAngle = 0; }
    this.controls.update(); return { ok: true };
  }
  _beginBlend(dur = 0.9) { this._blend = { t: 0, dur, pos: this.camera.position.clone(), tgt: this.controls.target.clone(), off: null, applied: null }; }
  /** Follow the selected train, or stop following. */
  toggleFollowSelected() {
    if (this.following) { this.unfollow(); return { ok: true, following: false }; }
    const car = this.sel?.kind === "car" ? this.sel.train : null; if (!car) return { ok: false, reason: "Select a train first (click it), then press F." };
    this.follow(car); return { ok: true, following: true };
  }
  /** Back to a known, sensible view: stop following and any cinematic, free camera, default field of view, over the current location. */
  resetCamera() {
    this.stopCinematic(false); this.unfollow(); this.viewMode = "free"; this._plat = null; this.controls.minPolarAngle = 0; this.setFov(50);
    const id = this.rt.focus?.id, p = this.rt.places.find((x) => x.id === id && x.x != null) ?? null;
    if (p) this.goTo(p, { dist: 90 }); else { const f = this._focusWorld(), nearest = this.rt.places.filter((x) => x.x != null && x.kind !== "loop").sort((a, b) => Math.hypot(a.x - f.x, a.y - f.y) - Math.hypot(b.x - f.x, b.y - f.y))[0]; if (nearest) this.goTo(nearest, { dist: 90 }); else this._homeCamera(); }
  }
  setFov(deg) { this.fov = Math.max(20, Math.min(90, Number(deg) || 50)); this.camera.fov = this.fov; this.camera.updateProjectionMatrix(); }
  flyTo(pos, dist = 40) { const f = this.F; this.goTo({ x: pos.x + f.ox, y: -pos.z + f.oy, heading: 0 }, { dist }); }
  follow(trainId) {                                                            // the previous train is released (it stayed pinned at full detail forever before)
    const prev = this.following; if (prev && prev !== trainId && !(this.sel?.kind === "car" && this.sel.train === prev)) this.actors.pinned.delete(prev);
    if (this.following !== trainId) this._beginBlend(0.9);
    this.following = trainId; this.fly = null; this.actors.pinned.add(trainId); this._plat = null;
  }
  unfollow() { if (this.following) this.actors.pinned.delete(this.following); this.following = null; this.followObj = null; }
  /** World position (x, y) of a yard object — { shunter } | { consist } | { track } — read from what the shunting layer is drawing, or null. */
  yardObjPos(t) {
    const L = this.shunterLayer, sh = this.world._shunting; if (!sh) return null;
    if (t.shunter) { const o = L?.objs.get(`S:${t.shunter}`); return o?.g.visible ? { x: o.x, y: o.y } : null; }
    if (t.consist) { const c = this.world.nfleet.consists.get(t.consist), vid = c?.vehicles?.[Math.floor((c.vehicles.length - 1) / 2)], o = vid ? L?.objs.get(`V:${vid}`) : null; return o?.g.visible ? { x: o.x, y: o.y } : null; }
    if (t.track) { const E = this.world.net.edges[t.track]; if (!E) return null; const p = E.geom.at(E.length * 0.5); return { x: p.x, y: p.y }; }
    return null;
  }
  /** Fly to a yard track, a consist's rake or a shunting locomotive and (for the last two) keep following it while it moves. View state only. */
  focusYard(t, { follow = true } = {}) {
    const p = this.yardObjPos(t); if (!p) return false;
    this.goTo({ x: p.x, y: p.y, heading: 0 }, { dist: 38 }); if (follow && !t.track) this.followObj = t; return true;
  }
  _followYardObj() {
    const p = this.yardObjPos(this.followObj); if (!p) { this.followObj = null; return; }
    const mid = this.F.P(p.x, p.y, 2), d = mid.sub(this.controls.target); this.controls.target.add(d); this.camera.position.add(d);
  }
  resize() { const w = this.host.clientWidth || innerWidth, h = this.host.clientHeight || innerHeight; this.renderer.setSize(w, h); this.camera.aspect = w / h; this.camera.updateProjectionMatrix(); }
  _rebaseTo(x, y) {
    const F = this.F, dx = x - F.ox, dy = y - F.oy; if (Math.hypot(dx, dy) < 1) return;
    // keep camera and target where they are in the world: shift their three.js coordinates by the origin change
    const sx = -dx, sz = dy; this.camera.position.x += sx; this.camera.position.z += sz; this.controls.target.x += sx; this.controls.target.z += sz;
    if (this.sel?.point) { this.sel.point.x += sx; this.sel.point.z += sz; }
    F.rebase(x, y);
  }

  // ---------------------------------------------------------------- selection / picking
  _makeMarker() {
    const ring = new THREE.Mesh(new THREE.RingGeometry(0.9, 1.05, 40).rotateX(-Math.PI / 2), new THREE.MeshBasicMaterial({ color: ACCENT, transparent: true, opacity: 0.95, depthTest: false, toneMapped: false }));
    ring.renderOrder = 20; ring.visible = false; this.scene.add(ring);
    this.box = new THREE.LineSegments(new THREE.EdgesGeometry(new THREE.BoxGeometry(1, 1, 1)), new THREE.LineBasicMaterial({ color: ACCENT, depthTest: false, transparent: true, opacity: 0.9, toneMapped: false }));
    this.box.renderOrder = 20; this.box.visible = false; this.scene.add(this.box); return ring;
  }
  select(target) { this.sel = target; if (target?.kind === "car") this.actors.pinned.add(target.train); this.onSelect(target); }
  clearSelection() { if (this.sel) { if (this.sel.kind === "car" && this.sel.train !== this.following) this.actors.pinned.delete(this.sel.train); this.select(null); } }
  _poseOf(sel, alpha) { const tr = this.world.trains.get(sel.train); if (!tr || tr.phase === "gone") return null; return tr.carPosesAt(alpha)[sel.car]; }
  _anchor(sel, out) {
    const A = this.actors, w = this.world;
    switch (sel.kind) {
      case "car": { const p = this._poseOf(sel, this._alpha); return p ? this.F.P(p.x, p.y, 4.6, out) : null; }
      case "signal": { const o = this.signals.get(sel.id); return o ? this.F.P(o.wx, o.wy, o.sig.kind === "mast" ? 5.4 : 1.7, out) : null; }
      case "switch": { const o = this.switches.get(sel.node); return o ? this.F.P(o.wx, o.wy, 1.4, out) : null; }
      case "staff": return A.staffAnchor(sel.id);
      case "equipment": return A.equipAnchor(sel.id);
      default: return sel.point ? out.copy(sel.point).setY(1.2) : null;
    }
  }
  _updateMarker() {
    const sel = this.sel; this.marker.visible = false; this.box.visible = false; if (!sel) return;
    if (sel.kind === "car") {
      const p = this._poseOf(sel, this._alpha); if (!p) { this.clearSelection(); return; }
      this.box.visible = true; this.F.P(p.x, p.y, 2.3, this.box.position); this.box.rotation.y = p.yaw; this.box.scale.set(this.world.cars[sel.car].length + 0.4, 4.7, 3.5);
    } else {
      const p = this._anchor(sel, new THREE.Vector3()); if (!p) { this.clearSelection(); return; }
      this.marker.visible = true; this.marker.position.set(p.x, sel.kind === "track" || sel.kind === "platform" ? 0.25 : 0.12, p.z);
      this.marker.scale.setScalar(sel.kind === "signal" ? 1.1 : sel.kind === "switch" ? 2.2 : sel.kind === "staff" ? 0.7 : sel.kind === "equipment" ? 1.1 : 1.6);
      if (sel.kind === "switch") { const o = this.switches.get(sel.node); if (o) this.marker.position.set(o.group.position.x, 0.12, o.group.position.z); }
    }
  }
  _bind() {
    this._on = (t, ty, f, o) => { t.addEventListener(ty, f, o); (this._offs ??= []).push(() => t.removeEventListener(ty, f, o)); };
    this._on(window, "resize", () => this.resize());
    const ARROWS = { ArrowUp: "KeyW", ArrowDown: "KeyS", ArrowLeft: "KeyA", ArrowRight: "KeyD" };
    this._on(window, "keydown", (e) => {
      if (ARROWS[e.code]) { if (isTypingTarget(e.target) || e.ctrlKey || e.metaKey || e.altKey) return; this.keys.add(ARROWS[e.code]); e.preventDefault(); return; }
      const a = actionFor(e); if (!a) return;
      if (a.action === "move" || a.action === "vertical") { this.keys.add(e.code); e.preventDefault(); return; }
      if (e.repeat && a.action !== "speed") return;
      e.preventDefault(); this.onCommand(a, e);
    });
    this._on(window, "keyup", (e) => { this.keys.delete(ARROWS[e.code] ?? e.code); });
    this._on(window, "blur", () => this.keys.clear());
    this._on(window, "click", (e) => { if (e.detail > 0 && e.target?.closest?.("button") && !e.target.closest(".roMenu")) setTimeout(() => e.target.closest("button")?.blur?.(), 0); });   // a mouse / touch click must not leave Space bound to that button
    this._bindCanvas(this.renderer.domElement);
  }
  _bindCanvas(el) {                                                            // per canvas: re-run when the renderer is replaced
    // left click selects; two quick taps in one place focus the camera; right click (or a touch held still) opens the operations menu;
    // dragging (left, middle or right) belongs to the camera controls and never selects or opens a menu
    let down = null, lastTap = null, hold = null;
    const dist = (e) => Math.hypot(e.clientX - down.x, e.clientY - down.y);
    this._on(el, "pointerdown", (e) => {
      down = { x: e.clientX, y: e.clientY, t: e.timeStamp, b: e.button, touch: e.pointerType === "touch", moved: false, long: false }; this.fly = null; this.followObj = null;
      if (this._cine) this.stopCinematic(); clearTimeout(hold);
      if (down.touch && e.isPrimary) { const at = { clientX: e.clientX, clientY: e.clientY }; hold = setTimeout(() => { if (down && !down.moved) { down.long = true; this._context(at); } }, 550); }
    });
    this._on(el, "pointermove", (e) => { if (down && !down.moved && dist(e) > (down.touch ? 10 : 5)) { down.moved = true; clearTimeout(hold); } if (!e.buttons) this._hover(e); });
    this._on(el, "pointercancel", () => { clearTimeout(hold); down = null; });
    this._on(el, "pointerup", (e) => {
      clearTimeout(hold); if (!down) return; const d = dist(e), quick = e.timeStamp - down.t < 600, tap = d < (down.touch ? 10 : 5) && quick && !down.long, now = e.timeStamp, b = down.b; down = null;     // event time, not handling time: a slow frame must not turn a click into a long press
      if (!tap) return;
      if (b === 2) { this._context(e); return; }
      if (b !== 0) return;
      if (lastTap && now - lastTap.t < 380 && Math.hypot(e.clientX - lastTap.x, e.clientY - lastTap.y) < 24) { lastTap = null; this._focusAt(e); return; }
      lastTap = { x: e.clientX, y: e.clientY, t: now }; this._click(e);
    });
    this._on(el, "contextmenu", (e) => e.preventDefault());
    this._watchContext(el);
  }
  _ndc(e) { const r = this.renderer.domElement.getBoundingClientRect(); return new THREE.Vector2(((e.clientX - r.left) / r.width) * 2 - 1, -((e.clientY - r.top) / r.height) * 2 + 1); }
  _hit() { const hs = this.ray.intersectObjects(this.pickRoot, false); return hs[0] ?? null; }
  _pickData(hit) { const o = hit.object; if (o.userData.pickInst) return o.userData.pickInst(hit.instanceId); return o.userData.pick; }
  _hover(e) { const now = performance.now(); if (now - (this._hv ?? 0) < 90) return; this._hv = now; this.ray.setFromCamera(this._ndc(e), this.camera); const h = this._hit(); this.renderer.domElement.style.cursor = h && this._pickData(h) ? "pointer" : ""; }
  /** What is under the pointer: a train car, signal, switch, platform, track, or a station / yard area; null over open ground. Does not select. */
  _pickAt(e) {
    this.ray.setFromCamera(this._ndc(e), this.camera);
    const hit = this._hit(), d = hit && this._pickData(hit);
    if (d) return { ...d, point: hit.point.clone() };
    const pl = new THREE.Plane(new THREE.Vector3(0, 1, 0), 0.0), pt = new THREE.Vector3();
    if (!this.ray.ray.intersectPlane(pl, pt)) return null;
    const g = this._groundAt(pt.x + this.F.ox, -pt.z + this.F.oy, pt); if (g) return g;
    const place = this._placeNear(pt.x + this.F.ox, -pt.z + this.F.oy); return place ? { kind: "place", id: place.id, place, point: pt.clone() } : { kind: "ground", point: pt.clone() };
  }
  /** The station, hub or yard whose area contains a world point (stations 300 m, yards 170 m), nearest first. */
  _placeNear(wx, wy, extra = 0) {
    let best = null, bd = Infinity;
    for (const p of this.rt.places) { if (p.x == null || !["station", "hub", "yard", "boundary"].includes(p.kind)) continue; const r = (p.kind === "yard" ? 170 : 300) + extra, d = Math.hypot(p.x - wx, p.y - wy); if (d < r && d < bd) { best = p; bd = d; } }
    return best;
  }
  _click(e) {
    const t = this._pickAt(e);
    if (t && t.kind !== "ground") this.select(this._withPlace(t)); else this.clearSelection();
  }
  _withPlace(t) { if (t.kind === "platform" || t.kind === "track") { const w = this._pointWorld(t.point); const p = w && this._placeNear(w.x, w.y); if (p) return { ...t, place: p }; } return t; }
  _pointWorld(pt) { return pt ? { x: pt.x + this.F.ox, y: -pt.z + this.F.oy } : null; }
  /** Right click / long press: select what is there (if anything) and ask the interface for its operations menu at the pointer. */
  _context(e) {
    const t = this._pickAt(e), r = this.renderer.domElement.getBoundingClientRect();
    if (t && t.kind !== "ground") this.select(this._withPlace(t));
    this.onContext(t ? this._withPlace(t) : null, { x: e.clientX - r.left, y: e.clientY - r.top });
  }
  /** Double click / double tap: bring the camera to it (and follow, for a train). */
  _focusAt(e) {
    const t = this._pickAt(e); if (!t) return;
    if (t.kind === "car") { this.select(t); this.follow(t.train); this.viewMode = this.viewMode === "cab" || this.viewMode === "platform" ? this.viewMode : "free"; this.flyToNear(t.train); return; }
    const w = this._pointWorld(t.point); if (!w) return;
    if (t.kind !== "ground") this.select(this._withPlace(t));
    this.unfollow(); this.goTo({ x: t.place?.x ?? w.x, y: t.place?.y ?? w.y, heading: t.place?.heading ?? 0 }, { dist: t.kind === "place" ? 90 : 45 });
  }
  /** Bring a followed train's current offset to a comfortable chase distance, smoothly. */
  flyToNear() { const t = this.controls.target, c = this.camera.position, d = c.distanceTo(t); if (d > 140 || d < 12) { const k = 55 / Math.max(1, d); this._beginBlend(1.0); c.set(t.x + (c.x - t.x) * k, t.y + 14, t.z + (c.z - t.z) * k); this.controls.update(); } }
  _groundAt(wx, wy, pt) {
    const w = this.world, g = w.geo, [u, v] = g.worldToNav(wx, wy);
    if (Math.hypot(wx - g.origin[0], wy - g.origin[1]) < 1500) for (const p of w.RA.data.nav.platforms) if (u >= p.x0 && u <= p.x1 && v >= p.y_lo && v <= p.y_hi) return { kind: "platform", id: p.id, u, v, point: pt.clone() };
    const best = this.index.nearest(wx, wy, 4.5);
    if (best) { const e = w.net.edges[best.edge]; return { kind: "track", edge: best.edge, track: e.track ?? (best.edge.startsWith("OTT.APP") ? "approach" : "line"), cp: e.cp, x: best.x, y: best.y, u, v, point: pt.clone() }; }
    return null;
  }

  // ---------------------------------------------------------------- lineside objects near the view (signals, turnouts)
  // Positions are static: computed once and bucketed in a coarse grid, so a frame only looks at nearby cells (not ~1,400 objects).
  // Objects are built inside R and removed and freed beyond R + LINESIDE_KEEP: an extended session no longer accumulates every
  // signal and switch it has passed (they grew without bound before).
  _linesideIndex() {
    const w = this.world, C = LINESIDE_CELL, grid = new Map(), put = (o) => { const k = `${Math.floor(o.x / C)},${Math.floor(o.y / C)}`; (grid.get(k) ?? grid.set(k, []).get(k)).push(o); };
    for (const sg of w.signals) { const p = w.signalPose(sg); put({ kind: "signal", id: sg.id, sg, x: p.x, y: p.y }); }
    for (const sw of Object.values(w.net.switches)) { const E = w.net.edges[sw.toe[0]]; if (!E) continue; const p = E.geom.at(sw.toe[1] === "end" ? E.length : 0); put({ kind: "switch", id: sw.node, sw, x: p.x, y: p.y }); }
    return (this._lsGrid = grid);
  }
  _lineside(tx, ty) {
    const w = this.world, R = LINESIDE_R, Y = new THREE.Vector3(0, 1, 0), C = LINESIDE_CELL, grid = this._lsGrid ?? this._linesideIndex();
    const moved = !this._lsAt || Math.hypot(tx - this._lsAt.x, ty - this._lsAt.y) > 40 || (this._lsN = (this._lsN ?? 0) + 1) % 30 === 0;
    if (moved) {
      this._lsAt = { x: tx, y: ty };
      const r = Math.ceil(R / C), cx = Math.floor(tx / C), cy = Math.floor(ty / C);
      for (let i = cx - r; i <= cx + r; i++) for (let j = cy - r; j <= cy + r; j++) for (const it of grid.get(`${i},${j}`) ?? []) {
        if (Math.hypot(it.x - tx, it.y - ty) >= R) continue;
        if (it.kind === "signal" && !this.signals.has(it.id)) {
          const sg = it.sg, o = buildSignalOne(this.scene, w, this.F, sg, sg.kind === "mast" ? this.mastGLB : this.dwarfGLB); this.signals.set(sg.id, o);
          const hh = sg.kind === "mast" ? 6 : 2, h = new THREE.Mesh(sg.kind === "mast" ? HIT_GEO.mast : HIT_GEO.dwarf, HIT_MAT); h.userData.pick = { kind: "signal", id: sg.id };
          this.scene.add(h); this.pickRoot.push(h); o.hit = h; o.unHit = this.F.anchor(h, it.x, it.y, hh / 2);
        } else if (it.kind === "switch" && !this.switches.has(it.id)) {
          const o = buildSwitchOne(this.scene, w, this.F, it.sw); this.switches.set(it.id, o);
          const h = new THREE.Mesh(HIT_GEO.switch, HIT_MAT); h.rotation.y = o.fwd; h.userData.pick = { kind: "switch", node: it.id };
          const off = new THREE.Vector3(3, 0, 0).applyAxisAngle(Y, o.fwd); this.scene.add(h); this.pickRoot.push(h); o.hit = h;
          o.unHit = this.F.anchor(h, it.x + off.x, it.y - off.z, 0.6);
        }
      }
      const keep = R + LINESIDE_KEEP, sel = this.sel;
      const drop = (map, o, id, dispose) => { this.scene.remove(o.hit); o.unHit?.(); const k = this.pickRoot.indexOf(o.hit); if (k >= 0) this.pickRoot.splice(k, 1); dispose(this.scene, o); map.delete(id); };
      for (const [id, o] of this.signals) if (Math.hypot(o.wx - tx, o.wy - ty) > keep && !(sel?.kind === "signal" && sel.id === id)) drop(this.signals, o, id, disposeSignalOne);
      for (const [id, o] of this.switches) if (Math.hypot(o.wx - tx, o.wy - ty) > keep && !(sel?.kind === "switch" && sel.node === id)) drop(this.switches, o, id, disposeSwitchOne);
    }
    for (const o of this.signals.values()) { const near = Math.hypot(o.wx - tx, o.wy - ty) < R; o.group.visible = near; o.hit.visible = near; if (near) updateSignalOne(o, w); }
    for (const o of this.switches.values()) { const near = Math.hypot(o.wx - tx, o.wy - ty) < R; o.group.visible = near; o.hit.visible = near; if (near) updateSwitchOne(o, w); }
  }

  // ---------------------------------------------------------------- live boards (Ottawa concourse screens)
  _boards() {
    const it = this.ottStation, inner = it.surInner; if (!inner || this.boardTex) return;
    const san = (n) => THREE.PropertyBinding.sanitizeNodeName(n), ids = this.world.RA.data.nav.devices.filter((d) => d.kind === "departure_board" || d.kind === "platform_display");
    this.boardTex = []; this.deviceNodes = new Map();
    inner.traverse((o) => {
      if (o.name) this.deviceNodes.set(o.name, o);
      if (!o.isMesh) return;
      for (const d of ids) if (o.name === san(`${d.id}/EQ_screen`) || o.name === san(`${d.id}/EQ_screen_back`) || o.name === san(`${d.id}/EQ_screen_front`)) {
        let t = this.boardTex.find((x) => x.dev === d);
        if (!t) { const c = document.createElement("canvas"); c.width = d.kind === "departure_board" ? 640 : 320; c.height = d.kind === "departure_board" ? 300 : 110; const tx = new THREE.CanvasTexture(c); tx.colorSpace = THREE.SRGBColorSpace; t = { dev: d, c, tx, g: c.getContext("2d") }; this.boardTex.push(t); }
        o.material = new THREE.MeshBasicMaterial({ map: t.tx, toneMapped: false });
      }
    });
  }
  _drawBoards() {
    const w = this.world, rows = [...w.trains.values()].filter((t) => t.phase !== "gone" && (t.stage === "at_stop" || t.stage === "wait_depart" || t.stage === "approach")).slice(0, 7);
    const plat = (t) => (t.stopTrack ? `PLAT ${t.stopTrack}` : "—"), st = (t) => (t.stage === "at_stop" ? (w.visits.get(t.id)?.doorsOpen ? "BOARDING" : "CLOSING") : t.stage === "wait_depart" ? "READY" : "ARRIVING");
    for (const b of this.boardTex ?? []) {
      const { g, c } = b; g.fillStyle = "#0b0f14"; g.fillRect(0, 0, c.width, c.height); g.fillStyle = "#ffcc33"; g.font = `bold ${c.height > 200 ? 26 : 22}px monospace`;
      if (b.dev.kind === "departure_board") {
        g.fillText("OTTAWA  DEPARTURES", 14, 36); g.font = "bold 24px monospace";
        rows.forEach((t, i) => { g.fillStyle = "#e8eef5"; g.fillText(`${String(t.label).padEnd(5)} ${(t.trip?.dest === "OTT" ? "ARRIVING" : "BROCKVILLE")}`.slice(0, 20), 14, 76 + i * 30); g.fillStyle = "#ffcc33"; g.fillText(plat(t), 372, 76 + i * 30); g.fillStyle = st(t) === "BOARDING" ? "#2dff6a" : "#ffcc33"; g.fillText(st(t), 490, 76 + i * 30); });
      } else {
        const tr = b.dev.tracks ?? [], here = [...w.trains.values()].find((t) => tr.includes(t.stopTrack) && (t.stage === "at_stop" || t.stage === "wait_depart"));
        g.fillText(`Platform ${tr.join("/")}`, 10, 34); g.fillStyle = "#e8eef5"; g.font = "bold 24px monospace"; g.fillText(here ? `${here.label} ${st(here)}` : "—", 10, 80);
      }
      b.tx.needsUpdate = true;
    }
  }

  // ---------------------------------------------------------------- frame
  /** One frame. Any exception is caught and reported: three.js stops scheduling frames when the loop callback throws, which used to
   *  freeze (or, after a context loss, black out) the view for good. */
  _frame(now) {
    if (this.disposed) return;
    try { this._frameBody(now); }
    catch (e) {
      const H = this.health; H.frameErrors++; H.lastFrameError = { at: Date.now(), message: String(e?.message ?? e).slice(0, 200) };
      if (H.frameErrors <= 3 || H.frameErrors % 300 === 0) { console.error("RailOps frame failed (the view carries on)", e); this._emitHealth("A rendering error occurred; the view recovered."); }
    }
  }
  _frameBody(now) {
    const t0 = performance.now(), dt = Math.min(0.1, Math.max(0, (now - this.last) / 1000)); this.last = now;
    const rt = this.rt, w = this.world;
    rt.step(dt, { budgetMs: SIM_BUDGET_MS });                   // the runtime owns time; a view only asks it to advance (time-boxed: never stalls the picture)
    this._alpha = Math.min(0.999, w.acc / w.dt);
    this._unblend();
    this._keyboard(dt);
    if (this._cine) this._cineStep(dt); else if (this.following) this._followCam(); else if (this.fly) this._flyStep(dt); else if (this.followObj) this._followYardObj();
    this.controls.update();
    this._reblend(dt); this._collide();
    let tw = this._focusWorld();
    if (Math.hypot(tw.x - this.F.ox, tw.y - this.F.oy) > 2500) { this._rebaseTo(tw.x, tw.y); tw = this._focusWorld(); }
    const A = this.actors;
    A.updateTrainsLOD(tw.x, tw.y, this._alpha);
    this.tracks.update(tw.x, tw.y, this._streamFocus()); this.stations.update(tw.x, tw.y); this.shunterLayer?.update(); this.stationEnv?.update(tw.x, tw.y); this.crowd?.update(tw.x, tw.y, dt); this._lineside(tw.x, tw.y);
    const ottNear = this.ottStation.near;
    if (ottNear) { if (!this.boardTex && this.ottStation.surInner) this._boards(); A.updatePeople(dt); A.updateStaff(); A.syncEquipment({ deviceNodes: this.deviceNodes ?? new Map() }); this.boardT += dt; if (this.boardT > 1) { this.boardT = 0; this._drawBoards(); } }
    this.ground.follow(this.F, tw.x, tw.y);
    const tgt = this.controls.target, h = Math.max(1, this.camera.position.y);
    this.scene.fog.far = Math.min(9000, Math.max(1700, h * 5)); this.scene.fog.near = Math.min(900, 260 + h * 0.6);
    if (this.tod !== "day" && (this._todT -= dt) <= 0) { this._todT = 0.5; this._applyLighting(this.tod === "sim" ? hourOfWorld(w.t) : this.tod); }
    const sd = this._sunDir ?? [0.55, 0.85, 0.4]; this.sun.position.set(tgt.x + sd[0] * 130, tgt.y + sd[1] * 130, tgt.z + sd[2] * 130); this.sun.target.position.copy(tgt); this.sun.target.updateMatrixWorld();
    this.sky.position.copy(this.camera.position);
    this._updateMarker();
    if (!this.health.gpuLost) this.renderer.render(this.scene, this.camera);
    if (this.sel) { const p = this._anchor(this.sel, this._v ??= new THREE.Vector3()); if (p) { const q = p.clone().project(this.camera); this.onAnchor(this.sel, { x: (q.x * 0.5 + 0.5) * this.host.clientWidth, y: (-q.y * 0.5 + 0.5) * this.host.clientHeight, visible: q.z < 1 && Math.abs(q.x) < 1.2 && Math.abs(q.y) < 1.2 }); } }
    const ms = performance.now() - t0, a = this.perfAcc; a.frames++; a.ms += ms; a.worst = Math.max(a.worst, ms); a.last = ms; a.interval = (a.interval ?? 0) * 0.9 + dt * 1000 * 0.1;
    this._adaptQuality(a.interval);
  }
  _flyStep(dt) {
    const f = this.fly; f.t = Math.min(1, f.t + dt / f.dur); const k = f.t * f.t * (3 - 2 * f.t);
    const x = f.from.x + (f.to.x - f.from.x) * k, y = f.from.y + (f.to.y - f.from.y) * k, lift = Math.sin(Math.PI * k) * Math.min(900, Math.hypot(f.to.x - f.from.x, f.to.y - f.from.y) * 0.08);
    if (!f.camFrom) { const t = this.controls.target, c = this.camera.position; f.camFrom = { dx: c.x - t.x, dy: c.y - t.y, dz: c.z - t.z }; }
    // keep the viewing offset, ease towards the destination's offset
    const heading = Math.atan2(f.cam.y - f.to.y, f.cam.x - f.to.x), dest = { dx: Math.cos(heading) * f.dist, dz: -Math.sin(heading) * f.dist, dy: f.dist * 0.35 + 6 };
    const from = f.camFrom; this._setFocusWorld(x, y, 1.5);
    const t = this.controls.target; this.camera.position.set(t.x + from.dx + (dest.dx - from.dx) * k, t.y + from.dy + (dest.dy - from.dy) * k + lift, t.z + from.dz + (dest.dz - from.dz) * k);
    if (f.t >= 1) this.fly = null;
  }
  _followCam() {
    const tr = this.world.trains.get(this.following); if (!tr || tr.phase === "gone") { this.unfollow(); return; }
    const poses = tr.carPosesAt(this._alpha);
    if (this.viewMode === "cab") {                                           // driver's eye: front of the leading car, looking along the track
      const lead = tr.facing > 0 ? poses[0] : poses[poses.length - 1], dir = tr.facing > 0 ? 1 : -1, yaw = lead.yaw + (dir > 0 ? 0 : Math.PI);
      const p = this.F.P(lead.x + Math.cos(yaw) * 10, lead.y + Math.sin(yaw) * 10, 3.4), q = this.F.P(lead.x + Math.cos(yaw) * 80, lead.y + Math.sin(yaw) * 80, 3);
      this.camera.position.copy(p); this.controls.target.copy(q); return;
    }
    const a = poses[0], b = poses[poses.length - 1], mid = this.F.P((a.x + b.x) / 2, (a.y + b.y) / 2, 2);
    if (this.viewMode === "platform") {                                      // a person standing beside the track: fixed spot, the train passes
      const yaw = poses[Math.floor(poses.length / 2)].yaw, mx = (a.x + b.x) / 2, my = (a.y + b.y) / 2, fx = Math.cos(yaw), fy = Math.sin(yaw);
      const along = this._plat ? (mx - this._plat.x) * fx + (my - this._plat.y) * fy : -999;
      if (!this._plat || along > 90 || along < -260) { const dirS = tr.facing >= 0 ? 1 : -1, ahead = 70 + Math.min(120, Math.abs(tr.v ?? 0) * 6); this._plat = { x: mx + fx * dirS * ahead - fy * 8.5, y: my + fy * dirS * ahead + fx * 8.5 }; }
      this.F.P(this._plat.x, this._plat.y, 1.7, this.camera.position); this.controls.target.copy(mid).setY(2.2); return;
    }
    const d = mid.sub(this.controls.target); this.controls.target.add(d); this.camera.position.add(d);
  }
  // ---------------------------------------------------------------- glides: a camera change leaves an offset that decays to nothing, so the new view is reached without a jump even while the subject moves
  _unblend() { const b = this._blend; if (b?.applied) { this.camera.position.sub(b.applied.pos); this.controls.target.sub(b.applied.tgt); b.applied = null; } }
  _reblend(dt) {
    const b = this._blend; if (!b) return;
    if (!b.off) b.off = { pos: b.pos.clone().sub(this.camera.position), tgt: b.tgt.clone().sub(this.controls.target) };      // old pose minus the new pose, measured on the first frame
    b.t = Math.min(1, b.t + dt / b.dur); const k = 1 - b.t * b.t * (3 - 2 * b.t);
    b.applied = { pos: b.off.pos.clone().multiplyScalar(k), tgt: b.off.tgt.clone().multiplyScalar(k) };
    this.camera.position.add(b.applied.pos); this.controls.target.add(b.applied.tgt);
    if (b.t >= 1) { this.camera.position.sub(b.applied.pos); this.controls.target.sub(b.applied.tgt); this._blend = null; }
  }
  /** Camera never goes through the ground or a nearby car (lifted over the roof instead). The cab view sits inside its own train on purpose. */
  _collide() {
    const c = this.camera.position; c.y = clampHeight(c.y);
    if (this.viewMode === "cab" || !this.actors.nearCount) return;
    const alpha = this._alpha ?? 0, v = this._cv ??= new THREE.Vector3();
    for (const tr of this.world.trains.values()) {
      const tv = this.actors.trains.get(tr.id); if (tr.phase === "gone" || !tv?.near) continue;
      const poses = tr.carPosesAt(alpha);
      for (let i = 0; i < poses.length; i++) {
        const p = poses[i]; this.F.P(p.x, p.y, 0, v); const dx = c.x - v.x, dz = c.z - v.z; if (Math.abs(dx) > 40 || Math.abs(dz) > 40) continue;
        const cs = Math.cos(p.yaw), sn = Math.sin(p.yaw), lx = dx * cs - dz * sn, lz = dx * sn + dz * cs;       // car frame: x along the car (yaw about +y)
        const r = pushOutOfBox({ x: lx, y: c.y, z: lz }, { x: (tr.cars[i]?.length ?? 20) / 2, y: 4.0, z: 1.7 }, 1.0);
        if (r.moved) { c.y = r.y; break; }
      }
    }
  }
  /** Held keys move the camera in real time (not simulation time): W/S forward-back, A/D sideways, Q/E down-up. Horizontal movement is the user taking over, so it stops following. */
  _keyboard(dt) {
    if (!this.keys.size) return;
    const mv = moveVector(this.keys); if (!mv.forward && !mv.right && !mv.up) return;
    const dir = new THREE.Vector3(); this.camera.getWorldDirection(dir); dir.y = 0; if (dir.lengthSq() < 1e-6) dir.set(0, 0, -1); dir.normalize();
    const right = new THREE.Vector3().crossVectors(dir, new THREE.Vector3(0, 1, 0)), v = new THREE.Vector3(), step = moveSpeed(this.camera.position.y + 0.62) * dt;
    v.addScaledVector(dir, mv.forward).addScaledVector(right, mv.right); if (v.lengthSq()) v.normalize().multiplyScalar(step);
    v.y = mv.up * step * 0.8;
    if (mv.forward || mv.right) { if (this.following) this.unfollow(); if (this.viewMode === "cab" || this.viewMode === "platform") this.viewMode = "free"; if (this._cine) this.stopCinematic(false); this.fly = null; this.followObj = null; }
    this.controls.target.add(v); this.camera.position.add(v); if (this.controls.target.y < 0) { this.camera.position.y -= this.controls.target.y; this.controls.target.y = 0; }
  }

  // ---------------------------------------------------------------- cinematic mode: automatic shots, field of view, day / night, screenshots and recording
  /** Automatic camera: chase, trackside, station and yard orbits and an aerial of a moving train, each with a glide between them. User input stops it. */
  startCinematic() {
    this.unfollow(); this.fly = null; this._beginBlend(1.4); this.viewMode = "cinematic"; this._plat = null; this._cineN = (this._cineN ?? 0) + 1;
    const trains = this.rt.trainSummary().map((t) => ({ id: t.id, kmh: t.kmh, pax: t.pax })), shots = planShots({ trains, places: this.rt.places, focus: this.rt.focus?.kind === "place" ? this.rt.focus.id : null, seed: this._cineN });
    this._cine = { shots, i: -1, t: 0, shot: null, pinned: null }; this._nextShot(); return { ok: true };
  }
  stopCinematic(restore = true) { const c = this._cine; if (!c) return; if (c.pinned && c.pinned !== this.following && !(this.sel?.kind === "car" && this.sel.train === c.pinned)) this.actors.pinned.delete(c.pinned); this._cine = null; if (restore) { this.viewMode = "free"; this.onCommand({ action: "cinemaStopped" }); } }
  _nextShot() {
    const c = this._cine; if (c.pinned && c.pinned !== this.following) this.actors.pinned.delete(c.pinned);
    c.i++; if (c.i >= c.shots.length) { c.i = 0; const trains = this.rt.trainSummary().map((t) => ({ id: t.id, kmh: t.kmh, pax: t.pax })); c.shots = planShots({ trains, places: this.rt.places, focus: null, seed: ++this._cineN }); }
    const sh = (c.shot = { ...c.shots[c.i], a0: Math.random() * Math.PI * 2 }); c.t = 0; c.pinned = sh.train ?? null; if (c.pinned) this.actors.pinned.add(c.pinned);
    const tr = sh.train && this.world.trains.get(sh.train); if (sh.train && (!tr || tr.phase === "gone")) { if (c.shots.length > 1) return this._nextShot(); }
    if (sh.kind === "trackside" && tr) { const poses = tr.carPosesAt(this._alpha ?? 0), p = poses[Math.floor(poses.length / 2)], d = tr.facing >= 0 ? 1 : -1, ahead = 90 + Math.min(200, Math.abs(tr.v ?? 0) * 7); sh.spot = { x: p.x + Math.cos(p.yaw) * d * ahead - Math.sin(p.yaw) * 14, y: p.y + Math.sin(p.yaw) * d * ahead + Math.cos(p.yaw) * 14 }; }
    if (c.i > 0 || this._blend == null) this._beginBlend(1.6);
  }
  _cineStep(dt) {
    const c = this._cine; c.t += dt; const sh = c.shot, F = this.F, tr = sh.train ? this.world.trains.get(sh.train) : null;
    if (c.t > sh.dur || (sh.train && (!tr || tr.phase === "gone"))) { this._nextShot(); return this._cineStep(0); }
    const cam = this.camera.position, tgt = this.controls.target, k = c.t, mid = tr ? (() => { const ps = tr.carPosesAt(this._alpha ?? 0); return ps[Math.floor(ps.length / 2)]; })() : null;
    if (sh.kind === "chase" && mid) { const side = Math.sin(k * 0.25) * 16, back = 38, h = 9 + Math.sin(k * 0.17) * 3, d = tr.facing >= 0 ? 1 : -1, ux = Math.cos(mid.yaw) * d, uy = Math.sin(mid.yaw) * d; F.P(mid.x - ux * back - uy * side, mid.y - uy * back + ux * side, h, cam); F.P(mid.x + ux * 6, mid.y + uy * 6, 2.5, tgt); }
    else if (sh.kind === "trackside" && mid && sh.spot) { F.P(sh.spot.x, sh.spot.y, 2.1, cam); F.P(mid.x, mid.y, 2.6, tgt); }
    else if (sh.kind === "aerial" && mid) { const a = sh.a0 + k * 0.1, r = 95; F.P(mid.x + Math.cos(a) * r, mid.y + Math.sin(a) * r, 62, cam); F.P(mid.x, mid.y, 1.5, tgt); }
    else { const p = this.rt.places.find((x) => x.id === sh.place) ?? this.rt.places.find((x) => x.kind === "station"); if (!p) return; const a = sh.a0 + k * 0.12, r = sh.low ? 55 : 85, h = sh.low ? 9 : 24; F.P(p.x + Math.cos(a) * r, p.y + Math.sin(a) * r, h, cam); F.P(p.x, p.y, 3, tgt); }
  }
  /** "day" (the default look), "sim" (follows the simulation clock) or an hour 0-24. View only. */
  setTimeOfDay(mode) { this.tod = mode === "day" || mode === "sim" ? mode : Math.max(0, Math.min(24, Number(mode) || 12)); this._todT = 0; if (this.tod === "day") this._applyLighting(12, true); }
  _applyLighting(hour, legacy = false) {
    const L = lightingFor(hour), col = (a) => new THREE.Color(a[0] / 255, a[1] / 255, a[2] / 255), u = this.sky.material.uniforms;
    this.sun.intensity = legacy ? 2.4 : L.sunIntensity; this.sun.color.copy(col(legacy ? [255, 241, 220] : L.sunColor)); this.hemi.intensity = legacy ? 0.55 : L.hemi; this.scene.environmentIntensity = legacy ? 0.55 : L.env;
    this.renderer.toneMappingExposure = legacy ? 1.05 : L.exposure; this.scene.fog.color.copy(col(legacy ? [185, 199, 212] : L.fog));
    u.top.value.copy(col(legacy ? [95, 143, 198] : L.skyTop)); u.mid.value.copy(col(legacy ? [185, 199, 212] : L.skyMid)); u.low.value.copy(col(legacy ? [201, 204, 196] : L.skyLow)); this._sunDir = legacy ? [0.55, 0.85, 0.4] : L.sunDir;
  }
  /** A PNG of the current picture (data URL), rendered now so the drawing buffer is valid. */
  screenshot() { if (this.health.gpuLost) return null; this.renderer.render(this.scene, this.camera); return this.renderer.domElement.toDataURL("image/png"); }
  /** Start recording the canvas (WebM, or MP4 where that is all the browser can do); stopRecording() resolves to the Blob.
   *  Returns { ok, ext } or { ok: false, reason }. Bytes captured so far: recordingBytes(). */
  startRecording({ fps = 30, bitsPerSecond = 8e6 } = {}) {
    const cv = this.renderer.domElement; if (this.recording) return { ok: false, reason: "already recording" };
    if (typeof MediaRecorder === "undefined" || !cv.captureStream) return { ok: false, reason: "this browser cannot record video; use screenshots" };
    const pick = pickMime((t) => MediaRecorder.isTypeSupported(t)); if (!pick) return { ok: false, reason: "no supported video format; use screenshots" };
    let rec; try { rec = new MediaRecorder(cv.captureStream(fps), { mimeType: pick.type, videoBitsPerSecond: bitsPerSecond }); } catch (e) { return { ok: false, reason: `recording could not start (${String(e?.message ?? e).slice(0, 80)})` }; }
    const r = (this.recording = { rec, chunks: [], bytes: 0, type: pick.type, ext: pick.ext, t0: performance.now() });
    rec.ondataavailable = (e) => { if (e.data?.size) { r.chunks.push(e.data); r.bytes += e.data.size; } };
    rec.onerror = () => { r.failed = true; };
    rec.start(1000); return { ok: true, ext: pick.ext };
  }
  recordingBytes() { return this.recording?.bytes ?? 0; }
  stopRecording() { const r = this.recording; if (!r) return Promise.resolve(null); this.recording = null; return new Promise((res) => { r.rec.onstop = () => res(r.failed ? null : new Blob(r.chunks, { type: r.type })); try { r.rec.stop(); } catch { res(null); } }); }
  perf() {
    const a = this.perfAcc, i = this.renderer.info, H = this.health, R = this.rt.health ?? {}; return { health: { ...H, sim: { ...R }, assets: { failed: assetHealth.failed.length, retried: assetHealth.retried, loaded: assetHealth.loaded } }, signalsBuilt: this.signals?.size ?? 0, switchesBuilt: this.switches?.size ?? 0, frames: a.frames, avgMs: a.frames ? a.ms / a.frames : 0, worstMs: a.worst, drawCalls: i.render.calls, triangles: i.render.triangles, geometries: i.memory.geometries, textures: i.memory.textures,
      tilesResident: this.tracks.tiles.size, tilesBuilt: this.tracks.stats.built, tilesEvicted: this.tracks.stats.evicted, tileBuildMs: this.tracks.stats.buildMs, nearTrains: this.actors.nearCount, farInstances: this.actors.far.count, rebases: this.F.rebases, fps: a.interval ? 1000 / a.interval : 0 };
  }
  resetPerf() { this.perfAcc = { frames: 0, ms: 0, worst: 0, last: 0 }; }
  dispose() {
    this.disposed = true; clearTimeout(this._restoreTimer); this.renderer.setAnimationLoop(null); for (const f of this._offs ?? []) f();
    this.yardBuildings?.dispose(); this.shunterLayer?.dispose(); this.stationEnv?.dispose(); this.crowd?.dispose(); this.tracks?.dispose(); this.controls.dispose(); this.renderer.dispose(); this.renderer.domElement.remove();
  }
}

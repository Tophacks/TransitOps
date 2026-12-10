// RegionView: the single full-screen 3D scene for the whole line. A client of the persistent RegionRuntime: it never creates, resets or
// steps vehicles itself (the runtime advances time; this only draws and reports interaction). Disposing a view and creating another one
// (switching the rendered environment) therefore cannot touch the simulation.
//   streaming  - track tiles (3 LODs, LRU), station environments by distance, signals/switches near the view only
//   instancing - ties per tile, distant trains as one instanced mesh
//   interpolation - vehicles are drawn between the last two 10 Hz physics states
import * as THREE from "three";
import { OrbitControls } from "three/addons/controls/OrbitControls.js";
import { makeStage, loadGLB, buildSwitchOne, buildSignalOne, updateSwitchOne, updateSignalOne } from "./env.js";
import { Actors } from "./actors.js";
import { Frame, Ground, TrackStreamer, StationLayer } from "./stream.js";
import { StationEnvLayer } from "./stationview.js";
import { buildYardBuildings } from "./yardview.js";
import { SpatialIndex } from "../region/spatial.js";
import { PLATFORM_CENTRE_U } from "../sim/geo.js";

const ACCENT = 0x2dd4a8;
const HIT_MAT = new THREE.MeshBasicMaterial({ visible: false });
const NEAR_TRAIN = 1300, FAR_TRAIN = 1800;                     // m from the view target: full GLB cars inside, instanced boxes outside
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
          if (c.leaves.length) for (const { n: node, lf, doors } of c.leaves) node.position.fromArray(doorsMod.doorTranslation(doors, lf, tr.doorP[i] ?? 0));
        }
      } else {
        if (tv?.near) { tv.root.visible = false; for (const c of tv.cars) { const k = this.pickRoot.indexOf(c.hit); if (k >= 0) this.pickRoot.splice(k, 1); } tv.near = false; }
        for (let i = 0; i < poses.length && n < this.far.instanceMatrix.count; i++, n++) {
          const p = poses[i], car = tr.cars[i];
          F.P(p.x, p.y, 2.0, pos); q.setFromAxisAngle(up, p.yaw); sc.set(car.length - 0.3, 3.8, 3.0);
          this.far.setMatrixAt(n, M.compose(pos, q, sc)); this.far.setColorAt(n, col.setHex(car.glb?.startsWith("go") ? (car.kind === "loco" ? 0x2f6b3b : 0x3d8b4f) : car.kind === "coach" ? 0xcfd6dd : 0x1d4e89)); this.farMap[n] = { kind: "car", train: tr.id, car: i };
        }
      }
    }
    this.far.count = n; this.far.instanceMatrix.needsUpdate = true; if (this.far.instanceColor) this.far.instanceColor.needsUpdate = true;
    for (const [id, tv] of this.trains) if (!seen.has(id)) { this.scene.remove(tv.root); if (tv.near) for (const c of tv.cars) { const k = this.pickRoot.indexOf(c.hit); if (k >= 0) this.pickRoot.splice(k, 1); } this.trains.delete(id); }
  }
}

export class RegionView {
  constructor(host, rt, { onSelect, onAnchor, onReady } = {}) {
    this.host = host; this.rt = rt; this.world = rt.world; this.onSelect = onSelect ?? (() => {}); this.onAnchor = onAnchor ?? (() => {}); this.onReady = onReady;
    const ott = this.world.RA.data.ott.station;
    this.F = new Frame(ott.cp_origin[0], ott.cp_origin[1]);
    this.pickRoot = []; this.sel = null; this.following = null; this.disposed = false; this.keys = new Set(); this.fly = null;
    Object.assign(this, makeStage(host));
    this.controls = new OrbitControls(this.camera, this.renderer.domElement);
    const c = this.controls; c.enableDamping = true; c.dampingFactor = 0.08; c.screenSpacePanning = false; c.maxPolarAngle = Math.PI / 2 - 0.015; c.minDistance = 3; c.maxDistance = 6000;
    c.mouseButtons = { LEFT: THREE.MOUSE.ROTATE, MIDDLE: THREE.MOUSE.DOLLY, RIGHT: THREE.MOUSE.PAN }; c.touches = { ONE: THREE.TOUCH.ROTATE, TWO: THREE.TOUCH.DOLLY_PAN };
    this.ray = new THREE.Raycaster(); this.ray.far = 9000;
    this.marker = this._makeMarker(); this.perfAcc = { frames: 0, ms: 0, worst: 0, last: 0 }; this.timing = []; this._bind(); this.resize();
  }

  async init() {
    const { scene, world, F } = this;
    this.index = new SpatialIndex(world.net);
    this.ground = new Ground(scene);
    this.tracks = new TrackStreamer(scene, F, world, this.index);
    this.stations = new StationLayer(scene, F, world);
    this._stationDefs();
    this.yardBuildings = buildYardBuildings(scene, world, F);
    this.stationEnv = world.D.stationEnv ? new StationEnvLayer(scene, F, world) : null;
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
    this.following = null;
    const h = (p.heading ?? 0) - Math.PI / 2, off = { x: Math.cos(h + 0.4) * dist, y: Math.sin(h + 0.4) * dist };
    const target = { x: p.x, y: p.y }, cam = { x: p.x + off.x, y: p.y + off.y };
    if (instant) { this._rebaseTo(p.x, p.y); this._setFocusWorld(target.x, target.y, 1.5); this.F.P(cam.x, cam.y, dist * 0.35 + 6, this.camera.position); this.controls.update(); return; }
    const f = this._focusWorld(), d = Math.hypot(p.x - f.x, p.y - f.y);
    this.fly = { from: f, to: target, cam, dist, t: 0, dur: Math.min(3.2, 0.9 + Math.sqrt(d) / 70), camFrom: null };
  }
  /** Camera presentation: "free" (orbit), "overhead" (looking down), "platform" (standing beside the track), "cab" (driver's eye of the followed train). View state only. */
  setViewMode(mode) {
    this.viewMode = mode; const t = this.controls.target, c = this.camera.position;
    if (mode === "overhead") { c.set(t.x + 0.01, t.y + Math.max(120, c.distanceTo(t) * 1.4), t.z + 6); this.controls.minPolarAngle = 0; }
    else if (mode === "platform") { const h = this.world.geo?.heading ?? 0; c.set(t.x + Math.sin(h) * 9, t.y + 1.7 - 1.5, t.z + Math.cos(h) * 9); }
    else if (mode === "free") { const d = Math.max(60, c.distanceTo(t)); c.set(t.x + d * 0.6, t.y + d * 0.35, t.z + d * 0.6); }
    this.controls.update();
  }
  flyTo(pos, dist = 40) { const f = this.F; this.goTo({ x: pos.x + f.ox, y: -pos.z + f.oy, heading: 0 }, { dist }); }
  follow(trainId) { this.following = trainId; this.fly = null; this.actors.pinned.add(trainId); }
  unfollow() { if (this.following) this.actors.pinned.delete(this.following); this.following = null; }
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
    const el = this.renderer.domElement; let down = null;
    this._on = (t, ty, f, o) => { t.addEventListener(ty, f, o); (this._offs ??= []).push(() => t.removeEventListener(ty, f, o)); };
    this._on(el, "pointerdown", (e) => { down = { x: e.clientX, y: e.clientY, t: performance.now(), b: e.button }; this.fly = null; });
    this._on(el, "pointerup", (e) => { if (!down || e.button !== 0) return; const d = Math.hypot(e.clientX - down.x, e.clientY - down.y); if (d < 5 && performance.now() - down.t < 600) this._click(e); down = null; });
    this._on(window, "resize", () => this.resize());
    this._on(window, "keydown", (e) => { if (/^(INPUT|TEXTAREA|SELECT)$/.test(e.target.tagName)) return; this.keys.add(e.key); });
    this._on(window, "keyup", (e) => this.keys.delete(e.key));
    this._on(el, "contextmenu", (e) => e.preventDefault());
    this._on(el, "pointermove", (e) => { if (e.buttons) return; this._hover(e); });
  }
  _ndc(e) { const r = this.renderer.domElement.getBoundingClientRect(); return new THREE.Vector2(((e.clientX - r.left) / r.width) * 2 - 1, -((e.clientY - r.top) / r.height) * 2 + 1); }
  _hit() { const hs = this.ray.intersectObjects(this.pickRoot, false); return hs[0] ?? null; }
  _pickData(hit) { const o = hit.object; if (o.userData.pickInst) return o.userData.pickInst(hit.instanceId); return o.userData.pick; }
  _hover(e) { const now = performance.now(); if (now - (this._hv ?? 0) < 90) return; this._hv = now; this.ray.setFromCamera(this._ndc(e), this.camera); const h = this._hit(); this.renderer.domElement.style.cursor = h && this._pickData(h) ? "pointer" : ""; }
  _click(e) {
    this.ray.setFromCamera(this._ndc(e), this.camera);
    const hit = this._hit(), d = hit && this._pickData(hit);
    if (d) { this.select({ ...d, point: hit.point.clone() }); return; }
    const pl = new THREE.Plane(new THREE.Vector3(0, 1, 0), 0.0), pt = new THREE.Vector3();
    if (this.ray.ray.intersectPlane(pl, pt)) { const g = this._groundAt(pt.x + this.F.ox, -pt.z + this.F.oy, pt); if (g) { this.select(g); return; } }
    this.clearSelection();
  }
  _groundAt(wx, wy, pt) {
    const w = this.world, g = w.geo, [u, v] = g.worldToNav(wx, wy);
    if (Math.hypot(wx - g.origin[0], wy - g.origin[1]) < 1500) for (const p of w.RA.data.nav.platforms) if (u >= p.x0 && u <= p.x1 && v >= p.y_lo && v <= p.y_hi) return { kind: "platform", id: p.id, u, v, point: pt.clone() };
    const best = this.index.nearest(wx, wy, 4.5);
    if (best) { const e = w.net.edges[best.edge]; return { kind: "track", edge: best.edge, track: e.track ?? (best.edge.startsWith("OTT.APP") ? "approach" : "line"), cp: e.cp, x: best.x, y: best.y, u, v, point: pt.clone() }; }
    return null;
  }

  // ---------------------------------------------------------------- lineside objects near the view (signals, turnouts)
  _lineside(tx, ty) {
    const w = this.world, R = 1400, Y = new THREE.Vector3(0, 1, 0);
    for (const sg of w.signals) {
      const pose = w.signalPose(sg), near = Math.hypot(pose.x - tx, pose.y - ty) < R; let o = this.signals.get(sg.id);
      if (near && !o) {
        o = buildSignalOne(this.scene, w, this.F, sg, sg.kind === "mast" ? this.mastGLB : this.dwarfGLB); this.signals.set(sg.id, o);
        const hh = sg.kind === "mast" ? 6 : 2, h = new THREE.Mesh(new THREE.BoxGeometry(1.4, hh, 1.4), HIT_MAT); h.userData.pick = { kind: "signal", id: sg.id };
        this.scene.add(h); this.pickRoot.push(h); o.hit = h; o.unHit = this.F.anchor(h, pose.x, pose.y, hh / 2);
      }
      if (o) { o.group.visible = near; o.hit.visible = near; if (near) updateSignalOne(o, w); }
    }
    for (const sw of Object.values(w.net.switches)) {
      const E = w.net.edges[sw.toe[0]], p = E.geom.at(sw.toe[1] === "end" ? E.length : 0), near = Math.hypot(p.x - tx, p.y - ty) < R; let o = this.switches.get(sw.node);
      if (near && !o) {
        o = buildSwitchOne(this.scene, w, this.F, sw); this.switches.set(sw.node, o);
        const h = new THREE.Mesh(new THREE.BoxGeometry(7, 1.6, 4.5), HIT_MAT); h.rotation.y = o.fwd; h.userData.pick = { kind: "switch", node: sw.node };
        const off = new THREE.Vector3(3, 0, 0).applyAxisAngle(Y, o.fwd); this.scene.add(h); this.pickRoot.push(h); o.hit = h;
        o.unHit = this.F.anchor(h, p.x - 0 + off.x, p.y - off.z, 0.6);
      }
      if (o) { o.group.visible = near; o.hit.visible = near; if (near) updateSwitchOne(o, w); }
    }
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
  _frame(now) {
    if (this.disposed) return;
    const t0 = performance.now(), dt = Math.min(0.1, (now - this.last) / 1000); this.last = now;
    const rt = this.rt, w = this.world;
    rt.step(dt);                                                // the runtime owns time; a view only asks it to advance
    this._alpha = Math.min(0.999, w.acc / w.dt);
    this._keyboard(dt);
    if (this.following) this._followCam(); else if (this.fly) this._flyStep(dt);
    this.controls.update();
    let tw = this._focusWorld();
    if (Math.hypot(tw.x - this.F.ox, tw.y - this.F.oy) > 2500) { this._rebaseTo(tw.x, tw.y); tw = this._focusWorld(); }
    const A = this.actors;
    A.updateTrainsLOD(tw.x, tw.y, this._alpha);
    this.tracks.update(tw.x, tw.y, this._streamFocus()); this.stations.update(tw.x, tw.y); this.stationEnv?.update(tw.x, tw.y); this._lineside(tw.x, tw.y);
    const ottNear = this.ottStation.near;
    if (ottNear) { if (!this.boardTex && this.ottStation.surInner) this._boards(); A.updatePeople(dt); A.updateStaff(); A.syncEquipment({ deviceNodes: this.deviceNodes ?? new Map() }); this.boardT += dt; if (this.boardT > 1) { this.boardT = 0; this._drawBoards(); } }
    this.ground.follow(this.F, tw.x, tw.y);
    const tgt = this.controls.target, h = Math.max(1, this.camera.position.y);
    this.scene.fog.far = Math.min(9000, Math.max(1700, h * 5)); this.scene.fog.near = Math.min(900, 260 + h * 0.6);
    this.sun.position.set(tgt.x + 70, tgt.y + 110, tgt.z + 50); this.sun.target.position.copy(tgt); this.sun.target.updateMatrixWorld();
    this.sky.position.copy(this.camera.position);
    this._updateMarker();
    this.renderer.render(this.scene, this.camera);
    if (this.sel) { const p = this._anchor(this.sel, this._v ??= new THREE.Vector3()); if (p) { const q = p.clone().project(this.camera); this.onAnchor(this.sel, { x: (q.x * 0.5 + 0.5) * this.host.clientWidth, y: (-q.y * 0.5 + 0.5) * this.host.clientHeight, visible: q.z < 1 && Math.abs(q.x) < 1.2 && Math.abs(q.y) < 1.2 }); } }
    const ms = performance.now() - t0, a = this.perfAcc; a.frames++; a.ms += ms; a.worst = Math.max(a.worst, ms); a.last = ms; a.interval = (a.interval ?? 0) * 0.9 + dt * 1000 * 0.1;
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
    const d = mid.sub(this.controls.target); this.controls.target.add(d); this.camera.position.add(d);
  }
  _keyboard(dt) {
    if (!this.keys.size) return;
    const dir = new THREE.Vector3(); this.camera.getWorldDirection(dir); dir.y = 0; if (dir.lengthSq() < 1e-6) return; dir.normalize();
    const right = new THREE.Vector3().crossVectors(dir, new THREE.Vector3(0, 1, 0)), v = new THREE.Vector3(), dist = this.camera.position.distanceTo(this.controls.target);
    const k = this.keys; if (k.has("ArrowUp")) v.add(dir); if (k.has("ArrowDown")) v.sub(dir); if (k.has("ArrowRight")) v.add(right); if (k.has("ArrowLeft")) v.sub(right);
    if (v.lengthSq()) { v.normalize().multiplyScalar(dt * Math.max(8, dist * 0.8)); this.controls.target.add(v); this.camera.position.add(v); this.unfollow(); this.fly = null; }
  }
  perf() {
    const a = this.perfAcc, i = this.renderer.info; return { frames: a.frames, avgMs: a.frames ? a.ms / a.frames : 0, worstMs: a.worst, drawCalls: i.render.calls, triangles: i.render.triangles, geometries: i.memory.geometries, textures: i.memory.textures,
      tilesResident: this.tracks.tiles.size, tilesBuilt: this.tracks.stats.built, tilesEvicted: this.tracks.stats.evicted, tileBuildMs: this.tracks.stats.buildMs, nearTrains: this.actors.nearCount, farInstances: this.actors.far.count, rebases: this.F.rebases, fps: a.interval ? 1000 / a.interval : 0 };
  }
  resetPerf() { this.perfAcc = { frames: 0, ms: 0, worst: 0, last: 0 }; }
  dispose() {
    this.disposed = true; this.renderer.setAnimationLoop(null); for (const f of this._offs ?? []) f();
    this.yardBuildings?.dispose(); this.stationEnv?.dispose(); this.tracks?.dispose(); this.controls.dispose(); this.renderer.dispose(); this.renderer.domElement.remove();
  }
}

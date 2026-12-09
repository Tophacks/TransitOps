// RailView: the single full-screen 3D scene. Owns the renderer, camera, picking and selection; the UI layer (React) only reads the
// selection and calls World commands. Nothing is drawn over the scene except what the user selects or opens.
import * as THREE from "three";
import { OrbitControls } from "three/addons/controls/OrbitControls.js";
import { makeFrame, makeStage, addGround, addStation, buildTrack, buildSwitches, updateSwitches, buildSignals, updateSignals } from "./env.js";
import { Actors } from "./actors.js";

const ACCENT = 0x2dd4a8;

export class RailView {
  constructor(host, world, { onSelect, onAnchor, onReady } = {}) {
    this.host = host; this.world = world; this.onSelect = onSelect ?? (() => {}); this.onAnchor = onAnchor ?? (() => {}); this.onReady = onReady;
    this.F = makeFrame(world.geo.origin);
    this.pickRoot = []; this.sel = null; this.following = null; this.disposed = false; this.keys = new Set();
    const st = makeStage(host); Object.assign(this, st);
    this.controls = new OrbitControls(this.camera, this.renderer.domElement);
    const c = this.controls;
    c.enableDamping = true; c.dampingFactor = 0.08; c.screenSpacePanning = false; c.maxPolarAngle = Math.PI / 2 - 0.015; c.minDistance = 3; c.maxDistance = 1100;
    c.mouseButtons = { LEFT: THREE.MOUSE.ROTATE, MIDDLE: THREE.MOUSE.DOLLY, RIGHT: THREE.MOUSE.PAN };
    c.touches = { ONE: THREE.TOUCH.ROTATE, TWO: THREE.TOUCH.DOLLY_PAN };
    this.ray = new THREE.Raycaster(); this.ray.far = 2500;
    this.marker = this._makeMarker();
    this._bind();
    this.resize();
  }

  async init() {
    const { scene, world, F } = this;
    this.ground = addGround(scene);
    this.track = buildTrack(scene, world, F);
    this.switches = buildSwitches(scene, world, F);
    for (const o of this.switches.values()) { const h = new THREE.Mesh(new THREE.BoxGeometry(7, 1.6, 4.5), new THREE.MeshBasicMaterial({ visible: false })); h.position.copy(o.group.position).add(new THREE.Vector3(0, 0.6, 0)); h.rotation.y = o.group.rotation.y; h.position.add(new THREE.Vector3(3, 0, 0).applyAxisAngle(new THREE.Vector3(0, 1, 0), o.group.rotation.y)); h.userData.pick = { kind: "switch", node: o.sw.node }; scene.add(h); this.pickRoot.push(h); }
    this.actors = new Actors(scene, world, F, this.pickRoot);
    const [station, signals] = await Promise.all([addStation(scene, world, F), buildSignals(scene, world, F), this.actors.load()]);
    this.station = station; this.signals = signals;
    for (const o of signals.values()) { const h = new THREE.Mesh(new THREE.BoxGeometry(1.4, o.sig.kind === "mast" ? 6 : 2, 1.4), new THREE.MeshBasicMaterial({ visible: false })); h.position.copy(o.group.position).add(new THREE.Vector3(0, o.sig.kind === "mast" ? 2.6 : 0.9, 0)); h.userData.pick = { kind: "signal", id: o.sig.id }; scene.add(h); this.pickRoot.push(h); }
    for (let i = 0; i < 11; i++) world.substep();          // the demonstration starts populated
    this._boards(); this._homeCamera();
    this.last = performance.now(); this.boardT = 0;
    this.renderer.setAnimationLoop((t) => this._frame(t));
    this.onReady?.();
  }

  // ---------------------------------------------------------------- camera
  _homeCamera() {
    const g = this.world.geo, F = this.F, [tx, ty] = g.navToWorld(1000, 22), [cx, cy] = g.navToWorld(900, -52);
    this.controls.target.copy(F.P(tx, ty, 0)); this.camera.position.copy(F.P(cx, cy, 20)); this.controls.update();
  }
  resize() { const w = this.host.clientWidth || innerWidth, h = this.host.clientHeight || innerHeight; this.renderer.setSize(w, h); this.camera.aspect = w / h; this.camera.updateProjectionMatrix(); }
  flyTo(pos, dist = 40) {
    this.fly = { from: this.controls.target.clone(), to: pos.clone(), t: 0, dist };
  }
  follow(trainId) { this.following = trainId; this.fly = null; }
  unfollow() { this.following = null; }

  // ---------------------------------------------------------------- selection
  _makeMarker() {
    const ring = new THREE.Mesh(new THREE.RingGeometry(0.9, 1.05, 40).rotateX(-Math.PI / 2), new THREE.MeshBasicMaterial({ color: ACCENT, transparent: true, opacity: 0.95, depthTest: false, toneMapped: false }));
    ring.renderOrder = 20; ring.visible = false; this.scene.add(ring);
    this.box = new THREE.LineSegments(new THREE.EdgesGeometry(new THREE.BoxGeometry(1, 1, 1)), new THREE.LineBasicMaterial({ color: ACCENT, depthTest: false, transparent: true, opacity: 0.9, toneMapped: false }));
    this.box.renderOrder = 20; this.box.visible = false; this.scene.add(this.box);
    return ring;
  }
  select(target) { this.sel = target; this.onSelect(target); }
  clearSelection() { if (this.sel) this.select(null); }
  _anchor(sel, out) {
    const A = this.actors;
    switch (sel.kind) {
      case "car": return A.carCentre(sel.train, sel.car, out)?.setY(4.6) ?? null;
      case "signal": return out.copy(this.signals.get(sel.id).anchor);
      case "switch": return out.copy(this.switches.get(sel.node).anchor);
      case "staff": return A.staffAnchor(sel.id);
      case "equipment": return A.equipAnchor(sel.id);
      default: return sel.point ? out.copy(sel.point).setY(1.2) : null;
    }
  }
  _updateMarker() {
    const sel = this.sel, A = this.actors; this.marker.visible = false; this.box.visible = false;
    if (!sel) return;
    if (sel.kind === "car") {
      const tv = A.trains.get(sel.train); if (!tv) { this.clearSelection(); return; }
      const c = tv.cars[sel.car], L = this.world.cars[sel.car].length;
      this.box.visible = true; this.box.position.copy(c.g.position).setY(2.3); this.box.rotation.y = c.g.rotation.y; this.box.scale.set(L + 0.4, 4.7, 3.5);
    } else {
      const p = this._anchor(sel, new THREE.Vector3()); if (!p) { this.clearSelection(); return; }
      this.marker.visible = true; this.marker.position.set(p.x, sel.kind === "track" || sel.kind === "platform" ? 0.25 : 0.12, p.z);
      const k = sel.kind === "signal" ? 1.1 : sel.kind === "switch" ? 2.2 : sel.kind === "staff" ? 0.7 : sel.kind === "equipment" ? 1.1 : 1.6; this.marker.scale.setScalar(k);
      if (sel.kind === "switch") { const o = this.switches.get(sel.node); this.marker.position.set(o.group.position.x, 0.12, o.group.position.z); }
    }
  }

  // ---------------------------------------------------------------- picking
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
  _hover(e) {
    const now = performance.now(); if (now - (this._hv ?? 0) < 90) return; this._hv = now;
    this.ray.setFromCamera(this._ndc(e), this.camera);
    const hit = this.ray.intersectObjects(this.pickRoot, false)[0];
    this.renderer.domElement.style.cursor = hit ? "pointer" : "";
  }
  _click(e) {
    this.ray.setFromCamera(this._ndc(e), this.camera);
    const hit = this.ray.intersectObjects(this.pickRoot, false)[0];
    if (hit) { const d = hit.object.userData.pick; this.select({ ...d, point: hit.point.clone() }); return; }
    // empty space: ground -> track or platform (placement context); otherwise dismiss
    const pl = new THREE.Plane(new THREE.Vector3(0, 1, 0), 0.0), pt = new THREE.Vector3();
    if (this.ray.ray.intersectPlane(pl, pt)) {
      const wx = pt.x + this.F.ox, wy = -pt.z + this.F.oy;
      const ground = this._groundAt(wx, wy, pt);
      if (ground) { this.select(ground); return; }
    }
    this.clearSelection();
  }
  _groundAt(wx, wy, pt) {
    const g = this.world.geo, [u, v] = g.worldToNav(wx, wy);
    const plats = this.world.RA.data.nav.platforms;
    for (const p of plats) if (u >= p.x0 && u <= p.x1 && v >= p.y_lo && v <= p.y_hi) return { kind: "platform", id: p.id, u, v, point: pt.clone() };
    let best = null, bd = 4.5;
    for (const l of this.track.lines) { const d = Math.hypot(l.x - wx, l.y - wy); if (d < bd) { bd = d; best = l; } }
    if (best) {
      const e = this.world.net.edges[best.edge];
      return { kind: "track", edge: best.edge, track: e.track ?? "approach", x: best.x, y: best.y, u, v, point: pt.clone() };
    }
    return null;
  }

  // ---------------------------------------------------------------- live boards in the concourse (equipment screens in corridor.OTT.glb)
  _boards() {
    const san = (n) => THREE.PropertyBinding.sanitizeNodeName(n), ids = this.world.RA.data.nav.devices.filter((d) => d.kind === "departure_board" || d.kind === "platform_display");
    this.boardTex = [];
    this.station.surroundings.traverse((o) => {
      if (!o.isMesh) return;
      for (const d of ids) if (o.name === san(`${d.id}/EQ_screen`) || o.name === san(`${d.id}/EQ_screen_back`) || o.name === san(`${d.id}/EQ_screen_front`)) {
        let t = this.boardTex.find((x) => x.dev === d);
        if (!t) { const c = document.createElement("canvas"); c.width = d.kind === "departure_board" ? 640 : 320; c.height = d.kind === "departure_board" ? 300 : 110; const tx = new THREE.CanvasTexture(c); tx.colorSpace = THREE.SRGBColorSpace; t = { dev: d, c, tx, g: c.getContext("2d") }; this.boardTex.push(t); }
        o.material = new THREE.MeshBasicMaterial({ map: t.tx, toneMapped: false });
      }
    });
  }
  _drawBoards() {
    const w = this.world;
    const rows = [...w.trains.values()].filter((t) => t.phase !== "gone" && (t.stage === "at_stop" || t.stage === "wait_depart" || (t.plan?.kind === "arrival"))).slice(0, 7);
    const plat = (t) => (t.stopTrack ? `PLAT ${t.stopTrack}` : "—");
    const st = (t) => (t.stage === "at_stop" ? (w.visits.get(t.id)?.doorsOpen ? "BOARDING" : "CLOSING") : t.stage === "wait_depart" ? "READY" : "ARRIVING");
    for (const b of this.boardTex) {
      const { g, c } = b; g.fillStyle = "#0b0f14"; g.fillRect(0, 0, c.width, c.height);
      g.fillStyle = "#ffcc33"; g.font = `bold ${c.height > 200 ? 26 : 22}px monospace`;
      if (b.dev.kind === "departure_board") {
        g.fillText("OTTAWA  DEPARTURES", 14, 36); g.font = "bold 24px monospace";
        rows.forEach((t, i) => { g.fillStyle = "#e8eef5"; g.fillText(`${t.label.padEnd(5)} FALLOWFIELD`, 14, 76 + i * 30); g.fillStyle = "#ffcc33"; g.fillText(`${plat(t)}`, 372, 76 + i * 30); g.fillStyle = st(t) === "BOARDING" ? "#2dff6a" : "#ffcc33"; g.fillText(st(t), 490, 76 + i * 30); });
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
    const dt = Math.min(0.1, (now - this.last) / 1000); this.last = now;
    this.world.step(dt);
    this._keyboard(dt);
    const A = this.actors;
    A.updateTrains(); A.updatePeople(dt); A.updateStaff(); A.syncEquipment(this.station);
    updateSwitches(this.switches, this.world); updateSignals(this.signals, this.world);
    if (this.following) this._followCam();
    else if (this.fly) {
      const f = this.fly; f.t = Math.min(1, f.t + dt / 0.9); const k = f.t * f.t * (3 - 2 * f.t), want = f.from.clone().lerp(f.to, k), d = want.sub(this.controls.target);
      this.controls.target.add(d); this.camera.position.add(d); if (f.t >= 1) this.fly = null;
    }
    this.controls.update();
    // shadows follow the view target
    const t = this.controls.target; this.sun.position.set(t.x + 70, t.y + 110, t.z + 50); this.sun.target.position.copy(t); this.sun.target.updateMatrixWorld();
    this.sky.position.copy(this.camera.position);
    this.boardT += dt; if (this.boardT > 1) { this.boardT = 0; this._drawBoards(); }
    this._updateMarker();
    this.renderer.render(this.scene, this.camera);
    if (this.sel) {
      const p = this._anchor(this.sel, this._v ??= new THREE.Vector3());
      if (p) { const q = p.clone().project(this.camera); this.onAnchor(this.sel, { x: (q.x * 0.5 + 0.5) * this.host.clientWidth, y: (-q.y * 0.5 + 0.5) * this.host.clientHeight, visible: q.z < 1 && Math.abs(q.x) < 1.2 && Math.abs(q.y) < 1.2 }); }
    }
  }
  _followCam() {
    const A = this.actors, tv = A.trains.get(this.following);
    if (!tv) { this.following = null; return; }
    const a = tv.cars[0].g.position, b = tv.cars[tv.cars.length - 1].g.position, mid = a.clone().add(b).multiplyScalar(0.5); mid.y = 2;
    const d = mid.sub(this.controls.target); this.controls.target.add(d); this.camera.position.add(d);
  }
  _keyboard(dt) {
    if (!this.keys.size) return;
    const dir = new THREE.Vector3(); this.camera.getWorldDirection(dir); dir.y = 0; if (dir.lengthSq() < 1e-6) return; dir.normalize();
    const right = new THREE.Vector3().crossVectors(dir, new THREE.Vector3(0, 1, 0)), v = new THREE.Vector3(), dist = this.camera.position.distanceTo(this.controls.target);
    const k = this.keys; if (k.has("ArrowUp")) v.add(dir); if (k.has("ArrowDown")) v.sub(dir); if (k.has("ArrowRight")) v.add(right); if (k.has("ArrowLeft")) v.sub(right);
    if (v.lengthSq()) { v.normalize().multiplyScalar(dt * Math.max(8, dist * 0.8)); this.controls.target.add(v); this.camera.position.add(v); this.following = null; }
  }
  dispose() {
    this.disposed = true; this.renderer.setAnimationLoop(null);
    for (const f of this._offs ?? []) f();
    this.controls.dispose(); this.renderer.dispose(); this.renderer.domElement.remove();
  }
}

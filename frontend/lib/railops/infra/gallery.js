// Infrastructure gallery: stands up any RailwayAssets environment through the registry-driven loader so it can be inspected,
// selected and operated (turnouts, signals, doors, boards) outside the Ottawa operations scene. It is the visual-verification
// harness for the loader; the larger-network work reuses the same loader calls for placement.
import * as THREE from "three";
import { OrbitControls } from "three/addons/controls/OrbitControls.js";
import { loadRA, browserIO } from "../ra.js";
import { makeFrame, makeStage, addGround, buildTrack } from "../view/env.js";
import { Network } from "../sim/network.js";
import { AssetRegistry, tally } from "./registry.js";
import { InfraLoader, pickInfra } from "./loader.js";
import { cpFrame, navFrame, alignConsistToFace, localMatrix, stationPlacement } from "./frames.js";
import { CORRIDOR_CPS, GTA_STATION_IDS, YARD_IDS, loadCorridorCP, loadGtaStation, loadYard, throatRoutes, stationFeatureInventory } from "./catalog.js";
import { TurnoutRig, SignalRig, EquipmentRig, blockSignalDefs, faceOverlay } from "./rigs.js";

const ACCENT = 0x2dd4a8;

export class InfraGallery {
  constructor(host, { onSelect, onChange } = {}) {
    this.host = host; this.onSelect = onSelect ?? (() => {}); this.onChange = onChange ?? (() => {});
    this.opts = { bestFit: false, turnouts: "glb", faces: false, surroundings: true, lod: "auto" };
    this.env = null; this.sel = null; this.disposed = false;
    const st = makeStage(host); Object.assign(this, st);
    this.controls = new OrbitControls(this.camera, this.renderer.domElement);
    Object.assign(this.controls, { enableDamping: true, dampingFactor: 0.08, screenSpacePanning: false, maxPolarAngle: Math.PI / 2 - 0.015, minDistance: 3, maxDistance: 4000 });
    this.controls.mouseButtons = { LEFT: THREE.MOUSE.ROTATE, MIDDLE: THREE.MOUSE.DOLLY, RIGHT: THREE.MOUSE.PAN };
    this.ray = new THREE.Raycaster(); this.ray.far = 6000;
    this.marker = new THREE.LineSegments(new THREE.EdgesGeometry(new THREE.BoxGeometry(1, 1, 1)), new THREE.LineBasicMaterial({ color: ACCENT, depthTest: false, transparent: true, opacity: 0.95, toneMapped: false }));
    this.marker.renderOrder = 30; this.marker.visible = false; this.scene.add(this.marker);
    this._bind(); this.resize();
    this.renderer.setAnimationLoop((t) => this._frame(t));
  }

  async init() {
    this.RA = await loadRA(browserIO());
    const io = browserIO();
    this.io = io; this.reg = await AssetRegistry.load(io);
    this.loader = new InfraLoader(this.reg, { RA: this.RA });
    this.alignments = JSON.parse(await io.readText("assets/track/turnout_alignments.json"));
    this.block = JSON.parse(await io.readText("corridor/data/transitops/block_signals.json"));
    return this;
  }

  /** Environments the gallery can show, with the tier of their principal model and the limits known before loading. */
  environments() {
    const E = [];
    for (const [cp, d] of Object.entries(CORRIDOR_CPS)) E.push({ id: `cp:${cp}`, group: "Corridor", label: d.name, asset: d.station, priority: d.priority });
    E.push({ id: "terminal:union", group: "Toronto Union", label: "Generic Union-style terminal (N=6, throat)", asset: "terminal.generic-union-style" });
    E.push({ id: "union:schematic", group: "Toronto Union", label: "Toronto Union (schematic, in progress upstream)", asset: "gta.toronto-union.schematic" });
    for (const id of GTA_STATION_IDS) E.push({ id: `gta:${id}`, group: "GTA stations", label: id.replace("gta.", "").replace(/-/g, " "), asset: id });
    for (const id of YARD_IDS) E.push({ id: `yard:${id}`, group: "Yards", label: this.reg.get(id).name.replace(/ - .*$/, ""), asset: id });
    return E.map((e) => { const t = e.asset ? this.reg.tier(e.asset) : { tier: "procedural", label: "no station model upstream" }; return { ...e, tier: t.tier, honesty: t.label }; });
  }

  // ------------------------------------------------------------------ building an environment
  clear() {
    if (this.env) { this.scene.remove(this.env.root); this.env.root.traverse((o) => { o.geometry?.dispose?.(); }); }
    this.env = null; this.select(null);
  }
  async show(id, opts = {}) {
    Object.assign(this.opts, opts); this.clear(); this.loader.report.length = 0; this.loader.instances.clear();
    const [kind, key] = [id.slice(0, id.indexOf(":")), id.slice(id.indexOf(":") + 1)];
    const root = new THREE.Group(); root.name = `env:${id}`; this.scene.add(root);
    const env = (this.env = { id, kind, key, root, pickRoots: [], limits: [], info: {}, switches: null, signals: null, equipment: null, consists: [] });
    if (!this.ground) this.ground = addGround(this.scene);
    if (kind === "cp") await this._corridor(env, key);
    else if (kind === "terminal") await this._terminal(env);
    else if (kind === "union") await this._local(env, "gta.toronto-union.schematic", { heading: 0 }, { tracks: false });
    else if (kind === "gta") await this._gta(env, key);
    else if (kind === "yard") await this._yard(env, key);
    env.report = [...this.loader.report];
    this.fit(env);
    this.onChange(this.state());
    return env;
  }

  _track(env, net, F, rig) {
    const t = buildTrack(env.root, { net }, F, rig ? { cull: rig.cull } : {});
    env.trackLines = t.lines;
  }

  async _corridor(env, cp) {
    const c = await loadCorridorCP(this.io, cp, { bestFit: this.opts.bestFit }), frame = cpFrame(c.routes), F = (env.F = makeFrame(frame.origin));
    const net = (env.net = new Network(c.routes, this.RA, { approach: false })), TrackCls = this.RA.modules.track.Track;
    env.routes = c.routes; env.nav = c.nav;
    env.info = { name: c.def.name, station: c.def.station, placement: c.placement && { mode: c.placement.mode, residual_m: c.placement.residual.used, declared_residual_m: c.placement.residual.declared, best_fit_residual_m: c.placement.residual.bestFit }, faces: c.routes.faces.length, tracks: Object.keys(c.routes.tracks).length, switches: Object.keys(net.switches).length };
    const rig = (env.switches = await TurnoutRig.build(this.loader, net, F, { Track: TrackCls, alignments: this.alignments, scene: env.root, mode: this.opts.turnouts }));
    env.limits.push(...rig.limits.map((l) => ({ category: "turnout", ...l })));
    env.info.turnoutModels = [...rig.items.values()].filter((o) => o.hasModel).length;
    this._track(env, net, F, rig); env.pickRoots.push(rig.group);
    if (c.placement) {
      const st = await this.loader.placeStation(c.placement, F, {}); if (st) { env.root.add(st); env.pickRoots.push(st); env.station = st; }
      if (c.nav && this.opts.surroundings) {
        const sur = await this.loader.placeSurroundings(c.def.surroundings, navFrame(c.nav), F);
        if (sur) { env.root.add(sur.group); env.pickRoots.push(sur.group); env.equipment = new EquipmentRig(sur.root, c.nav); this._boards(env); }
      }
      env.info.inventory = stationFeatureInventory(null, c.nav);
    } else env.limits.push({ category: "station", why: "Brockville has no station model or spec upstream (corridor request 2: partial); faces come from the ASSUMED corridor platforms" });
    if (!c.nav) env.limits.push({ category: "passengers", why: `no walking network upstream for ${cp}` });
    // block signals within reach of this control point (corridor masts are upstream placements at B01-B32)
    const near = this.block.signals.filter((s) => Math.hypot(s.position[0] - frame.origin[0], s.position[1] - frame.origin[1]) < 3500);
    env.signals = await SignalRig.build(this.loader, blockSignalDefs({ signals: near }), F, { scene: env.root });
    env.pickRoots.push(env.signals.group);
    if (!near.length) env.limits.push({ category: "signals", why: "no corridor block signal within 3.5 km; the corridor signal plan only places block masts (B01-B32), station home/starter signals are TransitOps assumptions" });
    env.faces = faceOverlay(c.routes, TrackCls, F, { scene: env.root }); env.faces.visible = this.opts.faces;
    env.frame = frame;
  }

  async _terminal(env) {
    const d = "assets/stations/terminal.generic-union-style/", io = this.io;
    const [throat, layout, nav] = await Promise.all([io.readText(d + "throat.n6.json"), io.readText(d + "layout.n6.json"), io.readText("passengers/data/stations/terminal.generic-union-style.nav.json")].map(async (p) => JSON.parse(await p)));
    const F = (env.F = makeFrame([0, 0])), routes = throatRoutes(throat, layout), net = (env.net = new Network(routes, this.RA, { approach: false }));
    env.routes = { ...routes, faces: layout.faces.map((f) => ({ ...f, track_id: `T${f.track}` })) }; env.nav = nav;
    env.info = { name: "Generic Union-style terminal (n6)", station: "terminal.generic-union-style", tracks: layout.n_tracks, switches: throat.switches.length, faces: layout.faces.length };
    const rig = (env.switches = await TurnoutRig.build(this.loader, net, F, { Track: this.RA.modules.track.Track, alignments: this.alignments, scene: env.root, mode: this.opts.turnouts }));
    env.limits.push(...rig.limits.map((l) => ({ category: "turnout", ...l })));
    env.info.turnoutModels = [...rig.items.values()].filter((o) => o.hasModel).length;
    this._track(env, net, F, rig); env.pickRoots.push(rig.group);
    const st = await this.loader.placeLocal("terminal.generic-union-style", { F, lod: undefined });
    if (st) { env.root.add(st); env.pickRoots.push(st); env.station = st; }
    const sur = this.opts.surroundings && (await this.loader.placeSurroundings("terminal.generic-union-style", navFrame(nav), F));
    if (sur) { env.root.add(sur.group); env.pickRoots.push(sur.group); env.equipment = new EquipmentRig(sur.root, nav); }
    env.faces = faceOverlay(env.routes, this.RA.modules.track.Track, F, { scene: env.root }); env.faces.visible = this.opts.faces;
    env.limits.push({ category: "station", why: "Generic Union-style terminal is GENERATED (no visual review requested) and is not Toronto Union; the Union schematic is IN PROGRESS upstream" });
  }

  /** A station-local model (GTA station, Union schematic). Tracks are drawn procedurally from the nav graph's track offsets: stations ship no track geometry upstream. */
  async _local(env, id, place, { tracks = true } = {}) {
    const F = (env.F = makeFrame([0, 0])), a = this.reg.get(id);
    env.info = { name: a.name, station: id };
    const m = await this.loader.placeLocal(id, { origin: [0, 0], heading: place.heading ?? 0, F, extra: {} });
    if (m) { env.root.add(m); env.pickRoots.push(m); env.station = m; } else env.limits.push({ category: "station", why: this.reg.tier(id).label });
    return { F, m };
  }
  _straightTracks(env, nav, F, half) {
    const edges = {};
    for (const t of nav.tracks) { const y = t.y, id = `T${t.number}`; edges[id] = { id, length: 2 * half, geom: { at: (s) => ({ x: s - half, y, heading: 0, curvature: 0 }), length: 2 * half } }; }
    this._track(env, { edges }, F, null);
    env.limits.push({ category: "track", why: "GTA station GLBs contain platforms, ground and furniture but no rails: tracks are drawn procedurally from the walking network's track offsets (straight)" });
  }
  async _gta(env, id) {
    const s = await loadGtaStation(this.io, id, { origin: [0, 0], heading: 0 }), { F } = await this._local(env, id, {});
    env.nav = s.nav; env.spec = s.spec;
    const half = 260; this._straightTracks(env, s.nav, F, half);
    env.info.inventory = stationFeatureInventory(s.spec, s.nav);
    env.info.tracks = s.nav.tracks.length; env.info.platforms = s.nav.platforms.length;
    const key = id, sur = this.opts.surroundings && (await this.loader.placeSurroundings(key, s.frame, F));
    if (sur) { env.root.add(sur.group); env.pickRoots.push(sur.group); env.equipment = new EquipmentRig(sur.root, s.nav); }
    else env.limits.push({ category: "surroundings", why: `no surroundings model for ${id} upstream (OI-I3): walking network and device positions load, equipment models do not` });
  }
  async _yard(env, id) {
    const y = await loadYard(this.io, id), { F } = await this._local(env, id, {});
    env.spec = y.spec; env.info.kind = "yard";
    const dims = y.spec; env.info.tracks = dims.tracks?.length ?? dims.track_count?.value ?? null;
    env.limits.push({ category: "yard", why: "yard GLB includes tracks, ballast and facilities as merged parts; turnouts, signals and equipment inside yards are not separate upstream instances" });
  }

  // ------------------------------------------------------------------ operation hooks
  _boards(env) {
    const eq = env.equipment; if (!eq) return;
    for (const d of eq.list("departure_board")) eq.drawScreen(d.id, [{ text: "FALLOWFIELD DEPARTURES".slice(0, 26), colour: "#ffcc33", y: 34, size: 26 }, { text: "VIA 51  OTTAWA     PLAT 1  BOARDING", y: 80, size: 22 }, { text: "VIA 53  TORONTO    PLAT 2  ON TIME", y: 112, size: 22 }], { w: 640, h: 300 });
    for (const d of eq.list("platform_display")) eq.drawScreen(d.id, [{ text: `Platform ${(d.id.match(/P(\d)/) ?? [])[1] ?? ""}`, colour: "#ffcc33", y: 34 }, { text: "VIA 51  BOARDING", y: 80 }]);
  }
  setSwitch(node, position) { const sw = this.env?.net?.switches[node]; if (sw) { sw.position = position; this.onChange(this.state()); } }
  setAspect(id, a) { this.env?.signals?.setAspect(id, a); }
  /** Fly the camera to a placed instance: { signal: id } | { switch: node } | { consist: 0 }. Returns the world position it looked at. */
  focus({ signal, switch: node, consist, dist = 28 } = {}) {
    const e = this.env, o = signal ? e.signals?.items.get(signal)?.group : node ? e.switches?.items.get(node)?.group : consist !== undefined ? e.consists[consist]?.group : null;
    if (!o) return null;
    const b = new THREE.Box3().setFromObject(o), c = b.getCenter(new THREE.Vector3());
    this.controls.target.copy(c); this.camera.position.set(c.x - dist * 0.6, Math.max(6, dist * 0.55), c.z + dist * 0.8); this.controls.update(); return c;
  }
  setFaces(on) { this.opts.faces = on; if (this.env?.faces) this.env.faces.visible = on; }

  /** Stop a consist at a platform face with its doors aligned (RailwayAssets train_position), returns the alignment report. */
  async placeConsist(consistId, faceId, { orientation = 1, lod = 1 } = {}) {
    const env = this.env, face = env.routes.faces.find((f) => f.id === faceId), tr = new this.RA.modules.track.Track(env.routes.tracks[face.track_id]);
    const pos = JSON.parse(await this.io.readText(this.reg.consists().find((c) => c.id === consistId).positioning));
    const align = alignConsistToFace(this.RA.modules.train_position, tr, pos, face, { orientation });
    const cons = await this.loader.placeConsist(consistId, tr, align.sFront, env.F, { orientation, lod });
    env.root.add(cons.group); env.pickRoots.push(cons.group); env.consists.push(cons);
    cons.align = align; this.onChange(this.state()); return { consist: cons, align };
  }
  removeConsists() { const env = this.env; for (const c of env?.consists ?? []) { env.root.remove(c.group); env.pickRoots = env.pickRoots.filter((r) => r !== c.group); } if (env) env.consists = []; this.select(null); }
  setDoors(p) { for (const c of this.env?.consists ?? []) c.setDoors(p); }

  state() {
    const e = this.env; if (!e) return null;
    return { id: e.id, info: e.info, limits: e.limits, report: this.loader.report.slice(), opts: { ...this.opts },
      switches: e.net ? Object.fromEntries(Object.entries(e.net.switches).map(([k, v]) => [k, { position: v.position, model: e.switches?.items.get(k)?.hasModel ?? false }])) : null,
      consists: e.consists.map((c) => ({ id: c.group.name, cars: c.cars.map((x) => ({ index: x.index, spec: x.spec, hasDoors: x.hasDoors, doorsStatus: x.doorsStatus })), align: c.align && { sFront: c.align.sFront, summary: c.align.summary, missing: c.align.doorsMissing } })),
      tally: tally(this.reg) };
  }

  // ------------------------------------------------------------------ camera, picking
  fit(env) {
    const box = new THREE.Box3().setFromObject(env.root.children.find((c) => c.name.startsWith("station:") || c.name.startsWith("local:")) ?? env.root);
    if (box.isEmpty()) box.setFromCenterAndSize(new THREE.Vector3(0, 0, 0), new THREE.Vector3(200, 10, 60));
    const c = box.getCenter(new THREE.Vector3()), r = Math.max(60, box.getSize(new THREE.Vector3()).length() * 0.45);
    this.controls.target.set(c.x, 0, c.z); this.camera.position.set(c.x - r * 0.35, r * 0.45, c.z + r * 0.9); this.controls.update();
  }
  resize() { const w = this.host.clientWidth || innerWidth, h = this.host.clientHeight || innerHeight; this.renderer.setSize(w, h); this.camera.aspect = w / h; this.camera.updateProjectionMatrix(); }
  select(s) { this.sel = s; this.onSelect(s); }
  _bind() {
    const el = this.renderer.domElement; let down = null; this._offs = [];
    const on = (t, ty, f) => { t.addEventListener(ty, f); this._offs.push(() => t.removeEventListener(ty, f)); };
    on(el, "pointerdown", (e) => { down = { x: e.clientX, y: e.clientY, t: performance.now() }; });
    on(el, "pointerup", (e) => { if (!down || e.button !== 0) return; if (Math.hypot(e.clientX - down.x, e.clientY - down.y) < 5 && performance.now() - down.t < 600) this.pickAt(e.clientX, e.clientY); down = null; });
    on(window, "resize", () => this.resize());
  }
  pickAt(cx, cy) {
    const r = this.renderer.domElement.getBoundingClientRect();
    this.ray.setFromCamera(new THREE.Vector2(((cx - r.left) / r.width) * 2 - 1, -((cy - r.top) / r.height) * 2 + 1), this.camera);
    const hit = pickInfra(this.ray, this.env?.pickRoots ?? []);
    if (!hit) { this.select(null); return null; }
    const { root, point, ...rest } = hit; this.selRoot = root; this.select({ ...rest, point: { x: point.x, y: point.y, z: point.z } });
    return rest;
  }
  _frame() {
    if (this.disposed) return;
    this.env?.switches?.update();
    this.controls.update();
    const t = this.controls.target; this.sun.position.set(t.x + 70, t.y + 110, t.z + 50); this.sun.target.position.copy(t); this.sun.target.updateMatrixWorld();
    const sc = this.sun.shadow.camera, d = Math.min(220, Math.max(90, this.camera.position.distanceTo(t) * 0.8));
    if (sc.right !== d) { sc.left = -d; sc.right = d; sc.top = d; sc.bottom = -d; sc.updateProjectionMatrix(); }
    this.sky.position.copy(this.camera.position);
    if (this.selRoot && this.sel) { const b = new THREE.Box3().setFromObject(this.selRoot); this.marker.visible = !b.isEmpty() && b.getSize(new THREE.Vector3()).length() < 400; if (this.marker.visible) { b.getCenter(this.marker.position); b.getSize(this.marker.scale); this.marker.scale.addScalar(0.4); } } else this.marker.visible = false;
    this.renderer.render(this.scene, this.camera);
  }
  dispose() { this.disposed = true; this.renderer.setAnimationLoop(null); for (const f of this._offs) f(); this.controls.dispose(); this.renderer.dispose(); this.renderer.domElement.remove(); }
}

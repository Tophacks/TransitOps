// The authoritative RailOps world: ONE state shared by the 3D scene, the contextual panels and the communications panel.
// Every user interaction goes through the command methods below (assign platform, take control, throw a switch, spawn a set...),
// and every one is checked against the same interlocking and occupancy as the autonomous traffic.
import { Network, PathTrack, APP_PIECE, APPROACH_LENGTH } from "./network.js";
import { Interlocking, SignalSystem, Aspect, ASPECT_NAME } from "./interlocking.js";
import { Geo, BERTH, PLATFORM_U, KMH } from "./geo.js";
import { Train } from "./train.js";
import { Comms } from "./comms.js";
import { Visit } from "./visit.js";
import { Fleet, defaultScenario, continuousScenario } from "./fleet.js";          // fleet: persistent vehicle identity (see docs/railops-fleet.md)
import { FleetBridge, BOUNDARY } from "./fleet-bridge.js";

const A_HOME = APPROACH_LENGTH - 27, A_NECK = 650, A_EXIT = 40, A_DEPART = 100;      // approach coordinates (m from the far west end)
const NECK_ENDS_S = 25;                                                              // driver walks to the other cab
const DOOR_OPEN_DELAY = 5;

export class World {
  constructor({ RA, seed = 7, script = true, auto = true, continuous = false, fleetScenario = null, net = null } = {}) {
    this.RA = RA; this.dt = 0.1; this.t = 0; this.hopReach = Infinity; this.acc = 0; this.second = 0; this.seed = seed; this.scale = 1;
    this.net = net ?? new Network(RA.data.ott, RA);
    this.geo = new Geo(this.net, RA.data.ott, RA.data.nav);
    this.il = new Interlocking(this.net);
    this.signals = this._makeSignals();
    this.ss = new SignalSystem(this.il, this.signals.map((s) => ({ id: s.id, controlled: true, protects: [] })));
    this.heldSignals = new Set();
    this.routeOwner = {};
    this.cars = this._cars();
    this.stocks = { via: { id: "via", consist: RA.data.consist, positioning: RA.data.positioning, cars: this.cars }, go: { id: "go", consist: RA.data.goConsist, positioning: RA.data.goPositioning, cars: this._cars(RA.data.goPositioning) } };   // rolling-stock families the physics and the view can run
    this.aServ = RA.data.coachSpec.braking.service_brake_rate.value;
    this.brakePlan = this.aServ * 0.55;
    this.doorOpenS = RA.data.coachSpec.doors.nominal_open_time.value;
    this.trains = new Map(); this.visits = new Map();
    this.requests = new Map(); this.comms = new Comms(this); this.comms.auto = auto;
    this.events = []; this.violations = 0; this._viol = new Set(); this.protectionLog = [];
    this.equipment = this._initEquipment(); this.removedDevices = new Set();
    this.staff = this._makeStaff();
    this.rngSeed = seed; this.counter = 0; this.listeners = new Set();
    this.script = [];
    // fleet: every vehicle and trainset exists once in `this.fleet`; sim trains are only the currently modelled view of them
    this.fleet = new Fleet({ scenario: fleetScenario ?? (continuous ? continuousScenario() : defaultScenario()), now: () => this.t });
    this.bridge = new FleetBridge(this, { continuous });
    if (continuous) this._continuousScript(); else if (script) this._demoScript();
  }

  // ------------------------------------------------------------------ setup
  _cars(positioning = this.RA.data.positioning) {
    return positioning.vehicles.map((v) => {
      const go = v.spec.startsWith("go-transit"), kind = v.spec.includes("scv42") || v.spec.includes("mp40") ? "loco" : v.spec.includes("cab-car") ? "cab" : "coach";
      return { index: v.index, label: v.label, spec: v.spec, kind, glb: (go ? "go" : "") + kind, length: v.length, doors: v.doors, hasDoors: !!v.doors };
    });
  }
  nextSeed() { return (this.rngSeed = (this.rngSeed * 1103515245 + 12345) >>> 0) % 100000 + 1; }
  navNow() {                                     // station network for new visits, honouring user-placed/removed equipment
    const nav = this.RA.data.nav;
    if (!this._navCache || this._navDirty) {
      const devs = nav.devices.filter((d) => !this.removedDevices.has(d.id));
      for (const e of this.equipment) if (e.user && NAV_KIND[e.kind]) devs.push({ id: e.id, kind: NAV_KIND[e.kind], x: e.u, y: e.v, z: e.z ?? 2, range: 30, staffed: true, status: "user-placed" });
      this._navCache = { ...nav, devices: devs }; this._navDirty = false;
    }
    return this._navCache;
  }
  /** Door positions (window u) per car, for a train standing at a platform. */
  _doorsByCar(tr) {
    const poses = tr.carPoses(), out = [];
    for (let i = 0; i < poses.length; i++) {
      const car = tr.cars[i], p = poses[i], us = [];
      if (car.hasDoors) for (const lf of car.doors.leaves) {
        const xm = (lf.x_range[0] + lf.x_range[1]) / 2, c = Math.cos(p.yaw), sn = Math.sin(p.yaw);
        us.push(+this.geo.worldToNav(p.x + c * xm - sn * lf.y_surface, p.y + sn * xm + c * lf.y_surface)[0].toFixed(3));
      }
      out.push(us);
    }
    return out;
  }
  lockedDoorX(tr, x) { if (!tr.lockedCars.size) return false; const d = this._doorsByCar(tr); return [...tr.lockedCars].some((i) => d[i]?.some((u) => Math.abs(u - x) < 0.01)); }
  _makeSignals() {
    const g = this.geo, sig = [];
    const onTrack = (n, u, dir, id, kind) => { const piece = g.pieceAtU(g.trackId(n), u), s = g.uToTrackS(g.trackId(n), u); sig.push({ id, label: id.replace("OTT.", ""), kind, edge: piece.edge, dir, s: s - piece.s0, track: n, held: false }); };
    sig.push({ id: "OTT.H", label: "H (home)", kind: "mast", edge: `OTT.APP.${this.net.appPieces.length - 1}`, dir: 1, s: APP_PIECE - 25 - 2, track: null, held: false });
    for (let n = 1; n <= 5; n++) onTrack(n, 592, -1, `OTT.D${n}`, "dwarf");          // starters at the west end of the platforms
    for (let n = 6; n <= 8; n++) onTrack(n, 592, -1, `OTT.Y${n}`, "dwarf");          // yard exit signals
    return sig;
  }
  signalById(id) { return this.signals.find((s) => s.id === id); }
  signalPose(sig) {
    const E = this.net.edges[sig.edge], p = E.geom.at(sig.s), h = sig.dir > 0 ? p.heading : p.heading + Math.PI;
    const side = 3.2, nx = Math.sin(h), ny = -Math.cos(h);                 // right of the direction of travel
    return { x: p.x + nx * side, y: p.y + ny * side, yaw: h, trackX: p.x, trackY: p.y };
  }
  occupiedExcluding(trId) { const o = new Set(); for (const t of this.trains.values()) if (t.id !== trId && t.phase !== "gone") for (const e of t.coverage()) o.add(e); return o; }
  aspectOf(sig) {
    const r = this.ss.routeOf(sig.id);
    const owner = r ? this.routeOwner[r.id] : null;
    return this.ss.aspect(sig.id, this.occupiedExcluding(owner));
  }
  _initEquipment() {
    const out = [];
    for (const d of this.RA.data.nav.devices) if (["departure_board", "platform_display", "staff_post", "wayfinding_sign", "pa_speaker"].includes(d.kind))
      out.push({ id: d.id, kind: d.kind, u: d.x, v: d.y, z: d.z, user: false });
    return out;
  }
  _makeStaff() {
    const g = this.geo, st = [];
    const add = (id, role, name, u, v, extra = {}) => { const [x, y] = g.navToWorld(u, v); st.push({ id, role, name, x, y, hx: x, hy: y, tx: x, ty: y, speed: 1.4, task: "idle", yaw: 0, ...extra }); };
    add("staff-concourse", "station", "Station agent", 851.78, 63.32);
    add("staff-supervisor", "station", "Station supervisor", 825, 66);
    add("plat-S1", "platform", "Platform attendant (platform 1)", 905, 50.3, { platform: "S1" });
    add("plat-I1", "platform", "Platform attendant (platforms 2/3)", 905, 37.3, { platform: "I1" });
    add("plat-I2", "platform", "Platform attendant (platforms 3/4)", 905, 27.8, { platform: "I2" });
    add("plat-I3", "platform", "Platform attendant (platforms 4/5)", 905, 18.3, { platform: "I3" });
    add("maint-1", "maintenance", "Maintenance technician", 330, -6);
    add("maint-2", "maintenance", "Maintenance technician", 340, -7);
    add("yard-1", "yard", "Yard operator", 1130, 6.7);
    return st;
  }
  on(fn) { this.listeners.add(fn); return () => this.listeners.delete(fn); }
  emit(kind, data) { const e = { t: this.t, kind, ...data }; this.events.push(e); if (this.events.length > 2000) this.events.shift(); for (const f of this.listeners) f(e); return e; }

  // ------------------------------------------------------------------ time
  step(realDt) {
    this.acc += realDt * this.scale;
    let guard = 0;
    while (this.acc >= this.dt - 1e-9 && guard++ < 400) { this.acc -= this.dt; this.substep(); }
  }
  substep() {
    this.t += this.dt;
    for (const tr of this.trains.values()) {
      if (tr.phase === "gone") continue;
      tr.stepPhysics();
      this._doorAnim(tr);
      this._detectArrival(tr);
    }
    for (const v of this.visits.values()) this._visitEvents(v, v.advance(this.dt));
    this._moveStaff();
    this.second += this.dt;
    if (this.second >= 1 - 1e-9) { this.second -= 1; this.dispatch(); }
  }
  /** Door animation. Each car has two door sides (local +y / -y): a side opens only where the door plan allows it (beside the platform deck), never while the
   *  train moves, never on a locked car. `doorP[i]` stays the car's largest leaf progress, so every existing "all doors closed" test keeps its meaning. */
  _doorAnim(tr) {
    const { stepDoor } = this.RA.modules.doors;
    const meta = this.RA.data.coachMeta.doors, still = !tr.moving && Math.abs(tr.v ?? 0) <= 0.05;
    tr.doorPs ??= tr.cars.map(() => [0, 0]);
    for (let i = 0; i < tr.cars.length; i++) {
      if (!tr.cars[i].hasDoors) continue;
      const want = tr.lockedCars.has(i) || !still ? 0 : tr.doorsTarget, m = tr.doorMask?.[i], ps = tr.doorPs[i];
      for (let l = 0; l < 2; l++) ps[l] = stepDoor(meta, ps[l], want && (!m || m[l]) ? 1 : 0, this.dt);
      tr.doorP[i] = Math.max(ps[0], ps[1]);
    }
  }
  /** Which door sides of each car may open here: [[pos, neg], ...] or null (no side information: every door). Ottawa: platform faces of the stopped track. */
  _doorMaskFor(tr) {
    const n = tr.stopTrack; if (typeof n !== "number") return null;
    const faces = this.geo.facesOf(n); if (!faces.length) return null;
    const poses = tr.carPoses(), nav = this.RA.data.nav, all = [];
    for (let i = 0; i < poses.length; i++) {
      const car = tr.cars[i], p = poses[i]; if (!car.hasDoors) continue;
      for (const lf of car.doors.leaves) {
        const xm = (lf.x_range[0] + lf.x_range[1]) / 2, c = Math.cos(p.yaw), s = Math.sin(p.yaw);
        const [u, v] = this.geo.worldToNav(p.x + c * xm - s * lf.y_surface, p.y + s * xm + c * lf.y_surface);
        all.push({ i, l: lf.y_surface >= 0 ? 0 : 1, u, v });
      }
    }
    if (!all.length) return null;
    const mid = all.reduce((a, b) => a + b.v, 0) / all.length, mask = tr.cars.map(() => [false, false]), bad = tr.cars.map(() => [false, false]);
    for (const a of all) {
      const side = a.v >= mid ? 1 : -1, ok = faces.some((f) => (nav.platforms.find((q) => q.id === f.platform)?.faces.find((x) => x.track === n)?.side ?? 0) === side && a.u >= f.u0 - 0.5 && a.u <= f.u1 + 0.5);
      mask[a.i][a.l] = true; if (!ok) bad[a.i][a.l] = true;
    }
    return mask.map((m, i) => m.map((x, l) => x && !bad[i][l]));
  }

  // ------------------------------------------------------------------ trains
  makeTrain(o) { const tr = new Train(this, o); this.trains.set(tr.id, tr); return tr; }
  /** Spawn a stabled Venture set on a platform/yard track. Returns {ok, reason, train}. facing +1: locomotive east. */
  spawnStabled({ track, uFront = BERTH.far, facing = 1, label, readyAt = Infinity, plan = null, stage = "stabled", control = "ato", trainset = null }) {
    const tid = this.geo.trackId(track), steps = this.geo.trackSteps(tid, 1), L = this.RA.data.consist.length;
    const s = this.geo.uToTrackS(tid, uFront);
    const id = label ?? this._nextId("V");
    const path = new PathTrack(this.net, steps);
    const sFront = facing > 0 ? s : s;                     // front = east end when facing +1; cab-leading (facing -1) front at the west end
    const sPhys = facing > 0 ? s : s - L;                  // physics "front" in path coordinates
    const cov = path.covered(sPhys, L);
    const others = this.occupiedExcluding(null);
    const busy = [...cov].filter((e) => others.has(e));
    if (sPhys - L < -30 && facing > 0) return { ok: false, reason: "does not fit on this track" };
    if (busy.length) return { ok: false, reason: `track section ${busy[0].replace("OTT.", "")} is occupied` };
    const act = [...this.il.active.values?.() ?? Object.values(this.il.active)].filter((r) => [...cov].some((e) => r.edges.has(e)));
    if (act.length) return { ok: false, reason: `a route is set over this section (${act[0].id.slice(0, 18)}…)` };
    const fts = trainset ? this.fleet.get(trainset) : (this.fleet.claimUnplaced("OTT") ?? this.fleet.claimForPlacement("OTT"));     // fleet: a set can only appear if a trainset exists for it
    if (!fts) return { ok: false, reason: "every trainset in the fleet is in use elsewhere" };
    let st = steps, sp = sPhys;
    if (facing < 0) { st = this.geo.trackSteps(tid, -1); sp = path.length - (s - L) - L + 0; sp = path.length - (s - L); }
    const tr = this.makeTrain({ id, label: id, steps: st, s: facing > 0 ? sPhys : path.length - (s - L), facing });
    // facing -1: the front (cab car) is the WEST end on this track's west-east path; the reversed path starts at the east end
    tr.ma = tr.s; tr.stage = stage; tr.readyAt = readyAt; tr.plan = plan; tr.phase = "standing"; tr.control0 = control;
    tr.sim.setBrake(1);
    this.bridge.bind(tr, fts, `track ${track}`);
    this.emit("spawn", { train: id, track, trainset: fts.id });
    return { ok: true, train: tr };
  }
  _nextId(p) { this.counter++; return `${p}${this.counter}`; }
  /** An arrival from Fallowfield onto the approach; blocked (retry) while the approach is occupied. */
  spawnArrival({ label, plan, v0 = 11 }) {
    const fts = this.fleet.peekInbound(BOUNDARY); if (!fts) return null;          // fleet: nothing waits at the boundary, nothing may appear
    plan = plan ?? this.bridge.rotation.arrivalPlan(fts, this.fleet.boundaries[BOUNDARY].node);
    const steps = this.net.appPieces.map((e) => [e, 1]);
    const L = this.RA.data.consist.length;
    const path = new PathTrack(this.net, steps), others = this.occupiedExcluding(null);
    const s0 = 60, cov = path.covered(s0, L);
    const locked = Object.values(this.il.active).some((r) => [...cov].some((e) => r.edges.has(e)));
    if ([...cov].some((e) => others.has(e)) || locked) return null;                 // spawn_blocked: the approach is occupied or in use
    if (this.platformOptions().filter((o) => !o.hold).length <= this._unassignedInbound()) { this._heldAtFF = true; return null; }      // held at Fallowfield: no platform at Ottawa
    const keep = this.counter, id = label ?? this._nextId("V");
    const tr = this.makeTrain({ id, label: id, steps, s: s0, facing: 1 });
    tr.sim.y[1] = v0; tr.sim.stationary = false; tr.sim._refresh();
    tr.plan = plan; tr.stage = "approach"; tr.phase = "moving"; tr.ma = s0; tr.homeRequested = true;
    if (!this.requestHop(tr, { type: "home" }, true).granted) { this.trains.delete(id); this.counter = keep; return null; }
    this.bridge.arrive(tr, fts, plan);
    this.emit("spawn", { train: id, approach: true, trainset: fts.id });
    return tr;
  }
  removeTrain(tr, why) {
    this.bridge.removed(tr, why);                                                 // fleet: the set leaves the modelled network, still accounted for
    tr.phase = "gone"; tr.stage = "gone";
    if (tr.hopId && this.il.active[tr.hopId]) delete this.il.active[tr.hopId];
    const v = this.visits.get(tr.id); if (v) { v.closeNow(); }
    this.emit("despawn", { train: tr.id, why });
  }

  // --- movement authority -------------------------------------------------------------------------------------------
  _frontEdge(tr) { const i = tr.path.index(Math.min(Math.max(tr.s, 0), tr.path.length - 1e-6)); return [i, tr.steps[i]]; }
  /** Plan a path for the goal, or null. goal: {type:'home'|'berth'|'neck'|'exit', track?, berth?} */
  _plan(tr, goal) {
    const [iF, st] = this._frontEdge(tr), net = this.net, g = this.geo;
    let goalEdge, goalDir, local;
    if (goal.type === "home" || goal.type === "neck" || goal.type === "exit") {
      const a = goal.type === "home" ? A_HOME : goal.type === "neck" ? A_NECK : A_EXIT, k = Math.min(Math.floor(a / APP_PIECE), net.appPieces.length - 1);
      goalEdge = net.appPieces[k]; goalDir = goal.type === "home" ? 1 : -1;
      local = goalDir > 0 ? a - k * APP_PIECE : (k + 1) * APP_PIECE - a;
    } else if (goal.type === "cpberth") {                 // line stations / passing places: {edge, dir, local} resolved by the region layer
      goalEdge = goal.edge; goalDir = goal.dir; local = goal.local;
    } else {
      const tid = g.trackId(goal.track), u = goal.berth === "near" ? BERTH.near : BERTH.far, piece = g.pieceAtU(tid, u);
      goalEdge = piece.edge; goalDir = 1; local = g.uToTrackS(tid, u) - piece.s0;
    }
    const path = (st[0] === goalEdge && st[1] === goalDir) ? [st] : net.shortestPath(st, goalEdge, goalDir);
    if (!path) return null;
    return { iF, path, goalEdge, goalDir, local, goal };
  }
  /** Edges where a train may be held mid-route (assumed block boundaries): the Ottawa approach pieces and, on the region graph, line blocks and sections. */
  _isBlockEdge(e) { return e.startsWith("OTT.APP.") || (this.net.region && ["section", "block"].includes(this.net.edges[e].kind)); }
  _routeId(path) { return "R:" + path.map(([e, d]) => `${e}${d > 0 ? "+" : "-"}`).join(">"); }
  _entrySignal(tr, path, fromS) {
    let off = 0;
    const sub = new PathTrack(this.net, path);
    for (let i = 0; i < path.length; i++) {
      const [e, d] = path[i];
      for (const sg of this.signals) if (sg.edge === e && sg.dir === d) {
        const along = off + (d > 0 ? sg.s : this.net.edges[e].length - sg.s);
        if (i > 0 || along >= fromS - 1) return sg.id;
      }
      off += this.net.edges[e].length;
    }
    return "S:" + path[0][0];
  }
  /** Try to extend the train's authority towards its goal (whole route, else to the furthest free hold point on the approach). */
  requestHop(tr, goal, quiet = false) {
    const plan = this._plan(tr, goal);
    if (!plan) { if (!quiet) this._refuse(tr, goal, ["no path"]); return { granted: false, reasons: ["no path"] }; }
    const reasonsAll = [];
    const cuts = [{ path: plan.path, local: plan.local, hold: false, full: true }];
    let jMax = plan.path.length - 1;
    if (this.hopReach < Infinity) {                    // region: authority is granted a bounded distance ahead (rolling extension), never the whole line
      let acc = -((tr.s - tr.path.offsets[plan.iF]) || 0), j = 0;
      for (; j < plan.path.length; j++) { acc += this.net.edges[plan.path[j][0]].length; if (acc > this.hopReach) break; }
      if (j < plan.path.length) { cuts.length = 0; jMax = Math.max(1, j); while (jMax < plan.path.length - 1 && !this._isBlockEdge(plan.path[jMax - 1][0])) jMax++; }   // never cut inside a siding/station window: run on to the next block boundary, else the hold point stays behind us for ever
    }
    // partial hold points: end of an approach piece (assumed block sections), furthest first
    for (let j = jMax; j >= 1; j--) {
      const [e, d] = plan.path[j - 1];
      if (this._isBlockEdge(e) && cuts.length < 12) cuts.push({ path: plan.path.slice(0, j), local: this.net.edges[e].length - 2, hold: true, full: false });
    }
    for (const c of cuts) {
      const res = this._tryRoute(tr, plan, c);
      if (res.granted) { tr.goal = goal; tr.lastReasons = c.full ? [] : reasonsAll.slice(0, 4); return res; }      // a partial grant keeps why the longer routes were refused
      reasonsAll.push(...res.reasons);
    }
    if (!quiet) this._refuse(tr, goal, reasonsAll);
    tr.lastReasons = reasonsAll;
    return { granted: false, reasons: reasonsAll };
  }
  _tryRoute(tr, plan, c) {
    const { path, local } = c, [iF] = [plan.iF];
    const others = this.occupiedExcluding(tr.id);
    const rid = this._routeId(path);
    // The approach is single track: one direction of traffic at a time (checked across all its pieces, not just shared edges).
    const appDir = (path.find(([e]) => e.startsWith("OTT.APP.")) ?? [])[1];
    if (appDir) {
      for (const o of this.trains.values()) {
        if (o.id === tr.id || o.phase === "gone") continue;
        const onApp = [...o.coverage()].some((e) => e.startsWith("OTT.APP."));
        const rt = o.hopId && this.il.active[o.hopId] ? this.il.routes[o.hopId].path.find(([e]) => e.startsWith("OTT.APP.")) : null;
        if (!onApp && !rt) continue;
        const dir = rt ? rt[1] : this._frontEdge(o)[1][1];
        if (dir !== appDir) return { granted: false, reasons: [`approach in use by ${o.id} running the other way`] };
      }
    }
    const lock = this.extraRouteCheck?.(tr, path);
    if (lock) return { granted: false, reasons: [lock] };
    const entry = this._entrySignal(tr, path, 0);
    try { if (!this.il.routes[rid]) this.il.defineRoute(rid, path, entry, null, PARAMS_DIV); }
    catch (e) { return { granted: false, reasons: [String(e.message)] }; }
    const r = this.il.routes[rid];
    const bad = Object.entries(r.positions).filter(([n, p]) => this.net.switches[n].position !== p && !this.il.canMoveSwitch(n, p, others).granted);
    if (bad.length) return { granted: false, reasons: [`switch ${bad[0][0].replace("OTT.", "")} cannot move: ${this.il.canMoveSwitch(bad[0][0], bad[0][1], others).reasons[0]}`] };
    const old = tr.hopId, hadOld = old && this.il.active[old];
    if (hadOld) delete this.il.active[old];
    const res = this.il.request(rid, others, { heldSignals: this.heldSignals });
    if (!res.granted) { if (hadOld) this.il.active[old] = this.il.routes[old]; return { granted: false, reasons: res.reasons.map((x) => x.replace(/OTT\./g, "")) }; }
    // rebuild: history behind the rear + the new path
    const iR = tr.path.index(Math.max(tr.s - tr.L - 1, 0)), hist = tr.steps.slice(iR, plan.iF);
    const steps = [...hist, ...path];
    const np = new PathTrack(this.net, steps), kF = hist.length;
    const localFront = tr.s - tr.path.offsets[plan.iF];
    tr.rebase(steps, np.offsets[kF] + localFront);
    tr.ma = np.offsets[steps.length - 1] + local; tr.maHold = c.hold; tr.hopId = rid; tr.hopGoal = plan.goal;
    this.routeOwner[rid] = tr.id; tr.buildProfile();
    this.emit("authority", { train: tr.id, route: rid, hold: c.hold, goal: plan.goal });
    return { granted: true, reasons: [] };
  }
  _refuse(tr, goal, reasons) {
    if (tr.refusedLogged !== JSON.stringify(goal)) { tr.refusedLogged = JSON.stringify(goal); tr.refusedAt = this.t; }
    this.emit("refused", { train: tr.id, goal, reasons: reasons.slice(0, 2) });
  }
  /** Sectional route release: as the rear of a train clears the first sections of its route they are released (the same Python-API
   *  calls: release, then request the shorter remaining route). Without it one long route would lock the whole ladder. */
  _trimRoute(tr) {
    if (!tr.hopId || !this.il.active[tr.hopId]) return;
    const r = this.il.routes[tr.hopId], path = r.path, iR = tr.path.index(Math.max(tr.s - tr.L - 1, 0));
    const ahead = new Set(tr.steps.slice(iR).map(([e]) => e));
    let k = 0;
    while (k < path.length - 1 && !ahead.has(path[k][0])) k++;
    if (k === 0) return;
    const rest = path.slice(k), rid = this._routeId(rest), others = this.occupiedExcluding(tr.id);
    if (!this.il.routes[rid]) this.il.defineRoute(rid, rest, this._entrySignal(tr, rest, 0), null, PARAMS_DIV);
    const old = tr.hopId; delete this.il.active[old];
    const res = this.il.request(rid, others, { heldSignals: this.heldSignals });
    if (!res.granted) { this.il.active[old] = this.il.routes[old]; return; }
    tr.hopId = rid; this.routeOwner[rid] = tr.id;
  }
  _detectArrival(tr) {
    if (tr.stage !== "moving" && tr.stage !== "wait_assign" && tr.stage !== "wait_route" && tr.stage !== "approach") return;
    const d = tr.ma - tr.s;
    if (tr.goal && tr.goal.type === "exit" && tr.s >= tr.path.length - 1 && false) return;
    if (d < 3.0 && Math.abs(tr.v) < 0.05 && tr.hopId) this._arrived(tr, d);
  }
  _arrived(tr, d) {
    if (tr.maHold) { tr.atHold = true; if (tr.stage === "moving") tr.stage = "wait_route"; return; }
    const goal = tr.goal; if (!goal) { tr.atHold = true; return; }
    if (tr.hopId && this.il.active[tr.hopId]) delete this.il.active[tr.hopId];   // a standing consist is protected by occupancy
    tr.hopId = null; tr.atHold = false;
    this.emit("arrive", { train: tr.id, goal, stop_error_m: +d.toFixed(2) });
    this._onArrive(tr, goal);
  }

  // --- stages -------------------------------------------------------------------------------------------------------------
  trackStatus(n) {
    const tid = this.geo.trackId(n), edges = new Set(this.geo.trackPieces(tid).map((p) => p.edge)), occ = [];
    for (const t of this.trains.values()) if (t.phase !== "gone") for (const e of t.coverage()) if (edges.has(e)) { occ.push(t); break; }
    const own = (t) => { const tt = t.path.trackAt(Math.min(t.s, t.path.length - 1e-6)); return tt; };
    let kind = "free", at = null;
    if (occ.length) {
      kind = "occupied";
      if (occ.length === 1 && n <= 5) {
        const t = occ[0], uf = this._frontU(t, tid);
        if (uf !== null && uf >= BERTH.far - 6 && t.facing > 0) kind = "double";
        at = t.id;
      }
    }
    return { track: n, kind, trains: occ.map((t) => t.id), at };
  }
  /** window u of the east end of the train on a track (null if not on that track). */
  _frontU(t, tid) {
    const east = t.facing > 0 ? t.s : t.s - t.L; // chainage of the east end in this path's frame is not meaningful when reversed: use pose instead
    const cars = t.carPoses(); let best = -Infinity;
    for (const c of cars) { const [u] = this.geo.worldToNav(c.x, c.y); best = Math.max(best, u + 13); }
    return best;
  }
  /** Platform berths promised to trains still on their way (so two trains are never sent to the same berth). */
  _reserved(exceptId) {
    const r = new Set();
    for (const t of this.trains.values()) if (t.id !== exceptId && t.phase !== "gone" && t.target && t.target.track <= 5 && !["at_stop", "wait_depart"].includes(t.stage)) r.add(`${t.target.track}${t.target.berth}`);
    return r;
  }
  /** Arrivals committed to a platform but not yet assigned one (approach / waiting for assignment) plus yard trains heading out. */
  _unassignedInbound() {
    let n = 0;
    for (const t of this.trains.values()) if (t.phase !== "gone" && ["approach", "wait_assign"].includes(t.stage) && !t.target) n++;
    return n;
  }
  platformOptions(tr) {
    const opts = [], res = this._reserved(tr?.id);
    for (let n = 1; n <= 5; n++) {
      const st = this.trackStatus(n);
      if (st.kind === "free" && res.has(`${n}far`)) continue;
      if (st.kind === "double" && res.has(`${n}near`)) continue;
      if (st.kind === "free") opts.push({ id: `T${n}`, label: `Platform ${n}`, hint: n === 1 ? "free · level boarding" : "free", track: n, berth: "far" });
      else if (st.kind === "double") opts.push({ id: `T${n}n`, label: `Platform ${n} · double berth`, hint: `behind ${st.at}`, track: n, berth: "near", behind: st.at });
    }
    opts.push({ id: "hold", label: "Hold at home signal", hint: "wait for a platform", hold: true });
    return opts;
  }
  /** The automated controller's choice: a free platform, else the double berth whose far set leaves last. */
  autoPlatform(tr) {
    const opts = this.platformOptions(tr).filter((o) => !o.hold);
    const free = opts.filter((o) => o.berth === "far");
    if (free.length) { const pref = [1, 2, 4, 3, 5]; free.sort((a, b) => pref.indexOf(a.track) - pref.indexOf(b.track)); return free[0].id; }
    const dbl = opts.filter((o) => o.berth === "near");
    if (dbl.length) { dbl.sort((a, b) => (this.trains.get(b.behind)?.readyAt ?? 0) - (this.trains.get(a.behind)?.readyAt ?? 0)); return dbl[0].id; }
    return "hold";
  }
  yardOptions() {
    const opts = [];
    for (const n of [7, 6, 8]) { const st = this.trackStatus(n); if (st.kind === "free") opts.push({ id: `T${n}`, label: `Yard track ${n}`, hint: "free", track: n, berth: "far" }); }
    opts.push({ id: "hold", label: "Hold at the neck", hint: "wait", hold: true });
    return opts;
  }

  _askPlatform(tr) {
    if (tr.asked) return; tr.asked = true; tr.stage = "wait_assign";
    const pl = tr.plan ?? {};
    this.comms.request("operator", `${tr.label} (driver)`, `${tr.label} ${tr.atHold ? "at" : "approaching"} Ottawa home signal${pl.alight ? `, ${pl.alight} to alight` : ""}. Request platform assignment.`,
      this.platformOptions(tr).map((o) => ({ id: o.id, label: o.label, hint: o.hint, say: o.hold ? "hold at the home signal" : `proceed to ${o.label.toLowerCase()}` })),
      (opt) => { tr.asked = false; this._assign(tr, opt); }, { train: tr.label, kind: "platform", autoPick: () => this.autoPlatform(tr) });
  }
  _assign(tr, optId) {
    const o = optId === "hold" ? null : this.platformOptions(tr).find((x) => x.id === optId);
    if (!o) { tr.stage = "wait_assign"; tr.nextAsk = this.t + 60; return; }
    tr.target = { track: o.track, berth: o.berth }; tr.want = { type: "berth", ...tr.target };
    tr.stage = "wait_route";
    this._startVisitFor(tr, o.track);
    this.requestHop(tr, tr.want, false);
    this._afterHop(tr);
  }
  _afterHop(tr) { if (tr.hopId && tr.goal && this.il.active[tr.hopId]) tr.stage = "moving"; }
  _askYard(tr) {
    if (tr.asked) return; tr.asked = true; tr.stage = "wait_assign";
    this.comms.request("yard", `Yard operator`, `${tr.label} is at the neck, clear of the ladder, ends changed. Request yard track.`,
      this.yardOptions().map((o) => ({ id: o.id, label: o.label, hint: o.hint, say: o.hold ? "hold at the neck" : `to yard track ${o.track}` })),
      (opt) => { tr.asked = false; const o = this.yardOptions().find((x) => x.id === opt); if (!o || o.hold) { tr.nextAsk = this.t + 45; return; } tr.stage = "wait_route"; tr.target = { track: o.track, berth: "far" }; tr.want = { type: "berth", ...tr.target }; this.requestHop(tr, tr.want); this._afterHop(tr); },
      { train: tr.label, kind: "yard", autoPick: () => { const o = this.yardOptions()[0]; return o.id; } });
  }
  _askDepart(tr, why) {
    if (tr.asked) return; tr.asked = true; tr.stage = "wait_depart";
    const toYard = tr.plan?.kind === "terminate";
    const text = why === "yard" ? `${tr.label} prepared on yard track ${this.geo.trackNumber(this._trackOf(tr) ?? "OTT.T7")}, ready to leave for the platforms. Request movement to the neck.`
      : `${tr.label} doors closed, platform clear. Request movement authority ${toYard ? "to the neck for stabling" : "to Fallowfield (west)"}.`;
    this.comms.request(why === "yard" ? "yard" : "operator", why === "yard" ? "Yard operator" : `${tr.label} (driver)`, text,
      [{ id: "go", label: "Grant authority", say: "movement authority granted" }, { id: "hold", label: "Hold", say: "hold position" }],
      (opt) => { tr.asked = false; if (opt === "hold") { tr.nextAsk = this.t + 45; tr.stage = "wait_depart"; return; } this._beginDeparture(tr, why); },
      { train: tr.label, kind: "depart", autoPick: () => this._autoDepart(tr, why) });
  }
  /** Automated controller: release a train towards the neck only when somewhere is free for it to go (it would otherwise block the ladder). */
  _autoDepart(tr, why) {
    if (why === "yard") return this.platformOptions(tr).some((o) => !o.hold) ? "go" : "hold";
    if (tr.plan?.kind === "terminate") return this.yardOptions().some((o) => !o.hold) ? "go" : "hold";
    return "go";
  }
  _trackOf(tr) { const t = tr.path.trackAt(Math.min(tr.s, tr.path.length - 1e-6)); return t ? t.track : null; }
  _beginDeparture(tr, why) {
    const toYard = tr.plan?.kind === "terminate" || why === "yard";
    if (why === "yard") tr.job = null;                    // prepared: it is a service set from here on (otherwise its next departure request is taken for "leaving the yard" again and it shuttles between yard and platform for ever)
    if (tr.facing > 0) { this.changeEnds(tr); }
    tr.stage = "wait_route"; tr.leaving = true; tr.target = undefined;
    tr.want = toYard ? { type: "neck" } : { type: "exit" };
    this.bridge.beginDeparture(tr, why, toYard);
    this.requestHop(tr, tr.want, true); this._afterHop(tr);
  }
  /** Reverse the consist's end (the driver changes cab): path reversed over the consist, front = former rear (engine.maybe_reverse). */
  changeEnds(tr) {
    if (Math.abs(tr.v) > 0.05) return false;
    const i_f = tr.path.index(Math.min(tr.s, tr.path.length - 1e-6)), i_r = tr.path.index(Math.max(tr.s - tr.L, 0));
    const sub = tr.steps.slice(i_r, i_f + 1), newSteps = [...sub].reverse().map(([e, d]) => [e, -d]);
    const sNew = tr.path.offsets[i_f + 1] - (tr.s - tr.L);
    const old = tr.hopId; if (old && this.il.active[old]) delete this.il.active[old]; tr.hopId = null;
    tr.steps = newSteps; tr.path = new PathTrack(this.net, newSteps); tr.sim.y[0] = sNew; tr.sim._refresh();
    tr.facing = -tr.facing; tr.ma = sNew; tr.maHold = false; tr.va = null; tr.lim = null;
    this.emit("change_ends", { train: tr.id, facing: tr.facing });
    return true;
  }

  _startVisitFor(tr, trackNum) {
    const pl = tr.plan ?? {};
    const v = new Visit(this, tr, trackNum, { board: pl.board ?? 0, alight: pl.alight ?? 0, dwell: pl.dwell ?? 240 });
    this.visits.set(tr.id, v); tr.visit = v;
  }
  _onArrive(tr, goal) {
    tr.phase = "standing";
    if (goal.type === "berth") {
      const n = goal.track;
      if (n >= 6) { tr.stage = "stabled"; tr.job = "prepare"; tr.readyAt = this.t + (tr.plan?.prepare ?? 360); tr.plan = { kind: "service", board: 70, alight: 0, dwell: 240 };
        this.comms.say("yard", "Yard operator", `${tr.label} secured on yard track ${n}. Brakes applied, cab shut down.`, { train: tr.label }); return; }
      this._enterStop(tr, n);
    } else if (goal.type === "neck") {
      tr.stage = "turning"; tr.turnAt = this.t + NECK_ENDS_S;
      this.comms.say("operator", `${tr.label} (driver)`, `${tr.label} stopped at the neck, clear of the ladder. Changing ends.`, { train: tr.label });
    } else if (goal.type === "exit") {
      /* handled by the passing check in dispatch */
    }
  }
  _enterStop(tr, n) {
    this.bridge.atStop(tr);
    tr.stage = "at_stop"; tr.stopT = this.t; tr.stopTrack = n; tr.doorsOpened = false; tr.closed = false; tr.reported = {};
    const pl = tr.plan ?? {};
    let v = this.visits.get(tr.id);
    if (!v || v.track !== n) { this._startVisitFor(tr, n); v = this.visits.get(tr.id); }
    v.trainStopped(this._doorsU(tr), DOOR_OPEN_DELAY);
    tr.dwellMin = pl.dwell ?? 240; tr.closeAt = null;
    const pf = this.geo.facesOf(n).map((f) => f.platform);
    this.comms.say("operator", `${tr.label} (driver)`, `${tr.label} stopped at platform ${n}${tr.target?.berth === "near" ? " (near berth, double berthed)" : ""}. Doors opening.`, { train: tr.label });
    this._staffTo(n, tr);
  }
  /** Window-frame u of every door leaf on the train, from RailwayAssets' door geometry and the car poses. */
  _doorsU(tr) {
    const poses = tr.carPoses(), out = [];
    const { Track } = this.RA.modules.track;
    for (let i = 0; i < poses.length; i++) {
      const car = tr.cars[i], p = poses[i]; if (!car.hasDoors) continue;
      for (const lf of car.doors.leaves) {
        const xm = (lf.x_range[0] + lf.x_range[1]) / 2, rev = p.reversed_on_track, c = Math.cos(p.yaw), s = Math.sin(p.yaw);
        const [u] = this.geo.worldToNav(p.x + c * xm - s * lf.y_surface, p.y + s * xm + c * lf.y_surface);
        out.push(+u.toFixed(3));
      }
    }
    return [...new Set(out)].sort((a, b) => a - b);
  }

  // --- the 1 Hz dispatcher ---------------------------------------------------------------------------------------------
  dispatch() {
    this.bridge.pre();
    for (const e of this.script) if (!e.done && this.t >= e.t) { const r = e.fn(); if (r !== false) e.done = true; }
    this.comms.tick();
    for (const tr of [...this.trains.values()]) if (tr.phase !== "gone") { this._trimRoute(tr); this._dispatchTrain(tr); }
    this._invariants();
    this.bridge.post();
  }
  _dispatchTrain(tr) {
    const t = this.t;
    switch (tr.stage) {
      case "approach": case "wait_assign": {
        if (tr.stage === "approach" && !tr.asked && this._distToHome(tr) < 650) this._askPlatform(tr);
        else if (tr.stage === "approach" && tr.maHold && tr.atHold && !tr.moving && t >= (tr.nextTry ?? 0)) { tr.nextTry = t + 5; this.requestHop(tr, { type: "home" }, true); }   // held at a partial hold point short of home: keep asking (otherwise the single-track approach stays blocked for ever)
        else if (tr.stage === "wait_assign" && !tr.asked && tr.nextAsk && t >= tr.nextAsk) { tr.nextAsk = 0; this._reask(tr); }
        break;
      }
      case "wait_route": case "moving": {
        if (tr.want && (tr.maHold || !tr.hopId) && t >= (tr.nextTry ?? 0)) {
          tr.nextTry = t + 5;
          const r = this.requestHop(tr, tr.want, true);
          if (r.granted) { tr.stage = "moving"; tr.stoppedWaitingSince = 0; tr.delayReported = false; } else this._maybeDelay(tr, r.reasons);
        }
        if (tr.want?.type === "exit" && tr.facing < 0 && this._appCoord(tr) <= A_DEPART) this._departed(tr);
        break;
      }
      case "at_stop": this._dwell(tr); break;
      case "wait_depart": if (!tr.asked && tr.nextAsk && t >= tr.nextAsk) { tr.nextAsk = 0; this._askDepart(tr, tr.job === "prepare" ? "yard" : "stop"); } break;
      case "turning":
        if (t >= tr.turnAt) { this.changeEnds(tr); tr.leaving = false; tr.stage = "wait_assign"; tr.target = undefined; tr.want = null; tr.goal = null; tr.asked = false; tr.atHold = true; tr.atNeck = true; this._askYardOrPlatform(tr); }
        break;
      case "stabled":
        if (tr.job === "prepare" && t >= tr.readyAt && !tr.asked && !tr.nextAsk) { this.comms.say("yard", "Yard operator", `${tr.label} prepared: cleaned, checked and fuelled.`, { train: tr.label }); this._askDepart(tr, "yard"); tr.job = "prepare"; }
        else if (tr.job === "service" && t >= tr.readyAt - 240) { this._enterStop(tr, this._trackOf(tr) ? this.geo.trackNumber(this._trackOf(tr)) : 1); tr.job = null; }
        break;
    }
  }
  _askYardOrPlatform(tr) { if (tr.plan?.kind === "terminate") this._askYard(tr); else this._askPlatform(tr); }
  _reask(tr) { if (tr.target === undefined) this._askYardOrPlatform(tr); }
  _maybeDelay(tr, reasons) {
    if (!tr.stoppedWaitingSince) tr.stoppedWaitingSince = this.t;
    if (tr.v < 0.1 && !tr.delayReported && this.t - tr.stoppedWaitingSince > 30) {
      tr.delayReported = true;
      this.comms.say("operator", `${tr.label} (driver)`, `${tr.label} held ${tr.atHold ? "at a hold point" : "short of the route"}: ${(reasons[0] ?? "route not available").slice(0, 110)}. Reporting delay.`, { train: tr.label, kind: "delay" });
    }
  }
  _distToHome(tr) { return A_HOME - this._appCoord(tr); }
  _appCoord(tr) {                               // front position on the approach (m from the far west end), or +inf when not on it
    const p = tr.path.at(tr.s), i = tr.path.index(Math.min(Math.max(tr.s, 0), tr.path.length - 1e-6)), [e, d] = tr.steps[i];
    if (!e.startsWith("OTT.APP.")) return d > 0 ? APPROACH_LENGTH + 1e3 : APPROACH_LENGTH + 1e3;
    const k = Number(e.split(".").pop()), loc = tr.s - tr.path.offsets[i];
    return d > 0 ? k * APP_PIECE + loc : (k + 1) * APP_PIECE - loc;
  }
  _departed(tr) {
    if (tr.visit) tr.visit.closeNow();
    this.comms.say("operator", `${tr.label} (driver)`, `${tr.label} departed Ottawa, clear of station limits, proceeding to Fallowfield.`, { train: tr.label, kind: "complete" });
    this.removeTrain(tr, "departed");
  }

  // --- dwell, doors, boarding ---------------------------------------------------------------------------------------------
  _dwell(tr) {
    const v = this.visits.get(tr.id); if (!v) return;
    const age = this.t - tr.stopT;
    if (!tr.doorsOpened && age >= DOOR_OPEN_DELAY && tr.autoDoors !== false) this._setDoors(tr, true);
    const st = v.stats();
    if (tr.doorsOpened && v.board > 0 && !tr.reported.half && st.boarded >= v.board / 2) { tr.reported.half = true; this._staffSay(tr, "platform", `Platform ${tr.stopTrack}: ${tr.label} boarding about half done (${st.boarded} of ${v.board}).`); }
    if (tr.doorsOpened && !tr.reported.alighted && v.alight > 0 && st.alighted >= v.alight) { tr.reported.alighted = true; this._staffSay(tr, "platform", `Platform ${tr.stopTrack}: all ${v.alight} passengers off ${tr.label}.`); }
    // doors close when the planned dwell has passed and boarding is done (or after a bounded extension)
    if (tr.doorsOpened && !tr.closed && tr.autoDoors !== false) {
      const openFor = this.t - tr.openedAt, due = openFor >= tr.dwellMin, over = openFor >= tr.dwellMin + 120;
      const flowDone = v.allBoarded() && st.alighted >= v.alight;
      if ((due && flowDone) || over) this._setDoors(tr, false, over && !flowDone);
    }
    if (tr.closed && !tr.readySaid && tr.doorP.every((p) => p <= 0.001)) {
      tr.readySaid = true;
      this._staffSay(tr, "platform", `Platform ${tr.stopTrack}: ${tr.label} doors closed, platform clear. Ready to depart.`, "platform");
      this._staffSay(tr, "station", `${tr.label}: ${st.boarded} boarded, ${st.alighted} alighted${st.missed ? `, ${st.missed} left behind` : ""}. Departure ready.`);
      tr.stage = "wait_depart"; tr.nextAsk = this.t + 2;
      if (tr.plan?.kind === "terminate") this.comms.say("station", "Station supervisor", `${tr.label} terminates here; empty stock to the yard.`, { train: tr.label });
    }
  }
  /** Open or close the doors of a train (all doors; doors of locked cars stay shut). */
  _setDoors(tr, open, forced = false) {
    const v = this.visits.get(tr.id);
    if (open && (tr.moving || Math.abs(tr.v ?? 0) > 0.05)) { this.emit("doors_refused", { train: tr.id, why: "moving" }); return false; }   // doors never open on a moving train
    if (open) { tr.doorMask = this._doorMaskFor(tr); tr.doorsTarget = 1; tr.doorsOpened = true; tr.openedAt = this.t; tr.closed = false; tr.readySaid = false; v?.openNow(); tr.stage = tr.stage === "wait_depart" ? "at_stop" : tr.stage; }
    else { tr.doorsTarget = 0; tr.closed = true; v?.closeNow(); if (forced) { const st = v?.stats(); if (st && st.missed) this._staffSay(tr, "station", `${st.missed} passenger${st.missed > 1 ? "s" : ""} missed ${tr.label}; doors closed on time.`); } }
    this.emit(open ? "doors_open" : "doors_close", { train: tr.id });
    return true;
  }
  _visitEvents(v, evs) {
    const tr = v.train;
    for (const e of evs) {
      if (e.event === "no_accessible_route") this._staffSay(tr, "station", `Passenger issue: a passenger for ${tr.label} has no step-free route and needs assistance at the platform.`, "station");
      if (e.event === "track_change") this._staffSay(tr, "station", `Track change announced for ${tr.label}.`);
      if (e.event === "missed") { /* summarised at doors close */ }
    }
  }
  _staffSay(tr, role, text, who) {
    const from = role === "platform" ? this._platformName(tr.stopTrack) : "Station staff";
    this.comms.say(role, from, text, { train: tr.label });
  }
  _platformName(n) { const f = this.geo.facesOf(n)[0]; return `Platform attendant · platform ${n}`; }
  /** Manual doors from the car panel. */
  setTrainDoors(trId, open) {
    const tr = this.trains.get(trId); if (!tr) return { ok: false, reason: "no such train" };
    if (open && tr.moving) return { ok: false, reason: "doors stay locked while the train is moving" };
    if (open && !this.visits.get(trId)) return { ok: false, reason: "no platform here" };
    if (tr.stage === "at_stop" || tr.stage === "wait_depart") { tr.autoDoors = false; if (open) { this._setDoors(tr, true); } else this._setDoors(tr, false); if (!open) { tr.autoDoors = true; } return { ok: true }; }
    return { ok: false, reason: "the train is not stopped at a platform" };
  }

  // --- staff -------------------------------------------------------------------------------------------------------------
  _staffTo(trackNum, tr) {
    for (const f of this.geo.facesOf(trackNum)) {
      const s = this.staff.find((x) => x.platform === f.platform); if (!s) continue;
      const doors = this._doorsU(tr), u = doors.length ? doors[1 + (doors.length > 3 ? 1 : 0)] ?? doors[0] : 900, v = f.edge_lateral > 0 ? f.edge_lateral : f.edge_lateral;
      const face = this.RA.data.nav.platforms.find((p) => p.id === f.platform).faces.find((x) => x.track === trackNum);
      const [x, y] = this.geo.navToWorld(u + 6, face.edge_y + face.side * 0.9);
      s.tx = x; s.ty = y; s.task = `dispatching ${tr.label}`; s.until = null;
    }
  }
  _moveStaff() {
    for (const s of this.staff) {
      const dx = s.tx - s.x, dy = s.ty - s.y, d = Math.hypot(dx, dy);
      if (d > 0.05) { const k = Math.min(1, s.speed * this.dt / d); s.x += dx * k; s.y += dy * k; s.yaw = Math.atan2(dy, dx); s.walking = true; } else { s.walking = false; }
    }
    // staff return home when no train is dispatched on their platform
    if (Math.floor(this.t) % 5 === 0 && Math.abs(this.t - Math.round(this.t)) < this.dt / 2) for (const s of this.staff) {
      if (s.role === "platform" && s.task !== "idle") {
        const busy = [...this.trains.values()].some((t) => (t.stage === "at_stop" || t.stage === "wait_depart") && this.geo.facesOf(t.stopTrack ?? 0).some((f) => f.platform === s.platform));
        if (!busy) { s.tx = s.hx; s.ty = s.hy; s.task = "idle"; }
      }
    }
  }

  // ------------------------------------------------------------------ user commands (all guarded by the interlocking)
  takeControl(trId) {
    const tr = this.trains.get(trId); if (!tr) return { ok: false, reason: "no such train" };
    tr.mode = "manual"; tr.manual = { throttle: 0, brake: tr.moving ? 0.3 : 1 };
    this.emit("control", { train: trId, mode: "manual" });
    this.comms.say("control", "Control", `${tr.label}: driver has taken manual control. Movement authority and protection still apply.`, { train: tr.label });
    return { ok: true };
  }
  releaseControl(trId) {
    const tr = this.trains.get(trId); if (!tr) return { ok: false };
    tr.mode = "ato"; this.emit("control", { train: trId, mode: "ato" }); tr.va = null; return { ok: true };
  }
  manualInput(trId, { throttle, brake }) { const tr = this.trains.get(trId); if (!tr || tr.mode !== "manual") return; if (throttle !== undefined) tr.manual.throttle = Math.max(0, Math.min(1, throttle)); if (brake !== undefined) tr.manual.brake = Math.max(0, Math.min(1, brake)); }
  /** The driver of a standing train asks to change ends (cab to cab). */
  commandChangeEnds(trId) { const tr = this.trains.get(trId); if (!tr) return { ok: false, reason: "no such train" }; if (tr.moving) return { ok: false, reason: "only while standing" }; const ok = this.changeEnds(tr); if (ok && tr.stage === "stabled") tr.job = tr.job; return { ok }; }
  /** Controller (user) clears a stabled/standing set to depart now. */
  commandDepart(trId) {
    const tr = this.trains.get(trId); if (!tr || tr.phase === "gone") return { ok: false, reason: "no such train" };
    if (!["stabled", "at_stop", "wait_depart"].includes(tr.stage)) return { ok: false, reason: `${tr.label} is ${tr.stage.replace("_", " ")}` };
    if (tr.stage === "at_stop") { tr.dwellMin = 0; tr.autoDoors = true; return { ok: true, note: "doors will close, then it asks for authority" }; }
    if (tr.stage === "stabled" && !tr.job) tr.job = "prepare";
    tr.plan = tr.plan ?? { kind: "service" }; tr.asked = false; this._beginDeparture(tr, tr.job === "prepare" ? "yard" : "stop"); return { ok: true };
  }
  throwSwitch(node, pos) {
    const res = this.il.moveSwitch(node, pos, this.occupiedExcluding(null));
    if (res.granted) this.emit("switch", { node, pos });
    return { ok: !!res.granted, granted: !!res.granted, reason: res.granted ? null : (res.reasons?.[0] ?? "not allowed").replace(/OTT\./g, ""), reasons: res.reasons };
  }
  tagSwitch(node, reason) { this.net.switches[node].blocked = reason || null; this.emit("switch_tag", { node, reason }); }
  holdSignal(id, on) { if (on) this.heldSignals.add(id); else this.heldSignals.delete(id); this.signalById(id).held = on; this.emit("signal_hold", { id, on }); }
  /** Dispatch a maintenance technician to inspect a turnout: the turnout is tagged out of service for the duration. */
  inspectSwitch(node) {
    const sw = this.net.switches[node]; if (sw.blocked) return { ok: false, reason: "already being inspected" };
    const act = Object.values(this.il.active).find((r) => node in r.positions);
    if (act) return { ok: false, reason: `locked in route ${act.id.slice(0, 14)}…` };
    if ([...this.trains.values()].some((t) => t.phase !== "gone" && [sw.toe, sw.normal, sw.reverse].some((r) => t.coverage().has(r[0])))) return { ok: false, reason: "a train is at the turnout" };
    const tech = this.staff.filter((s) => s.role === "maintenance" && s.task === "idle").sort((a, b) => 0)[0]; if (!tech) return { ok: false, reason: "no technician available" };
    const e = this.net.edges[sw.toe[0]], p = e.geom.at(sw.toe[1] === "start" ? 0 : e.length), x = p.x + 2.5 * Math.sin(p.heading), y = p.y - 2.5 * Math.cos(p.heading);
    this.tagSwitch(node, "inspection"); tech.tx = x; tech.ty = y; tech.task = `inspecting ${node.replace("OTT.", "")}`; tech.node = node; tech.phase = "walking";
    this.comms.say("maintenance", tech.name, `Heading to turnout ${node.replace("OTT.", "")} for inspection. Turnout tagged out of service.`, {});
    return { ok: true };
  }
  _techTick() {
    for (const s of this.staff) if (s.role === "maintenance" && s.node) {
      if (s.phase === "walking" && !s.walking && Math.hypot(s.tx - s.x, s.ty - s.y) < 0.2) { s.phase = "working"; s.doneAt = this.t + 75; this.comms.say("maintenance", s.name, `On site at ${s.node.replace("OTT.", "")}. Inspection under way.`, {}); }
      else if (s.phase === "working" && this.t >= s.doneAt) { this.tagSwitch(s.node, null); this.comms.say("maintenance", s.name, `${s.node.replace("OTT.", "")} inspected: points detected, lock tested. Returned to service.`, {}); s.tx = s.hx; s.ty = s.hy; s.node = null; s.phase = "returning"; s.task = "idle"; }
    }
  }
  setAuto(on) { this.comms.auto = !!on; }
  /** Per-car passenger/door status for the contextual panel (all read from the passenger simulation). */
  carInfo(trId, i) {
    const tr = this.trains.get(trId); if (!tr) return null;
    const car = tr.cars[i], v = this.visits.get(trId), p = tr.doorP[i] ?? 0;
    const door = !car.hasDoors ? "none" : tr.lockedCars.has(i) ? "locked" : p > 0.98 ? "open" : p < 0.02 ? (tr.doorsTarget ? "opening" : "closed") : tr.doorsTarget ? "opening" : "closing";
    const info = { kind: car.kind, label: car.label, hasDoors: car.hasDoors, door, locked: tr.lockedCars.has(i), boarded: 0, alighting: 0, waiting: 0, atPlatform: !!v && !v.done, visit: v ? v.stats() : null };
    if (v && car.hasDoors) {
      const mine = this._doorsByCar(tr)[i] ?? [], servers = v.tr.servers ?? [];
      for (const a of v.sim.agents) {
        const sv = a.server != null ? servers[a.server] : null; if (!sv || !mine.some((u) => Math.abs(u - sv.x) < 0.5)) continue;
        if (a.kind === "board" && a.state === "boarded") info.boarded++; else if (a.kind === "board") info.waiting++; else if (a.kind === "alight" && a.state !== "exited") info.alighting++;
      }
    }
    return info;
  }
  toggleCarLock(trId, i) {
    const tr = this.trains.get(trId); if (!tr || !tr.cars[i]?.hasDoors) return { ok: false, reason: "no doors on this car" };
    if (tr.lockedCars.has(i)) tr.lockedCars.delete(i); else { if (tr.doorP[i] > 0.02) return { ok: false, reason: "close the doors first" }; tr.lockedCars.add(i); }
    this.bridge.lockChanged(tr, i);
    this.emit("car_lock", { train: trId, car: i, locked: tr.lockedCars.has(i) }); return { ok: true };
  }
  /** User-spawned Venture set on a platform/yard track, centred at window u. It stands "stabled"; the user (or ATO) sends it out. */
  spawnVenture({ track, u, facing = 1, control = "ato" }) {
    if (track < 1 || track > 8) return { ok: false, reason: "sets can be placed on platform and yard tracks" };
    const L = this.RA.data.consist.length, uFront = Math.min(Math.max(u + L / 2, PLATFORM_U[0] + L), PLATFORM_U[1] - 4);
    const r = this.spawnStabled({ track, uFront, facing, plan: { kind: "service", board: 55, alight: 0, dwell: 170 }, stage: "stabled" });
    if (!r.ok) return r;
    r.train.job = "service"; r.train.readyAt = Infinity; r.train.userPlaced = true; if (control === "manual") this.takeControl(r.train.id);
    this.emit("user_spawn", { train: r.train.id, track }); return r;
  }
  placeEquipment({ kind, u, v, z = 0 }) {
    const id = `user.${kind}.${this._nextId("e")}`; this.equipment.push({ id, kind, u, v, z: z || (kind === "departure_board" ? 2.4 : kind === "platform_display" ? 2.4 : kind === "pa_speaker" ? 3.2 : kind === "wayfinding_sign" ? 2.6 : 0), user: true });
    this._navDirty = true; this.emit("equipment_placed", { id, kind }); return id;
  }
  removeEquipment(id) {
    const i = this.equipment.findIndex((e) => e.id === id); if (i < 0) return false;
    const e = this.equipment[i]; if (e.user) this.equipment.splice(i, 1); else this.removedDevices.add(id);
    this._navDirty = true; this.emit("equipment_removed", { id }); return true;
  }
  moveEquipment(id, u, v) {
    const e = this.equipment.find((x) => x.id === id); if (!e) return null;
    if (e.user) { e.u = u; e.v = v; this._navDirty = true; return id; }
    this.removedDevices.add(id); return this.placeEquipment({ kind: e.kind, u, v, z: e.z });     // a built-in device is re-placed as a user copy
  }
  onProtection(tr) { this.protectionLog.push({ t: this.t, train: tr.id, ...tr.protection }); this.comms.say("operator", `${tr.label} (driver)`, `${tr.label}: protection applied the emergency brake (${tr.protection.why}, ${tr.protection.speed_kmh} km/h).`, { train: tr.label, kind: "protection" }); this.emit("protection", { train: tr.id, ...tr.protection }); }
  _invariants() {
    const cov = [...this.trains.values()].filter((t) => t.phase !== "gone").map((t) => [t.id, t.coverage()]);
    for (let i = 0; i < cov.length; i++) for (let j = i + 1; j < cov.length; j++) for (const e of cov[i][1]) if (cov[j][1].has(e)) {
      const key = [cov[i][0], cov[j][0], e].join("|"); if (!this._viol.has(key)) { this._viol.add(key); this.violations++; this.emit("VIOLATION", { a: cov[i][0], b: cov[j][0], edge: e }); }
    }
    this._techTick();
  }

  // ------------------------------------------------------------------ the demonstration script (scenario assumptions, not a timetable)
  _demoScript() {
    const S = (t, fn) => this.script.push({ t, fn, done: false });
    // stabled sets: platform tracks 2-5 full at the far end (service departures due later), yard tracks 6-7 hold prepared spares
    S(0, () => {
      // platform tracks 2-5 hold service sets at the far end (departures due later); yard tracks 6-7 hold prepared spares
      for (const [n, due, lbl] of [[2, 520, "V2"], [3, 760, "V3"], [4, 400, "V4"], [5, 940, "V5"]]) {
        const r = this.spawnStabled({ track: n, facing: 1, label: lbl, readyAt: due, plan: { kind: "service", board: 60, alight: 0, dwell: 200 } });
        if (r.ok) r.train.job = "service";
      }
      for (const [n, due, lbl] of [[7, 330, "V6"], [6, 900, "V7"]]) {
        const r = this.spawnStabled({ track: n, facing: 1, label: lbl });
        if (r.ok) { r.train.job = "prepare"; r.train.readyAt = due; r.train.plan = { kind: "service", board: 70, alight: 0, dwell: 240 }; }
      }
      this.counter = 7;
      this.bridge.scheduleInbound([6, 150, 640, 1000, 1300], [90, 70, 80, 75, 60]);      // fleet: the sets that arrive over the demonstration exist from the start
    });
    const arrivals = [
      [6, { kind: "terminate", alight: 90, board: 0, dwell: 150, prepare: 420 }],
      [150, { kind: "turnaround", alight: 70, board: 65, dwell: 210 }],
      [640, { kind: "turnaround", alight: 80, board: 55, dwell: 200 }],
      [1000, { kind: "terminate", alight: 75, board: 0, dwell: 140, prepare: 300 }],
      [1300, { kind: "turnaround", alight: 60, board: 60, dwell: 200 }],
    ];
    arrivals.forEach(([t, plan], i) => S(t, () => { const tr = this.spawnArrival({ plan, label: i === 0 ? 'V1' : undefined }); return !!tr; }));
    S(560, () => { this.maintenanceRequest("OTT.XW32.A"); });
  }
  /** Continuous operation: no scripted arrivals. Three sets start on the Ottawa tracks; the fleet planner rotates every set over the corridors. */
  _continuousScript() {
    this.script.push({ t: 0, done: false, fn: () => {
      const init = [[2, "service", 500], [7, "prepare", 300], [6, "prepare", 700]];
      for (const [n, job, due] of init) {
        const r = this.spawnStabled({ track: n, facing: 1, readyAt: due, plan: { kind: "service", board: 60, alight: 0, dwell: 200 } });
        if (r.ok) { r.train.job = job; r.train.readyAt = due; }
      }
    } });
  }
  /** Take a parked set out for servicing or repair (fleet lifecycle: maintenance -> returning to operation). */
  sendToMaintenance(trId, opts) { return this.bridge.sendToMaintenance(trId, opts); }
  /** Read-only fleet report for the UI, tests and other agents. */
  fleetReport() { return { inventory: this.fleet.inventory(), audit: this.fleet.audit(), sets: this.fleet.list().map((ts) => ({ id: ts.id, state: ts.state, loc: this.fleet.where(ts), train: ts.trainId, assignment: ts.assignment ? this.fleet.assignments.get(ts.assignment).trainNumber : null, occupancy: this.fleet.occupancy(ts), distanceKm: +(this.fleet.distanceM(ts) / 1000).toFixed(1) })) }; }
  /** A maintenance technician asks control for possession of a turnout (a real request: control grants or defers it). */
  maintenanceRequest(node) {
    const tech = this.staff.find((s) => s.role === "maintenance" && s.task === "idle"); if (!tech) return;
    this.comms.request("maintenance", tech.name, `Request possession of turnout ${node.replace("OTT.", "")} for a 90 s routine inspection (lock and point detection).`,
      [{ id: "grant", label: "Grant possession", say: `possession of ${node.replace("OTT.", "")} granted` }, { id: "defer", label: "Defer 5 min", say: "defer, call back later" }],
      (opt) => { if (opt === "grant") { const r = this.inspectSwitch(node); if (!r.ok) this.comms.say("control", "Control", `Cannot release ${node.replace("OTT.", "")}: ${r.reason}.`); } else this.script.push({ t: this.t + 300, fn: () => { this.maintenanceRequest(node); }, done: false }); },
      { kind: "possession", autoPick: () => { const act = Object.values(this.il.active).some((r) => node in r.positions); return act ? "defer" : "grant"; } });
  }
}
const NAV_KIND = { departure_board: "departure_board", platform_display: "platform_display", staff_post: "staff_post", wayfinding_sign: "wayfinding_sign", pa_speaker: "pa_speaker" };
const PARAMS_DIV = 25 * KMH;

// One Venture trainset: path-following dynamics from RailwayAssets' TrainL1JS (viewer/js/physics_l1.js, used unmodified), plus
// the automatic train operator (ATO) and the protection check, ported from corridor/engine.py (`speed_profile`, `advance`).
// The same train can be driven by the ATO or by the user; protection applies to both.
import { PathTrack } from "./network.js";
import { KMH } from "./geo.js";

export const PARAMS = {                         // names and statuses follow corridor/engine.py PARAMS
  approach_kmh: 60,                              // TransitOps: speed cap on the modelled main-line approach (ASSUMED)
  station_kmh: 40,                               // engine: station_kmh 40 (estimated), applied on every OTT.* edge
  diverging_kmh: 25,                             // engine: diverging_kmh 25 (estimated), crossover diagonals
  lateral_accel_ms2: 0.8, brake_plan_fraction: 0.55, brake_lag_s: 2.5, engine_response_s: 8.0, protection_margin_kmh: 5.0,
};

export class Train {
  constructor(world, o) {
    const { RA, net } = world;
    this.world = world; this.net = net; this.RA = RA;
    this.id = o.id; this.label = o.label ?? o.id; this.trainset = o.trainset ?? null;    // fleet: the physical trainset this sim train currently represents
    this.stock = o.stock ?? "via"; const S = world.stocks?.[this.stock] ?? { consist: RA.data.consist, positioning: RA.data.positioning, cars: world.cars };
    this.cars = S.cars; this.L = S.consist.length; this.consist = S.consist;
    this.pos = S.positioning;
    this.facing = o.facing ?? 1;                   // +1: locomotive leads (as drawn in the physics data); -1: cab car leads
    this.mode = "ato";                             // ato | manual
    this.phase = "standing";                       // standing | moving | gone
    this.stage = o.stage ?? "stabled";             // set by the dispatcher (world.js)
    this.goal = null; this.job = o.job ?? null; this.readyAt = o.readyAt ?? Infinity;
    this.ma = 0; this.maHold = false; this.hopId = null; this.hopTarget = null;
    this.manual = { throttle: 0, brake: 0.3 };
    this.protection = null;                        // last protection intervention
    this.doorsTarget = 0; this.doorP = this.cars.map(() => 0);
    this.lockedCars = new Set(); this.aboard = this.cars.map(() => 0); this.visit = null;
    this.setPath(o.steps, o.s ?? 0, 0);
    this.log = [];
  }
  get L2() { return this.L; }
  get s() { return this.sim.position; }
  get v() { return this.sim.velocity; }
  get moving() { return Math.abs(this.v) > 0.05; }

  setPath(steps, s, v) {
    this.steps = steps.map((x) => [...x]); this.path = new PathTrack(this.net, this.steps);
    const TrainL1JS = this.RA.modules.physics_l1.TrainL1JS;
    this.sim = new TrainL1JS(this.consist, { gradient: 0, dt: this.world.dt, s0: s, v0: v, curvature: (x) => this.path.at(x).curvature });
    this.sim.setReverser(1);
    this.lim = null; this.va = null; this._prev = null;
  }
  /** Replace the path (history + extension) keeping the physical position: the train's front stays where it is. */
  rebase(steps, newS) {
    const v = this.v, t = this.sim.t;
    this.steps = steps.map((x) => [...x]); this.path = new PathTrack(this.net, this.steps);
    this.sim.y[0] = newS; this.sim.t = t; this.sim._refresh(); this.sim.stationary = Math.abs(v) < 1e-9;
    this.lim = null; this.va = null;
  }
  coverage() { return this.phase === "gone" ? new Set() : this.path.covered(this.s, this.L); }

  /** Orientation for RailwayAssets' train_position: +1 = locomotive at the high-chainage (front) end, -1 = consist turned round. */
  orientation() { return this.facing; }
  sFrontForPose() { return this.facing > 0 ? this.s : this.s - this.L; }
  /** `lead` (m) extrapolates along the path so the 60 Hz view stays smooth between 10 Hz physics steps. */
  /** Pose for the renderer between two physics steps: alpha in [0,1) is how far the frame is into the next step; the train is drawn at the interpolated position (never ahead of the simulation). */
  carPosesAt(alpha) { return this.carPoses(((alpha ?? 1) - 1) * (this.ds ?? 0)); }
  carPoses(lead = 0) {
    return this.RA.modules.train_position.placeTrain(this.path, this.pos, this.sFrontForPose() + lead, this.orientation()).vehicles;
  }

  // ------------------------------------------------------------------ speed profile (engine.speed_profile)
  limitAt(s) {
    const i = this.path.index(Math.min(Math.max(s, 0), this.path.length - 1e-6)), e = this.steps[i][0];
    let v = e.startsWith("OTT.APP") ? PARAMS.approach_kmh * KMH : PARAMS.station_kmh * KMH;
    if (this.net.speedOf) v = this.net.speedOf(e);        // region graph: per-edge policy (section caps, station / diverging speeds)
    if (e.includes("diag")) v = Math.min(v, PARAMS.diverging_kmh * KMH);
    const k = Math.abs(this.path.at(s).curvature);
    if (k > 0) v = Math.min(v, Math.sqrt(PARAMS.lateral_accel_ms2 / k));
    return v;
  }
  buildProfile() {
    const ds = 10, n = Math.floor(this.path.length / ds) + 2, aB = this.world.brakePlan;
    let lim = []; for (let i = 0; i < n; i++) lim.push(this.limitAt(Math.min(i * ds, this.path.length)));
    const k = Math.ceil(this.L / ds);                                     // a limit holds until the REAR has cleared it
    lim = lim.map((_, i) => { let m = Infinity; for (let j = Math.max(0, i - k); j <= i; j++) m = Math.min(m, lim[j]); return m; });
    this.lim = [ds, lim];
    const iEnd = Math.min(n - 1, Math.round(this.ma / ds)), va = lim.slice();
    for (let i = iEnd; i < n; i++) va[i] = 0;
    for (let i = iEnd - 1; i >= 0; i--) va[i] = Math.min(lim[i], Math.sqrt(va[i + 1] ** 2 + 2 * aB * ds));
    this.va = [ds, va];
  }
  targetSpeed(s) { const [ds, va] = this.va, i = Math.max(0, Math.min(Math.floor(s / ds), va.length - 2)), f = (s - i * ds) / ds; return va[i] * (1 - f) + va[i + 1] * f; }
  permitted(s) { const [ds, lim] = this.lim; return lim[Math.max(0, Math.min(Math.floor(s / ds), lim.length - 1))]; }

  // ------------------------------------------------------------------ one physics step (dt = world.dt)
  /** The vendored physics keeps every brake command since t=0 and rescans them each step, so its cost grows all day. Commands older than
   *  any brake-propagation delay can no longer matter except for the one in force at the cut, which is kept: results are identical. */
  _pruneCommands() {
    const sim = this.sim, bs = sim.d.brake_system, maxDelay = bs.initial_delay + Math.max(...sim.d.vehicles.map((v) => v.brake_distance)) / bs.propagation_speed;
    const cut = sim.t - maxDelay - 5; let k = 0; for (let i = 0; i < sim.cmdT.length; i++) if (sim.cmdT[i] <= cut) k = i;
    if (k > 0) { sim.cmdT.splice(0, k); sim.cmdV.splice(0, k); }
  }
  stepPhysics() {
    if (this.phase === "gone") return;
    if (!this.va) this.buildProfile();
    if ((this._pruneN = (this._pruneN ?? 0) + 1) % 600 === 0) this._pruneCommands();
    const w = this.world, sim = this.sim, s = sim.position, v = sim.velocity, a_serv = w.aServ, frac = w.brakePlan / a_serv;
    const lag = PARAMS.brake_lag_s, tau = PARAMS.engine_response_s, ma = this.ma, margin = PARAMS.protection_margin_kmh * KMH;
    let acc = 0;
    if (this._prev) acc = (v - this._prev.v) / w.dt;
    this._prev = { v };
    const carry = Math.max(acc, 0) * tau;
    let thr = 0, brk = 0, why = null;
    const d = ma - s, spadAt = this.maHold ? ma + 2.0 : ma + 3.0;
    const vp = this.permitted(s);
    if (v > vp + margin) why = "overspeed";
    else if (s > spadAt && v > 0.05) why = "passed the end of its movement authority";
    if (why || this.tripped) {                                           // protection: emergency brake until stopped (both modes)
      if (why && !this.tripped) { this.tripped = why; this.protection = { t: w.t, why, speed_kmh: +(v * 3.6).toFixed(1), permitted_kmh: +(vp * 3.6).toFixed(1) }; w.onProtection(this); }
      sim.setThrottle(0); sim.emergency(true);
      if (Math.abs(v) < 0.05) { this.tripped = null; sim.emergency(false); sim.setBrake(1); }
    } else if (this.mode === "manual") {
      sim.emergency(false);
      sim.setThrottle(this.manual.throttle); sim.setBrake(this.manual.brake);
    } else {
      sim.emergency(false);
      const need = v * v / (2 * Math.max(d - v * lag, 0.3));
      if (v > 0.05 && (need > frac * a_serv || d < v * v / (2 * frac * a_serv) + v * lag)) { thr = 0; brk = Math.min(1, Math.max(need / a_serv, 0.3)); }
      else {
        let vt = Math.min(this.targetSpeed(s), this.targetSpeed(Math.min(s + v * (lag + 2.0), ma)));
        if (d > 1.0) vt = Math.max(vt, Math.min(1.0, 0.5 * Math.sqrt(d)));          // creep the last metres instead of stopping short
        if (d < 1.0 && v < 0.3) { thr = 0; brk = 1; }
        else if (v > vt + 1.0) { thr = 0; brk = Math.min(1, Math.max(0.35, frac + 0.3 * (v - vt - 1.0))); }
        else if (v > vt + 0.2) { thr = 0; brk = 0; }
        else if (d > 2.0 && v + carry < Math.min(vt, this.targetSpeed(Math.min(s + v * (lag + 4.0), ma))) - 0.3) { thr = 1; brk = 0; }
      }
      sim.setThrottle(thr); sim.setBrake(brk);
    }
    if (this.phase === "standing" && this.mode === "ato" && !this.moving) { sim.setThrottle(0); sim.setBrake(1); }
    const s0 = sim.position;
    sim.step();
    if ((this._n = (this._n ?? 0) + 1) % 50 === 0) this._compactBrakeLog();
    this.ds = sim.position - s0;                                          // the last step's advance (for render interpolation)
    // an arrival that was held at a partial hold point and has since been given the rest of its authority must be allowed to move off
    this.phase = this.moving || (this.stage && ["moving"].includes(this.stage)) || (this.stage === "approach" && this.ma - this.s > 5) ? "moving" : "standing";
  }
  /** TrainL1JS keeps every brake command it has ever been given and scans them all each step (cost grows with a train's lifetime). Commands
   *  older than the longest brake-signal delay can no longer matter: drop them (the one in force at the cut-off stays). RailwayAssets is untouched. */
  _compactBrakeLog(keepS = 60) {
    const s = this.sim, cut = s.t - keepS; let i = 0;
    while (i + 1 < s.cmdT.length && s.cmdT[i + 1] <= cut) i++;
    if (i > 0) { s.cmdT.splice(0, i); s.cmdV.splice(0, i); }
  }
  speedKmh() { return Math.abs(this.v) * 3.6; }
  maDistance() { return this.ma - this.s; }
}

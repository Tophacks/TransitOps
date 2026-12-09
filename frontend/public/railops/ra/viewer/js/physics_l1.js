// SPDX-License-Identifier: CC-BY-NC-SA-4.0
// Copyright (c) 2026 Tophacks - see NOTICE (attribution required; commercial use needs a licence)
// Browser port of railwayassets.physics.TrainL1 (Level 1, single DOF, per-vehicle forces).
// Scope: gradient (constant, or a function of chainage evaluated at each vehicle's centre, as the Python model), optional
// horizontal curvature (curve resistance per vehicle), optional speed-limit lookup and per-vehicle payload; no wind,
// deterministic adhesion. Profile helpers (Alignment semantics) are in viewer/js/profile.js.
// Equations and update order mirror physics/longitudinal/models.py; parameters come from
// viewer/data/<consist>.json written by scripts/export_lab_data.py. Cross-checked against
// Python by tests/viewer/test_js_crosscheck.py.

export const G = 9.80665;
const V_FLOOR = 0.1;
const FOOT = 0.3048, LBF = 4.4482216152605, SHORT_TON = 2000 * 0.45359237;

/** Curve resistance magnitude [N]; mirrors physics/resistance/curve.py (models: rockl, arema, none). */
export function curveResistance(mass, radius, model = "rockl") {
  if (model === "none" || !(radius > 0) || !Number.isFinite(radius)) return 0;
  if (model === "rockl") {
    if (radius < 35) throw new Error("Rockl formula invalid below ~35 m radius");
    const r = radius >= 300 ? 650 / (radius - 55) : 500 / (radius - 30);
    return r * 1e-3 * mass * G;
  }
  if (model === "arema") {
    const half = 50 * FOOT;
    if (radius <= half) throw new Error("radius too small for chord definition");
    const deg = (2 * Math.asin(half / radius)) * 180 / Math.PI;
    return 0.8 * deg * (mass / SHORT_TON) * LBF;
  }
  throw new Error(`unknown curve resistance model ${model}`);
}
/** Copy of lab data with per-vehicle payload [kg] applied as physics/core/consist.py does: mass and equivalent mass
 *  grow by the payload change; Davis A by davis_a_per_kg per kg; Davis B, braked and driven normal loads and the
 *  emergency brake force scale with mass. Needs the optional keys payload / davis_a_per_kg (export_lab_data.py). */
export function withPayload(data, payload) {
  const d = JSON.parse(JSON.stringify(data));
  d.vehicles.forEach((v, i) => {
    const p = payload[i] ?? v.payload ?? 0;
    if (v.payload === undefined || v.davis_a_per_kg === undefined) throw new Error("lab data has no payload keys; re-export");
    const dm = p - v.payload, r = (v.mass + dm) / v.mass;
    v.davis_a += v.davis_a_per_kg * dm; v.davis_b *= r; v.braked_N *= r; v.emergency_force *= r;
    v.holding_force *= r;
    for (const u of d.units) if (u.index === i) u.driven_N *= r;
    v.mass += dm; v.meq += dm; v.payload = p;
  });
  d.mass = d.vehicles.reduce((a, v) => a + v.mass, 0);
  return d;
}

const E = ["traction", "dynamic_brake", "friction_brake", "mechanical_resistance", "aero_resistance",
  "curve_resistance", "gravity", "external", "engine", "fuel_mass", "db_to_hotel", "db_to_grids", "hotel"];

export class TrainL1JS {
  // curvature: optional function s -> signed curvature [1/m] (Alignment semantics: 0 outside [0, length]).
  // gradient: number, or function s -> grade (rise/run) evaluated at each vehicle's centre chainage.
  // speedLimit: optional function s -> limit [m/s] (Infinity = none), read at the front (TrainL1.state()["speed_limit"]).
  // payload: optional array of payload masses [kg] per vehicle (replaces the exported payload; see withPayload).
  constructor(data, { gradient = 0.0, rail = "dry", dt = 0.1, v0 = 0.0, s0 = 0.0, curvature = null, curveModel = "rockl", curveScale = 1.0,
                      speedLimit = null, payload = null } = {}) {
    if (payload) data = withPayload(data, payload);
    this.d = data;
    this.gradient = gradient;
    this.gradeAt = typeof gradient === "function" ? gradient : () => gradient;
    this.speedLimitFn = speedLimit;
    this.curvature = curvature;
    this.curveModel = curveModel;
    this.curveScale = curveScale;
    this.rail = rail;
    this.dt = dt;
    this.t = 0;
    this.y = new Float64Array(2 + E.length);
    this.y[0] = s0; this.y[1] = v0;
    this.n = data.vehicles.length;
    this.meq = data.vehicles.reduce((a, v) => a + v.meq, 0);
    this.units = data.units.map(u => ({ p: u, pc: 0.0, db: 0.0 }));
    this.cyl = new Float64Array(this.n);
    this.cmdT = [-1e9]; this.cmdV = [0.0];
    this.controls = { throttle: 0, reverser: 1, train_brake: 0, emergency: false, dynamic_brake: 0 };
    this.stationary = Math.abs(v0) < 1e-9;
    this.odometer = 0;
    this.acc = 0;
    this.last = null;
    this._refresh();
  }

  get position() { return this.y[0]; }
  /** Speed limit at the front of the train [m/s]; Infinity when no speedLimit function was given. */
  get speedLimit() { return this.speedLimitFn ? this.speedLimitFn(this.y[0]) : Infinity; }
  get velocity() { return this.y[1]; }
  energy() { const o = {}; E.forEach((k, j) => (o[k] = this.y[2 + j])); return o; }

  setThrottle(x) { this.controls.throttle = Math.max(0, Math.min(1, x)); }
  setReverser(d) { this.controls.reverser = Math.sign(d); }
  setBrake(x) { this.controls.train_brake = Math.max(0, Math.min(1, x)); this.controls.emergency = false; }
  emergency(on = true) { this.controls.emergency = on; }
  setDynamicBrake(x) { this.controls.dynamic_brake = Math.max(0, Math.min(1, x)); }

  // ---------------------------------------------------------------- subsystems
  _brakeTarget() {
    const c = this.controls;
    return c.emergency ? 1.0 : Math.max(0, Math.min(1, c.train_brake)) * this.d.brake_system.service_ratio;
  }
  _targetAt(t) {
    let i = 0;
    for (let k = 0; k < this.cmdT.length; k++) if (this.cmdT[k] <= t) i = k;
    return this.cmdV[i];
  }
  _updateSubsystems(dt, t = this.t) {
    const c = this.controls;
    for (const u of this.units) {
      const a = u.p.tau_engine > 0 ? Math.exp(-dt / u.p.tau_engine) : 0;
      const thr = c.reverser !== 0 ? c.throttle : 0;
      u.pc = thr + (u.pc - thr) * a;
      u.db = c.dynamic_brake + (u.db - c.dynamic_brake) * Math.exp(-dt / 2.0);
    }
    const tgt = this._brakeTarget();
    if (tgt !== this.cmdV[this.cmdV.length - 1]) { this.cmdT.push(this.t); this.cmdV.push(tgt); }
    const bs = this.d.brake_system;
    this.d.vehicles.forEach((v, i) => {
      const delay = bs.initial_delay + v.brake_distance / bs.propagation_speed;
      // exact piecewise update between command arrivals inside the step (as physics/braking/pneumatic.py)
      const lo = t - delay, hi = t + dt - delay;
      const edges = [lo, ...this.cmdT.filter((x) => x > lo && x < hi), hi];
      let cy = this.cyl[i];
      for (let k = 0; k + 1 < edges.length; k++) {
        const target = this._targetAt(edges[k]);
        const tau = target > cy ? v.tau_apply : v.tau_release;
        cy = target + (cy - target) * Math.exp(-(edges[k + 1] - edges[k]) / tau);
      }
      this.cyl[i] = cy;
    });
  }
  _mu(v) {
    const vk = Math.abs(v) * 3.6;
    return (0.161 + 7.5 / (vk + 44.0)) * this.d.adhesion.conditions[this.rail] * this.d.adhesion.utilisation;
  }
  _teDemand(u, v) {
    const p = u.p;
    if (u.pc <= 0 || Math.abs(v) >= p.max_speed) return 0;
    const wpm = Math.max(0, (p.rated_power - p.aux_power - p.hep_demand) * p.eta_trans);
    return u.pc * Math.min(p.te_max, wpm / Math.max(Math.abs(v), V_FLOOR));
  }
  _dbDemand(u, v) {
    const p = u.p, av = Math.abs(v);
    if (u.db <= 0 || av <= 0) return 0;
    const fade = p.db_fade_speed > 0 ? Math.min(1, av / p.db_fade_speed) : 1;
    return u.db * Math.min(p.db_force_max, p.db_power_max / Math.max(av, V_FLOOR)) * fade;
  }
  _enginePower(u, twp, dbp) {
    const p = u.p;
    const rec = dbp * p.eta_trans, hotel = p.aux_power + p.hep_demand;
    const used = Math.min(rec, hotel), grids = rec - used;
    const pe = hotel - used + twp / p.eta_trans;
    return [Math.min(Math.max(pe, 0), Math.max(p.rated_power, pe)), used, grids];
  }

  // ---------------------------------------------------------------- forces (per vehicle, summed)
  _forces(v, direction, s = this.y[0]) {
    const d = this.d, c = this.controls;
    const th = d.vehicles.map((veh) => Math.atan(this.gradeAt(s + veh.centre)));
    const f = { traction: 0, traction_demand: 0, adhesion_limit: 0, dynamic_brake: 0, friction_brake: 0, mechanical: 0, aero: 0,
      curve: 0, gravity: 0, engine_power: 0, fuel_rate: 0, db_to_hotel: 0, db_to_grids: 0, hotel: 0, slip: false, slide: false };
    const lead = (direction !== 0 ? direction : (c.reverser || 1)) >= 0 ? 0 : this.n - 1;
    const fbrake = d.vehicles.map((veh, i) => this.cyl[i] * veh.emergency_force);
    d.vehicles.forEach((veh, i) => {
      f.gravity += -veh.mass * G * Math.sin(th[i]);
      const vi = Math.abs(v);
      const mech = veh.davis_a + veh.davis_b * vi;
      const cc = i === lead ? veh.c_lead : veh.c_trailing;
      let aero = cc * vi * vi;
      aero = vi > 0 ? Math.max(aero, 0) : 0;
      let cr = 0;
      if (this.curvature) {
        const k = this.curvature(s + veh.centre);
        cr = this.curveScale * curveResistance(veh.mass, k ? 1 / Math.abs(k) : Infinity, this.curveModel);
      }
      f.mechanical += mech; f.aero += aero; f.curve += cr;
    });
    const powered = new Set();
    for (const u of this.units) {
      const i = u.p.index; powered.add(i);
      const lim = this._mu(v) * u.p.driven_N * Math.cos(th[i]);
      const dem = this._teDemand(u, v);
      const te = Math.min(dem, lim);
      if (dem > lim + 1e-9) f.slip = true;
      f.traction_demand += dem; f.adhesion_limit += lim;
      f.traction += c.reverser * te;
      let db = this._dbDemand(u, v);
      const tot = db + fbrake[i];
      if (tot > lim) { f.slide = true; const s = lim / tot; db *= s; fbrake[i] *= s; }
      f.dynamic_brake += db;
      const [pe, used, grids] = this._enginePower(u, te * Math.abs(v), db * Math.abs(v));
      f.engine_power += pe; f.fuel_rate += u.p.idle_fuel_rate + u.p.bsfc * pe;
      f.db_to_hotel += used; f.db_to_grids += grids; f.hotel += u.p.aux_power + u.p.hep_demand;
    }
    d.vehicles.forEach((veh, i) => {
      if (powered.has(i)) return;
      const lim = this._mu(v) * veh.braked_N;
      if (fbrake[i] > lim) { fbrake[i] = lim; f.slide = true; }
    });
    f.friction_brake = fbrake.reduce((a, b) => a + b, 0);
    f.active = f.traction + f.gravity;
    f.resistive = f.dynamic_brake + f.friction_brake + f.mechanical + f.aero + f.curve;
    return f;
  }

  _deriv(direction) {
    return (y) => {
      const v = y[1], av = Math.abs(v);
      const f = this._forces(v, direction, y[0]);
      const dy = new Float64Array(y.length);
      dy[0] = v; dy[1] = (f.active - direction * f.resistive) / this.meq;
      const e = [f.traction * v, f.dynamic_brake * av, f.friction_brake * av, f.mechanical * av, f.aero * av, f.curve * av,
        f.gravity * v, 0, f.engine_power, f.fuel_rate, f.db_to_hotel, f.db_to_grids, f.hotel];
      for (let j = 0; j < e.length; j++) dy[2 + j] = e[j];
      return dy;
    };
  }
  static rk4(f, y, h) {
    const add = (a, b, s) => a.map((x, i) => x + s * b[i]);
    const k1 = f(y), k2 = f(add(y, k1, h / 2)), k3 = f(add(y, k2, h / 2)), k4 = f(add(y, k3, h));
    return y.map((x, i) => x + h / 6 * (k1[i] + 2 * k2[i] + 2 * k3[i] + k4[i]));
  }

  _staticStep(dt) {
    const f = this._forces(0, 0);
    const cap = f.resistive;
    if (Math.abs(f.active) <= cap) {
      this.y[1] = 0; this.acc = 0; this.last = f;
      this.y[2 + 8] += f.engine_power * dt; this.y[2 + 9] += f.fuel_rate * dt; this.y[2 + 12] += f.hotel * dt;
      return 0;
    }
    this.stationary = false;
    return dt;
  }
  _advance(dt) {
    let remaining = dt, guard = 0;
    while (remaining > 1e-12 && guard < 4) {
      guard++;
      let direction;
      if (this.stationary) {
        remaining = this._staticStep(remaining);
        if (remaining <= 0) return;
        direction = this._forces(0, 0).active > 0 ? 1 : -1;
      } else {
        direction = this.velocity > 0 ? 1 : this.velocity < 0 ? -1 : 0;
        if (direction === 0) { this.stationary = true; continue; }
      }
      const f = this._deriv(direction);
      let y1 = TrainL1JS.rk4(f, this.y, remaining);
      if (y1[1] * direction < 0) {
        const v0 = this.y[1];
        let frac = v0 !== y1[1] ? v0 / (v0 - y1[1]) : 1;
        frac = Math.min(Math.max(frac, 0), 1);
        const h = remaining * frac;
        y1 = h > 1e-9 ? TrainL1JS.rk4(f, this.y, h) : this.y.slice();
        y1[1] = 0; this.y = y1; this.stationary = true; remaining -= h;
        continue;
      }
      this.y = y1; remaining = 0;
    }
    this._refresh();
  }
  _refresh() {
    const v = this.velocity;
    const direction = v > 0 ? 1 : v < 0 ? -1 : 0;
    const f = this._forces(v, direction);
    this.last = f;
    if (this.stationary && direction === 0) {
      const cap = f.resistive;
      this.acc = Math.abs(f.active) <= cap ? 0 : (f.active - Math.sign(f.active) * cap) / this.meq;
    } else {
      this.acc = (f.active - direction * f.resistive) / this.meq;
    }
  }
  step() {
    const dt = this.dt;
    const vb = this.velocity;
    // Strang splitting, as physics/longitudinal/models.py: actuators dt/2, mechanics dt, actuators dt/2
    this._updateSubsystems(dt / 2, this.t);
    this._advance(dt);
    this._updateSubsystems(dt / 2, this.t + dt / 2);
    this._refresh();
    this.t += dt;
    this.odometer += Math.abs(this.velocity + vb) * 0.5 * dt;
    return this;
  }
}

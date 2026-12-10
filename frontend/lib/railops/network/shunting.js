// Shunting and yard operations: the rolling-stock level of the unified network.
//
// The line simulation moves whole trains (one Train = one consist). Shunting works one level below it: individual vehicles and cuts of
// vehicles are coupled, uncoupled and pushed or pulled by a shunter along yard tracks, at walking pace, under yard movement authority.
// Everything here operates on the SAME persistent fleet registry (NetFleet) and the SAME yard graph (network/yards.js): a vehicle is
// always in exactly one consist or one yard-pool location, and every operation either completes or changes nothing, so nothing is
// duplicated or teleported (the registry audit proves it).
//
// PROVENANCE. Shunter types are CANDIDATES from the project brief (EMD SW1500, EMD MP15DC, a road-rail mover). They are NOT confirmed
// allocations at any VIA or GO facility. Masses, tractive effort and brake rates are ASSUMED round figures for a switcher of that class
// and are configurable; the yard specs (units per track, unit length) are the only sourced geometry.

export const G = 9.81;

/** Shunter catalogue. `confirmed: false` everywhere: candidates only. massKg/maxTractiveN/adhesion are ASSUMED. */
export const SHUNTERS = {
  "emd-sw1500": { id: "emd-sw1500", name: "EMD SW1500 switcher", kind: "locomotive", confirmed: false, massKg: 118000, powerKw: 1119, maxTractiveN: 280000, adhesion: 0.25, brakeMs2: 0.9, maxKmh: 60, shuntKmh: 25, couplers: ["knuckle"], rrv: false },
  "emd-mp15dc": { id: "emd-mp15dc", name: "EMD MP15DC switcher", kind: "locomotive", confirmed: false, massKg: 113000, powerKw: 1119, maxTractiveN: 270000, adhesion: 0.25, brakeMs2: 0.9, maxKmh: 105, shuntKmh: 25, couplers: ["knuckle"], rrv: false },
  "road-rail-mover": { id: "road-rail-mover", name: "Road-rail railcar mover", kind: "mover", confirmed: false, massKg: 24000, powerKw: 230, maxTractiveN: 60000, adhesion: 0.3, brakeMs2: 0.6, maxKmh: 20, shuntKmh: 8, couplers: ["knuckle", "pin"], rrv: true, maxTowKg: 900000 },
};

/** Rolling-stock properties by stock type (ASSUMED masses, unit length from the vehicle family). `coupler`: what the vehicle can couple to. */
export const STOCK = {
  "via-rail.siemens-scv42": { massKg: 125000, lengthM: 22.6, coupler: "scharfenberg" },
  "via-rail.siemens-venture-coach": { massKg: 48000, lengthM: 25.8, coupler: "scharfenberg" },
  "via-rail.siemens-venture-cab-car": { massKg: 48000, lengthM: 25.8, coupler: "scharfenberg" },
  "go-transit.mp40ph-3c": { massKg: 133000, lengthM: 21.3, coupler: "knuckle" },
  "go-transit.bilevel-coach": { massKg: 56000, lengthM: 25.9, coupler: "knuckle" },
  "go-transit.bilevel-cab-car": { massKg: 56000, lengthM: 25.9, coupler: "knuckle" },
};
const DEFAULT_STOCK = { massKg: 50000, lengthM: 25, coupler: "knuckle" };
export const stockOf = (v) => STOCK[v.spec] ?? DEFAULT_STOCK;

export const COUPLE_MAX_MS = 1.0;            // closing speed at which a coupling is made (about 3.6 km/h; above it the coupling is refused)
export const COUPLE_GAP_M = 0.4;             // buffer-to-buffer distance when standing coupled
export const STOP_GAP_M = 3;                 // a moving cut must stop this far short of standing stock unless it is to couple
export const BUFFER_STOP_M = 2;              // clear distance kept at a dead end
/** Can a shunter couple to this vehicle directly, or must it be adapted? Scharfenberg stock is moved by an adapter (rescue coupler) only. */
export const canTow = (shunter, vehicle) => {
  const c = stockOf(vehicle).coupler;
  return shunter.couplers.includes(c) || (c === "scharfenberg" && shunter.couplers.includes("knuckle") ? "adapter" : false);
};
/** Two vehicles can be coupled when their couplers are the same type (a drop-head adapter is a shunter-only convenience). */
export const compatible = (a, b) => stockOf(a).coupler === stockOf(b).coupler;

export const cutMass = (fleet, ids) => ids.reduce((s, id) => s + stockOf(fleet.vehicles.get(id)).massKg, 0);
export const cutLength = (fleet, ids) => ids.reduce((s, id) => s + stockOf(fleet.vehicles.get(id)).lengthM, 0) + COUPLE_GAP_M * Math.max(0, ids.length - 1);

/** Low-speed longitudinal dynamics of a shunter (+ tow). Pure: returns the new {s, v}. s = distance along the track, v >= 0 in the direction
 *  of travel. `throttle` 0..1 and `brake` 0..1 are the driver's (or the automation's) demands; grade and curvature are ignored in a yard. */
export function stepShunt(st, { throttle = 0, brake = 0 }, dt, { shunter, towKg = 0, vmax = shunter.shuntKmh / 3.6, resist = 0.003 } = {}) {
  const m = shunter.massKg + towKg, vv = Math.max(st.v, 0.3);
  const tePower = Math.min(throttle * shunter.maxTractiveN, shunter.powerKw * 1000 * throttle / vv);
  const teAdh = shunter.adhesion * shunter.massKg * G;                     // only the shunter's own weight is on driven axles
  let F = Math.min(tePower, teAdh) - m * G * resist;
  if (st.v >= vmax) F = Math.min(F, 0);                                    // governor
  const decel = brake * shunter.brakeMs2 * (shunter.massKg / m < 0.2 ? 0.6 : 1);   // a light mover cannot brake a heavy tow as hard
  let a = F / m - (st.v > 0 ? decel : 0);
  let v = st.v + a * dt; if (v < 0) v = 0; if (a > 0) v = Math.min(v, Math.max(vmax, st.v));   // the governor never lets traction push past the limit
  const s = st.s + (st.v + v) / 2 * dt;
  return { s, v, a };
}
/** Largest speed from which the cut can still stop in `dist` at its service-brake rate. */
export const stopSpeed = (shunter, towKg, dist) => Math.sqrt(2 * Math.max(0, dist) * 0.8 * shunter.brakeMs2 * (shunter.massKg / (shunter.massKg + towKg) < 0.2 ? 0.6 : 1));

/** A driver for a move: aim for `target` (end position of the cut's leading end) with a limit `vlimit`; returns throttle/brake for this tick.
 *  This is the automated shunting driver AND what direct user control is clamped through (see `userCommand`). */
export function driveTo(st, target, { shunter, towKg = 0, vlimit, arriveMs = 0.25 }) {
  const dist = target - st.s, vmax = Math.min(vlimit ?? shunter.shuntKmh / 3.6, shunter.shuntKmh / 3.6);
  const vsafe = Math.min(vmax, Math.max(arriveMs, stopSpeed(shunter, towKg, dist - 0.2)));   // arriveMs: final-approach floor (crawl, or the coupling speed)
  if (dist <= 0.05) return { throttle: 0, brake: 1 };
  if (st.v > vsafe + 0.05) return { throttle: 0, brake: 1 };                  // vsafe already carries a 20 % margin, so full service brake always stops in time
  return { throttle: st.v < vsafe - 0.2 ? 1 : 0.2, brake: 0 };
}
/** Direct user control: the player's throttle/brake is honoured, but the interlocking limit, the end of authority and the coupling speed are
 *  enforced (a hand on the controller cannot drive through the end of movement authority). */
export function userCommand(st, cmd, { shunter, towKg = 0, authorityEnd, vlimit }) {
  const vmax = Math.min(vlimit ?? Infinity, shunter.shuntKmh / 3.6);
  const vsafe = Math.min(vmax, stopSpeed(shunter, towKg, (authorityEnd ?? Infinity) - st.s - 0.2));
  const over = st.v > vsafe - 0.3, atEnd = (authorityEnd ?? Infinity) - st.s < 0.3;
  return { throttle: over || atEnd || st.v >= vmax ? 0 : cmd.throttle ?? 0, brake: Math.max(cmd.brake ?? 0, over || atEnd ? 1 : 0), clamped: over || atEnd };
}

/** A yard track as an ordered stack of cuts, measured from the dead end (the buffer stop) towards the ladder. `cap` in metres. */
export class YardTrack {
  constructor(id, length, { bufferM = BUFFER_STOP_M } = {}) { this.id = id; this.length = length; this.bufferM = bufferM; this.cuts = []; }
  /** Cuts ordered from the dead end outwards. */
  get usedM() { return this.cuts.reduce((s, c) => s + c.lengthM, 0) + COUPLE_GAP_M * 0 + STOP_GAP_M * Math.max(0, this.cuts.length - 1); }
  fits(lengthM) { return this.bufferM + this.usedM + (this.cuts.length ? STOP_GAP_M : 0) + lengthM <= this.length; }
  /** The cut nearest the ladder (the only one that can leave without moving another). */
  get outermost() { return this.cuts.at(-1) ?? null; }
  /** Position (distance from the dead end to the cut's dead-end-side buffer) a cut would take if pushed in now. */
  slotFor(lengthM) { return this.bufferM + this.usedM + (this.cuts.length ? STOP_GAP_M : 0); }
  push(cut) { if (!this.fits(cut.lengthM)) return false; cut.s0 = this.slotFor(cut.lengthM); this.cuts.push(cut); return true; }
  pull() { return this.cuts.pop() ?? null; }
}

export class ShuntError extends Error { constructor(code, msg) { super(msg); this.code = code; } }

/** The shunting subsystem. Owns the yard tracks' contents (which cuts stand where, in order) and the active movements; mutates only the
 *  registry through NetFleet's split/join so conservation always holds. `world` is optional: with it, movements ask the interlocking
 *  whether the yard is free (no line train inside, lead not reserved); without it, the yard is private to the shunter (unit tests). */
export class Shunting {
  constructor({ fleet, yards, world = null, now = () => 0 } = {}) {
    this.fleet = fleet; this.yards = yards; this.world = world; this.now = now;
    this.tracks = new Map();                   // trackId -> YardTrack
    this.shunters = new Map();                 // id -> { id, type, yard, track, state }
    this.moves = []; this.log = []; this.seq = 0;
    for (const y of Object.values(yards ?? {})) for (const t of y.tracks) this.tracks.set(t.id, new YardTrack(t.id, t.length));
  }
  _emit(ev, d) { this.log.push({ t: this.now(), ev, ...d }); if (this.log.length > 2000) this.log.shift(); }
  yardOf(trackId) { return Object.values(this.yards).find((y) => y.tracks.some((t) => t.id === trackId)) ?? null; }

  /** Station a shunter at a yard. One per type per yard is enough for the model; the same registry rules apply to it as to any vehicle (it is a
   *  real object with a track and a position, never duplicated). */
  assignShunter(id, type, yardId, trackId) {
    const spec = SHUNTERS[type]; if (!spec) throw new ShuntError("unknown-shunter", type);
    const y = this.yards[yardId]; if (!y) throw new ShuntError("unknown-yard", yardId);
    const t = trackId ?? y.tracks.find((k) => k.role === "stabling")?.id, yt = this.tracks.get(t);
    if (!yt) throw new ShuntError("unknown-track", String(t));
    const cut = { id: `SHUNTER-${id}`, shunter: id, vehicles: [], lengthM: 18, massKg: spec.massKg };
    if (!yt.push(cut)) throw new ShuntError("track-full", t);
    this.shunters.set(id, { id, type, spec, yard: yardId, track: t, cut, state: "idle", confirmed: false });
    this._emit("shunter_assigned", { id, type, yard: yardId, track: t }); return this.shunters.get(id);
  }

  /** Place a consist's vehicles on a yard track as a cut (its location is then the track, not just the yard node). */
  standOn(consistId, trackId) {
    const c = this.fleet.consists.get(consistId); if (!c) throw new ShuntError("no-consist", consistId);
    const yt = this.tracks.get(trackId); if (!yt) throw new ShuntError("unknown-track", trackId);
    if (this._trackOf(consistId)) throw new ShuntError("already-placed", `${consistId} is already on ${this._trackOf(consistId)}`);
    const cut = this._cutFor(c); if (!yt.push(cut)) throw new ShuntError("track-full", `${trackId} cannot hold ${cut.lengthM.toFixed(0)} m`);
    const y = this.yardOf(trackId); this.fleet.settle(consistId, y.id, { track: trackId, state: "stored", role: this._role(trackId) });
    this._emit("stand", { consist: consistId, track: trackId }); return cut;
  }
  _role(trackId) { return this.yardOf(trackId)?.tracks.find((t) => t.id === trackId)?.role ?? null; }
  _cutFor(c) { return { id: c.id, consist: c.id, vehicles: [...c.vehicles], lengthM: cutLength(this.fleet, c.vehicles), massKg: cutMass(this.fleet, c.vehicles) }; }
  _trackOf(consistId) { for (const [id, yt] of this.tracks) if (yt.cuts.some((c) => c.consist === consistId)) return id; return null; }
  _cutOf(consistId) { const id = this._trackOf(consistId); return id ? { track: this.tracks.get(id), cut: this.tracks.get(id).cuts.find((c) => c.consist === consistId) } : null; }
  _refresh(consistId) { const r = this._cutOf(consistId), c = this.fleet.consists.get(consistId); if (r && c) { r.cut.vehicles = [...c.vehicles]; r.cut.lengthM = cutLength(this.fleet, c.vehicles); r.cut.massKg = cutMass(this.fleet, c.vehicles); } }

  /** Uncouple a consist standing on a track between vehicle index `at-1` and `at`: the part nearer the ladder (the outer part) is the new
   *  cut; both stay on the track. VIA Venture trainsets are fixed formations and are refused unless `maintenance` is set. */
  uncouple(consistId, at, { maintenance = false } = {}) {
    const where = this._cutOf(consistId); if (!where) throw new ShuntError("not-on-track", consistId);
    const r = this.fleet.split(consistId, at, { maintenance }); if (!r.ok) throw new ShuntError(r.code ?? "refused", r.reason);
    where.cut.vehicles = [...this.fleet.consists.get(consistId).vehicles]; this._refresh(consistId);
    const outer = this.fleet.consists.get(r.outer), cut = this._cutFor(outer); where.track.cuts.splice(where.track.cuts.indexOf(where.cut) + 1, 0, cut);
    this._relayout(where.track);
    this._emit("uncouple", { consist: consistId, outer: r.outer, track: where.track.id }); return { inner: consistId, outer: r.outer };
  }
  /** Couple two consists that stand on the same track and touch (inner then outer). Refused when not adjacent, not compatible or too fast. */
  couple(innerId, outerId, { closingMs = 0.5 } = {}) {
    const a = this._cutOf(innerId), b = this._cutOf(outerId); if (!a || !b) throw new ShuntError("not-on-track", `${innerId}/${outerId}`);
    if (a.track !== b.track) throw new ShuntError("different-tracks", "consists must stand on the same track");
    const cuts = a.track.cuts; if (cuts.indexOf(b.cut) !== cuts.indexOf(a.cut) + 1) throw new ShuntError("not-adjacent", "another cut stands between them");
    if (closingMs > COUPLE_MAX_MS) throw new ShuntError("too-fast", `closing speed ${closingMs.toFixed(2)} m/s exceeds ${COUPLE_MAX_MS} m/s`);
    const r = this.fleet.join(innerId, outerId); if (!r.ok) throw new ShuntError(r.code ?? "refused", r.reason);
    cuts.splice(cuts.indexOf(b.cut), 1); this._refresh(innerId); this._relayout(a.track);
    this._emit("couple", { consist: innerId, with: outerId, track: a.track.id }); return innerId;
  }
  _relayout(yt) { let s = yt.bufferM; for (const c of yt.cuts) { c.s0 = s; s += c.lengthM + STOP_GAP_M; } }

  /** Plan a move of the outermost cut on `from` to `to` through the lead: validated now, executed over time by `tick`.
   *  Needs a free shunter in the yard (or the cut's own locomotive for a whole set). */
  planMove(consistId, toTrack, { shunterId = null, couple = false } = {}) {
    const here = this._cutOf(consistId); if (!here) throw new ShuntError("not-on-track", consistId);
    if (here.track.outermost !== here.cut) throw new ShuntError("blocked", `${consistId} is not the outermost cut on ${here.track.id}`);
    const dest = this.tracks.get(toTrack); if (!dest) throw new ShuntError("unknown-track", toTrack);
    if (dest === here.track) throw new ShuntError("same-track", toTrack);
    const y1 = this.yardOf(here.track.id), y2 = this.yardOf(toTrack); if (y1 !== y2) throw new ShuntError("other-yard", "a shunter works inside one yard");
    if (!couple && !dest.fits(here.cut.lengthM)) throw new ShuntError("track-full", `${toTrack} has no room for ${here.cut.lengthM.toFixed(0)} m`);
    const sh = shunterId ? this.shunters.get(shunterId) : [...this.shunters.values()].find((s) => s.yard === y1.id && s.state === "idle");
    if (!sh) throw new ShuntError("no-shunter", `no idle shunter at ${y1.id}`);
    if (sh.spec.maxTowKg && here.cut.massKg > sh.spec.maxTowKg) throw new ShuntError("too-heavy", `${(here.cut.massKg / 1000).toFixed(0)} t exceeds ${(sh.spec.maxTowKg / 1000).toFixed(0)} t tow limit of ${sh.spec.name}`);
    const need = here.cut.vehicles.map((id) => this.fleet.vehicles.get(id)).find((v) => !canTow(sh.spec, v));
    if (need) throw new ShuntError("cannot-couple", `${sh.spec.name} cannot couple to ${need.id} (${stockOf(need).coupler})`);
    if (this.world && !this.world.yardFreeForShunt?.(y1.id)) throw new ShuntError("no-authority", `a line train occupies ${y1.id}`);
    const lead = y1.tracks.find((t) => t.id === here.track.id);
    const distOut = here.track.length - (here.cut.s0 + here.cut.lengthM) + (this.yardLeadM ?? 120);   // to the lead, beyond the points
    const mv = { id: ++this.seq, consist: consistId, from: here.track.id, to: toTrack, shunter: sh.id, phase: "out", st: { s: 0, v: 0 }, dist: distOut, mass: here.cut.massKg, t0: this.now(), couple, log: [], maxV: 0 };
    sh.state = "working"; this.moves.push(mv); this._emit("move_planned", { id: mv.id, consist: consistId, from: mv.from, to: mv.to }); return mv;
  }

  /** Advance every movement by dt: pull the cut out to the lead (accelerate, cruise, brake to stop at the lead limit), set back into the
   *  destination track (stop short of standing stock, or close at coupling speed when coupling), then commit the new position. */
  tick(dt) {
    for (const mv of [...this.moves]) {
      const sh = this.shunters.get(mv.shunter), d = { shunter: sh.spec, towKg: mv.mass };
      const dest = this.tracks.get(mv.to), here = this.tracks.get(mv.from), cut = here.cuts.find((c) => c.consist === mv.consist) ?? null;
      if (mv.phase === "out") {                                         // pull out over the ladder to the lead (yard speed 15 km/h cap)
        const cmd = driveTo(mv.st, mv.dist, { ...d, vlimit: 15 / 3.6 });
        mv.st = stepShunt(mv.st, cmd, dt, d); mv.maxV = Math.max(mv.maxV, mv.st.v);
        if (mv.st.s >= mv.dist - 0.05 && mv.st.v < 0.05) {
          here.cuts.splice(here.cuts.indexOf(cut), 1); this._relayout(here);            // the cut is now on the lead, owned by the move only
          mv.cut = cut; mv.phase = "in"; mv.st = { s: 0, v: 0 };
          const standing = dest.cuts.length ? dest.slotFor(0) - STOP_GAP_M + 0 : dest.bufferM;
          const standOff = mv.couple ? COUPLE_GAP_M : STOP_GAP_M;
          // distance to travel in the destination: from the points to the stopping place (outer end of the standing cuts + standoff)
          const room = dest.length - (dest.cuts.length ? dest.bufferM + dest.usedM : dest.bufferM) - standOff - cut.lengthM;
          mv.dist = Math.max(0, room); mv.in0 = this.yardLeadM ?? 120;
          if (mv.dist < 0) mv.dist = 0;
        }
      } else if (mv.phase === "in") {
        const cmd = driveTo(mv.st, mv.dist, { ...d, vlimit: mv.couple ? 1.5 : 15 / 3.6, arriveMs: mv.couple ? 0.6 : 0.4 });
        mv.st = stepShunt(mv.st, cmd, dt, d); mv.maxV = Math.max(mv.maxV, mv.st.v);
        if (mv.st.s >= mv.dist - 0.05 && mv.st.v < 0.8) { mv.closing = mv.st.v; this._finish(mv); }
      }
    }
  }
  _finish(mv) {
    const sh = this.shunters.get(mv.shunter), dest = this.tracks.get(mv.to);
    mv.cut.s0 = 0; dest.cuts.push(mv.cut); this._relayout(dest);
    const y = this.yardOf(mv.to); const c = this.fleet.consists.get(mv.consist);
    if (c) this.fleet.settle(c.id, y.id, { track: mv.to, state: "stored", role: this._role(mv.to) });
    sh.state = "idle"; sh.track = mv.to; mv.phase = "done"; mv.t1 = this.now();
    this.moves.splice(this.moves.indexOf(mv), 1); this._emit("move_done", { id: mv.id, consist: mv.consist, to: mv.to, closing: mv.closing });
    mv.onDone?.(mv);
  }
  /** Run until all movements finish (tests and the automated planner). Returns elapsed simulated seconds. */
  settle(dt = 0.25, maxS = 3600) { let t = 0; while (this.moves.length && t < maxS) { this.tick(dt); t += dt; this.now = ((n) => () => n + dt)(this.now()); } return t; }

  /** Take a defective vehicle out of its consist (GO: split the rake around it; VIA: only for maintenance) and leave it on a workshop track as
   *  its own one-vehicle cut. The vehicle keeps its identity and odometer. */
  removeDefective(vehicleId, { toTrack = null } = {}) {
    const v = this.fleet.vehicles.get(vehicleId); if (!v) throw new ShuntError("no-vehicle", vehicleId);
    if (!v.consist) throw new ShuntError("already-loose", vehicleId);
    const cid = v.consist, c = this.fleet.consists.get(cid), i = c.vehicles.indexOf(vehicleId), where = this._cutOf(cid);
    if (!where) throw new ShuntError("not-on-track", cid);
    v.condition = "defective";
    const res = this.fleet.extract(vehicleId, { maintenance: true }); if (!res.ok) { v.condition = "serviceable"; throw new ShuntError(res.code ?? "refused", res.reason); }
    for (const id of res.consists) { this._refresh(id); }
    // the extracted vehicle is a loose vehicle of the pool: stand it as a one-vehicle cut on the workshop track
    const target = toTrack ?? this.yardOf(where.track.id).tracks.find((t) => ["maintenance", "inspection"].includes(t.role))?.id ?? where.track.id;
    const cut = { id: `V-${vehicleId}`, loose: vehicleId, vehicles: [vehicleId], lengthM: stockOf(v).lengthM, massKg: stockOf(v).massKg };
    const dest = this.tracks.get(target); where.track.cuts = where.track.cuts.filter((x) => x.consist ? this.fleet.consists.has(x.consist) : true); this._relayout(where.track);
    if (!dest.push(cut)) throw new ShuntError("track-full", target);
    this.fleet.vehicles.get(vehicleId).loc = { kind: "node", node: this.yardOf(target).id, track: target, role: this._role(target) };
    this._emit("removed_defective", { vehicle: vehicleId, from: cid, track: target }); return { vehicle: vehicleId, track: target, consists: res.consists, index: i };
  }

  /** Every vehicle accounted for exactly once on yard tracks: no vehicle on two tracks, none on a track and also elsewhere, no overlap in metres. */
  audit() {
    const p = [], seen = new Map();
    for (const [tid, yt] of this.tracks) {
      let end = 0;
      for (const c of yt.cuts) {
        if (c.shunter) continue;
        for (const vid of c.vehicles) { if (seen.has(vid)) p.push(`${vid} on ${seen.get(vid)} and ${tid}`); seen.set(vid, tid); }
        if (c.s0 < end - 1e-6) p.push(`${tid}: cut ${c.id} overlaps the one before it`);
        end = c.s0 + c.lengthM;
        if (c.consist) { const k = this.fleet.consists.get(c.consist); if (!k) p.push(`${tid}: cut ${c.id} has no consist`); else if (k.vehicles.join() !== c.vehicles.join()) p.push(`${tid}: cut ${c.id} out of step with the registry`); }
      }
      if (end > yt.length + 1e-6) p.push(`${tid}: cuts extend beyond the track (${end.toFixed(1)} > ${yt.length.toFixed(1)})`);
    }
    for (const mv of this.moves) for (const vid of mv.cut?.vehicles ?? this._cutOf(mv.consist)?.cut.vehicles ?? []) if (seen.has(vid)) p.push(`${vid} is on a track while in motion`);
    return { ok: p.length === 0, problems: p };
  }
}

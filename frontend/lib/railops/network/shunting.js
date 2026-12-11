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
export const MANUAL_STOP_M = 1.0;
export const BUFFER_STOP_M = 2;
export const CLEAR_M = 8;                    // clear distance kept beyond the last turnout when a rake waits on the lead before reversing              // clear distance kept at a dead end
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
  const fast = st.v > vmax + 0.02;   // ease off over the last 0.7 m/s so a full lever settles at the limit; above it: service brake                                    // above the limit: service brake until back under it
  return { throttle: over || atEnd ? 0 : Math.min(cmd.throttle ?? 0, Math.max(0, (vmax - st.v) / 0.7)), brake: Math.max(cmd.brake ?? 0, over || atEnd || fast ? 1 : 0), clamped: over || atEnd || fast };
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
  constructor({ fleet, yards, world = null, now = null } = {}) {
    this.fleet = fleet; this.yards = yards; this.world = world; this.now = now ?? (() => world?.t ?? this._t ?? 0);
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
  standOn(consistId, trackId, { s0 = null } = {}) {
    const c = this.fleet.consists.get(consistId); if (!c) throw new ShuntError("no-consist", consistId);
    const yt = this.tracks.get(trackId); if (!yt) throw new ShuntError("unknown-track", trackId);
    if (this._trackOf(consistId)) throw new ShuntError("already-placed", `${consistId} is already on ${this._trackOf(consistId)}`);
    const cut = this._cutFor(c); if (!yt.push(cut)) throw new ShuntError("track-full", `${trackId} cannot hold ${cut.lengthM.toFixed(0)} m`);
    if (s0 != null) {                                             // keep the physical position of a set that was already standing there (no jump)
      if (yt.cuts.length > 1 || s0 < yt.bufferM - 0.5 || s0 + cut.lengthM > yt.length + 0.5) { yt.cuts.pop(); throw new ShuntError("position", `${trackId}: the set's position does not fit the shunting stack`); }
      cut.s0 = Math.max(yt.bufferM, s0);
    }
    const y = this.yardOf(trackId); this.fleet.settle(consistId, y.id, { track: trackId, state: "stored", role: this._role(trackId) });
    this._emit("stand", { consist: consistId, track: trackId }); return cut;
  }
  /** Consists and vehicles booked by a dynamic-allocation mobilization belong to that plan until it stands them up or releases them. */
  _held(id) { return !!this.world?._mobHold?.has(id); }
  _role(trackId) { return this.yardOf(trackId)?.tracks.find((t) => t.id === trackId)?.role ?? null; }
  _cutFor(c) { return { id: c.id, consist: c.id, vehicles: [...c.vehicles], lengthM: cutLength(this.fleet, c.vehicles), massKg: cutMass(this.fleet, c.vehicles) }; }
  _trackOf(consistId) { for (const [id, yt] of this.tracks) if (yt.cuts.some((c) => c.consist === consistId)) return id; return null; }
  _cutOf(consistId) { const id = this._trackOf(consistId); return id ? { track: this.tracks.get(id), cut: this.tracks.get(id).cuts.find((c) => c.consist === consistId) } : null; }
  _refresh(consistId) { const r = this._cutOf(consistId), c = this.fleet.consists.get(consistId); if (r && c) { r.cut.vehicles = [...c.vehicles]; r.cut.lengthM = cutLength(this.fleet, c.vehicles); r.cut.massKg = cutMass(this.fleet, c.vehicles); } }

  /** Uncouple a consist standing on a track between vehicle index `at-1` and `at`: the part nearer the ladder (the outer part) is the new
   *  cut; both stay on the track. VIA Venture trainsets are fixed formations and are refused unless `maintenance` is set. */
  uncouple(consistId, at, { maintenance = false } = {}) {
    const where = this._cutOf(consistId); if (!where) throw new ShuntError("not-on-track", consistId);
    if (this._held(consistId)) throw new ShuntError("booked", `${consistId} is booked by a fleet mobilization`);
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
  /** Repack the stack from the innermost cut outward (its position is kept). `tight`: the outermost cut was just closed up to the one before it. */
  _relayout(yt, tight = false) { let s = Math.max(yt.bufferM, yt.cuts[0]?.s0 ?? yt.bufferM); yt.cuts.forEach((c, i) => { c.s0 = s; s += c.lengthM + (tight && i === yt.cuts.length - 2 ? COUPLE_GAP_M : STOP_GAP_M); }); }

  // ------------------------------------------------------------------ movements over the real ladder
  // A move is a chain of LEGS. Every leg is a route over real graph edges (net.route), reserved from the SAME interlocking the line trains use
  // (switch positions set and locked, sections that are occupied refuse the route), driven at low speed to a stopping place, then released.
  //   shunter alone:  park track -> lead -> cut's track (stop at contact)  [skipped when it already stands on the cut's track: not allowed]
  //   rake (shunter + cut):  cut's track -> lead (whole rake clear of the ladder)  ->  reverse  ->  lead -> destination track (set back)
  //   shunter alone:  destination track -> lead -> park track
  // The reversal at the lead is physical: the points in a comb ladder cannot be passed from one track to another without it.
  _net() { if (!this.world) throw new ShuntError("no-world", "shunting needs the world's graph and interlocking"); return this.world.net; }
  /** Edges physically occupied by shunting: bodies of tracks that hold a cut, and every edge under a moving rake. */
  occupiedEdges() {
    const o = new Set();
    for (const [id, yt] of this.tracks) if (yt.cuts.length) o.add(id);
    for (const mv of this.moves) for (const e of mv.cover ?? []) o.add(e);
    return o;
  }
  _trainOccupied() { const o = new Set(); for (const t of this.world.trains.values()) if (t.phase !== "gone") for (const e of t.coverage()) o.add(e); return o; }
  _legPath(net, from, to, lead, kind) {
    const steps = kind === "out" ? net.route([from, -1], lead, -1) : net.route([lead, 1], to, 1);
    if (!steps) throw new ShuntError("no-route", `${kind === "out" ? from : to}: no route ${kind === "out" ? "to the lead" : "from the lead"}`);
    const offs = [0]; for (const [e] of steps) offs.push(offs.at(-1) + net.edges[e].length);
    return { steps, offs, length: offs.at(-1), leadAt: steps.findIndex(([e]) => e === lead) };
  }
  _leg(net, kind, trackId, lead, o) {
    const P = this._legPath(net, trackId, trackId, lead, kind), leadLen = net.edges[lead].length;
    const leg = { kind, label: o.label, track: trackId, ...P, rakeLen: o.rakeLen, towKg: o.towKg ?? 0, shunter: o.shunter, vlimit: o.vlimit, arriveMs: o.arriveMs, exclude: new Set(o.exclude ?? [trackId]), onStart: o.onStart, onDone: o.onDone };
    if (kind === "out") {                                         // stop with the whole rake on the lead, CLEAR_M clear of the ladder
      leg.s = o.front0; leg.target = P.offs[P.leadAt] + o.rakeLen + CLEAR_M;
      if (o.rakeLen + 2 * CLEAR_M > leadLen) throw new ShuntError("lead-too-short", `${o.rakeLen.toFixed(0)} m does not clear the ladder on a ${leadLen.toFixed(0)} m lead`);
    } else { leg.s = leadLen - CLEAR_M; leg.target = P.length - o.deadDist; }
    if (leg.target < leg.s) throw new ShuntError("no-room", `${trackId}: stopping place is behind the start of the leg`);
    leg.v = 0; return leg;
  }
  /** Plan a move of the outermost cut on its track to another track of the same yard. Validated now, executed over time by `tick`. */
  planMove(consistId, toTrack, { shunterId = null, couple = false, driven = false } = {}) {
    const net = this._net(), here = this._cutOf(consistId); if (!here) throw new ShuntError("not-on-track", consistId);
    if (this._held(consistId)) throw new ShuntError("booked", `${consistId} is booked by a fleet mobilization`);
    if (here.track.outermost !== here.cut) throw new ShuntError("blocked", `${consistId} is not the outermost cut on ${here.track.id}`);
    const dest = this.tracks.get(toTrack); if (!dest) throw new ShuntError("unknown-track", toTrack);
    if (dest === here.track) throw new ShuntError("same-track", toTrack);
    const y = this.yardOf(here.track.id), y2 = this.yardOf(toTrack); if (y !== y2) throw new ShuntError("other-yard", "a shunter works inside one yard");
    const cands = shunterId ? [this.shunters.get(shunterId)] : [...this.shunters.values()].filter((s) => s.yard === y.id && s.state === "idle");
    const sh = cands.find((c) => c && c.track !== here.track.id && this.tracks.get(c.track).outermost === c.cut);
    if (!sh) throw new ShuntError("no-shunter", `no idle shunter at ${y.id} that can leave its track and is not on ${here.track.id}`);
    if (sh.state !== "idle") throw new ShuntError("busy", sh.id);
    const cut = here.cut, SH = sh.cut.lengthM;
    if (sh.spec.maxTowKg && cut.massKg > sh.spec.maxTowKg) throw new ShuntError("too-heavy", `${(cut.massKg / 1000).toFixed(0)} t exceeds ${(sh.spec.maxTowKg / 1000).toFixed(0)} t tow limit of ${sh.spec.name}`);
    const bad = cut.vehicles.map((id) => this.fleet.vehicles.get(id)).find((v) => !canTow(sh.spec, v));
    if (bad) throw new ShuntError("cannot-couple", `${sh.spec.name} cannot couple to ${bad.id} (${stockOf(bad).coupler})`);
    const gap = couple ? COUPLE_GAP_M : STOP_GAP_M, need = cut.lengthM + COUPLE_GAP_M + SH;
    if (!dest.fits(need + (couple ? 0 : 0))) throw new ShuntError("track-full", `${toTrack} has no room for ${need.toFixed(0)} m (cut and shunter)`);
    const lead = y.lead, mv = { id: ++this.seq, consist: consistId, from: here.track.id, to: toTrack, shunter: sh.id, i: 0, legs: [], cover: new Set(), t0: this.now(), couple, maxV: 0, log: [], wait: null, driver: driven ? { throttle: 0, brake: 1 } : null };
    const ST = sh.spec, shT = this.tracks.get(sh.track), shFront = sh.cut.s0 + SH;
    const rakeLen = cut.lengthM + COUPLE_GAP_M + SH, towAll = cut.massKg;
    const destDead = dest.bufferM + dest.usedM + (dest.cuts.length ? gap : 0);     // front of the cut stops this far from the dead end
    mv.legs.push(
      this._leg(net, "out", sh.track, lead, { label: "light out", front0: shFront, rakeLen: SH, shunter: sh, vlimit: 15 / 3.6, arriveMs: 0.25, onStart: () => { shT.cuts.splice(shT.cuts.indexOf(sh.cut), 1); this._relayout(shT); sh.state = "working"; } }),
      this._leg(net, "in", here.track.id, lead, { label: "light in", rakeLen: SH, shunter: sh, vlimit: 15 / 3.6, arriveMs: 0.4, deadDist: here.cut.s0 + cut.lengthM + COUPLE_GAP_M + SH, exclude: [here.track.id] }),
      this._leg(net, "out", here.track.id, lead, { label: "pull out", front0: cut.s0 + cut.lengthM + COUPLE_GAP_M + SH, rakeLen, towKg: towAll, shunter: sh, vlimit: 15 / 3.6, arriveMs: 0.25, onStart: () => { here.track.cuts.splice(here.track.cuts.indexOf(cut), 1); this._relayout(here.track); mv.cut = cut; } }),
      this._leg(net, "in", toTrack, lead, { label: "set back", rakeLen, towKg: towAll, shunter: sh, vlimit: couple ? 1.5 : 15 / 3.6, arriveMs: couple ? 0.6 : 0.4, deadDist: destDead, exclude: [toTrack], onDone: (m, leg) => { m.closing = leg.v; this._landed(m, dest); } }),
      this._leg(net, "out", toTrack, lead, { label: "shunter out", front0: destDead + cut.lengthM + COUPLE_GAP_M + SH, rakeLen: SH, shunter: sh, vlimit: 15 / 3.6, arriveMs: 0.25 }),
      this._leg(net, "in", sh.track, lead, { label: "shunter home", rakeLen: SH, shunter: sh, vlimit: 15 / 3.6, arriveMs: 0.4, deadDist: shT.bufferM + shT.usedM + (shT.cuts.length ? STOP_GAP_M : 0) + SH, exclude: [sh.track], onDone: (m) => this._home(m, sh, shT) }),
    );
    sh.state = "reserved"; this.moves.push(mv); this._emit("move_planned", { id: mv.id, consist: consistId, from: mv.from, to: mv.to, shunter: sh.id }); return mv;
  }
  _landed(mv, dest) {
    const c = this.fleet.consists.get(mv.consist); mv.cut.s0 = dest.bufferM + dest.usedM + (dest.cuts.length ? (mv.couple ? COUPLE_GAP_M : STOP_GAP_M) : 0); dest.cuts.push(mv.cut); this._relayout(dest, mv.couple);
    const y = this.yardOf(dest.id); if (c) this.fleet.settle(c.id, y.id, { track: dest.id, state: "stored", role: this._role(dest.id) });
  }
  _home(mv, sh, shT) { const SH = sh.cut.lengthM; sh.cut.s0 = shT.bufferM + shT.usedM + (shT.cuts.length ? STOP_GAP_M : 0); shT.cuts.push(sh.cut); this._relayout(shT); sh.state = "idle"; }
  _cover(leg) { const o = new Set(), rear = leg.s - leg.rakeLen; leg.steps.forEach(([e], i) => { if (leg.offs[i] < leg.s + 0.01 && leg.offs[i + 1] > rear - 0.01) o.add(e); }); return o; }
  /** Advance every movement by dt (sub-stepped at <= 0.25 s so a fast-forwarded world integrates stably). */
  tick(dt) {
    let left = dt; while (left > 1e-9) { const h = Math.min(0.25, left); left -= h; for (const mv of [...this.moves]) this._step(mv, h); }
  }
  _step(mv, dt) {
    const leg = mv.legs[mv.i], sh = this.shunters.get(mv.shunter), net = this.world.net, il = this.world.il;
    if (!leg.rid) {                                                   // reserve the route: switches set and locked, sections free
      const occ = new Set([...this._trainOccupied(), ...this.occupiedEdges()]);
      for (const e of mv.cover) occ.delete(e); for (const e of leg.exclude) occ.delete(e);
      const rid = `SHUNT.${mv.id}.${mv.i}`; il.defineRoute(rid, leg.steps, null, null, null);
      const res = il.request(rid, occ, { heldSignals: this.world.heldSignals });
      if (!res.granted) { if (!mv.wait) { mv.wait = { leg: mv.i, reasons: res.reasons.slice(0, 2), since: this.now() }; this._emit("move_wait", { id: mv.id, leg: leg.label, reasons: mv.wait.reasons }); } return; }
      mv.wait = null; leg.rid = rid; leg.onStart?.(mv, leg); mv.cover = this._cover(leg); return;
    }
    const d = { shunter: sh.spec, towKg: leg.towKg };
    const man = mv.driver;                                              // direct control: the player's lever, clamped to the leg's authority
    const cmd = man ? userCommand({ s: leg.s, v: leg.v }, man, { ...d, authorityEnd: leg.target, vlimit: leg.vlimit }) : driveTo({ s: leg.s, v: leg.v }, leg.target, { ...d, vlimit: leg.vlimit, arriveMs: leg.arriveMs });
    if (man) mv.clamped = cmd.clamped;
    const nx = stepShunt({ s: leg.s, v: leg.v }, cmd, dt, d); leg.s = nx.s; leg.v = nx.v; mv.maxV = Math.max(mv.maxV, nx.v); mv.cover = this._cover(leg);
    const arrived = man ? (leg.target - leg.s < MANUAL_STOP_M && leg.v < 0.8 && (leg.v < 0.05 || leg.arriveMs > 0.5 || leg.target - leg.s < 0.05)) : (leg.s >= leg.target - 0.05 && leg.v < 0.8 && (leg.v < 0.05 || leg.arriveMs > 0.5));
    if (arrived) { if (man) leg.s = leg.target;                         // the clamp stops a hand-driven cut a little short of the stop mark: close that last stretch
      il.release(leg.rid, new Set()); leg.done = true; leg.onDone?.(mv, leg);
      if (++mv.i >= mv.legs.length) { mv.cover = new Set(); this.moves.splice(this.moves.indexOf(mv), 1); mv.t1 = this.now(); this._emit("move_done", { id: mv.id, consist: mv.consist, to: mv.to, closing: mv.closing }); mv.onDone?.(mv); }
    }
  }
  /** Direct control. The player takes the lever of a planned move: throttle and brake are theirs, but the leg's route, speed limit and end of
   *  authority are still enforced (`userCommand`), and the interlocking still has to grant each leg before the shunter may move. */
  takeControl(moveId) { const mv = this.moves.find((m) => m.id === moveId); if (!mv) throw new ShuntError("no-move", String(moveId)); mv.driver = mv.driver ?? { throttle: 0, brake: 1 }; this._emit("driver_on", { id: mv.id }); return mv; }
  setLever(moveId, { throttle = 0, brake = 0 } = {}) { const mv = this.moves.find((m) => m.id === moveId); if (!mv?.driver) throw new ShuntError("not-driven", String(moveId)); mv.driver = { throttle: Math.max(0, Math.min(1, throttle)), brake: Math.max(0, Math.min(1, brake)) }; return mv.driver; }
  /** Give the move back to the automatic driver; a moving cut is brought to its stop mark by it. */
  handBack(moveId) { const mv = this.moves.find((m) => m.id === moveId); if (!mv) throw new ShuntError("no-move", String(moveId)); mv.driver = null; this._emit("driver_off", { id: mv.id }); return mv; }
  /** What the driver sees: the leg, speed, distance to the end of authority, the limit and whether the controller is being clamped. */
  cab(moveId) {
    const mv = this.moves.find((m) => m.id === moveId); if (!mv) return null; const leg = mv.legs[mv.i], sh = this.shunters.get(mv.shunter);
    return { id: mv.id, shunter: sh.id, type: sh.spec.name, leg: leg.label, i: mv.i, legs: mv.legs.length, driven: !!mv.driver, lever: mv.driver ?? null, waiting: !leg.rid, wait: mv.wait?.reasons?.[0] ?? null,
      v: leg.v, kmh: leg.v * 3.6, limitKmh: Math.min(leg.vlimit ?? Infinity, sh.spec.shuntKmh / 3.6) * 3.6, toGo: Math.max(0, leg.target - leg.s), tonnes: leg.towKg / 1000, couple: mv.couple && mv.i === 3, clamped: !!mv.clamped };
  }
  /** Run until all movements finish (tests, the automated planner). Returns simulated seconds. `world.t` is not advanced: pass `step` to also tick the world. */
  settle(dt = 0.25, maxS = 7200) { let t = 0; while (this.moves.length && t < maxS) { this.tick(dt); t += dt; this._t = (this._t ?? 0) + dt; } return t; }
  /** World position of a moving rake's front (for drawing) or null. */
  pose(mv) { const leg = mv.legs[mv.i]; if (!leg?.rid) return null; const k = this.world.net.edges, P = leg; let i = 0; while (i < P.steps.length - 1 && P.offs[i + 1] <= leg.s) i++; const [e, dir] = P.steps[i], u = leg.s - P.offs[i], E = k[e]; return { edge: e, ...E.geom.at(dir > 0 ? u : E.length - u) }; }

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
    for (const mv of this.moves) { if ([...this.tracks.values()].some((yt) => yt.cuts.includes(mv.cut))) continue;   // already landed on its track: only the shunter's return legs remain
      for (const vid of mv.cut?.vehicles ?? []) if (seen.has(vid)) p.push(`${vid} is on a track while in motion`); }
    return { ok: p.length === 0, problems: p };
  }
}

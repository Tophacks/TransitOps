// Physical yard shunting: a request system that plans a feasible sequence of single physical movements (run light, couple, pull, push, uncouple)
// for a shunter inside one yard, executes it step by step on the simulation clock, and reports progress, completion and refusals.
//
// Principles
//   * One fleet registry: vehicles keep their persistent ids; they only change TRACK (and consist membership through NetFleet.assembleFrom /
//     dissolve). Nothing is created or removed; `audit()` proves conservation. VIA Venture trainsets are permanent and are never split.
//   * Track geometry: a yard track is one graph edge, dead-ended; vehicle order on a track is listed FROM THE LEAD END (index 0 is nearest the lead),
//     so only vehicles at the lead end can leave a track: a vehicle deeper in the track needs the vehicles in front of it moved first (blockers).
//     The planner generates exactly those extra moves (blockers go to a scratch track and come back in their original order).
//   * Movement protection: a shunting move never starts while a live train occupies / is routed into the track involved; while a move is
//     active the tracks it uses are reported as occupied to the yard allocator of trains (`occupies`). The shunter never enters the main line.
//   * Dynamics (movement time only) come from the shunter spec: mass, starting tractive effort, adhesion, braking, yard speed limit, coupling
//     speed. Every number in SHUNTERS / VEHICLE is an ASSUMED engineering value (provenance recorded), not an empirical measurement.
export const LEAD_CLEAR_M = 25, BUFFER_M = 8, GAP_M = 0.6, LEAD_RUN_M = 60, REVERSE_S = 20, COUPLE_S = 60, UNCOUPLE_S = 45, COUPLE_MS = 4 / 3.6;
const G = 9.81, tn = (t) => String(t).split(".").slice(-3).join(".");

/** Shunting vehicle engineering specs. Mirror of RailwayAssets `assets/shunters/shunters.json` (the authoritative copy once pinned). All ASSUMED. */
export const SHUNTERS = {
  "yard-switcher-1200": { id: "yard-switcher-1200", kind: "switcher", provenance: "ASSUMED (typical class values for a 4-axle 1,200 hp diesel-electric switcher; not verified for any facility)", massT: 113, lengthM: 14.2, widthM: 3.1, heightM: 4.6, wheelbase: "4 axles", startTractiveKN: 330, adhesion: 0.30, continuousKN: 215, yardKmh: 15, leadKmh: 25, serviceDecel: 0.6, loadedDecel: 0.35, emergencyDecel: 1.0, couplerHeightMm: 880, coupler: "AAR knuckle (assumed compatible with GO bi-level stock; VIA Venture coupler compatibility UNVERIFIED)", maxCutT: 1100 },
  "railcar-mover-light": { id: "railcar-mover-light", kind: "railcar-mover", provenance: "ASSUMED (typical class values for a rubber-tyred / road-rail railcar mover; not verified for any facility)", massT: 21, lengthM: 6.4, widthM: 2.6, heightM: 3.2, wheelbase: "road-rail", startTractiveKN: 72, adhesion: 0.35, continuousKN: 45, yardKmh: 8, leadKmh: 12, serviceDecel: 0.5, loadedDecel: 0.25, emergencyDecel: 0.9, couplerHeightMm: 880, coupler: "AAR knuckle adapter (assumed)", maxCutT: 300 },
};
/** Vehicle dimensions / masses by kind (ASSUMED typical class values). */
export const VEHICLE = {
  "via:loco": { lengthM: 22.2, massT: 118 }, "via:coach": { lengthM: 25.9, massT: 45 }, "via:cab": { lengthM: 25.9, massT: 47 },
  "go:loco": { lengthM: 21.4, massT: 132 }, "go:coach": { lengthM: 25.9, massT: 57 }, "go:cab": { lengthM: 25.9, massT: 58 },
};
export const vehicleSpec = (v) => VEHICLE[`${v.stock}:${v.kind}`] ?? { lengthM: 25.9, massT: 50 };

/** Seconds to move `d` metres and stop (trapezoid: accelerate at the tractive limit, cruise at the yard limit, brake), carrying `cutT` tonnes. */
export function moveSeconds(d, cutT, sp) {
  const m = (sp.massT + cutT) * 1000, davis = 0.0025 * m * G, te = Math.min(sp.startTractiveKN * 1000, sp.adhesion * sp.massT * 1000 * G), a = Math.max(0.05, (te - davis) / (m * 1.06)), b = cutT > 0 ? sp.loadedDecel : sp.serviceDecel, v = sp.yardKmh / 3.6;
  const da = v * v / (2 * a), db = v * v / (2 * b); if (d >= da + db) return v / a + v / b + (d - da - db) / v;
  const vp = Math.sqrt(2 * d * a * b / (a + b)); return vp / a + vp / b;
}

export class Shunting {
  constructor(world, { shunter = "yard-switcher-1200" } = {}) {
    this.w = world; this.spec = SHUNTERS[shunter]; this.yards = new Map(); this.jobs = []; this._seq = 0; this.stats = { moves: 0, couples: 0, uncouples: 0, distanceM: 0, done: 0, refused: 0 };
  }
  // ------------------------------------------------------------------ yard model
  yard(id) {
    let y = this.yards.get(id); if (y) return y;
    const rec = this.w.yardRec(id); if (!rec) return null;
    const tracks = {}; for (const t of rec.tracks) { const E = this.w.net.edges[t.id]; tracks[t.id] = { id: t.id, role: t.role, lengthM: E.length, usable: E.length - LEAD_CLEAR_M - BUFFER_M, list: [], reserved: null }; }
    y = { id, rec, tracks, shunter: { id: `SH-${id.replace(/^(go|via)\./, "")}`, spec: this.spec.id, track: null, s: 0, phase: "idle", job: null }, queue: [], unplaced: [] };
    this.yards.set(id, y); this._deal(y); return y;
  }
  _fleet() { return this.w.nfleet; }
  /** First use of a yard: lay out its resident stock (loose vehicles + formed consists not bound to a live train) on tracks that no live train is using. */
  _deal(y) {
    const f = this._fleet(), free = Object.values(y.tracks).filter((t) => !this.w._yardOccupant(t.id, null, { shunt: false })).sort((a, b) => (a.role === "stabling" ? 0 : 1) - (b.role === "stabling" ? 0 : 1));
    const bound = new Set([...this.w.trains.values()].map((t) => t.consistId).filter(Boolean));
    const place = (vs) => { const L = vs.reduce((a, v) => a + vehicleSpec(v).lengthM + GAP_M, 0); const t = free.find((q) => q.role !== "maintenance" && q.role !== "inspection" && q.role !== "wash" && q.role !== "fuelling" && this._len(q) + L <= q.usable) ?? free.find((q) => this._len(q) + L <= q.usable); if (!t) { y.unplaced.push(...vs.map((v) => v.id)); return; } t.list.push(...vs.map((v) => v.id)); };
    for (const c of f.consists.values()) if (c.loc?.kind === "node" && c.loc.node === y.id && !c.trainId && !bound.has(c.id) && c.state !== "in_service") place(c.vehicles.map((id) => f.vehicles.get(id)));
    const loose = [...f.vehicles.values()].filter((v) => !v.consist && v.loc?.kind === "node" && v.loc.node === y.id), by = (k) => loose.filter((v) => v.kind === k);
    const locos = by("loco"), coaches = by("coach"), cabs = by("cab");
    while (locos.length + coaches.length + cabs.length) place([locos.pop(), ...coaches.splice(-10), cabs.pop()].filter(Boolean));
  }
  _veh(id) { return this._fleet().vehicles.get(id); }
  _len(t, list = t.list) { return list.reduce((a, id) => a + vehicleSpec(this._veh(id)).lengthM + GAP_M, 0); }
  _massOf(ids) { return ids.reduce((a, id) => a + vehicleSpec(this._veh(id)).massT, 0); }
  /** Which track currently holds a vehicle (null if it is not in this yard's model). */
  trackOf(y, vid) { return Object.values(y.tracks).find((t) => t.list.includes(vid)) ?? null; }
  /** Is the track in use by shunting right now (the shunter or a cut is on it, or a job has reserved it)? Used by the train yard allocator. */
  occupies(trackId) { for (const y of this.yards.values()) { const t = y.tracks[trackId]; if (t && (t.list.length || t.reserved || (y.shunter.phase !== "idle" && y.shunter.touch?.includes(trackId)))) return true; } return false; }

  // ------------------------------------------------------------------ planning
  /** Plan a request into a list of cut moves. Returns { ok, steps } or { ok:false, reason }. Pure: works on a copy of the track contents. */
  plan(req) {
    const y = this.yard(req.yard); if (!y) return { ok: false, reason: `unknown yard ${req.yard}` };
    const f = this._fleet(), sim = Object.fromEntries(Object.values(y.tracks).map((t) => [t.id, [...t.list]])), steps = [], fail = (reason) => ({ ok: false, reason });
    const lenOf = (list) => this._len(null, list), usable = (tid) => y.tracks[tid].usable, busy = (tid) => !!this.w._yardOccupant(tid, null, { shunt: false });
    const where = (vid) => Object.keys(sim).find((k) => sim[k].includes(vid));
    const fits = (tid, ids) => lenOf(sim[tid]) + lenOf(ids) <= usable(tid);
    const scratchFor = (avoid, ids) => Object.keys(sim).find((k) => !avoid.includes(k) && !busy(k) && y.tracks[k].role !== "wash" && fits(k, ids));
    /** cut = first n vehicles of track a, moved to the lead end of b */
    const move = (a, b, n, why) => { const cut = sim[a].splice(0, n); sim[b].unshift(...cut); steps.push({ op: "move", from: a, to: b, vehicles: cut, why }); return cut; };
    /** bring vehicle `vid` to the lead end of `to`. `before` = the wanted vehicles that must end up in front of it (in order): when they are exactly the blockers they travel with it as one cut. */
    const bring = (vid, to, before = []) => {
      const a = where(vid); if (!a) return fail(`${vid} is not in ${y.id}`); if (a === to) return null;                                                    // came along with an earlier cut, already in order
      const d = sim[a].indexOf(vid), blockers = sim[a].slice(0, d);
      if (busy(a) || busy(to)) return fail(`track ${tn(a)} or ${tn(to)} is in use by a train`);
      const together = blockers.length && before.length >= blockers.length && blockers.every((b, k) => b === before[before.length - blockers.length + k]);
      if (together) { if (!fits(to, sim[a].slice(0, d + 1))) return fail(`${tn(to)} is too short`); move(a, to, d + 1, `bring ${d + 1} vehicles`); return null; }
      let x = null;
      if (blockers.length) { x = scratchFor([a, to], blockers); if (!x) return fail(`no free track to clear ${blockers.length} vehicle(s) blocking ${vid}`); move(a, x, blockers.length, `clear ${blockers.length} blocking vehicle(s)`); }
      if (!fits(to, [vid])) return fail(`${tn(to)} is too short for ${vid}`);
      move(a, to, 1, `bring ${vid}`);
      if (x) move(x, a, blockers.length, "return blocking vehicles");
      return null;
    };
    const kind = req.kind, tid = (t) => (typeof t === "string" && !t.includes(".") ? `${y.id}.${t}` : t);
    const consistOf = (cid) => f.consists.get(cid);
    if (kind === "assemble") {                                                         // loco + n coaches + cab car, built on a free track
      const n = req.coaches ?? 9, pool = (k) => Object.values(sim).flat().map((id) => this._veh(id)).filter((v) => !v.consist && v.stock === "go" && v.kind === k && v.condition === "serviceable");
      const loco = pool("loco")[0], cab = pool("cab")[0], coaches = pool("coach").slice(0, n);
      if (!loco || !cab || coaches.length < n) return fail(`not enough serviceable GO stock in ${y.id} (loco ${!!loco}, cab ${!!cab}, coaches ${coaches.length}/${n})`);
      const order = [loco.id, ...coaches.map((v) => v.id), cab.id], T = req.track ? tid(req.track) : Object.keys(sim).find((k) => !sim[k].length && !busy(k) && ["stabling", "inspection"].includes(y.tracks[k].role) && fits(k, order));
      if (!T || !y.tracks[T]) return fail(`no empty track long enough for a ${order.length}-vehicle consist`); if (sim[T].length) return fail(`${tn(T)} is not empty`);
      for (let j = order.length - 1; j >= 0; j--) { const r = bring(order[j], T, order.slice(0, j)); if (r) return r; }
      steps.push({ op: "form", consist: req.consist ?? `GO-C${++this._seq}`, track: T, vehicles: order });
    } else if (kind === "disassemble") {
      const c = consistOf(req.consist); if (!c) return fail(`no consist ${req.consist}`); if (c.permanent) return fail(`${c.id} is a permanent trainset and is never split`); if (c.trainId) return fail(`${c.id} is bound to a train`);
      const T = where(c.vehicles[0]); if (!T) return fail(`${c.id} is not in ${y.id}`); steps.push({ op: "split", consist: c.id, track: T, vehicles: c.vehicles });
      if (req.store && req.to) { const to = tid(req.to); if (!y.tracks[to]) return fail(`unknown track ${req.to}`); if (!fits(to, c.vehicles)) return fail("destination track too short"); for (let j = c.vehicles.length - 1; j >= 0; j--) { const r = bring(c.vehicles[j], to, c.vehicles.slice(0, j)); if (r) return r; } }
    } else if (["reposition", "maintenance", "stage", "store", "retrieve"].includes(kind)) {
      const ids = req.consist ? consistOf(req.consist)?.vehicles : req.vehicles; if (!ids?.length) return fail(req.consist ? `no consist ${req.consist}` : "no vehicles named");
      const c = req.consist ? consistOf(req.consist) : null; if (c?.trainId) return fail(`${c.id} is bound to a train`);
      if (!req.consist) for (const id of ids) { const v = this._veh(id); if (!v) return fail(`unknown vehicle ${id}`); if (v.consist && f.consists.get(v.consist)?.permanent) return fail(`${id} belongs to permanent trainset ${v.consist}; move the trainset`); if (v.condition !== "serviceable" && kind !== "maintenance") return fail(`${id} is ${v.condition}`); }
      const roleWant = { maintenance: ["maintenance", "inspection"], stage: ["stabling", "inspection"], store: ["stabling"] }[kind];
      const T = req.track ? tid(req.track) : roleWant ? Object.keys(sim).find((k) => roleWant.includes(y.tracks[k].role) && !busy(k) && !sim[k].length && fits(k, ids)) ?? Object.keys(sim).find((k) => roleWant.includes(y.tracks[k].role) && !busy(k) && fits(k, ids)) : null;
      if (!T || !y.tracks[T]) return fail(`no ${roleWant?.join("/") ?? "suitable"} track with room for ${ids.length} vehicle(s)`);
      for (let j = ids.length - 1; j >= 0; j--) { const r = bring(ids[j], T, ids.slice(0, j)); if (r) return r; }
      steps.push({ op: kind === "stage" ? "ready" : "note", track: T, vehicles: ids, consist: req.consist ?? null });
    } else if (kind === "turnaround") {
      const c = consistOf(req.consist); if (!c) return fail(`no consist ${req.consist}`); if (c.trainId) return fail(`${c.id} is bound to a train`); steps.push({ op: "prep", consist: c.id, track: where(c.vehicles[0]), vehicles: c.vehicles, why: "brake test, coupler and door check" });
    } else return fail(`unknown request kind ${kind}`);
    return { ok: true, steps, final: sim };
  }

  // ------------------------------------------------------------------ job lifecycle
  /** Accept a request: plan it and queue it for the yard's shunter. */
  request(req) {
    const p = this.plan(req); const job = { id: `SJ${++this._seq}`, yard: req.yard, kind: req.kind, req, status: "queued", steps: p.steps ?? [], i: 0, created: this.w.t, log: [], reason: null, priority: req.priority ?? 1 };
    if (!p.ok) { job.status = "refused"; job.reason = p.reason; this.stats.refused++; this.jobs.push(job); this.w.emit("shunt_refused", { job: job.id, yard: req.yard, kind: req.kind, why: p.reason }); this.w.comms.say("yard", "Yard control", `Shunting request ${req.kind} refused: ${p.reason}.`, { kind: "shunt" }); return { ok: false, reason: p.reason, job }; }
    this.yard(req.yard).queue.push(job); this.jobs.push(job); if (this.jobs.length > 200) this.jobs.splice(0, this.jobs.length - 200);
    this.w.emit("shunt_queued", { job: job.id, yard: req.yard, kind: req.kind, steps: job.steps.length });
    return { ok: true, job: this.summary(job) };
  }
  cancel(jobId) { const j = this.jobs.find((x) => x.id === jobId); if (!j || ["done", "refused", "cancelled"].includes(j.status)) return { ok: false, reason: "not cancellable" }; if (j.status === "running") return { ok: false, reason: "a move is in progress; it completes first" }; j.status = "cancelled"; const y = this.yards.get(j.yard); if (y) y.queue = y.queue.filter((q) => q !== j); return { ok: true }; }
  summary(j) { return { id: j.id, yard: j.yard, kind: j.kind, status: j.status, step: Math.min(j.i + (j.status === "done" ? 0 : 1), j.steps.length), steps: j.steps.length, reason: j.reason, waiting: j.wait ?? null, plan: j.steps.map((s) => (s.op === "move" ? `${tn(s.from)}→${tn(s.to)} ${s.vehicles.length}v (${s.why})` : `${s.op} ${s.consist ?? ""}`)) }; }
  list() { return this.jobs.slice(-40).map((j) => this.summary(j)); }

  /** Advance all yards to the current sim time (called from the world's dispatch; cheap when idle). */
  tick() {
    const w = this.w;
    for (const y of this.yards.values()) {
      const sh = y.shunter; if (sh.phase === "idle" && !y.queue.length) continue;
      if (sh.phase === "idle") { const job = y.queue.filter((q) => q.status === "queued" || q.status === "waiting").sort((a, b) => b.priority - a.priority || a.created - b.created)[0]; if (!job) continue; this._startStep(y, job); continue; }
      if (w.t >= sh.until) this._finishStep(y);
    }
  }
  _startStep(y, job) {
    const w = this.w, st = job.steps[job.i], sh = y.shunter; job.status = "running";
    if (st.op === "move") {
      const busyTrack = [st.from, st.to].find((t) => w._yardOccupant(t, null, { shunt: false }));
      const stale = st.vehicles.some((id, k) => y.tracks[st.from].list[k] !== id);
      if (stale) return this._abort(y, job, "yard layout changed since planning");
      if (busyTrack) { job.status = "waiting"; job.wait = `track ${tn(busyTrack)} in use by a train`; if ((job.waitSince ??= w.t) && w.t - job.waitSince > 1800) return this._abort(y, job, job.wait); return; }
      job.waitSince = null; job.wait = null;
      const sp = this.spec, cutT = this._massOf(st.vehicles), A = y.tracks[st.from], B = y.tracks[st.to], cutLen = this._len(null, st.vehicles);
      const sFrom = sh.track ? (sh.track === st.from ? sh.s : sh.s + A.usable) : LEAD_CLEAR_M, approach = Math.max(10, sFrom + LEAD_RUN_M * 0.5), pull = cutLen + LEAD_CLEAR_M + 10 + sp.lengthM, push = this._len(null, B.list) + cutLen + LEAD_CLEAR_M + sp.lengthM;
      const t = { approach: moveSeconds(approach, 0, sp) + COUPLE_MS * 0, couple: COUPLE_S, pull: moveSeconds(pull, cutT, sp), rev: REVERSE_S, push: moveSeconds(push, cutT, sp), uncouple: UNCOUPLE_S };
      const phases = Object.entries(t), total = phases.reduce((a, [, v]) => a + v, 0);
      A.reserved = B.reserved = job.id; sh.job = job.id; sh.phase = "approach"; sh.step = { st, t, t0: w.t, total, cutT, cutLen, sFrom, pull, push, approach }; sh.until = w.t + total; sh.touch = [st.from, st.to]; sh.cut = [...st.vehicles];
      this.stats.distanceM += approach + pull + push; this.stats.moves++; this.stats.couples++; this.stats.uncouples++;
      w.emit("shunt_started", { job: job.id, yard: y.id, from: st.from, to: st.to, vehicles: st.vehicles.length, seconds: Math.round(total) });
    } else { sh.phase = "work"; sh.until = w.t + (st.op === "form" ? 90 : st.op === "split" ? UNCOUPLE_S * Math.max(1, st.vehicles.length - 1) * 0.25 : st.op === "prep" ? 1200 : 30); sh.step = { st, t0: w.t, total: sh.until - w.t }; sh.touch = [st.track].filter(Boolean); if (st.track) y.tracks[st.track].reserved = job.id; sh.job = job.id; }
  }
  _finishStep(y) {
    const w = this.w, sh = y.shunter, job = this.jobs.find((j) => j.id === sh.job), st = sh.step.st, f = this._fleet();
    if (st.op === "move") {
      const A = y.tracks[st.from], B = y.tracks[st.to], cut = A.list.splice(0, st.vehicles.length); if (cut.join() !== st.vehicles.join()) { A.list.unshift(...cut); return this._abort(y, job, "yard layout changed during the move"); }
      B.list.unshift(...cut); A.reserved = B.reserved = null; sh.track = st.to; sh.s = 0; w.emit("couple", { job: job.id, yard: y.id, track: st.from, vehicles: cut.length }); w.emit("uncouple", { job: job.id, yard: y.id, track: st.to, vehicles: cut.length });
    } else if (st.op === "form") {
      const r = f.assembleFrom(st.consist, y.id, st.vehicles, { track: st.track }); if (!r.ok) return this._abort(y, job, r.reason); job.result = { consist: st.consist, track: st.track }; y.tracks[st.track].reserved = null; w.emit("consist_formed", { job: job.id, consist: st.consist, track: st.track, vehicles: st.vehicles.length }); w.comms.say("yard", "Yard control", `${st.consist} assembled on ${tn(st.track)} (${st.vehicles.length} vehicles).`, { kind: "shunt" });
    } else if (st.op === "split") {
      const r = f.dissolve(st.consist, y.id); if (!r.ok) return this._abort(y, job, r.reason); y.tracks[st.track].reserved = null; w.emit("consist_split", { job: job.id, consist: st.consist });
    } else if (st.op === "ready") { job.result = { staged: st.track, consist: st.consist }; if (st.consist) { const c = f.consists.get(st.consist); if (c) { c.state = "staged"; c.loc = { kind: "node", node: y.id, track: st.track, role: "staging", physical: false }; } } w.emit("staged", { job: job.id, consist: st.consist, track: st.track }); y.tracks[st.track].reserved = null; }
    else { y.tracks[st.track ?? ""] && (y.tracks[st.track].reserved = null); if (st.op === "prep") { const c = f.consists.get(st.consist); if (c) c.state = "ready"; job.result = { prepared: st.consist }; } }
    sh.phase = "idle"; sh.job = null; sh.touch = null; sh.cut = null; job.i++; job.log.push({ t: Math.round(w.t), step: job.i });
    if (job.i >= job.steps.length) { job.status = "done"; job.finished = w.t; y.queue = y.queue.filter((q) => q !== job); this.stats.done++; w.emit("shunt_done", { job: job.id, yard: y.id, kind: job.kind, seconds: Math.round(w.t - job.created) }); w.comms.say("yard", "Yard control", `Shunting job ${job.id} (${job.kind}) complete in ${Math.round((w.t - job.created) / 60)} min.`, { kind: "shunt" }); }
    else job.status = "queued";
  }
  _abort(y, job, why) { const sh = y.shunter; for (const t of Object.values(y.tracks)) if (t.reserved === job.id) t.reserved = null; sh.phase = "idle"; sh.job = null; sh.touch = null; sh.cut = null; job.status = "refused"; job.reason = why; y.queue = y.queue.filter((q) => q !== job); this.stats.refused++; this.w.emit("shunt_refused", { job: job.id, yard: y.id, kind: job.kind, why }); this.w.comms.say("yard", "Yard control", `Shunting job ${job.id} stopped: ${why}.`, { kind: "shunt" }); }

  // ------------------------------------------------------------------ poses for the view + audit
  /** Everything to draw for one yard: stored vehicles (track, s from the lead end, length) and the shunter with the cut it is moving. */
  poses(yardId) {
    const y = this.yards.get(yardId); if (!y) return null; const out = [], sh = y.shunter, moving = new Set(sh.cut ?? []), sp = this.spec;
    for (const t of Object.values(y.tracks)) { let s = LEAD_CLEAR_M; for (const id of t.list) { const v = this._veh(id), L = vehicleSpec(v).lengthM; if (!moving.has(id)) out.push({ id, kind: v.kind, stock: v.stock, track: t.id, s: s + L / 2, len: L }); s += L + GAP_M; } }
    const stp = sh.step; let phase = sh.phase;
    if (stp?.st.op === "move" && phase !== "idle") {
      const p = (this.w.t - stp.t0), T = stp.t, A = stp.st.from, B = stp.st.to, ids = stp.st.vehicles, Ls = ids.map((id) => vehicleSpec(this._veh(id)).lengthM), cutLen = stp.cutLen;
      const ph = (a, b) => Math.max(0, Math.min(1, (p - a) / b)), tA = T.approach, tC = tA + T.couple, tP = tC + T.pull, tR = tP + T.rev, tU = tR + T.push;
      const track = (id, s, len, kind, stock, tr) => out.push({ id, kind, stock, track: tr, s, len });
      const chain = (head, tr, dir) => { let s = head; ids.forEach((id, k) => { const v = this._veh(id); track(id, s + dir * (Ls[k] / 2), Ls[k], v.kind, v.stock, tr); s += dir * (Ls[k] + GAP_M); }); };
      const cutS0 = LEAD_CLEAR_M, shL = sp.lengthM;
      if (p < tA) { const k = ph(0, T.approach); const s = (stp.sFrom) * (1 - k) + (cutS0 - shL / 2 - 1) * k; track(sh.id, s, shL, "shunter", "shunter", stp.sFrom > 0 && sh.track && sh.track !== A ? A : A); chain(cutS0, A, 1); sh.pos = { track: A, s }; }
      else if (p < tC) { track(sh.id, cutS0 - shL / 2 - 0.3, shL, "shunter", "shunter", A); chain(cutS0, A, 1); }
      else if (p < tP) { const k = ph(tC, T.pull), shift = -(cutLen + LEAD_CLEAR_M + 10) * k; track(sh.id, cutS0 - shL / 2 - 0.3 + shift, shL, "shunter", "shunter", A); chain(cutS0 + shift, A, 1); }
      else if (p < tR) { const shift = -(cutLen + LEAD_CLEAR_M + 10); track(sh.id, cutS0 - shL / 2 - 0.3 + shift, shL, "shunter", "shunter", A); chain(cutS0 + shift, A, 1); }
      else if (p < tU) { const k = ph(tR, T.push), dEnd = this._len(null, y.tracks[B].list) + LEAD_CLEAR_M, start = -(cutLen + 10 + shL), end = dEnd, head = start + (end - start) * k; chain(head, B, 1); track(sh.id, head - shL / 2 - 0.3, shL, "shunter", "shunter", B); }
      else { const dEnd = this._len(null, y.tracks[B].list) + LEAD_CLEAR_M; chain(dEnd, B, 1); track(sh.id, dEnd - shL / 2 - 0.3, shL, "shunter", "shunter", B); }
      sh.phaseName = p < tA ? "running light" : p < tC ? "coupling" : p < tP ? "pulling" : p < tR ? "changing direction" : p < tU ? "pushing" : "uncoupling";
    } else { const tr = sh.track ?? Object.keys(y.tracks)[0]; out.push({ id: sh.id, kind: "shunter", stock: "shunter", track: tr, s: LEAD_CLEAR_M - sp.lengthM / 2 - 3, len: sp.lengthM }); sh.phaseName = phase === "work" ? "working" : "idle"; }
    return out;
  }
  yardView(id) { const y = this.yard(id); if (!y) return null; return { id, shunter: { ...y.shunter, spec: this.spec, phaseName: y.shunter.phaseName ?? "idle", step: undefined }, tracks: Object.values(y.tracks).map((t) => ({ id: t.id, role: t.role, usableM: Math.round(t.usable), usedM: Math.round(this._len(t)), vehicles: [...t.list], reserved: t.reserved })), queue: y.queue.map((j) => this.summary(j)), unplaced: y.unplaced }; }
  /** Conservation of vehicles on tracks: each vehicle on at most one track, none invented, lengths within track limits. */
  audit() {
    const p = [], seen = new Set(), f = this._fleet();
    for (const y of this.yards.values()) for (const t of Object.values(y.tracks)) {
      if (this._len(t) > t.usable + 1e-6) p.push(`${t.id}: over length`);
      for (const id of t.list) { if (seen.has(id)) p.push(`${id} on two tracks`); seen.add(id); if (!f.vehicles.has(id)) p.push(`${id} unknown`); }
    }
    return { ok: !p.length, problems: p };
  }
}

export const shuntOps = {
  shuntRequest(req) { return this.shunting.request(req); },
  shuntJobs() { return this.shunting.list(); },
  shuntCancel(id) { return this.shunting.cancel(id); },
  shuntYard(id) { return this.shunting.yardView(id); },
};

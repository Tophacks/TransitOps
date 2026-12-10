// Automated consist assembly and disassembly: the planner that turns "I need an extra GO train ready by T" into a queue of shunting moves.
//
// It owns no vehicles and moves nothing itself. It decides WHICH stock to use (loose pool stock of a yard, or rakes already standing there),
// WHERE to build (an empty stabling track with room), and in WHAT ORDER (loco first at the dead end, then coaches, then the cab car, coupling each
// time), and it asks `Shunting.planMove` for every move, so every move is routed over the real ladder under the shared interlocking, at yard speed,
// with the registry audit holding at every step. It digs out a blocking cut (LIFO tracks: only the outermost cut can leave) before it moves a buried
// one, waits for a free shunter or for the interlocking, and reports a late job (ASSEMBLY_LATE) instead of faking readiness.
//
// ASSUMED: pool stock that is "at a yard" is not yet standing on a particular track; it is placed on free stabling tracks the first time a job
// needs it (no stock is created or removed: only its position becomes specific). Estimates assume 60 % of the shunter's governor speed.
import { ShuntError, STOP_GAP_M, COUPLE_GAP_M, cutLength } from "./shunting.js";

export class AssemblyPlanner {
  constructor(world) { this.w = world; this.jobs = []; this.done = []; this.seq = 0; this.log = []; }
  get sh() { return this.w.shunting; }
  get fleet() { return this.w.nfleet; }
  _emit(kind, d) { const e = { t: this.w.t, kind, ...d }; this.log.push(e); if (this.log.length > 500) this.log.shift(); this.w.emit?.(kind, d); }

  _pool(yardId) { return [...this.fleet.vehicles.values()].filter((v) => !v.consist && v.stock === "go" && v.loc?.kind === "node" && v.loc.node === yardId && v.condition === "serviceable" && !this.w._mobHold?.has(v.id)); }   // stock booked by a fleet mobilization is not ours to take
  /** Free stabling tracks with room; never a build track of an active job (another job's rakes must not be placed on it). */
  _free(yard, { except = [], needM = 0, fresh = false } = {}) {
    const builds = new Set(this.jobs.filter((j) => j.build).map((j) => j.build));
    return yard.tracks.filter((t) => t.role === "stabling" && !builds.has(t.id) && !except.includes(t.id) && !this.w._bookedTrackSet?.has(t.id) && !this.w._yardOccupant(t.id, null) && (!fresh || !this.sh.tracks.get(t.id).cuts.length) && this.sh.tracks.get(t.id).fits(needM));
  }
  /** Seconds a move between two tracks of a yard takes (six legs over the real ladder at 60 % of the shunter's governor speed). */
  estimateMove(yardId, a, b) {
    const net = this.w.net, y = this.w.yardRec(yardId), len = (from, kind) => this.sh._legPath(net, from, from, y.lead, kind).length;
    const sh = [...this.sh.shunters.values()].find((x) => x.yard === yardId), v = 0.6 * Math.min(25, sh?.spec.shuntKmh ?? 25) / 3.6; // a slower shunter type (road-rail mover) takes proportionally longer
    return (len(a, "out") + len(b, "in") + len(b, "out") + len(a, "in") + len(a, "out") + len(a, "in")) / v;
  }

  /** Does this yard have a shunter (so assembly there can be physical rather than the registry's instantaneous one)? */
  shunted(yardId) { return [...this.sh.shunters.values()].some((s) => s.yard === yardId); }
  /** Seconds a physical assembly at this yard takes (loco, coaches, cab car: three moves over the ladder plus coupling), from the real track lengths. */
  estimateAssembly(yardId) {
    this._est ??= {}; if (this._est[yardId] != null) return this._est[yardId];      // depends only on the (fixed) track plan
    const y = this.w.yardRec(yardId), st = y.tracks.filter((t) => t.role === "stabling"); if (st.length < 2) return (this._est[yardId] = Infinity);
    return (this._est[yardId] = Math.round(this.estimateMove(yardId, st[0].id, st.at(-1).id) * 3 * 1.2 + 300));
  }
  /** Abandon a job that is no longer wanted. Moves already under way finish; no stock is lost (rakes stay where they stand). */
  cancel(job, why = "cancelled") { if (job.state === "active") { job.state = "cancelled"; job.reasons = [why]; this.jobs.splice(this.jobs.indexOf(job), 1); this.done.push(job); this._emit("assembly_cancelled", { job: job.id, why }); } }

  /** Request an extra GO consist: one locomotive, `coaches` coaches and a cab car, standing whole on a build track of `yard` by `readyBy`. */
  requestAssembly({ yard, coaches = 9, readyBy = Infinity, id = null, vehicles = null } = {}) {
    const y = this.w.yardRec(yard); if (!y) throw new ShuntError("unknown-yard", String(yard));
    const jid = id ?? `GC-A${++this.seq}`; if (this.fleet.consists.has(jid)) throw new ShuntError("exists", jid);
    const pool = vehicles ? vehicles.map((v) => this.fleet.vehicles.get(v)) : this._pool(yard), loco = pool.find((v) => v?.kind === "loco"), cab = pool.find((v) => v?.kind === "cab"), cars = pool.filter((v) => v?.kind === "coach");
    if (vehicles && pool.some((v) => !v || v.consist || v.loc?.node !== yard || v.condition !== "serviceable")) throw new ShuntError("no-stock", "the booked vehicles are no longer all loose and serviceable at the yard");
    if (!loco || !cab || cars.length < coaches) throw new ShuntError("no-stock", `${yard} has ${cars.length} coaches, ${loco ? 1 : 0} locomotive, ${cab ? 1 : 0} cab car loose; needs ${coaches} + 1 + 1`);
    const need = (coaches + 2) * 26 + 3 * COUPLE_GAP_M + 40, build = this._free(y, { needM: need, fresh: true })[0];
    if (!build) throw new ShuntError("no-track", `no empty stabling track in ${yard} holds ${need.toFixed(0)} m`);
    if (![...this.sh.shunters.values()].some((s) => s.yard === yard)) throw new ShuntError("no-shunter", `no shunter assigned at ${yard}`);
    const job = { id: jid, kind: "assemble", yard, coaches, vehicles, readyBy, build: build.id, phase: "place", created: this.w.t, rakes: null, step: 0, mv: null, late: false, state: "active", reasons: [] };
    const others = y.tracks.filter((t) => t.role === "stabling" && t.id !== build.id), est = this.estimateMove(yard, others[0]?.id ?? build.id, build.id) * 3;
    job.eta = this.w.t + est; if (job.eta > readyBy) { job.late = true; this._emit("ASSEMBLY_LATE", { job: jid, yard, eta: Math.round(job.eta), readyBy }); }
    this.jobs.push(job); this._emit("assembly_requested", { job: jid, yard, coaches, build: build.id, readyBy }); return job;
  }

  /** Request a whole GO consist at a yard to be broken up into a locomotive rake, a coach rake and a cab rake, each stored on its own track. */
  requestDisassembly({ consist, readyBy = Infinity } = {}) {
    const c = this.fleet.consists.get(consist); if (!c || c.stock !== "go") throw new ShuntError("no-consist", String(consist));
    const where = this.sh._cutOf(consist); if (!where) throw new ShuntError("not-on-track", `${consist} must stand on a yard track (hand it over to shunting first)`);
    if (c.cut) throw new ShuntError("not-whole", `${consist} is already a cut`);
    const yard = this.sh.yardOf(where.track.id), job = { id: `${consist}.D`, kind: "disassemble", yard: yard.id, consist, readyBy, phase: "cab", step: 0, mv: null, state: "active", reasons: [], created: this.w.t, parts: {} };
    this.jobs.push(job); this._emit("disassembly_requested", { job: job.id, consist }); return job;
  }

  // ------------------------------------------------------------------ execution
  /** One shunter crew works one consist at a time: per yard, the job with the earliest deadline (then the oldest) is the one that moves; the rest queue. */
  _head(yardId) { return this.jobs.filter((j) => j.yard === yardId).sort((a, b) => (a.readyBy - b.readyBy) || (a.created - b.created))[0]; }
  _moving(id) { return this.sh.moves.some((m) => m.consist === id); }
  tick() { for (const job of [...this.jobs]) { if (this._head(job.yard) !== job) { job.queued = true; continue; } job.queued = false; try { this._advance(job); } catch (e) { this._fail(job, e); } } }
  _fail(job, e) { job.state = "failed"; job.reasons = [e.message]; this.jobs.splice(this.jobs.indexOf(job), 1); this.done.push(job); this._emit("assembly_fail", { job: job.id, why: e.message, code: e.code }); }
  _finish(job) { job.state = "done"; job.t1 = this.w.t; this.jobs.splice(this.jobs.indexOf(job), 1); this.done.push(job); this._emit("assembly_done", { job: job.id, yard: job.yard, late: job.t1 > job.readyBy }); }
  _busy(job) { if (!job.mv) return false; if (this.sh.moves.includes(job.mv)) return true; job.mv = null; return false; }

  /** Move `consistId` to `track`: dig out whatever is on top of it first (LIFO). Returns "moving" | "dug" | "ready" (already there). */
  _bring(job, consistId, track, { couple = false } = {}) {
    if (this._moving(consistId)) return "moving";
    const here = this.sh._cutOf(consistId); if (!here) throw new ShuntError("lost", `${consistId} is not on a track`);
    if (here.track.id === track) return "ready";
    if (here.track.outermost !== here.cut) {                                              // dig out: put the blocking cut on another track first
      const blocker = here.track.outermost; if (blocker.shunter) throw new ShuntError("blocked-by-shunter", `${here.track.id}: a shunter stands on top of ${consistId}`);
      const y = this.w.yardRec(job.yard), dest = this._free(y, { except: [here.track.id, job.build ?? track, track], needM: blocker.lengthM + 22 })[0];
      if (!dest) throw new ShuntError("no-track", `no track to dig out ${blocker.consist} from on top of ${consistId}`);
      job.mv = this._move(blocker.consist, dest.id, false); return "dug";
    }
    job.mv = this._move(consistId, track, couple); return "moving";
  }
  _move(consistId, track, couple) {
    try { return this.sh.planMove(consistId, track, { couple }); }
    catch (e) { if (["no-shunter", "busy"].includes(e.code)) return null; throw e; }      // wait for a free shunter
  }
  _place(job) {                                                                          // pool stock -> three rakes on free stabling tracks (position becomes specific)
    const y = this.w.yardRec(job.yard), pool = job.vehicles ? job.vehicles.map((v) => this.fleet.vehicles.get(v)) : this._pool(job.yard), loco = pool.find((v) => v.kind === "loco"), cab = pool.find((v) => v.kind === "cab"), cars = pool.filter((v) => v.kind === "coach").slice(0, job.coaches);
    if (!loco || !cab || cars.length < job.coaches) throw new ShuntError("no-stock", "stock was taken since the request");
    const mk = (id, vs) => { const r = this.fleet.rake(id, vs.map((v) => v.id), job.yard); if (!r.ok) throw new ShuntError("rake", r.reason); return r.consist; };
    const parts = { loco: mk(job.id, [loco]), coach: mk(`${job.id}.c`, cars), cab: mk(`${job.id}.k`, [cab]) }, used = [job.build];
    for (const [k, c] of Object.entries(parts)) {
      const need = cutLength(this.fleet, c.vehicles) + 22, t = this._free(y, { except: used, needM: need })[0];
      if (!t) { for (const p of Object.values(parts)) if (this.sh._cutOf(p.id)) this.sh._cutOf(p.id).track.cuts = this.sh._cutOf(p.id).track.cuts.filter((x) => x.consist !== p.id); for (const p of Object.values(parts)) this.fleet.dissolve(p.id, job.yard); throw new ShuntError("no-track", `no stabling track for the ${k} rake`); }
      this.sh.standOn(c.id, t.id); used.push(t.id);
    }
    for (const v of job.vehicles ?? []) this.w._mobHold?.delete(v);                     // booked stock is now in rakes of this job
    job.rakes = { loco: parts.loco.id, coach: parts.coach.id, cab: parts.cab.id };
  }
  _advance(job) {
    if (job.kind === "assemble") return this._advanceAssemble(job);
    return this._advanceDisassemble(job);
  }
  _advanceAssemble(job) {
    if (this._busy(job)) return;
    const f = this.fleet, sh = this.sh;
    if (job.phase === "place") { this._place(job); job.phase = "loco"; return; }
    const R = job.rakes, steps = [["loco", R.loco, false], ["coach", R.coach, true], ["cab", R.cab, true]];
    const [name, rid, couple] = steps[job.step] ?? [];
    if (!name) {                                                                         // whole consist standing on the build track
      const c = f.consists.get(R.loco); c.state = "stored"; c.cut = false; return this._finish(job);
    }
    const where = sh._cutOf(rid);
    if (name === "loco") {                                                               // the locomotive rake must end up alone on the build track
      if (where?.track.id === job.build) { job.step++; return; }
      const r = this._bring(job, rid, job.build, { couple: false }); if (r === "ready") job.step++; return;
    }
    const base = sh._cutOf(R.loco);
    if (!where) { throw new ShuntError("lost", `${rid} is not on a track`); }
    if (where.track.id === job.build) {                                                  // arrived on the build track: couple it on
      if (where.cut !== base.track.outermost) throw new ShuntError("order", "build track order broke");
      sh.couple(R.loco, rid, { closingMs: 0.6 }); job.step++; return;
    }
    this._bring(job, rid, job.build, { couple });
  }
  _advanceDisassemble(job) {
    if (this._busy(job)) return;
    const f = this.fleet, sh = this.sh, c = f.consists.get(job.consist);
    const y = this.w.yardRec(job.yard);
    const store = (rid) => { const here = sh._cutOf(rid), t = this._free(y, { except: [here.track.id, ...Object.values(job.parts).map((p) => sh._cutOf(p)?.track.id)], needM: sh._cutOf(rid).cut.lengthM + 22 })[0]; if (!t) throw new ShuntError("no-track", "no free track to store the rake"); job.mv = this._move(rid, t.id, false); return !!job.mv; };
    if (job.phase === "cab") {
      if (c.vehicles.length > 1 && !job.parts.cab) { job.parts.cab = sh.uncouple(job.consist, c.vehicles.length - 1).outer; }
      if (store(job.parts.cab)) job.phase = "coach"; return;
    }
    if (job.phase === "coach") {
      if (!job.parts.coach) { if (c.vehicles.length > 1) job.parts.coach = sh.uncouple(job.consist, 1).outer; else job.parts.coach = null; }
      if (!job.parts.coach) return this._finish(job);
      if (store(job.parts.coach)) job.phase = "end"; return;
    }
    this._finish(job);
  }
}

// RailOps traffic management system (TMS), baseline v1: deterministic, no external services, one engine.
// The TMS is a CLIENT of the one NetWorld: it reads the shared state, keeps a rolling forecast (planning reservations, SEPARATE from the interlocking's
// physical route locks), and acts only through the sanctioned control surface (holdDeparture / assignService / sendToMaintenance). It never moves a
// train, releases a lock or skips movement authority; the interlocking still refuses anything unsafe.
//   modes: manual (records only) | assisted (predicts and recommends, user approves) | autonomous (default: applies its decisions)
//   controllers are replaceable: CONTROLLERS["tms-1"] (this file) or "reactive" (no intervention = the existing baseline) for A/B runs.
import { OpLog } from "./oplog.js";
import { fmtHM, DEFAULT_LINES, analyseLines, planAll } from "./lines.js";

export const TMS_VERSION = "1.0.0";
export const MODES = ["manual", "assisted", "autonomous"];
export const DEFAULT_PRIORITY = { intercity: 3, commuter: 2, recovery: 4, maintenance: 1.5, positioning: 1, shunting: 1 };
const MARGIN_S = 90;

/** Planning reservations: resource -> list of {t0,t1,train,dir}. Pure data; not an interlocking lock. */
export class Reservations {
  constructor() { this.m = new Map(); }
  clear() { this.m.clear(); }
  add(res, w) { (this.m.get(res) ?? this.m.set(res, []).get(res)).push(w); }
  list(res) { return this.m.get(res) ?? []; }
  /** Reservations that overlap [t0,t1) on `res` (optionally only the opposite direction of `dir`). */
  clashes(res, t0, t1, { dir = null, except = null } = {}) { return this.list(res).filter((x) => x.train !== except && x.t0 < t1 && x.t1 > t0 && (dir == null || x.dir !== dir)); }
  count() { let n = 0; for (const l of this.m.values()) n += l.length; return n; }
}

export class Tms {
  constructor(world, { mode = "autonomous", controller = "tms-1", horizonS = 5400, priorities = DEFAULT_PRIORITY, maxHoldS = 900, agingPerMin = 0.15, scenario = {} } = {}) {
    this.w = world; this.mode = mode; this.controller = controller; this.horizonS = Math.max(3600, Math.min(7200, horizonS)); this.priorities = { ...priorities }; this.maxHoldS = maxHoldS; this.agingPerMin = agingPerMin;
    this.res = new Reservations(); this.windows = []; this.conflicts = new Map(); this.decisions = []; this.pending = []; this.holds = new Map(); this.imposed = { via: 0, go: 0 };
    this.manual = { trains: new Set(), places: new Set() }; this.stats = { plans: 0, ticks: 0, holds: 0, releases: 0, agedOut: 0, assigned: 0, cpuMs: 0, maxCpuMs: 0 };
    this.log = new OpLog({ scenario: { ...scenario, controller, controllerVersion: TMS_VERSION } }); this._seq = 0; this._said = new Map(); this.incidents = []; this.forecast = { t: -1, conflicts: [], delays: [] };
    this._planAt = -Infinity; this._ctlAt = -Infinity; this._sampleAt = -Infinity; this.dirty = true;
  }
  setMode(m) { if (!MODES.includes(m)) return { ok: false, reason: `mode must be one of ${MODES.join(", ")}` }; this.mode = m; this.dirty = true; if (m !== "autonomous") this.releaseAll(`mode ${m}`); this.say(`Control mode: ${m}.`, "mode"); return { ok: true, mode: m }; }
  setController(c) { if (!CONTROLLERS[c]) return { ok: false, reason: `unknown controller ${c}` }; this.controller = c; this.log.scenario.controller = c; this.releaseAll(`controller ${c}`); return { ok: true }; }
  /** Temporary manual intervention at one train or station: the TMS leaves it alone (automation continues elsewhere). */
  setOverride(kind, id, on = true) { const s = kind === "train" ? this.manual.trains : this.manual.places; on ? s.add(id) : s.delete(id); if (kind === "train" && on) this._release(id, "manual override"); return { ok: true }; }
  invalidate() { this.dirty = true; }

  // ------------------------------------------------------------------ priorities
  classOf(trip, tr) { if (!trip) return "positioning"; if (trip.kind === "yard") return "maintenance"; if (trip.kind === "positioning") return "positioning"; if (tr?.recovery) return "recovery"; return trip.service === "go" ? "commuter" : "intercity"; }
  /** Priority = class base, weighted by passengers, plus ageing (waiting/late minutes) and an operator-fairness term: nobody starves, no operator is favoured for ever. */
  priority(tr) {
    const trip = tr.trip, op = (tr.set?.service ?? trip?.service ?? "via"), base = this.priorities[this.classOf(trip, tr)] ?? 1;
    const waitMin = Math.max(0, (this.holds.has(tr.id) ? (this.w.t - this.holds.get(tr.id).since) / 60 : 0), (tr.lateS ?? 0) / 60);
    const mean = (this.imposed.via + this.imposed.go) / 2, fair = Math.max(-1, Math.min(1, (mean - (this.imposed[op] ?? 0)) / 20));
    return base * (1 + Math.min(1, (tr.pax ?? 0) / 600)) + Math.min(3, waitMin * this.agingPerMin) + fair;
  }
  prioOfTrip(trip) { const tr = this._trainOfTrip(trip); return tr ? this.priority(tr) : (this.priorities[this.classOf(trip)] ?? 1) * 1.2; }
  _trainOfTrip(trip) { for (const t of this.w.trains.values()) if (t.trip === trip) return t; return null; }

  // ------------------------------------------------------------------ rolling forecast + reservations
  /** Occupancy windows of every trip in the horizon over every single-track stretch and platform; filled into `res`. */
  buildForecast() {
    const w = this.w, now = w.t, end = now + this.horizonS, W = []; this.res.clear();
    const delay = (trip) => { const tr = this._trainOfTrip(trip); const run = tr && tr.trip === trip ? Math.max(0, tr.lateS ?? 0) : 0; return run + (this.planDelay?.get(trip.id) ?? 0); };
    for (const set of w.ros.sets) {
      for (const trip of set.trips) {
        if (trip.state === "complete" || trip.state === "cancelled" || trip.dep > end || (trip.arr ?? 0) < now - 600 || trip.kind === "yard") continue;
        const sh = delay(trip), pts = trip.stops.map((s) => ({ cp: s.cp, i: w.cps[s.cp]?.idx, a: s.arr != null ? s.arr + sh : null, d: s.dep != null ? s.dep + sh : null })).filter((p) => p.i != null);
        for (const p of pts) if (w.cps[p.cp]?.platformTracks?.length) { const t0 = (p.a ?? p.d) - 60, t1 = (p.d ?? p.a) + 60; if (t1 >= now && t0 <= end) { const x = { res: p.cp, kind: "platform", t0, t1, train: set.id, trip: trip.id, dir: 0 }; W.push(x); this.res.add(p.cp, x); } }
        for (let k = 0; k + 1 < pts.length; k++) {
          const A = pts[k], B = pts[k + 1], tA = A.d ?? A.a, tB = B.a ?? B.d; if (tA == null || tB == null || A.i === B.i) continue;
          const dir = B.i > A.i ? 1 : -1, lo = Math.min(A.i, B.i), hi = Math.max(A.i, B.i);
          for (const st of w.stretchList ?? []) {
            const sa = w.cps[st.a].idx, sb = w.cps[st.b].idx, l = Math.max(lo, sa), h = Math.min(hi, sb); if (h <= l) continue;
            const at = (x) => tA + (tB - tA) * ((x - A.i) / (B.i - A.i)), t0 = Math.min(at(l), at(h)) - MARGIN_S, t1 = Math.max(at(l), at(h)) + MARGIN_S;
            if (t1 < now || t0 > end) continue; const x = { res: st.id, kind: "stretch", t0, t1, train: set.id, trip: trip.id, dir }; W.push(x); this.res.add(st.id, x);
          }
        }
      }
    }
    this.windows = W; return W;
  }
  /** Predicted conflicts from the reservation table: single-track opposing meets, platform overload, catch-up, fleet shortage, delay knock-on. */
  predict() {
    const w = this.w, out = [], seen = new Set();
    for (const [res, list] of this.res.m) {
      const kind = list[0]?.kind;
      if (kind === "stretch") {
        for (let i = 0; i < list.length; i++) for (let j = i + 1; j < list.length; j++) {
          const a = list[i], b = list[j]; if (a.train === b.train || a.t0 >= b.t1 || b.t0 >= a.t1) continue;
          if (a.dir !== b.dir) out.push(this._mk("meet", res, [a, b], Math.max(a.t0, b.t0), `opposing ${a.trip}/${b.trip} on single track ${res}`));
          else if ((a.t0 < b.t0) !== (a.t1 < b.t1)) out.push(this._mk("catch-up", res, [a, b], Math.max(a.t0, b.t0), `${(a.t0 < b.t0 ? b : a).trip} would catch ${(a.t0 < b.t0 ? a : b).trip} on ${res}`));
        }
      } else if (kind === "platform") {
        const cap = w.cps[res]?.platformTracks?.length ?? 2, idle = [...w.trains.values()].filter((t) => t.phase !== "gone" && ["line_idle", "stabled"].includes(t.stage) && (t.set?.at ?? t.trip?.origin) === res).length;
        const L = [...list].sort((x, y) => x.t0 - y.t0);
        for (const a of L) { const act = L.filter((o) => o.t0 < a.t1 && o.t1 > a.t0 && !(o.train === a.train)); if (act.length + 1 + (a.t0 < w.t + 3600 ? idle : 0) > cap) { const k = `plat|${res}|${Math.floor(a.t0 / 600)}`; if (!seen.has(k)) { seen.add(k); out.push(this._mk(this._terminal(res) ? "terminal" : "platform", res, [a, ...act.slice(0, 2)], a.t0, `${act.length + 1} trains + ${idle} idle for ${cap} platform tracks at ${w.cps[res]?.name ?? res}`)); } } }
      }
    }
    for (const u of w.unserved ?? []) if (u.trip.dep < w.t + this.horizonS) out.push({ id: `fleet|${u.trip.id}`, kind: "fleet", resource: u.trip.origin, trains: [], trips: [u.trip.id], t: u.trip.dep, detail: `no set for ${u.trip.id} (${u.reason})` });
    return out;
  }
  _terminal(cp) { return ["KGS.oshawa", "UNI.union", "SAR.kitchener", "SAR.sarnia", "OTT"].includes(cp) || cp === "KGS.oshawa"; }
  _mk(kind, resource, ws, t, detail) { const trains = [...new Set(ws.map((x) => x.train))]; return { id: `${kind}|${resource}|${ws.map((x) => x.trip).sort().join("+")}`, kind, resource, trains, trips: ws.map((x) => x.trip), t, detail }; }
  /** Delay propagation: a late running trip pushes the next working of the same set by whatever slack is not left at the turnaround. */
  delayPropagation() {
    const out = [], w = this.w;
    for (const tr of w.trains.values()) {
      if (tr.phase === "gone" || !tr.set || (tr.lateS ?? 0) < 180) continue;
      let carry = tr.lateS; const rest = tr.set.trips.slice((tr.tripIdx ?? 0) + 1).filter((x) => x.state !== "cancelled" && x.dep < w.t + this.horizonS * 2);
      let prev = tr.trip; for (const n of rest) { const slack = Math.max(0, n.dep - (prev.arr ?? n.dep) - 600); carry = Math.max(0, carry - slack); if (carry < 120) break; out.push({ train: tr.id, trip: n.id, predictedLateMin: Math.round(carry / 60), cause: tr.trip?.id }); prev = n; }
    }
    return out;
  }
  /** Candidate resolutions for a conflict, scored by passenger-weighted delay; the cheapest feasible one is selected. */
  candidates(c) {
    const w = this.w, trips = c.trips.map((id) => w.trips.find((t) => t.id === id)).filter(Boolean), cands = [];
    if (c.kind === "meet" || c.kind === "catch-up" || c.kind === "platform" || c.kind === "terminal") {
      for (const trip of trips) {
        const mine = this.windows.find((x) => x.trip === trip.id && x.res === c.resource), other = this.windows.filter((x) => x.res === c.resource && x.trip !== trip.id && c.trips.includes(x.trip));
        if (!mine || !other.length) continue;
        const wait = Math.max(...other.map((o) => o.t1)) - mine.t0; if (wait <= 0 || wait > this.maxHoldS * 2) continue;
        const started = trip.state === "running" || this._trainOfTrip(trip)?.stage?.startsWith?.("moving");
        const pax = trip.stops.reduce((a, s) => a + (s.board ?? 0), 0) || 60;
        cands.push({ action: "hold", trip: trip.id, train: trip.id, waitS: Math.round(wait), cost: Math.round(pax * wait / 60 / Math.max(0.5, this.prioOfTrip(trip))), feasible: !started, note: `hold departure ${Math.round(wait / 60)} min` });
      }
    }
    if (c.kind === "fleet") cands.push({ action: "assign-reserve", cost: 0, feasible: true, note: "give the departure to an idle compatible set" });
    if (c.kind === "terminal") cands.push({ action: "store-idle", cost: 5, feasible: false, note: "send an idle set to storage (advisory: storage reach is not verified for every yard, so it is not applied automatically)" });
    return cands.sort((a, b) => a.cost - b.cost);
  }

  // ------------------------------------------------------------------ decisions
  decide(c, cand, status) {
    const d = { id: `D${++this._seq}`, t: Math.round(this.w.t), controller: this.controller, action: cand?.action ?? "none", train: cand?.trip ?? c.trains?.[0] ?? null, resource: c.resource, reason: c.detail, conflict: c.id, status, waitS: cand?.waitS ?? 0, explain: cand ? `${cand.note}; cost ${cand.cost} pax-min; alternatives: ${(c._alts ?? []).map((a) => `${a.action}${a.trip ? " " + a.trip : ""}=${a.cost}`).join(", ") || "none"}` : "no feasible action" };
    this.decisions.push(d); if (this.decisions.length > 400) this.decisions.shift(); this.log.rec("decisions", d); return d;
  }
  say(text, key) { const t = this.w.t; if (this._said.get(key) > t - 300) return; this._said.set(key, t); this.w.comms.say("control", "Traffic management", text, { kind: "tms" }); }
  apply(c, cand) {
    const w = this.w;
    if (cand.action === "hold") { (this.planDelay ??= new Map()).set(cand.trip, Math.max(this.planDelay.get(cand.trip) ?? 0, cand.waitS)); this.holdPlan ??= new Map(); this.holdPlan.set(cand.trip, { until: w.t + cand.waitS, conflict: c.id, until0: w.t + cand.waitS }); this.dirty = true; return true; }
    if (cand.action === "assign-reserve") { return this._assignUnserved(c); }
    if (cand.action === "store-idle") return this._storeIdle(c.resource);
    return false;
  }
  _assignUnserved(c) {
    const w = this.w, u = (w.unserved ?? []).find((x) => `fleet|${x.trip.id}` === c.id); if (!u) return false;
    for (const tr of w.trains.values()) if (tr.set && (tr.set.service ?? "via") === (u.trip.service ?? "via") && ["line_idle", "stabled"].includes(tr.stage) && !this.manual.trains.has(tr.id)) { const r = w.assignService(tr.id, u.trip.id); if (r.ok) { this.stats.assigned++; return true; } }
    return false;
  }
  _storeIdle(cp) {
    const w = this.w; if (this.manual.places.has(cp)) return false;
    const idle = [...w.trains.values()].filter((t) => t.set && t.phase !== "gone" && ["line_idle", "stabled"].includes(t.stage) && (t.set.at ?? t.trip?.origin) === cp && !this.manual.trains.has(t.id) && t.trip?.state === "assigned" && (t.trip.dep - w.t) > 5400).sort((a, b) => b.trip.dep - a.trip.dep)[0];
    if (!idle) return false; const svc = idle.set.service ?? "via", yards = Object.values(w.D.yardGraph?.yards ?? {}).filter((y) => y.status !== "unverified" && (svc === "go") === (y.operator === "GO Transit" || y.id.startsWith("go.")));
    const y = yards.find((q) => q.cp === cp) ?? yards[0]; if (!y) return false; return !!w.sendToMaintenance(idle.id, y.id, { store: true }).ok;
  }

  // ------------------------------------------------------------------ control loop
  tick() {
    const w = this.w; if (this.controller === "reactive") { this._sample(); return; }
    const t0 = typeof performance !== "undefined" ? performance.now() : 0; this.stats.ticks++;
    if (this.dirty || w.t - this._planAt >= 60) this.plan();
    if (w.t - this._ctlAt >= 10) { this._ctlAt = w.t; this.control(); }
    this._sample(); const ms = (typeof performance !== "undefined" ? performance.now() : 0) - t0; this.stats.cpuMs += ms; this.stats.maxCpuMs = Math.max(this.stats.maxCpuMs, ms);
  }
  plan() {
    const w = this.w; this._planAt = w.t; this.dirty = false; this.stats.plans++; this.planDelayBase ??= null;
    this.buildForecast(); const found = this.predict(), now = new Map(found.map((c) => [c.id, c]));
    for (const [id, rec] of this.conflicts) if (!now.has(id) && rec.status !== "resolved") { rec.status = rec.status === "predicted" ? "avoided" : "resolved"; rec.closedAt = w.t; this.log.rec("conflicts", { t: Math.round(w.t), id, kind: rec.kind, resource: rec.resource, trains: rec.trains, predicted_start: Math.round(rec.t), status: rec.status, detail: rec.detail }); }
    const hot = [];
    for (const c of found) {
      let rec = this.conflicts.get(c.id); if (!rec) { rec = { ...c, status: "predicted", since: w.t, decisions: [] }; this.conflicts.set(c.id, rec); this.log.rec("conflicts", { t: Math.round(w.t), id: c.id, kind: c.kind, resource: c.resource, trains: c.trains, predicted_start: Math.round(c.t), status: "predicted", detail: c.detail }); }
      else rec.t = c.t; if (rec.status === "predicted" && !rec.decided) hot.push(rec);
    }
    this.forecast = { t: w.t, conflicts: [...this.conflicts.values()].filter((c) => c.status === "predicted"), delays: this.delayPropagation() };
    if (this.mode === "manual") return;                                                                  // manual: forecast and record only, no recommendations or actions
    hot.sort((a, b) => a.t - b.t); let n = 0;
    for (const rec of hot) {
      if (n++ >= 8) break; const cands = this.candidates(rec), pick = cands.find((x) => x.feasible); rec._alts = cands;
      if (!pick) { rec.decided = true; if (cands.length) rec.decisions.push(this.decide(rec, cands[0], "advisory")); continue; }
      rec.decided = true;
      if (this.mode === "autonomous") { const ok = this.apply(rec, pick); rec.decisions.push(this.decide(rec, pick, ok ? "applied" : "failed")); if (ok && pick.action === "hold") this.say(`${pick.trip}: departure planned ${Math.round(pick.waitS / 60)} min later to avoid a ${rec.kind} at ${rec.resource.replace(/^[A-Z]+\./, "")}.`, `hold|${pick.trip}`); }
      else if (this.mode === "assisted") { const d = this.decide(rec, pick, "recommended"); rec.decisions.push(d); this.pending.push({ id: d.id, conflict: rec, cand: pick }); if (this.pending.length > 40) this.pending.shift(); }
    }
  }
  approve(id) { const i = this.pending.findIndex((p) => p.id === id); if (i < 0) return { ok: false, reason: "no such recommendation" }; const [p] = this.pending.splice(i, 1); const ok = this.apply(p.conflict, p.cand); const d = this.decisions.find((x) => x.id === id); if (d) d.status = ok ? "applied (approved)" : "failed"; return { ok }; }
  dismiss(id) { const i = this.pending.findIndex((p) => p.id === id); if (i >= 0) this.pending.splice(i, 1); const d = this.decisions.find((x) => x.id === id); if (d) d.status = "dismissed"; return { ok: true }; }
  /** Apply planned departure holds to trains standing at their departure point; release on schedule or when ageing says enough. Never touches a train that is moving. */
  control() {
    const w = this.w;
    for (const [id, h] of [...this.holds]) {
      const tr = w.trains.get(id); if (!tr || tr.phase === "gone" || !tr.holdDep || !String(tr.holdDep).startsWith("TMS")) { this.holds.delete(id); continue; }
      const age = w.t - h.since, blocking = [...w.waitFor().values()].some((l) => l.includes(id));
      if (this.mode !== "autonomous" || w.t >= h.until || age >= this.maxHoldS || blocking || this.manual.trains.has(id)) { if (age >= this.maxHoldS) this.stats.agedOut++; this._release(id, blocking ? "others are waiting on it" : age >= this.maxHoldS ? "priority ageing" : "plan"); }
    }
    if (this.mode !== "autonomous" || !this.holdPlan?.size) return;
    for (const tr of w.trains.values()) {
      if (tr.phase === "gone" || !tr.trip || this.holds.has(tr.id) || tr.holdDep || this.manual.trains.has(tr.id)) continue;
      const hp = this.holdPlan.get(tr.trip.id); if (!hp) continue; if (hp.until <= w.t) { this.holdPlan.delete(tr.trip.id); continue; }
      if (!["line_idle", "line_stop"].includes(tr.stage)) continue; const here = tr.stage === "line_stop" ? tr.stopCp : (tr.set?.at ?? tr.trip.origin); if (this.manual.places.has(here)) continue;
      if ([...w.waitFor().values()].some((l) => l.includes(tr.id))) continue;                                                              // never hold a train somebody else waits on (deadlock prevention)
      tr.holdDep = `TMS: ${hp.conflict}`; w.emit("hold_departure", { train: tr.id, reason: tr.holdDep }); this.holds.set(tr.id, { since: w.t, until: hp.until, conflict: hp.conflict }); this.stats.holds++;
      const op = tr.set?.service ?? "via"; this.imposed[op] = (this.imposed[op] ?? 0) + (hp.until - w.t) / 60;
    }
  }
  _release(id, why) { const tr = this.w.trains.get(id); this.holds.delete(id); if (tr && String(tr.holdDep ?? "").startsWith("TMS")) { tr.holdDep = null; this.w.emit("release_departure", { train: id, reason: why }); this.stats.releases++; } }
  releaseAll(why) { for (const id of [...this.holds.keys()]) this._release(id, why); this.holdPlan?.clear(); }

  // ------------------------------------------------------------------ deadlock incidents (extends the dispatch ledger: detected is NOT resolved)
  watchDeadlocks() {
    const w = this.w, g = w.waitFor(), cyc = w.detectDeadlocks?.() ?? [];
    for (const c of cyc) {
      const key = [...c].sort().join("|"); if (this.incidents.some((i) => i.key === key && i.status !== "resolved")) continue;
      const tmsHeld = c.filter((id) => this.holds.has(id)), cand = [{ action: "release TMS hold", feasible: tmsHeld.length > 0 }, { action: "hold lowest priority at its stop", feasible: false }, { action: "recovery movement (reverse / reroute)", feasible: false, note: "needs engine support; escalated" }];
      const inc = { key, id: `I${this.incidents.length + 1}`, t: Math.round(w.t), origin: c[0], trains: c, resources: c.map((id) => w.trains.get(id)?.lastReasons?.[0] ?? ""), candidates: cand, selected: null, delayS: 0, status: "detected" };
      if (tmsHeld.length) { for (const id of tmsHeld) this._release(id, "deadlock prevention"); inc.selected = "release TMS hold"; inc.status = "recovering"; }
      this.incidents.push(inc); this.log.rec("conflicts", { t: inc.t, id: inc.id, kind: "deadlock", resource: inc.resources[0], trains: c, predicted_start: inc.t, status: inc.status, detail: inc.selected ?? "escalated" });
    }
    for (const i of this.incidents) if (i.status !== "resolved") { const live = [...g.keys()].some((k) => i.trains.includes(k) && i.trains.every((t) => g.has(t))); if (!live) { i.status = "resolved"; i.resolvedAt = Math.round(w.t); i.delayS = i.resolvedAt - i.t; } else if (i.status === "recovering" && w.t - i.t > 300) i.status = "unresolved"; }
  }

  // ------------------------------------------------------------------ sampling (bounded, rate-limited)
  _sample() {
    const w = this.w; if (w.t - this._sampleAt < 60) return; this._sampleAt = w.t; const t = Math.round(w.t);
    if (this.controller !== "reactive") this.watchDeadlocks();
    const by = {};
    for (const tr of w.trains.values()) {
      if (tr.phase === "gone") continue; let place = null; try { place = w.placeNameAt(w._frontEdge(tr)[1][0]); } catch { /* off graph */ }
      this.log.rec("trajectory", { t, train: tr.id, place, stage: tr.stage, kmh: Math.round((tr.v ?? 0) * 3.6), late_s: Math.round(tr.lateS ?? 0), pax: tr.pax ?? 0 });
      const k = tr.set?.service ?? tr.trip?.service ?? "via"; const b = by[k] ??= { total: 0, running: 0, idle: 0, yard: 0 }; b.total++; if (["moving", "wait_route", "line_stop", "line_hold", "approach"].includes(tr.stage)) b.running++; else if (String(tr.stage).startsWith("yard")) b.yard++; else b.idle++;
    }
    for (const [service, b] of Object.entries(by)) this.log.rec("fleet", { t, service, ...b, unserved: (w.unserved ?? []).filter((u) => (u.trip.service ?? "via") === service).length });
    for (const s of w.stretchList ?? []) { const u = w.stretchUse(s.id, null); if (u.size) this.log.rec("occupancy", { t, resource: s.id, kind: "stretch", trains: [...u.keys()] }); }
  }
  onEvent(e) {
    const k = e.kind; if (k === "VIOLATION" || k === "refused" || k === "authority") this.log.rec("authority", { t: Math.round(e.t), train: e.train ?? null, result: k, detail: e.reasons?.[0] ?? e.why ?? "" });
    if (["arrive", "left", "hold", "STALL", "DEADLOCK", "defect", "spawn", "despawn", "lines_applied"].includes(k)) this.log.rec("events", { t: Math.round(e.t), kind: k, train: e.train ?? null, detail: e.reasons?.[0] ?? e.cp ?? e.trip ?? "" });
    if (["maintenance_started", "maintenance_done", "maintenance_booked", "yard_in", "yard_out", "shunt_queued", "shunt_started", "shunt_done", "shunt_refused", "couple", "uncouple", "consist_formed", "consist_split", "staged"].includes(k)) this.log.rec("maintenance", { t: Math.round(e.t), kind: k, train: e.train ?? null, yard: e.yard ?? null, detail: e.trips?.join(" ") ?? "" });
    if (k === "arrive") { const tr = this.w.trains.get(e.train), trip = tr?.trip; if (trip && e.goal?.cp === trip.dest && trip.arr != null && trip.kind !== "yard") this.log.rec("service", { t: Math.round(e.t), train: e.train, trip: trip.id, line: trip.lineId ?? null, sched_arr: Math.round(trip.arr), actual_arr: Math.round(e.t), delay_s: Math.round(e.t - trip.arr), pax: trip.stops.reduce((a, x) => a + (x.board ?? 0), 0) }); }
    if (k === "lines_applied" || k === "defect" || k === "service_assigned") this.invalidate();
  }

  // ------------------------------------------------------------------ reports for the UI and benchmarks
  /** Requested vs feasible vs delivered service per line (feasible = requested minus what fleet / capacity cannot give; delivered = completed so far today). */
  serviceLevels() {
    const w = this.w, lines = w._lines ?? DEFAULT_LINES, a = analyseLines(lines, { world: w }), un = w.unserved ?? [], out = [];
    for (const l of a.lines) {
      const req = l.trips, miss = un.filter((u) => u.trip.lineId === l.id).length, trips = w.trips.filter((t) => t.lineId === l.id), done = trips.filter((t) => t.state === "complete").length, cancelled = trips.filter((t) => t.state === "cancelled").length;
      const cons = a.conflicts.filter((c) => (c.trips ?? []).some((id) => String(id).includes(l.id))).length;
      out.push({ line: l.id, code: l.code, enabled: l.enabled, requested: req, feasible: Math.max(0, req - miss), delivered: done, planned: trips.length - cancelled, constraint: miss ? `${miss} departure(s) have no compatible set` : cons ? `${cons} timetable conflict(s) predicted` : null, minFleetPeak: l.minFleetPeak });
    }
    return out;
  }
  report() {
    const w = this.w, f = this.forecast;
    return { mode: this.mode, controller: this.controller, version: TMS_VERSION, horizonMin: Math.round(this.horizonS / 60), reservations: this.res.count(), predicted: f.conflicts.length, avoided: [...this.conflicts.values()].filter((c) => c.status === "avoided").length, resolved: [...this.conflicts.values()].filter((c) => c.status === "resolved").length,
      holds: [...this.holds.entries()].map(([id, h]) => ({ train: id, until: fmtHM(h.until), conflict: h.conflict })), pending: this.pending.map((p) => ({ id: p.id, text: p.cand.note, conflict: p.conflict.detail })), decisions: this.decisions.slice(-30).reverse(), incidents: this.incidents.slice(-10),
      delays: f.delays.slice(0, 10), stats: { ...this.stats }, logSize: this.log.size(), overrides: { trains: [...this.manual.trains], places: [...this.manual.places] } };
  }
}

export const CONTROLLERS = { "tms-1": { version: TMS_VERSION, description: "rolling-horizon reservations, predictive holds, ageing priorities" }, reactive: { version: "baseline", description: "no intervention: the existing reactive dispatcher only" } };

export const tmsOps = {
  tmsReport() { return this.tms.report(); },
  tmsExport(stream = null) { return stream ? this.tms.log.exportCSV(stream) : this.tms.log.exportJSON({ t: this.t, seed: this.seed ?? null, mode: this.tms.mode }); },
};

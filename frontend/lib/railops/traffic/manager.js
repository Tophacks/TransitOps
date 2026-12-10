// TrafficManager: the autonomous traffic controller. Deterministic algorithms only (event simulation + exhaustive precedence search, see
// plan.js); no learned or language-model component. It sits ABOVE the interlocking: it decides what the dispatcher asks for and when, never
// whether a route is safe. Every movement still goes through World.requestHop -> Interlocking.request, which remains the independent authority.
//
// Control loop (rolling horizon, every `period` simulated seconds):
//   observe  -> each live train's position, remaining route, earliest departures, class and waiting time
//   predict  -> simulate the free-running timetable and the reactive outcome; the difference is the set of PREDICTED CONFLICTS
//   decide   -> choose the precedence of every contested pair minimising weighted delay (plan.optimise); dwell/overtake/meet fall out of it
//   enforce  -> admission control on the stretches (precedence + far-node capacity reservation), loop holds, platform allocation
//   learn    -> compare predictions with what actually happened (ACTUAL conflicts) and record both
import { buildTopology } from "./topology.js";
import { optimise, simulate } from "./plan.js";

export const CONTROLLER_VERSION = "tm-1.0.0";
export const PRIORITY = { express: 4, via: 3, go: 2.4, nonrevenue: 1 };
const AGING_S = 600;                          // each 10 minutes of waiting adds one priority point: nothing waits for ever
const LOOKAHEAD_S = 3600;                     // a planned-earlier train only blocks one that would enter within this long

export class TrafficManager {
  constructor(world, { period = 20, horizon = 4 * 3600, version = CONTROLLER_VERSION, recorder = null, reserve = true, meets = true, lookahead = LOOKAHEAD_S, minGain = null } = {}) {
    this.lookahead = lookahead; this.minGain = minGain; this.reserveOn = reserve; this.meetsOn = meets; this.w = world; this.version = version; this.period = period; this.horizon = horizon; this.rec = recorder;
    this.topo = buildTopology(world); this.plan = null; this.nextPlan = 0; this.waitSince = new Map(); this.prec = new Map();
    this.stats = { plans: 0, conflictsPredicted: 0, conflictsActual: 0, resolutions: 0, refusals: 0, holds: 0, deadlocksPrevented: 0, deadlocksRecovered: 0, deadlocksUnresolved: 0, searchTried: 0, planMs: 0, platformAssigned: 0 };
    this.refusalLog = []; this.predicted = new Map(); this.stuck = new Map();
  }

  // ------------------------------------------------------------------ priority
  classOf(tr) {
    const trip = tr.trip; if (!trip || trip.kind === "yard" || trip.kind === "positioning") return PRIORITY.nonrevenue;
    const calls = trip.stops?.filter((s) => s.call).length ?? 9;
    return trip.service === "go" ? PRIORITY.go : calls <= 4 ? PRIORITY.express : PRIORITY.via;
  }
  /** Effective priority = class + lateness + aging. Aging guarantees that a waiting train eventually outranks everything. */
  priority(tr) {
    const w = this.waitSince.get(tr.id), waited = w === undefined ? 0 : Math.max(0, this.w.t - w);
    return this.classOf(tr) + Math.min(3, Math.max(0, (tr.lateS ?? 0)) / 1800) + waited / AGING_S;
  }

  // ------------------------------------------------------------------ observation -> planner input
  _nodeIndexAt(tr) {                        // [node index or null if between nodes, next node index in travel direction, direction]
    const w = this.w, topo = this.topo, [, st] = w._frontEdge(tr), E = w.net.edges[st[0]], d = st[1];
    const cp = E?.cp && topo.idxOf.has(E.cp) ? E.cp : null;
    if (cp && w.cps[cp]) { return [topo.idxOf.get(cp), topo.idxOf.get(cp), d, cp]; }
    const ai = w._aheadIndex(st[0], d); let k = ai;                           // order index just ahead
    const order = w.order, n = order.length; while (k >= 0 && k < n && !topo.idxOf.has(order[k])) k += d;
    return [null, k >= 0 && k < n ? topo.idxOf.get(order[k]) : null, d, null];
  }
  trainInput(tr) {
    const w = this.w, topo = this.topo, trip = tr.trip; if (!trip || tr.phase === "gone" || ["stabled"].includes(tr.stage) && trip.state !== "running") return null;
    let at, next, d; try { [at, next, d] = this._nodeIndexAt(tr); } catch { return null; }
    if (next === null || next === undefined) return null;
    // remaining stops (cp ids in travel order) after the current position
    const stops = trip.stops.filter((s) => w.cps[s.cp]); if (!stops.length) return null;
    const route = []; let startNode = at ?? next, t0 = w.t;
    const standing = at !== null;
    if (!standing) { const eta = this._eta(tr, next, d); t0 = w.t + eta; }
    route.push({ node: startNode, stop: true, transit: !standing, dwell: 0, dep: standing ? this._depOf(tr, trip, at) : 0 });
    // the farthest planned node in the travel direction: the last stop, or the nearest passing node at/after it
    const lastCp = stops.at(-1).cp, lastOrd = w.cps[lastCp].idx, nodes = topo.nodes;
    const dd = standing ? (lastOrd >= nodes[startNode].order ? 1 : -1) : d;
    let lastNode = startNode; for (let n = startNode; n >= 0 && n < nodes.length; n += dd) { if ((dd > 0 && nodes[n].order >= lastOrd) || (dd < 0 && nodes[n].order <= lastOrd)) { lastNode = n; break; } lastNode = n; }
    if (lastNode === startNode && !standing === false && route.length === 1) return { id: tr.id, prio: this.priority(tr), weight: this.priority(tr), t0, route, vmax: 38, runScale: 1 };
    const callAt = new Map(trip.stops.filter((s) => s.call || s.cp === lastCp).map((s) => [s.cp, s]));
    for (let n = startNode + dd; dd > 0 ? n <= lastNode : n >= lastNode; n += dd) {
      const link = topo.links[Math.min(n, n - dd)], s = callAt.get(nodes[n].id);
      let extra = 0; for (const id of link.between ?? []) { const c = callAt.get(id); if (c && !(w.cps[id].idx <= (dd > 0 ? nodes[startNode].order : -1) && false)) extra += Math.max(60, (c.dep ?? 0) - (c.arr ?? 0)); }
      route.push({ node: n, stop: !!s || n === lastNode, dwell: s ? Math.max(60, (s.dep ?? 0) - (s.arr ?? 0)) : 60, dep: s?.dep ?? 0, extra });
    }
    const prio = this.priority(tr);
    return { id: tr.id, prio, weight: prio * (1 + Math.min(1, (tr.pax ?? 0) / 300)), t0, route, vmax: tr.stock === "go" ? 33 : 38, runScale: this._scale(trip), holdUntil: tr.holdDep ? Infinity : 0 };
  }
  _depOf(tr, trip, node) { const cp = this.topo.nodes[node].id; const s = trip.stops.find((x) => x.cp === cp && x.dep != null); return s?.dep ?? trip.dep ?? 0; }
  _scale(trip) {                            // scheduled / free-running ratio of this trip's legs (the timetable already contains margins)
    if (trip._tmScale) return trip._tmScale; let sched = 0, free = 0; const topo = this.topo;
    for (let i = 0; i + 1 < trip.stops.length; i++) { const a = topo.idxOf.get(trip.stops[i].cp), b = topo.idxOf.get(trip.stops[i + 1].cp); if (a === undefined || b === undefined) continue; sched += Math.max(0, (trip.stops[i + 1].arr ?? 0) - (trip.stops[i].dep ?? 0)); for (let k = Math.min(a, b); k < Math.max(a, b); k++) free += topo.links[k].len / Math.min(38, topo.links[k].vmax); }
    return (trip._tmScale = free > 0 && sched > 0 ? Math.min(1.8, Math.max(0.6, sched / free)) : 1);
  }
  _eta(tr, nextNode, d) {                   // seconds until the front reaches `nextNode`: straight-line distance (the chainage axis is straight) at the train's mean speed
    const w = this.w, p = tr.carPoses(0), c = p[Math.floor(p.length / 2)], q = this.topo.nodes[nextNode].pos, dist = Math.hypot(q.x - c.x, q.y - c.y), v = Math.max(8, Math.min(35, Math.abs(tr.v) || 20));
    return Math.min(7200, dist / v);
  }

  // ------------------------------------------------------------------ planning (rolling horizon)
  tick() {
    const w = this.w; this.rec?.sample?.(); if (w.t < this.nextPlan) return; this.nextPlan = w.t + this.period;
    for (const tr of w.trains.values()) { if (tr.phase === "gone") continue; const waiting = ["wait_route", "line_hold"].includes(tr.stage) || (tr.stage === "line_idle" && w.t >= (tr.waitUntil ?? 0) && tr.trip?.state === "running"); if (waiting) { if (!this.waitSince.has(tr.id)) this.waitSince.set(tr.id, w.t); } else if (tr.moving) this.waitSince.delete(tr.id); }
    const trains = []; for (const tr of w.trains.values()) { const x = this.trainInput(tr); if (x && x.route.length >= 1) trains.push(x); }
    if (trains.length < 2) { this.prec = new Map(); this.plan = null; return; }
    const t0 = performance.now();
    const res = optimise(this.topo, trains, { now: w.t, horizon: this.horizon, ...(this.minGain != null ? { minGain: this.minGain } : {}) });
    this.stats.planMs += performance.now() - t0; this.stats.plans++; this.stats.searchTried += res.tried;
    this.prec = res.prec; this.plan = { t: w.t, ...res, trains };
    for (const c of res.predicted) { const key = `${c.link}|${[c.a, c.b].sort().join("|")}`; if (!this.predicted.has(key)) { this.predicted.set(key, { t: w.t, link: c.link, a: c.a, b: c.b, wait: c.wait }); this.stats.conflictsPredicted++; this.rec?.conflict("predicted", { link: c.link, a: c.a, b: c.b, wait: c.wait }); if (res.cost < res.reactiveCost - 1) { this.stats.resolutions++; this.rec?.conflict("resolved", { link: c.link, a: c.a, b: c.b, gain: Math.round(res.reactiveCost - res.cost) }); } } }
    if (this.predicted.size > 400) for (const k of [...this.predicted.keys()].slice(0, 200)) this.predicted.delete(k);
    this._monitor();
  }

  // ------------------------------------------------------------------ enforcement
  /** Trains committed to node `nd`: physically there or admitted and heading for it. */
  committed(nd, exceptId) {
    const w = this.w, out = [];
    for (const tr of w.trains.values()) {
      if (tr.id === exceptId || tr.phase === "gone") continue; let at, next; try { [at, next] = this._nodeIndexAt(tr); } catch { continue; }
      if (at === nd || (at === null && next === nd && (tr.hopId || tr.moving))) out.push(tr.id);
    }
    return out;
  }
  /** Planned entry time of train `id` into link `l` from the last plan (Infinity when it is not planned to use it). */
  plannedEntry(id, l) {
    const p = this.plan?.sim.plans.get(id); if (!p) return Infinity;
    for (const x of p) if (x.dep != null && x.node === (l.ai) && x.node + 1 === l.bi || x.dep != null && x.node === l.bi && x.node - 1 === l.ai) return x.dep;
    return Infinity;
  }
  /**
   * Admission of `tr` into the link it is about to enter in direction `d` (null = allowed, else the reason). Called from the dispatcher; these
   * hard rules only ever ADD restrictions to the interlocking. peek=true: no bookkeeping (used to decide where to wait).
   */
  admit(tr, linkId, d, { peek = false } = {}) {
    const link = this.topo.links.find((l) => l.id === linkId || l.stretch === linkId); if (!link) return null;
    if (!this.reserveOn && !this.meetsOn) return null;
    const far = d > 0 ? link.bi : link.ai, node = this.topo.nodes[far], com = this.committed(far, tr.id), term = tr.trip && tr.trip.dest === node.id;
    const reserve = 0;                       // keep a track free for opposed through traffic where the node has more than one
    if (this.reserveOn && com.length + 1 > node.slots - reserve && !(node.slots === 1 && com.length === 0)) { if (!peek) { this._refuse(tr, `${node.name} full`); this.stats.deadlocksPrevented++; } return `${node.name} has no free track for ${tr.label} (capacity reservation)`; }
    if (this.meetsOn) for (const [a, b] of this.prec.get(link.id) ?? []) if (b === tr.id) {
      const A = this.w.trains.get(a); if (!A || A.phase === "gone") continue;
      if (this.w.stretchUseEx?.(link.stretch ?? link.id, tr.id)?.has(a)) continue;      // already on the link: the stretch rule decides
      const eta = this.plannedEntry(a, link) - this.w.t;
      if (eta > this.lookahead) continue;                                          // far away: do not hold anybody for it (the plan is rebuilt every period)
      const key = `${tr.id}>${a}@${link.id}`, since = this.stuck.get(key) ?? (this.stuck.set(key, this.w.t), this.w.t);
      if (this.w.t - since > 900) continue;                                     // waited long enough for a plan that is not materialising: aging override
      if (!peek) this._refuse(tr, `${A.label} first on ${link.id}`);
      return `planned meet: ${A.label} goes first on ${link.id}`;
    }
    for (const k of this.stuck.keys()) if (k.startsWith(tr.id + ">") && k.endsWith("@" + link.id)) this.stuck.delete(k);   // admitted: forget the waiting clock
    return null;
  }
  _refuse(tr, why) { this.stats.refusals++; const l = this.refusalLog; l.push({ t: Math.round(this.w.t), train: tr.label, why }); if (l.length > 200) l.splice(0, 100); this.rec?.decision("refuse", { train: tr.id, why }); }

  // ------------------------------------------------------------------ monitor: actual conflicts, deadlock detection and recovery
  _monitor() {
    const w = this.w;
    for (const tr of w.trains.values()) { if (tr.phase === "gone") continue; if (["wait_route", "line_hold"].includes(tr.stage) && tr.lastReasons?.length && /in use by|no free track|precedence/.test(tr.lastReasons[0] ?? "")) { const k = `act|${tr.id}|${(tr.lastReasons[0] ?? "").slice(0, 40)}`; if (!this._act?.has(k)) { (this._act ??= new Set()).add(k); this.stats.conflictsActual++; this.rec?.conflict("actual", { train: tr.id, why: (tr.lastReasons[0] ?? "").slice(0, 80) }); if (this._act.size > 800) this._act.clear(); } } }
    const g = w.waitFor?.(); if (!g || !g.size) return;
    const cyc = w.detectDeadlocks?.() ?? [];
    for (const c of cyc) {
      const key = c.slice().sort().join("|"), first = this.stuck.get("dl|" + key);
      if (first === undefined) { this.stuck.set("dl|" + key, w.t); this._recover(c); this.stats.deadlocksRecovered++; }
      else if (w.t - first > 1800) { this.stats.deadlocksUnresolved++; this.stuck.set("dl|" + key, w.t); }
    }
  }
  /** Recovery: drop every precedence involving a deadlocked train, remove their waiting-age ties and force the highest-priority member to go first. */
  _recover(cycle) {
    const ids = new Set(cycle); for (const [l, ps] of this.prec) this.prec.set(l, ps.filter(([a, b]) => !ids.has(a) && !ids.has(b)));
    const lead = [...ids].map((i) => this.w.trains.get(i)).filter(Boolean).sort((a, b) => this.priority(b) - this.priority(a) || (a.id < b.id ? -1 : 1))[0];
    if (lead) { lead.nextTry = 0; this.rec?.decision("deadlock_recover", { cycle: [...ids], lead: lead.id }); }
  }
}

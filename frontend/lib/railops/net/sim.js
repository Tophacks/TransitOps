// Persistent Ottawa - Sarnia corridor simulation.
//
// One authoritative state object `s` (plain JSON) holds every train, crew, waiting-passenger cohort, lock, berth, incident and log
// entry, plus the RNG state. `snapshot()` / `CorridorSim.restore()` therefore resume a run exactly: trains, staff, passengers and
// operational state persist across reloads, across Toronto Union, and from Ottawa to Sarnia.
//
// Trains are 1-D point masses on the line coordinate of corridor.js with the same kinematic idea as the detailed Ottawa world
// (accelerate / cruise at the section cap / brake to a stop point), moving authority from section locks (single-track exclusion,
// directional on double track), berth reservation at the next stop, a following distance behind the leader, and incident closures.
// The detailed Ottawa interlocking (sim/world.js) is not driven from here: see detailWindows().

import { RNG } from "./rng.js";
import { corridorHash, HUB, DIAGRAMS, STOCK, DWELL, DAY, legStops, legDir, legTimetable, nominalDep } from "./corridor.js";

export const SCHEMA = 1;
const HEADWAY = 1500;            // m, following distance behind a moving leader (ASSUMED)
const NEAR = 3;                  // m, "at the node" (a stop snaps to within ~1.2 m)
const REST = { VIA: 8 * 3600, GO: 10 * 3600 };       // minimum rest (ASSUMED)
const BALK_BASE = 200;
const HOS = 12 * 3600;           // hours-of-service limit that is only monitored (ASSUMED)
const MIN_TURN = { VIA: 40 * 60, GO: 6 * 60 };
const ENGINEERS = ["Tremblay", "Singh", "Roy", "MacDonald", "Nguyen", "Campbell", "Gagnon", "Wilson", "Lavoie", "Patel", "Bouchard", "Murphy", "Fraser", "Chen", "Leblanc", "Kowalski"];
const CONDUCTORS = ["Martin", "Ahmed", "Pelletier", "Stewart", "Okafor", "Girard", "Brown", "Morin", "Reid", "Santos", "Cote", "Ross", "Dubois", "Khan", "Hughes", "Fortin"];

const clamp = (x, a, b) => Math.max(a, Math.min(b, x));

export class CorridorSim {
  /** @param C corridor from corridor.js; @param opt {seed, start (s since day 0 00:00)} */
  constructor(C, state) { this.C = C; this.s = state; this.cache = null; }

  static create(C, { seed = 1, start = 4 * 3600 } = {}) {
    const rng = new RNG(seed);
    const s = { v: SCHEMA, corridor: corridorHash(C), seed, t: start, t0: start, rng: 0, trains: [], crews: [], waiting: {}, locks: {}, berths: {}, incidents: [], log: [],
      stats: { balked: 0, boarded: 0, delivered: 0, transfers: 0, departures: 0, crewSwaps: 0, crewWaits: 0, lateSum: 0, lateN: 0 }, viol: { collision: 0, opposing: 0, hos: 0, overflow: 0 }, nextId: 1, lastDemand: start };
    for (const n of C.nodes) { s.berths[n.id] = []; if (n.weight > 0) s.waiting[n.id] = {}; }
    s.rng = rng.state;
    const sim = new CorridorSim(C, s);
    sim.seedCrews(rng);
    for (const d of DIAGRAMS) sim.placeTrain(d, rng);
    // morning backlog of passengers so the first trains already carry people
    for (let i = 0; i < 30; i++) sim.generateDemand(rng, 60, start - 1800 + i * 60);
    s.rng = rng.state;
    sim.note(`Run started ${fmtClock(start)}: ${s.trains.length} trainsets, ${s.crews.length} crews, seed ${seed}`);
    return sim;
  }
  static restore(C, snap) { return new CorridorSim(C, JSON.parse(JSON.stringify(snap))); }
  snapshot() { return JSON.parse(JSON.stringify(this.s)); }

  get t() { return this.s.t; }
  rng() { const r = new RNG(0); r.state = this.s.rng; return r; }

  // ---- setup -------------------------------------------------------------------------------------------------------------------
  seedCrews(rng) {
    const mk = (district, base, n, kind) => { for (let i = 0; i < n; i++) this.s.crews.push({ id: `${district}-${base}-${i + 1}`, district, base, kind, engineer: rng.pick(ENGINEERS), conductor: rng.pick(CONDUCTORS), at: base, status: "avail", restUntil: 0, trainId: null, dutyStart: 0, duties: 0, hosFlag: false }); };
    mk("EAST", "OTT", 6, "VIA"); mk("EAST", HUB, 6, "VIA"); mk("WEST", HUB, 6, "VIA"); mk("WEST", "SRN", 5, "VIA");
    mk("GO-E", HUB, 14, "GO"); mk("GO-K", HUB, 11, "GO");
  }
  district(d, nodeId, dir) {
    if (d.kind === "GO") return d.pattern === "GO_E" ? "GO-E" : "GO-K";
    const km = this.C.byId[nodeId].km, u = this.C.unionKm;
    return km < u - 0.01 ? "EAST" : km > u + 0.01 ? "WEST" : dir > 0 ? "WEST" : "EAST";
  }
  /** take a rested crew standing at `nodeId` for `district` (returns crew or null) */
  takeCrew(nodeId, district, trainId, anywhere = false) {
    const t = this.s.t;
    const c = this.s.crews.find((x) => (anywhere || x.at === nodeId) && x.district === district && x.status !== "duty" && x.status !== "sick" && x.restUntil <= t);
    if (!c) return null;
    c.status = "duty"; c.trainId = trainId; c.dutyStart = t; c.duties++; c.hosFlag = false; return c;
  }
  releaseCrew(train, nodeId) {
    const c = this.crewOf(train); if (!c) return;
    c.status = "rest"; c.at = nodeId; c.trainId = null; c.restUntil = this.s.t + REST[c.kind]; train.crew = null;
  }
  crewOf(train) { return train.crew ? this.s.crews.find((c) => c.id === train.crew) : null; }

  placeTrain(d, rng) {
    const { C, s } = this, st = STOCK[d.kind], t0 = s.t;
    // find the leg that is current at t0 from the nominal schedule
    let k = Math.floor((t0 - nominalDep(d, 0)) / (d.kind === "GO" ? d.cyc / 2 : DAY / 2)) - 4;
    while (nominalDep(d, k + 1) <= t0) k++;
    let tt = legTimetable(C, d, k, nominalDep(d, k));
    let idx = 0; for (let i = 0; i < tt.length; i++) if (tt[i].arr <= t0) idx = i;
    const first = tt[idx], dir = legDir(C, d, k);
    const train = { id: d.id, label: d.id, diagram: d.id, kind: d.kind, leg: k, dir, km: C.byId[first.n].km, v: 0, state: "dwell", stop: idx, sched: tt, nominal: nominalDep(d, k),
      readyAt: Math.max(t0, first.dep), pax: {}, cap: st.cap, len: st.len, vmax: st.vmax, a: st.a, b: st.b, crew: null, attendants: d.kind === "VIA" ? 3 : 0,
      berth: first.n, res: [], reason: "", failedUntil: 0, holdUntil: 0, delay: 0, since: t0, waitCrewSince: 0, platform: null, pending: null, pb: [], waitSec: null };
    if (idx === tt.length - 1) { train.state = "layover"; train.sched = []; this.prepareNextLeg(train, d, first.arr, true); }
    s.trains.push(train);
    this.takeBerth(first.n, train.id, dir);
    if (first.n === HUB) train.platform = this.assignPlatform(train);
    if (idx < tt.length - 1 || d.kind === "GO") {   // a train in mid-run starts the run with a crew of its district, wherever that crew was based
      const crew = this.takeCrew(first.n, this.district(d, first.n, dir), train.id, true);
      if (crew) { train.crew = crew.id; crew.dutyStart = t0 - rng.int(3 * 3600); crew.at = first.n; }
    }
    // passengers already on board, bound for later stops
    const rest = (train.sched.length ? train.sched.slice(idx + 1).map((x) => x.n) : []);
    if (rest.length) { const load = Math.round(st.cap * (d.kind === "VIA" ? 0.45 : 0.2) * rng.next()); for (let i = 0; i < load; i++) { const dst = rest[rng.int(rest.length)]; train.pax[dst] = (train.pax[dst] ?? 0) + 1; } }
  }
  /** layover at a terminal: write the next leg's timetable (nominal departure may be pushed by the turnaround) */
  prepareNextLeg(train, d, arrivedAt, init = false) {
    const k = train.leg + 1, nominal = nominalDep(d, k);
    const turn = d.kind === "VIA" ? MIN_TURN.VIA : (train.sched.at?.(-1)?.n === HUB || train.berth === HUB ? DWELL.GO_TERM : MIN_TURN.GO);
    train.pending = { leg: k, nominal, readyAt: Math.max(nominal, arrivedAt + turn), dir: legDir(this.C, d, k) };
    train.readyAt = train.pending.readyAt;
  }

  // ---- demand and passengers ---------------------------------------------------------------------------------------------------
  todFactor(t) { const h = (t % DAY) / 3600; return h < 5 ? 0.15 : h < 6 ? 0.5 : h < 9.5 ? 1.3 : h < 15 ? 0.9 : h < 19 ? 1.3 : h < 22.5 ? 0.7 : 0.3; }
  generateDemand(rng, dtSec, t) {
    const { C, s } = this, f = this.todFactor(t), srcs = C.nodes.filter((n) => n.weight > 0);
    for (const n of srcs) {
      const k = rng.poisson((n.weight * f * dtSec) / 3600);
      for (let i = 0; i < k; i++) {
        let tot = 0; const ws = srcs.map((m) => { if (m.id === n.id) return 0; const w = m.weight / (1 + Math.abs(m.km - n.km) / 150); tot += w; return w; });
        let r = rng.next() * tot, j = 0; while (j < ws.length - 1 && r >= ws[j]) { r -= ws[j]; j++; }
        const dest = srcs[j].id, w = s.waiting[n.id];
        if (this.waitingAt(n.id) >= BALK_BASE + n.weight * 8) { s.stats.balked++; continue; }          // people give up on a platform that is already crowded
        w[dest] = (w[dest] ?? 0) + 1;
      }
    }
  }
  /** can this train take a passenger bound for `dest` onward from `nodeId`? returns "direct" | "hub" | null */
  route(train, nodeId, dest) {
    const rest = train.sched.slice(train.stop + 1).map((x) => x.n);
    if (rest.includes(dest)) return "direct";
    if (nodeId !== HUB && rest.includes(HUB) && dest !== nodeId) return "hub";
    return null;
  }
  exchange(train) {
    const { s } = this, node = train.sched[train.stop].n, here = s.waiting[node] ?? (s.waiting[node] = {});
    let off = 0, trf = 0;
    for (const [dest, n] of Object.entries(train.pax)) {
      if (dest === node) { off += n; s.stats.delivered += n; delete train.pax[dest]; }
      else if (!this.route(train, node, dest)) { trf += n; here[dest] = (here[dest] ?? 0) + n; s.stats.transfers += n; delete train.pax[dest]; }
    }
    let load = Object.values(train.pax).reduce((a, b) => a + b, 0), on = 0;
    for (const [dest, n] of Object.entries(here)) {
      if (!n || load >= train.cap || !this.route(train, node, dest)) continue;
      const take = Math.min(n, train.cap - load); train.pax[dest] = (train.pax[dest] ?? 0) + take; here[dest] -= take; if (!here[dest]) delete here[dest];
      load += take; on += take; s.stats.boarded += take;
    }
    return { off, trf, on };
  }
  loadOf(train) { return Object.values(train.pax).reduce((a, b) => a + b, 0); }

  // ---- berths and platforms ----------------------------------------------------------------------------------------------------
  // Station tracks: nodes between double-track sections have a platform set per direction (a train cannot wait for a berth held by one
  // running the other way, which would be a swap deadlock); single-track passing places, terminals and Union share their berths.
  berthKey(nodeId, id, dir) { return this.C.byId[nodeId].perDir ? `${id}|${dir}` : id; }
  berthFree(nodeId, dir, keepOne = false) { const n = this.C.byId[nodeId], b = this.s.berths[nodeId]; return (n.perDir ? b.filter((e) => e.endsWith(`|${dir}`)).length : b.length) < n.berths - (keepOne && n.berths >= 3 ? 1 : 0); }
  takeBerth(nodeId, id, dir) { const b = this.s.berths[nodeId]; if (!b.some((e) => e === id || e.startsWith(id + "|"))) b.push(this.berthKey(nodeId, id, dir)); }
  dropBerth(nodeId, id) { const b = this.s.berths[nodeId], i = b.findIndex((e) => e === id || e.startsWith(id + "|")); if (i >= 0) b.splice(i, 1); }
  berthed(nodeId) { return this.s.berths[nodeId].map((e) => e.split("|")[0]); }
  assignPlatform(train) {
    const used = new Set(this.s.trains.filter((x) => x.platform && x.berth === HUB && x.id !== train.id).map((x) => x.platform));
    const pref = train.diagram.startsWith("GE") ? [1, 2, 3] : train.diagram.startsWith("GK") ? [6, 5, 4] : [3, 4, 2, 5, 1, 6];
    return [...pref, 1, 2, 3, 4, 5, 6].find((p) => !used.has(p)) ?? null;
  }

  // ---- locks -------------------------------------------------------------------------------------------------------------------
  lock(i) { return this.s.locks[i] ?? (this.s.locks[i] = { dir: 0, trains: [], wait: [] }); }
  tryLock(train, i, farBerth) {
    const { s, C } = this, sec = C.sections[i], lk = this.lock(i);
    if (lk.trains.includes(train.id)) return true;
    const deny = (why, kind = "line") => {
      train.reason = why;
      if (train.waitSec != null && train.waitSec !== i) this.clearWait(train);
      train.waitSec = i;
      const w = lk.wait.find((x) => x.id === train.id);
      if (w) w.kind = kind; else lk.wait.push({ id: train.id, dir: train.dir, t: s.t, kind });
      return false;
    };
    if (sec.blockedUntil > s.t) return deny(`${sec.id} closed`);
    if (sec.tracks === 1) {
      if (lk.trains.length && lk.dir !== train.dir) return deny(`waiting for opposing train on ${sec.id}`);
      const oppWait = lk.wait.some((w) => w.dir !== train.dir && w.id !== train.id && w.kind !== "berth");
      if (oppWait && lk.trains.length) return deny(`yielding on ${sec.id}`);
      if (!lk.trains.length) { const first = lk.wait.find((w) => w.id !== train.id && w.kind !== "berth"); if (first && first.dir !== train.dir && first.t < (lk.wait.find((w) => w.id === train.id)?.t ?? Infinity)) return deny(`yielding on ${sec.id}`); }
    }
    // a train that only passes a single-track node may not take its last berth (a stopping train must still be able to use it)
    if (farBerth && !this.berthFree(farBerth, train.dir, farBerth !== train.sched[train.stop + 1]?.n)) return deny(`no platform free at ${C.byId[farBerth].name}`, "berth");
    lk.trains.push(train.id); lk.dir = train.dir; this.clearWait(train); train.res.push(i);
    if (farBerth) { this.takeBerth(farBerth, train.id, train.dir); if (!train.pb.includes(farBerth)) train.pb.push(farBerth); if (farBerth === HUB) train.platform = this.assignPlatform(train); }
    return true;
  }
  clearWait(train) { if (train.waitSec != null) { const lk = this.s.locks[train.waitSec]; if (lk) lk.wait = lk.wait.filter((w) => w.id !== train.id); train.waitSec = null; } }
  unlock(train, i) { const lk = this.lock(i); lk.trains = lk.trains.filter((x) => x !== train.id); if (!lk.trains.length) lk.dir = 0; train.res = train.res.filter((x) => x !== i); }

  // ---- stepping ----------------------------------------------------------------------------------------------------------------
  /** Advance by `seconds` of simulated time in fixed 1 s steps (the kinematics and stop snapping are tuned to 1 s; fractions carry over). */
  advance(seconds) {
    const s = this.s; s.carry = (s.carry ?? 0) + seconds;
    const n = Math.floor(s.carry + 1e-9); s.carry -= n;
    for (let i = 0; i < n; i++) this.step(1);
  }
  step(dt) {
    const { s } = this; s.t += dt; s.step = (s.step ?? 0) + 1;
    const rng = this.rng();
    if (s.t - s.lastDemand >= 60) { this.generateDemand(rng, 60, s.t); s.lastDemand += 60; }
    this.expireIncidents();
    for (const train of s.trains) this.stepTrain(train, dt, rng);
    if (s.step % 15 === 0) this.checkSafety();
    s.rng = rng.state;
  }
  expireIncidents() {
    const { s } = this;
    for (const inc of s.incidents) if (!inc.over && inc.until <= s.t) { inc.over = true; this.note(`Cleared: ${inc.text}`); if (inc.kind === "restrict") this.C.sections[inc.sec].restrict = null; }
    if (s.incidents.length > 60) s.incidents = s.incidents.filter((i) => !i.over).concat(s.incidents.filter((i) => i.over).slice(-20));
  }
  secCap(i) { const sec = this.C.sections[i], r = this.activeRestrict(i); return Math.min(sec.cap, r ?? Infinity) / 3.6; }
  activeRestrict(i) { const inc = this.s.incidents.find((x) => !x.over && x.kind === "restrict" && x.sec === i); return inc ? inc.kmh : null; }
  sectionBlocked(i) { return this.s.incidents.some((x) => !x.over && x.kind === "closure" && x.sec === i); }

  stepTrain(train, dt, rng) {
    const { s, C } = this, d = DIAGRAMS.find((x) => x.id === train.diagram), node = (id) => C.byId[id];
    // sync incident closures into the sections each step is cheap: closure = blockedUntil
    for (const sec of C.sections) sec.blockedUntil = 0;
    for (const inc of s.incidents) if (!inc.over && inc.kind === "closure") C.sections[inc.sec].blockedUntil = inc.until;

    if (train.failedUntil > s.t && (train.state === "run" || train.state === "failed")) { train.v = 0; train.reason = "failure: held by incident"; train.state = "failed"; return; }
    if (train.state === "failed") { train.state = "run"; train.reason = ""; }

    if (train.state === "layover") {
      if (s.t >= train.readyAt && s.t >= (train.holdUntil ?? 0) && train.failedUntil <= s.t) this.startLeg(train, d);
      this.noteDelay(train);
      return;
    }
    if (train.state === "dwell") {
      if (s.t < train.readyAt || s.t < (train.holdUntil ?? 0) || train.failedUntil > s.t) { this.noteDelay(train); return; }
      if (!this.crewOkAt(train, d)) return;
      this.exchange(train);                                 // late arrivals board before the doors close
      train.state = "run"; train.reason = ""; s.stats.departures++;
    }
    // ---- running (moving, or stopped waiting for authority) ----
    const dir = train.dir, x = train.km;
    let idx = this.nodeIndexAt(x, dir), atNode = Math.abs(node2km(C, idx.near) - x) * 1000 < NEAR;
    // boundary node ahead (or the node we stand on)
    const bi = atNode ? idx.near : idx.ahead, bn = C.nodes[bi], dist = atNode ? Math.max(0, (bn.km - x) * dir * 1000) : Math.abs(bn.km - x) * 1000;   // standing just past the node counts as at it
    const nextStop = train.sched[train.stop + 1]?.n, ns = nextStop ? node(nextStop) : null;
    let stopDist = Infinity, stopHold = false;
    // release locks whose section the tail has cleared; free the departure berth
    this.releaseBehind(train);
    if (train.berth && Math.abs(node2km(C, node(train.berth).i) - x) * 1000 > 3) { this.dropBerth(train.berth, train.id); train.berth = null; }
    // a train inside a section must hold that section's lock (guards against any path that left a node without one)
    if (!atNode && idx.cur >= 0 && !train.res.includes(idx.cur) && !this.tryLock(train, idx.cur, null)) { stopDist = 0; stopHold = true; }
    // a berth reserved only to let the train pull in at a node it does not stop at is given back once the node is behind it
    for (const id of [...train.pb]) if (id !== ns?.id && (C.byId[id].km - x) * dir * 1000 < -NEAR) { if (train.berth !== id) this.dropBerth(id, train.id); train.pb = train.pb.filter((y) => y !== id); }
    // stop at the next scheduled stop
    const toStop = ns ? (ns.km - x) * dir * 1000 : Infinity;
    // authority
    const nextSecIdx = dir > 0 ? bi : bi - 1;                      // section beyond the boundary node
    const brake = (train.v * train.v) / (2 * train.b * 0.8);
    if (bn.id === ns?.id) { /* stopping at the boundary: berth was reserved when its section was entered */ stopDist = dist; }
    else if (nextSecIdx >= 0 && nextSecIdx < C.sections.length && (dist <= brake + 600 || atNode)) {
      const sec = C.sections[nextSecIdx], far = dir > 0 ? sec.to : sec.from;
      // a stop needs its platform; any move into a single-track section also reserves a berth at the far end, so the train can always pull in and let an opposing one pass
      const wantBerth = node(far).berths > 0 && (far === ns?.id || sec.tracks === 1) ? far : null;
      if (!this.tryLock(train, nextSecIdx, wantBerth)) {
        // hold: aside in a berth if the boundary node has one, otherwise short of it on the main line
        if (bn.berths > 0 && (train.berth === bn.id || train.pb.includes(bn.id) || this.berthFree(bn.id, dir))) {
          stopDist = dist; stopHold = true;
          if (atNode && train.v < 0.5) { this.takeBerth(bn.id, train.id, dir); train.berth = bn.id; for (const i of [...train.res]) if (i !== nextSecIdx) this.unlock(train, i); }   // standing in the loop: the section behind is free
        }
        else { stopDist = Math.max(0, dist - 80); stopHold = true; }
      } else train.reason = "";
    }
    if (ns && toStop >= -1 && toStop < stopDist) stopDist = toStop;
    // leader
    let gap = Infinity;
    for (const o of s.trains) {
      if (o === train || o.dir !== dir || this.aside(o)) continue;
      const ahead = (o.km - x) * dir * 1000;
      if (ahead < -1 || (Math.abs(ahead) <= 1 && o.id > train.id)) continue;      // behind (ties: the lower id goes first)
      const g = ahead - o.len; if (g < gap) gap = g;
    }
    if (gap - HEADWAY < stopDist) { stopDist = Math.max(0, gap - HEADWAY); if (!stopHold) train.reason = stopDist < 5 && train.v < 0.5 ? "following the train ahead" : train.reason; }
    // speed limit now and ahead
    const secHere = idx.cur >= 0 ? idx.cur : -1;
    let vcap = train.vmax;
    if (secHere >= 0) vcap = Math.min(vcap, this.secCap(secHere));
    if (nextSecIdx >= 0 && nextSecIdx < C.sections.length) { const cn = this.secCap(nextSecIdx), bp = train.b * 0.8; vcap = Math.min(vcap, Math.sqrt(cn * cn + 2 * bp * dist)); if (atNode) vcap = Math.min(vcap, cn); }
    const vStop = Math.sqrt(2 * train.b * 0.8 * Math.max(0, stopDist - 0.5));
    const vDes = Math.min(vcap, vStop);
    const v0 = train.v;
    train.v = clamp(vDes, v0 - train.b * dt, v0 + train.a * dt);
    let move = ((v0 + train.v) / 2) * dt;
    if (move >= stopDist - 0.2 && stopDist < Infinity && train.v < 1.2 * dt * train.b + 0.3) { move = Math.max(0, stopDist); train.v = 0; }
    train.km += dir * move / 1000;
    if (train.v > 0.05) train.reason = train.reason.startsWith("following") || stopHold ? train.reason : "";
    // arrival at a scheduled stop
    if (ns && train.v === 0 && Math.abs(ns.km - train.km) * 1000 < 1 && stopDist <= 1.2) this.arrive(train, d, ns, rng);
    else if (train.v < 0.05 && stopHold) train.state = "run";
    this.noteDelay(train);
  }
  nodeIndexAt(x, dir) {
    const ns = this.C.nodes; let lo = 0, hi = ns.length - 1;
    while (hi - lo > 1) { const m = (lo + hi) >> 1; if (ns[m].km <= x) lo = m; else hi = m; }
    // x in [ns[lo], ns[hi]]
    const nearIdx = Math.abs(ns[lo].km - x) <= Math.abs(ns[hi].km - x) ? lo : hi;
    const cur = Math.abs(ns[lo].km - x) < NEAR / 1000 || Math.abs(ns[hi].km - x) < NEAR / 1000 ? -1 : lo;
    return { cur, near: nearIdx, ahead: dir > 0 ? hi : lo };
  }
  aside(o) { return o.berth !== null && o.v < 0.5 && Math.abs(this.C.byId[o.berth].km - o.km) * 1000 < 4 && o.state !== "run" ? true : (o.berth !== null && o.v < 0.5 && Math.abs(this.C.byId[o.berth].km - o.km) * 1000 < 4); }
  releaseBehind(train) {
    const { C } = this;
    for (const i of [...train.res]) {
      const sec = C.sections[i], tail = train.km - train.dir * train.len / 1000;
      const clear = train.dir > 0 ? tail >= sec.b : tail <= sec.a;
      const notEntered = train.dir > 0 ? train.km < sec.a - 1e-9 : train.km > sec.b + 1e-9;
      if (clear && !notEntered) this.unlock(train, i);
    }
  }
  arrive(train, d, node, rng) {
    const { s } = this;
    train.stop++; train.state = "dwell"; train.berth = node.id; train.pb = train.pb.filter((y) => y !== node.id); train.reason = ""; train.v = 0;
    this.clearWait(train);
    for (const i of [...train.res]) this.unlock(train, i);       // a train standing in a station/loop track no longer occupies the line section
    this.takeBerth(node.id, train.id, train.dir);
    const row = train.sched[train.stop], last = train.stop === train.sched.length - 1;
    const ex = this.exchange(train);
    const handling = Math.max(0, (ex.off + ex.trf + ex.on) / (train.kind === "VIA" ? 2.5 : 8));
    const minDwell = row.dep - row.arr;
    train.readyAt = Math.max(s.t + (last ? 0 : Math.min(handling, 600) + 25), row.dep);
    if (node.id === HUB) { train.platform = train.platform ?? this.assignPlatform(train); this.note(`${train.label} at Union platform ${train.platform}${ex.trf ? ` (${ex.trf} change trains)` : ""}`, "union"); }
    const sched = row.arr, late = s.t - sched;
    s.stats.lateSum += late; s.stats.lateN++;
    if (last) {
      this.releaseCrewIfDone(train, d, node);
      const arrivedAt = s.t; train.state = "layover"; train.leg_done = train.leg;
      this.prepareNextLeg(train, d, arrivedAt);
    }
  }
  /** a through train changes crew district at Union; any train ends its crew duty at a terminal */
  crewOkAt(train, d) {
    const { s } = this, nodeId = train.sched[train.stop].n, dir = train.dir;
    const need = this.district(d, nodeId, dir), cur = this.crewOf(train);
    const overHours = cur && cur.kind === "GO" && s.t - cur.dutyStart > 8 * 3600 && nodeId === HUB;
    if (cur && cur.district === need && !overHours) return true;
    if (cur && !overHours && cur.kind === "GO") return true;
    const next = this.takeCrew(nodeId, need, train.id);
    if (!next) {
      if (!train.waitCrewSince) { train.waitCrewSince = s.t; s.stats.crewWaits++; this.note(`${train.label} held at ${this.C.byId[nodeId].name}: no rested ${need} crew available`, "crew"); }
      train.reason = `waiting for ${need} crew`; train.state = "dwell"; return cur ? (overHours ? true : false) : false;
    }
    if (cur) { this.releaseCrew(train, nodeId); s.stats.crewSwaps++; }
    train.crew = next.id; train.waitCrewSince = 0; next.at = nodeId;
    if (cur || nodeId === HUB) this.note(`${train.label} crew change at ${this.C.byId[nodeId].name}: ${next.engineer} / ${next.conductor} (${need})`, nodeId === HUB ? "union" : "crew");
    return true;
  }
  releaseCrewIfDone(train, d, node) {
    // VIA crews end their duty at a terminal. GO crews stay with the set across turnarounds and are relieved at Union after 8 h.
    if (d.kind === "VIA") this.releaseCrew(train, node.id);
    else if (node.id === HUB && this.crewOf(train) && this.s.t - this.crewOf(train).dutyStart > 8 * 3600) { this.releaseCrew(train, node.id); this.s.stats.crewSwaps++; }
  }
  startLeg(train, d) {
    const { s, C } = this, p = train.pending; if (!p) return;
    const nodeId = train.sched.length ? train.sched.at(-1).n : train.berth;
    const here = train.berth ?? nodeId;
    // crew for the new leg
    const need = this.district(d, here, p.dir);
    if (!train.crew) {
      const c = this.takeCrew(here, need, train.id);
      if (!c) { if (!train.waitCrewSince) { train.waitCrewSince = s.t; s.stats.crewWaits++; this.note(`${train.label} cannot depart ${C.byId[here].name}: no rested ${need} crew`, "crew"); } train.reason = `waiting for ${need} crew`; return; }
      train.crew = c.id; c.at = here; train.waitCrewSince = 0;
    }
    train.leg = p.leg; train.dir = p.dir; train.nominal = p.nominal;
    // the timetable moves with the actual departure when it is late
    const sched = legTimetable(C, d, p.leg, p.nominal);
    train.sched = sched; train.stop = 0; train.pending = null; train.state = "dwell"; train.reason = "";
    train.holdUntil = 0;
    const ex = this.exchange(train);                       // boarding at the origin
    train.readyAt = s.t + Math.min(600, 45 + ex.on / (train.kind === "VIA" ? 2.5 : 8));
    this.note(`${train.label} departs ${C.byId[sched[0].n].name} for ${C.byId[sched.at(-1).n].name}${s.t - p.nominal > 120 ? ` (${Math.round((s.t - p.nominal) / 60)} min late)` : ""}`, "dep");
  }
  noteDelay(train) {
    if (train.state === "layover") { train.delay = train.pending ? Math.max(0, this.s.t - train.pending.nominal) | 0 : 0; return; }
    const row = train.sched[train.stop]; if (!row) { train.delay = 0; return; }
    if (train.state === "dwell" || train.state === "layover") train.delay = Math.max(0, this.s.t - row.dep) | 0;
    else { const nx = train.sched[train.stop + 1]; train.delay = nx ? Math.max(0, (this.s.t - row.dep) - 0) | 0 : 0; }
  }
  checkSafety() {
    const { s, C } = this, v = s.viol;
    for (let i = 0; i < s.trains.length; i++) for (let j = i + 1; j < s.trains.length; j++) {
      const a = s.trains[i], b = s.trains[j];
      if (this.aside(a) || this.aside(b) || this.sameStation(a, b)) continue;
      if (a.dir === b.dir) { const lead = (a.km > b.km) === (a.dir > 0) ? a : b, g = Math.abs(a.km - b.km) * 1000 - lead.len; if (g < 25) { v.collision++; if (this.debug && v.collision < 4) console.log('COLL', a.id, a.state, a.km.toFixed(3), a.v.toFixed(1), a.berth, b.id, b.state, b.km.toFixed(3), b.v.toFixed(1), b.berth, a.reason, '|', b.reason, g.toFixed(0)); this.note(`SAFETY: ${a.label} and ${b.label} closer than 25 m`, "safety"); } }
      else {
        const sa = this.sectionOf(a.km), sb = this.sectionOf(b.km);
        if (sa >= 0 && sa === sb && C.sections[sa].tracks === 1) { v.opposing++; if (v.opposing < 4) console.log("OPP", a.id, a.state, a.km, a.berth, b.id, b.state, b.km, b.berth, C.sections[sa].id); this.note(`SAFETY: opposing trains ${a.label}/${b.label} in single-track ${C.sections[sa].id}`, "safety"); }
      }
    }
    for (const n of C.nodes) { const b = s.berths[n.id]; const over = n.perDir ? [1, -1].some((d) => b.filter((e) => e.endsWith(`|${d}`)).length > n.berths) : b.length > n.berths; if (over) v.overflow++; }
    for (const c of s.crews) if (c.status === "duty" && s.t - c.dutyStart > HOS && !c.hosFlag) { c.hosFlag = true; v.hos++; this.note(`Hours of service exceeded: ${c.engineer}/${c.conductor} (${c.id})`, "crew"); }
  }
  /** within one station/loop area trains use different platform or siding tracks, which the 1-D line coordinate cannot tell apart */
  sameStation(a, b) { return this.C.nodes.some((n) => n.berths > 0 && Math.abs(a.km - n.km) < 0.4 && Math.abs(b.km - n.km) < 0.4); }
  sectionOf(km) { const ns = this.C.nodes; for (let i = 0; i + 1 < ns.length; i++) if (km > ns[i].km + 0.005 && km < ns[i + 1].km - 0.005) return i; return -1; }

  // ---- operations ----------------------------------------------------------------------------------------------------------------
  note(text, kind = "info") { const l = this.s.log; l.push({ t: Math.round(this.s.t), kind, text }); if (l.length > 600) l.splice(0, l.length - 500); }
  sectionIndex(id) { const i = this.C.sections.findIndex((x) => x.id === id); if (i < 0) throw new Error(`unknown section ${id}`); return i; }
  /** close a section to all trains (track blocked) for `minutes` */
  closeSection(id, minutes, why = "track closed") { const i = this.sectionIndex(id), inc = { id: this.s.nextId++, kind: "closure", sec: i, until: this.s.t + minutes * 60, text: `${why} on ${id}` }; this.s.incidents.push(inc); this.note(`Incident: ${inc.text} for ${minutes} min`, "incident"); return inc; }
  restrictSection(id, kmh, minutes) { const i = this.sectionIndex(id), inc = { id: this.s.nextId++, kind: "restrict", sec: i, kmh, until: this.s.t + minutes * 60, text: `${kmh} km/h restriction on ${id}` }; this.s.incidents.push(inc); this.note(`Incident: ${inc.text} for ${minutes} min`, "incident"); return inc; }
  failTrain(trainId, minutes) { const t = this.train(trainId); t.failedUntil = this.s.t + minutes * 60; const inc = { id: this.s.nextId++, kind: "failure", train: trainId, until: t.failedUntil, text: `${trainId} disabled` }; this.s.incidents.push(inc); this.note(`Incident: ${inc.text} for ${minutes} min`, "incident"); return inc; }
  holdTrain(trainId, minutes) { const t = this.train(trainId); t.holdUntil = this.s.t + minutes * 60; this.note(`Dispatcher holds ${trainId} for ${minutes} min`, "dispatch"); }
  crewSick(crewId) { const c = this.s.crews.find((x) => x.id === crewId); if (!c) throw new Error("unknown crew"); c.status = "sick"; c.restUntil = this.s.t + 24 * 3600; this.note(`Crew ${crewId} (${c.engineer}) unavailable`, "crew"); }
  train(id) { const t = this.s.trains.find((x) => x.id === id); if (!t) throw new Error(`unknown train ${id}`); return t; }

  // ---- queries ---------------------------------------------------------------------------------------------------------------------
  clock() { return fmtClock(this.s.t); }
  waitingAt(nodeId) { return Object.values(this.s.waiting[nodeId] ?? {}).reduce((a, b) => a + b, 0); }
  stationStaff(nodeId) {
    const n = this.C.byId[nodeId], h = (this.s.t % DAY) / 3600, day = h >= 5 && h < 23;
    if (n.weight <= 0) return [];
    const big = n.weight >= 80, ag = n.id === HUB ? 12 : big ? 3 : n.weight >= 40 ? 2 : 1;
    return [{ role: "Station agent", count: day ? ag : (n.id === HUB ? 4 : 0) }, { role: "Platform attendant", count: day ? Math.ceil(ag / 2) : n.id === HUB ? 2 : 0 }, ...(n.id === HUB ? [{ role: "Security", count: 6 }, { role: "Yard / dispatch coordinator", count: 2 }] : [])];
  }
  hub() {
    const { s } = this, rows = [];
    for (let p = 1; p <= 6; p++) { const t = s.trains.find((x) => x.berth === HUB && x.platform === p && Math.abs(this.C.byId[HUB].km - x.km) < 0.01); rows.push({ platform: p, train: t?.id ?? null, state: t?.state ?? "free", until: t ? Math.round(t.readyAt) : null, pax: t ? this.loadOf(t) : 0 }); }
    const throat = (i) => s.locks[i]?.trains ?? [];
    const iE = this.C.sections.findIndex((x) => x.to === HUB), iW = this.C.sections.findIndex((x) => x.from === HUB);
    return { platforms: rows, eastThroat: throat(iE), westThroat: throat(iW), waiting: this.waitingAt(HUB), waitingDest: s.waiting[HUB], approaching: s.trains.filter((t) => t.reason?.includes("Union") || (t.state === "run" && Math.abs(t.km - this.C.byId[HUB].km) < 6 && t.sched[t.stop + 1]?.n === HUB)).map((t) => t.id) };
  }
  summary() {
    const { s } = this, run = s.trains.filter((t) => t.state === "run" && t.v > 0.5).length, stopped = s.trains.filter((t) => t.v <= 0.5).length;
    const onboard = s.trains.reduce((a, t) => a + this.loadOf(t), 0), waiting = Object.keys(s.waiting).reduce((a, n) => a + this.waitingAt(n), 0);
    const late = s.trains.filter((t) => t.delay > 300).length;
    return { clock: this.clock(), t: s.t, trains: s.trains.length, moving: run, stopped, late, onboard, waiting, delivered: s.stats.delivered, balked: s.stats.balked, boarded: s.stats.boarded, transfers: s.stats.transfers,
      crewsOnDuty: s.crews.filter((c) => c.status === "duty").length, crewsTotal: s.crews.length, meanArrivalLateMin: s.stats.lateN ? Math.round(s.stats.lateSum / s.stats.lateN / 6) / 10 : 0, violations: { ...s.viol }, incidents: s.incidents.filter((i) => !i.over).length };
  }
  /** trains inside the window of a detailed control point (for hand-over to the Ottawa world / infrastructure gallery) */
  detailWindows(radiusKm = 1.4) {
    const out = {};
    for (const n of this.C.nodes) if (n.cp || n.id === HUB) out[n.id] = this.s.trains.filter((t) => Math.abs(t.km - n.km) <= radiusKm).map((t) => ({ id: t.id, offsetM: Math.round((t.km - n.km) * 1000), dir: t.dir, v: t.v, state: t.state, platform: t.platform, doorsOpen: t.state === "dwell" && t.v === 0, crew: t.crew }));
    return out;
  }
}
const node2km = (C, i) => C.nodes[i].km;
export function fmtClock(t) { const d = Math.floor(t / DAY), h = Math.floor((t % DAY) / 3600), m = Math.floor((t % 3600) / 60), s = Math.floor(t % 60); return `${d ? `D${d} ` : ""}${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`; }

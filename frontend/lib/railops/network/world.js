// NetWorld: the ONE simulation of the connected Ottawa - Brockville - Toronto Union - Sarnia network.
// It is the same engine as the Ottawa station world (sim/world.js: physics, interlocking, movement authority, doors, passengers, comms)
// through the same line layer RailOps already ran on Ottawa - Brockville (region/world.js), applied to one graph built from RailwayAssets'
// rail-network export (network/build.js). There is no second simulation engine: one World, one clock (`t`), one graph, one interlocking.
import { RegionWorld } from "../region/world.js";
import { APP_PIECE } from "../sim/network.js";
import { PathTrack } from "../sim/network.js";
import { buildNetNetwork } from "./build.js";
import { addYards } from "./yards.js";
import { buildStationEnv } from "./stations.js";
import { Riders } from "./riders.js";
import { STOPS, yardTrip } from "./services.js";
import { addSecondMain } from "./doubletrack.js";
import { yardOps } from "./yardops.js";
import { controlOps, deadhead } from "./control.js";
import { lineOps } from "./lines.js";
import { mobilizeOps } from "./mobilize.js";
import { dispatchOps, FAIL_KINDS } from "./dispatch.js";
import { Tms, tmsOps } from "./tms.js";
import { buildOrder, buildCps } from "./cps.js";
import { roster } from "../region/services.js";
import { viaScenario, goScenario } from "./services.js";
const defaultTrips = (days = 1) => [...viaScenario({ days }), ...goScenario({ days })].sort((a, b) => a.dep - b.dep);
import { listNetPlaces } from "./places.js";
import { NetFleet, yardCapacities } from "./fleet.js";
import { Shunting } from "./shunting.js";
import { shuntOps } from "./shuntops.js";
import { opsOps } from "./opscmd.js";
import { commandOps } from "./command.js";
import { bookingOps } from "./bookings.js";
import { radioOps } from "./radio.js";
import { customOps } from "./custom.js";
import { AssemblyPlanner } from "./assembly.js";
let boot = null;

function prepare({ RA, D, N, S, Y, noSecondMain = false }) {
  const order = buildOrder(N, D), netCps = buildCps(N, D, order), net = buildNetNetwork(RA, D, N, S);
  const second = noSecondMain ? { sections: [], blocks: [], switches: [] } : addSecondMain(net, order), yardGraph = addYards(net, Y ?? {});
  const geometry = { ...D.geometry, order, cps: { ...D.geometry.cps } }, cps = { ...D.cps };
  for (const c of Object.values(netCps)) {
    geometry.cps[c.id] = { name: c.name, kind: c.kind, s0: c.x0, length: c.length, origin: null, heading: c.heading, tracks: c.window.tracks };
    cps[c.id] = c.doc;
    for (const [eid, e] of Object.entries(c.doc.edges)) { const E = net.edges[eid]; E.trackS = e.track_s; E.track = e.track; }
  }
  // direction preference on double track (ASSUMED convention, see docs): track 1 carries traffic away from Ottawa, track 2 towards it
  const MT = Object.fromEntries(N.lines.map((l) => [l.id, l.main_tracks ?? []])), UNION_X = 335000;
  const doubleMain = (E) => {                                                  // is this export edge inside a stretch of two (or more) main tracks? (line main_tracks; toronto-sarnia chainage starts at Union)
    const x = ((E.x0 ?? 0) + (E.x1 ?? E.x0 ?? 0)) / 2 - (E.line === "toronto-sarnia" ? UNION_X : 0);
    return (MT[E.line] ?? []).some((m) => x >= m.from_x && x <= m.to_x && m.count >= 2);
  };
  net.costFn = (id, d) => {
    const E = net.edges[id], L = E.length + (net.occ?.has(id) ? 4e5 : 0);          // prefer a free parallel track over one another train is standing on
    if (!E.exported) return E.second ? (d > 0 ? L : L + WRONG_WAY_M) : E.doubled ? (d > 0 ? L + WRONG_WAY_M : L) : L;      // intentional second main: track 2 towards Ottawa (+1), track 1 away; the wrong way only when nothing else reaches the goal
    if (E.kind === "crossover") return L + 1500;
    if (!E.trackNo || E.trackNo > 2) return L;
    if (!doubleMain(E)) return L;                                              // single main (loops are not a second main): no direction convention
    const xo = E.kind === "crossover" ? 1500 : 0;                              // a crossover costs like 1.5 km of running: no zig-zagging between the tracks
    return (d > 0) === (E.trackNo === 2) ? L + xo : L + 20000 + xo;            // +1 = towards Ottawa; running the wrong way costs 20 km per section: a crossover (1.5 km) always wins when one reaches the right track
  };
  const stationEnv = buildStationEnv(N, net, STOPS);
  return { net, D: { ...D, geometry, cps, netCps, N, S, yardGraph, second, stationEnv } };
}

const TMC = "via.toronto-maintenance-centre", WRONG_WAY_M = 150000, LAYOVER_YARD_S = 75 * 60;
export class NetWorld extends RegionWorld {
  emit(kind, data) { const e = super.emit(kind, data); if (FAIL_KINDS.has(kind)) this._fail(e); this.tms?.onEvent(e); return e; }
  /** Current of traffic on multi-track sections: one track of the section between two control points carries one direction at a time, so two
   *  trains can never meet head-on on it (a train running on the wrong line used to meet one coming the right way between crossovers). */
  _trackRunKey(e) { const E = this.net.edges[e]; return E?.exported && E.section && E.trackNo ? `${E.section}#${E.trackNo}` : null; }
  extraRouteCheck(tr, path) {
    const r = super.extraRouteCheck(tr, path); if (r) return r;
    const mine = tr.coverage(), keys = new Map();
    for (const [e, d] of path) { const k = this._trackRunKey(e); if (k && !keys.has(k) && !mine.has(e)) keys.set(k, d); }
    for (const e of mine) { const k = this._trackRunKey(e); if (k) keys.delete(k); }                 // already committed to that track: never refuse its own way on
    if (!keys.size) return null;
    for (const o of this.trains.values()) {
      if (o.id === tr.id || o.phase === "gone") continue;
      const cov = o.coverage(), rt = o.hopId && this.il.active[o.hopId] ? this.il.routes[o.hopId] : null;
      for (const [e, d] of o.steps) {
        const k = this._trackRunKey(e); if (!k || !keys.has(k) || d === keys.get(k)) continue;
        if (!(cov.has(e) || rt?.edges.has(e))) continue;
        const [a, b] = this.net.edges[e].section.split("~");
        return `track ${this.net.edges[e].trackNo} between ${this.cps[a]?.name ?? a} and ${this.cps[b]?.name ?? b} is in use by ${o.label} running the other way`;
      }
    }
    return null;
  }
  requestHop(tr, goal, quiet = false) { this.net.occ = this.occupiedExcluding(tr.id); try { return super.requestHop(tr, goal, quiet); } finally { this.net.occ = null; } }
  constructor({ RA, D, N, S, Y = {}, seed = 7, trips = null, auto = true, noSecondMain = false, ...rest } = {}) {
    const p = prepare({ RA, D, N, S, Y, noSecondMain });
    let self = null;
    boot = { fleet: new NetFleet({ yards: yardCapacities(N, Y, { "OTT.yard": { units: 8, kind: "via" }, "UNI.union": { units: 6, kind: "via", reserve: 2 } }), now: () => self?.t ?? 0 }), bind: (w) => { self = w; } };
    super({ RA, D: p.D, seed, auto, net: p.net, trips: trips ?? defaultTrips(), ...rest });
    boot.bind(this); this.N = N; this.S = S; this.smartTurn = true; this.holdOnMain = true; this.riders = new Riders(this); this.tms = new Tms(this, { mode: rest.tmsMode ?? "autonomous", controller: rest.tmsController ?? "tms-1", scenario: { seed } }); this.preferDirTrack = false; this.holdForBusyStop = true; this.trainLengthBerth = true;
    this.downstreamRoom = true; this.layoverInYard = true;
  }

  // ------------------------------------------------------------------ static structure (called from the RegionWorld constructor)
  _cp() {
    const out = {};
    for (const id of this.order) {
      const nc = this.D.netCps[id];
      if (nc) { out[id] = { ...nc }; continue; }
      const c = this.G.cps[id], doc = this.D.cps[id] ?? null;
      const info = { id, name: c.name, kind: c.kind, s0: c.s0, length: c.length, idx: this.order.indexOf(id), doc, passing: !!doc, decision: !!doc, origin: c.origin, heading: c.heading };
      if (doc) {
        const main = doc.routes.filter((r) => Object.values(r.switch_positions).every((p) => p === "normal"))[0];
        info.main = main?.to_track ?? `${id}.T1`; info.tracks = Object.keys(doc.tracks);
        info.platformTracks = [...new Set(doc.faces.map((f) => `${id}.T${f.track}`))];
      }
      out[id] = info;
    }
    this.cps = out;
    this.sectionOf = {};                                                     // export block edge -> index of the CP just before it (towards Sarnia)
    for (const e of Object.values(this.net.edges)) if (e.section) { const [a, b] = e.section.split("~"), ia = this.order.indexOf(a), ib = this.order.indexOf(b); this.sectionOf[e.id] = Math.min(ia, ib); }
  }
  // ------------------------------------------------------------------ maintenance move (VIA Toronto Maintenance Centre, over the explicit boundary)
  // The set physically runs from its Union platform to the end of BND.usrc-west-oakville (interlocked like any move), crosses the model
  // boundary (the facility itself is outside the network: RailwayAssets has no track for it), is serviced for a configurable time while
  // the fleet records it at the boundary, then re-enters over the same stub heading for Union. It is the SAME Train object throughout.
  /** A set whose last trip ended moves off the platform to a free loop/siding track of the same place (otherwise a terminal with one platform track is blocked for ever). */
  _terminate(tr) { super._terminate(tr); if (tr.waitUntil === Infinity) this._parkAway(tr); else if (this.layoverInYard) this._layover(tr); }
  /** A set with a long wait before its next departure spends it on a stabling track of a yard at this place instead of holding a platform
   *  (terminal platforms filled with waiting sets were the Oshawa congestion). Only when the yard has a free stabling track and a route from here. */
  /** Control point and station track a train physically stands on (from its position, not from bookkeeping fields). */
  _standing(tr) {
    let st; try { [, st] = this._frontEdge(tr); } catch { return {}; }
    const E = this.net.edges[st?.[0]], cp = E?.cp && this.D.cps[E.cp] ? E.cp : null; if (!cp) return {};
    const track = Object.entries(this.D.cps[cp].tracks ?? {}).find(([, tk]) => tk.edges.some((q) => q.edge === st[0]))?.[0] ?? null;
    return { cp, track };
  }
  _layover(tr) {
    const pos = this._standing(tr), next = tr.trip, cp = tr.stopCp ?? pos.cp, track = tr.stopTrack ?? pos.track;
    if (!next || next.kind === "yard" || !cp || !track || next.origin !== cp) return;
    const prev = tr.set?.trips[tr.set.trips.indexOf(next) - 1]; const stale = prev?.id?.startsWith("L.") && prev.id !== `L.${next.id}` && next.dep - (prev.arr ?? 0) >= LAYOVER_YARD_S;
    if ((prev?.kind === "yard" || prev?.kind === "layover") && !stale) return;     // just came out of a yard prepared for this departure
    // (a layover made for a departure that a plan change has since replaced does not count: the set came out hours early and sat on the platform)
    const window = next.dep - this.t; if (window < LAYOVER_YARD_S) return;
    const svc = tr.set?.service ?? "via", y = this._mobYards?.(svc).find((q) => q.cp === cp && this._yardReach(q.id).has(track) && q.tracks.some((t) => t.role === "stabling" && !this._yardOccupant(t.id, tr.id)));
    if (!y) return;
    const lay = yardTrip(`L.${next.id}`, null, { yard: y.id, cp, dep: Math.ceil((this.t + 120) / 60) * 60, back: next.dep - 600, service: svc, work: [] });
    tr.set.trips.splice(tr.tripIdx, 0, lay); this._beginTrip(tr, lay); tr.plan = this._planFor(lay, "service"); tr.waitUntil = lay.dep; tr.stage = "line_idle"; tr.want = null; tr.goal = null;
    this.stats.layovers = (this.stats.layovers ?? 0) + 1; this.emit("layover", { train: tr.id, yard: y.id, until: lay.arr });
  }
  /** A trip may only start where its train physically is. If the roster has the set elsewhere (a plan change booked it from bookkeeping), a
   *  positioning move is inserted first; without one the trip is refused with its reason. It used to start anyway and drive off in whatever
   *  direction the set faced looking for its destination (a Lakeshore trip run west to Komoka, blocking the single-track line). */
  _startLeg(tr, retry = false) { if (!retry && this._reposition(tr)) return; return super._startLeg(tr, retry); }
  _reposition(tr) {
    const trip = tr.trip; if (!trip || trip.state === "running" || trip.state === "complete" || trip.kind === "yard" || tr.yv?.done) return false;
    const { cp } = this._standing(tr);
    if (cp && cp === trip.origin && cp !== "OTT" && !tr.moving && Math.abs(tr.v) < 0.05) {     // right place: make sure it faces the way the trip goes
      const here = this.order.indexOf(cp), to = this.order.indexOf(trip.stops.find((x, i) => i > 0 && x.cp !== cp)?.cp ?? trip.dest);
      if (here >= 0 && to >= 0 && to !== here && this._dir(tr) !== (to > here ? 1 : -1) && tr._turnedFor !== trip.id) { tr._turnedFor = trip.id; if (this.changeEnds(tr)) this.emit("turned_for_trip", { train: tr.id, trip: trip.id }); }
      return false;
    }
    if (!cp || cp === trip.origin || (cp === "OTT" && trip.origin === "OTT")) return false;
    if (tr._reposFor === trip.id) return false; tr._reposFor = trip.id;
    const d = deadhead(`${trip.id}.repos`, cp, trip.origin, Math.ceil((this.t + 60) / 60) * 60, tr.set?.service ?? "via");
    if (!d) { trip.state = "cancelled"; (this.unserved ??= []).push({ trip, reason: `set ${tr.set?.id} is at ${cp}, not at ${trip.origin}, and no positioning move exists` }); this.emit("REPOSITION_FAIL", { train: tr.id, from: cp, to: trip.origin }); return false; }
    tr.set.trips.splice(tr.tripIdx, 0, d); this._beginTrip(tr, d); tr.plan = this._planFor(d, "service"); tr.waitUntil = d.dep; tr.stage = "line_idle"; tr.want = null; tr.goal = null;
    this.emit("reposition", { train: tr.id, from: cp, to: trip.origin, trip: trip.id }); this.stats.repositions = (this.stats.repositions ?? 0) + 1;
    return true;
  }
  /** Sets standing on a platform with a long wait before their next departure (e.g. after a plan change) go to a yard of that place. */
  _layoverTick() {
    for (const tr of this.trains.values()) {
      if (tr.phase === "gone" || tr.stage !== "line_idle" || tr.moving || Math.abs(tr.v) > 0.05 || !tr.trip || tr.trip.kind === "yard" || tr.holdDep || tr.parked) continue;
      if (tr.trip.state === "running" || tr._layFor === tr.trip.id || (tr.trip.dep - this.t) < LAYOVER_YARD_S) continue;
      tr._layFor = tr.trip.id; this._layover(tr);
    }
  }
  /** Why a train has nothing to drive to (for the ledger: never an empty reason). */
  _noPlanWhy(tr) {
    let place = "?"; try { const [, st] = this._frontEdge(tr); place = this.placeNameAt(st[0]) ?? st[0]; } catch { /* off graph */ }
    return `no destination ahead: trip ${tr.trip?.id ?? "none"} (${tr.trip?.kind ?? "service"}) to ${tr.trip?.dest ?? "?"}, train at ${place}`;
  }
  _parkAway(tr) {
    const info = this.cps[tr.stopCp]; if (!info?.doc || info.tracks.length <= info.platformTracks.length) return;
    const [, st] = this._frontEdge(tr), d = st[1];
    for (const t of info.tracks) {                                           // first free other track the set can actually be routed onto from where it stands
      if (t === tr.stopTrack || !this._trackFree(t, tr.id)) continue;
      const b = this._berth(t, d, 0.5, info.id, null, tr.L); if (!b || !this.net.route(st, b.edge, d)) continue;
      tr.want = { type: "cpberth", purpose: "park", cp: info.id, track: t, edge: b.edge, dir: d, local: b.local }; tr.parked = true; tr.parkedDone = false; tr.waitUntil = this.t + 90; return;
    }
  }
  _planLeg(tr) {
    if (tr.parked && !tr.parkedDone && tr.want?.purpose === "park") return tr.want;
    // held at its own destination (platforms were busy on arrival): that place is evaluated first. The forward search starts beyond the place the
    // train stands at, so it used to skip the destination and run on (a GO set held at Kitchener drove on towards Stratford).
    if (tr.stage === "line_hold" && tr.trip && tr.trip.kind !== "yard") {
      let st; try { [, st] = this._frontEdge(tr); } catch { st = null; }
      const cp = st && this.net.edges[st[0]]?.cp;
      if (cp && cp === tr.trip.dest && this.cps[cp]) {
        const info = this.cps[cp];
        if (tr.want?.purpose === "hold" && tr.want.cp === cp && info.platformTracks?.includes(tr.want.track) && tr.phase === "standing") {
          this._enterLineStop(tr, { ...tr.want, purpose: "stop" }); return null;                     // already standing at a platform of its destination: that is the terminal stop
        }
        const disp = this._disposition(tr, info, st[1]);
        if (disp.kind === "hold" && tr.want?.purpose === "hold" && disp.want?.track === tr.want.track) {
          tr.holdWhy = `waiting at ${info.name ?? cp} (its destination) for a platform track`; return null;    // keep waiting where it stands
        }
        if (disp.kind !== "pass" && disp.want) return disp.want;
      }
    }
    if (tr.trip?.kind === "yard" && tr.yv?.phase !== "out-done") return this._yardPlanLeg(tr);
    return super._planLeg(tr);
  }
  /** A set that goes to a yard next must stand on a platform track from which the yard lead can be reached (e.g. Union T5 / T6 for the west yards). */
  /** Choose the platform track the train can actually be routed to from where it stands (a free track it cannot reach is no use: that stalled a GO set on the Guildwood approach). */
  _stopWant(tr, info, d) {
    const w = this._stopWant0(tr, info, d); if (!w?.edge || tr.phase === "gone") return w;
    let st; try { [, st] = this._frontEdge(tr); } catch { return w; }
    if (!st || this.net.route(st, w.edge, w.dir)) return w;
    const alts = info.platformTracks.filter((t) => t !== w.track).sort((a, b) => this._trackFree(b, tr.id) - this._trackFree(a, tr.id));
    for (const t of alts) { const alt = this._stopWant0(tr, { ...info, platformTracks: [t] }, d); if (alt?.edge && this.net.route(st, alt.edge, alt.dir)) return alt; }
    return w;
  }
  _stopWant0(tr, info, d) {
    const nx = this.nextTrip(tr);
    if (nx?.kind === "yard" && info.id === this.yardRec(nx.yard)?.cp) {
      const reach = this._yardReach(nx.yard), ok = info.platformTracks.filter((t) => reach.has(t));
      if (ok.length) return super._stopWant(tr, { ...info, platformTracks: ok }, d);
    }
    if (this.preferDirTrack && info.mains >= 2 && info.window && this.D.netCps[info.id]) {                                  // two-main place: stop on the track the set carries on along (track 2 towards Ottawa, track 1 away) so opposing sets never meet head-on in the sections between
      const dd = tr.trip?.dest === info.id && nx && nx.kind !== "yard" ? -d : d;                // a terminating set reverses: stand on the track it will leave on
      const pref = `${info.id}.T${dd > 0 ? 2 : 1}`; if (info.platformTracks.includes(pref) && this._trackFree(pref, tr.id)) return super._stopWant(tr, { ...info, platformTracks: [pref] }, d);
    }
    if (["FF", "SF"].includes(info.id)) {                                  // intentional double track: stop on the track the set continues on (track 2 towards Ottawa, track 1 away)
      const pref = `${info.id}.T${d > 0 ? 2 : 1}`; if (info.platformTracks.includes(pref) && this._trackFree(pref, tr.id)) return super._stopWant(tr, { ...info, platformTracks: [pref] }, d);
    }
    return super._stopWant(tr, info, d);
  }
  _beginTrip(tr, trip) { super._beginTrip(tr, trip); if (!trip.startYard) tr.yv = null; tr.yvFull = tr.yvFullReported = undefined; }
  _needTurn(tr, next) { return next.kind === "yard" ? false : super._needTurn(tr, next); }
  _onArrive(tr, goal) {
    if (goal.purpose === "park") { tr.phase = "standing"; tr.lineLeg = false; tr.stage = "line_idle"; tr.waitUntil = Infinity; tr.parkedDone = true; this.emit("park", { train: tr.id, cp: goal.cp }); return; }
    if (goal.purpose === "yard") return this._yardArrive(tr, goal);
    if (goal.purpose === "yardpull") { tr.phase = "standing"; tr.lineLeg = false; tr.stage = "line_idle"; tr.waitUntil = this.t + 10; tr.want = null; tr.goal = null; tr.yv.sub = "pulled"; tr.yv.want = null; return; }
    if (tr.yv?.done) { tr.yv = { ...tr.yv, phase: "out-done" }; }
    return super._onArrive(tr, goal);
  }
  _consistOf(tr) { return tr.consistId ?? null; }
  /** The shunting subsystem (created on first use): works on this world's fleet registry, yard graph and interlocking. */
  get shunting() { return (this._shunting ??= new Shunting({ fleet: this.nfleet, yards: this.D.yardGraph?.yards ?? {}, world: this })); }
  /** Automated consist assembly / disassembly planner (created on first use): asks the shunting subsystem for every move. */
  get assembly() { return (this._assembly ??= new AssemblyPlanner(this)); }
  /** Sections held by line trains AND by shunted cuts / moving rakes: a line train is never routed over stock the shunter is working. */
  occupiedExcluding(id) { const o = super.occupiedExcluding(id); if (this._shunting) for (const e of this._shunting.occupiedEdges()) o.add(e); return o; }
  _shuntTick() { const sh = this._shunting; if (this._assembly?.jobs.length) this._assembly.tick(); if (!sh?.moves.length) { this._st = this.t; return; } const dt = Math.max(0, Math.min(this.t - (this._st ?? this.t), 120)); this._st = this.t; if (dt) sh.tick(dt); }
  /** Station passengers move with the simulation clock (movement along fixed paths only; nothing here touches vehicle or passenger physics). */
  substep() { super.substep(); this.riders?.tick(this.dt); }
  _setDoors(tr, open, forced = false) { const ok = super._setDoors(tr, open, forced); if (!open && ok !== false) this.riders?.doorsClosed(tr); return ok; }
  dispatch() { this._yardTick(); this._mobTick?.(); this._shuntTick(); this._opsTick(); this._bookTick(); this._customTick(); this._stageLog(); if (this.layoverInYard && Math.floor(this.t) % 30 === 0) this._layoverTick(); super.dispatch(); this._fleetTick(); this.tms?.tick(); const k = Math.floor(this.t / 15); if (k !== this._dl) { this._dl = k; this.detectDeadlocks(); } }
  placesFn() { return listNetPlaces(this); }
  _cpOfTrack(tid) { return tid.replace(/\.T\d+$/, ""); }
  _stretches() {
    // single-track stretches between meeting places. A section with one main track carries one direction at a time; double-track sections
    // are protected by the interlocking per track (no stretch rule). Meeting places are CPs with a passing track (window tracks > 1).
    this.stretchOf = {}; this.stretchList = [];
    const net = this.net, order = this.order, cps = this.cps;
    const pass = order.filter((c) => cps[c].passing);
    const blocksBetween = new Map();
    for (const e of Object.values(net.edges)) if (e.section) { const i = this.sectionOf[e.id]; (blocksBetween.get(i) ?? blocksBetween.set(i, []).get(i)).push(e); }
    const single = (i) => { const es = blocksBetween.get(i); return !es || new Set(es.map((e) => e.trackNo)).size <= 1; };
    for (let p = 0; p + 1 < pass.length; p++) {
      const a = pass[p], b = pass[p + 1], ia = cps[a].idx, ib = cps[b].idx, id = `${a}>${b}`, edges = [];
      let allSingle = true;
      for (let k = ia; k <= ib; k++) {
        const cp = order[k];
        if (k > ia && k < ib) { const doc = this.D.cps[cp]; if (!cps[cp].passing) edges.push(...(this.D.netCps[cp] ? Object.values(cps[cp].doc.tracks)[0].edges.map((q) => q.edge) : [`${cp}.T1`])); }
        if (k < ib) {
          const nb = order[k + 1];
          if (net.edges[`SEC.${cp}-${nb}`]) { edges.push(`SEC.${cp}-${nb}`); if (net.edges[`SEC.${cp}-${nb}`].doubled || net.edges[`SEC.${cp}-${nb}.2`]) allSingle = false; }          // existing corridor: one single-track section edge (not where the intentional second main runs)
          else if (cp === "KGS.brockville" && nb === "BRK") edges.push("LINK.brockville-sub");   // the 1.96 km Brockville link (one track)
          else { if (!single(k)) allSingle = false; for (const e of blocksBetween.get(k) ?? []) edges.push(e.id); }
        }
      }
      if (cps[b].id === "OTT") edges.push(...net.appPieces);
      if (!allSingle || !edges.length) continue;
      for (const e of edges) this.stretchOf[e] = id;
      this.stretchList.push({ id, a, b, edges });
    }
    this.passing = pass;
  }
  _lineSignals() {
    super._lineSignals();                                                    // existing corridor: block_signals.json
    for (const s of [...this.signals]) {                                       // the intentional second main carries the same block signals as the first track
      const e2 = s.edge.endsWith(".T1") ? this.net.edges[s.edge.replace(/\.T1$/, ".T2")] : null; if (!e2?.second) continue;
      const sg = { ...s, id: `${s.id}.2`, label: `${s.label}.2`, edge: e2.id, protects: [], upgrade: true };
      const sec = this._nextEdgeFrom(e2.id, s.dir); sg.protects = sec ? [sec] : []; this.signals.push(sg); this.ss.signals[sg.id] = { id: sg.id, controlled: false, protects: sg.protects, nextSignal: null };
    }
    for (const y of Object.values(this.D.yardGraph?.yards ?? {})) {            // yard home signals: entry (into the lead) and exit (out of it); stop when the protected section is occupied
      const E = this.net.edges[y.lead], nxt = (n) => this.net.endsAt(n).map((r) => r[0]).find((e) => e !== y.lead && !this.net.edges[e].start_node?.startsWith?.("ZZ")) ?? null;
      const after = this.net.endsAt(E.end_node).map((r) => r[0]).find((e) => e !== y.lead), before = this.net.endsAt(E.start_node).map((r) => r[0]).find((e) => e !== y.lead && this.net.edges[e].end_node === E.start_node);
      for (const [dir, kind, protects, tag] of [[1, "dwarf", after ? [after] : [], "in"], [-1, "dwarf", before ? [before] : [], "out"]]) {
        const sg = { id: `YS.${y.id}.${tag}`, label: `${y.name} ${tag}`, kind, edge: y.lead, dir, s: 4, track: null, held: false, line: true, yard: y.id, protects, next: null };
        this.signals.push(sg); this.ss.signals[sg.id] = { id: sg.id, controlled: false, protects, nextSignal: null };
      }
      void nxt;
    }
    const flipped = this.net.flipped;
    const list = this.D.N.signals.filter((s) => flipped.has(s.edge));
    for (const s of list) {
      const E = this.net.edges[s.edge], dir = -s.direction, along = E.length - s.s;     // edges are stored flipped
      const sg = { id: s.id, label: s.id, kind: "mast", edge: s.edge, dir, s: along, track: null, held: false, line: true, exportControlled: !!s.controlled, protects: s.protects ?? [], next: s.next_signal };
      this.signals.push(sg); this.ss.signals[sg.id] = { id: sg.id, controlled: false, protects: sg.protects, nextSignal: sg.next };
    }
  }
  _stations() {
    const out = {};
    for (const id of this.order) {
      const c = this.cps[id], st = c.station, isOld = ["OTT", "FF", "SF", "BRK"].includes(id);
      if (!st && !isOld) continue;
      const name = (st?.name ?? c.name).replace(" (model boundary)", "");
      out[id] = { id, name, waiting: 0, boarded: 0, alighted: 0, trainsServed: 0, last: null,
        staff: id === "OTT" ? null : [{ id: `${id}-agent`, role: "station", name: `${name} station agent`, task: "idle" }, { id: `${id}-plat`, role: "platform", name: `${name} platform attendant`, task: "idle" }] };
    }
    return out;
  }
  _aheadIndex(edgeId, d) {
    const E = this.net.edges[edgeId];
    if (this.sectionOf[edgeId] !== undefined) return this.sectionOf[edgeId] + (d > 0 ? 1 : 0);      // block between order[i] and order[i+1] (i grows towards Ottawa)
    if (E.line === "yard") return this.order.indexOf(this._yardCpOf(E));
    if (E.kind === "link") return this.order.indexOf("KGS.brockville") + (d > 0 ? 1 : 0) - 0;
    if (E.exported) return this.order.indexOf(E.cp ?? "UNI.union") + d;
    return super._aheadIndex(edgeId, d);
  }
  _isBlockEdge(e) {
    if (e.startsWith("OTT.APP.")) return true;
    const E = this.net.edges[e];
    return E.exported ? (E.kind === "block" || E.kind === "boundary" || E.line === "yard") : super._isBlockEdge(e);
  }
  _yardCpOf(E) { return (E.yard ? this.yardRec(E.yard)?.cp : this.D.yardGraph?.siteCp?.[E.site]) ?? "UNI.union"; }
  placeNameAt(edgeId) {
    const E = this.net.edges[edgeId]; if (!E) return null;
    if (E.line === "yard") { const y = E.yard ? this.yardRec(E.yard) : null; return y ? `${y.name}${E.role && E.role !== "lead" ? ` ${E.role} track` : " lead"}` : `yard spine (${E.site})`; }
    if (edgeId.startsWith("BND.")) { const b = this.N?.boundaries?.find((x) => x.edge === edgeId) ?? this.D.N.boundaries.find((x) => x.edge === edgeId); return `model boundary: ${b?.to ?? edgeId}`; }
    if (E.exported && E.cp && this.cps[E.cp]) return this.cps[E.cp].name;
    if (E.exported && this.sectionOf[edgeId] !== undefined) { const a = this.cps[this.order[this.sectionOf[edgeId]]], b = this.cps[this.order[this.sectionOf[edgeId] + 1]]; return `between ${a.name} and ${b.name}`; }
    return super.placeNameAt(edgeId);
  }

  // ------------------------------------------------------------------ placing sets
  _bindFleet(tr, set, n) {
    const f = this.nfleet; if (!f) return;
    let cid;
    if (set.service === "go") {
      const node = set.trips[0].startYard ? set.trips[0].yard : ({ "UNI.union": "go.don-yard", "KGS.oshawa": "go.whitby-layover-yard", "SAR.kitchener": "go.kitchener-shirley-layover" })[set.home] ?? "go.don-yard";
      cid = `GC-${set.id}`; let r = f.assemble(cid, node, { coaches: 9 });
      if (!r.ok) { const alt = [...new Set([...f.vehicles.values()].filter((v) => !v.consist && v.stock === "go" && v.loc.node).map((v) => v.loc.node))].find((nd) => f.assemble(cid, nd, { coaches: 9 }).ok); if (!alt) return; }
    } else cid = `TS-${String(n).padStart(2, "0")}`;
    tr.consistId = cid; f.enterNetwork(cid, tr.id);
    if (tr.yv?.done && tr.yv.track) f.settle(cid, tr.yv.yard, { track: tr.yv.track, trainId: tr.id, state: "stored", role: "stabling" });
  }
  _fleetTick() { const f = this.nfleet; if (!f) return; for (const tr of this.trains.values()) if (tr.consistId && tr.phase !== "gone") f.addDistance(tr.consistId, Math.abs(tr.v)); }
  fleetReport() { const f = this.nfleet; return { inventory: f.inventory(), audit: f.audit(), consists: [...f.consists.values()].map((c) => ({ id: c.id, stock: c.stock, loc: c.loc, trainId: c.trainId, vehicles: c.vehicles.length })) }; }
  _seedFleet() {
    this.nfleet = boot.fleet; let viaN = 0;
    const spots = [{ track: 2, kind: "platform" }, { track: 7, kind: "yard" }, { track: 6, kind: "yard" }, { track: 5, kind: "platform" }, { track: 4, kind: "platform" }];
    let o = 0; const used = {};
    for (const set of this.ros.sets) {
      const first = set.trips[0];
      let tr = null;
      if (set.home === "OTT") tr = this._spawnOttawa(set, first, spots[o++ % spots.length]);
      else if (first.startYard) tr = this._spawnInYard(set, first);
      else tr = this._spawnAtCp(set, first, used);
      if (!tr) { set.unplaced = true; continue; }
      tr.set = set; tr.tripIdx = 0; tr.line = true; tr.pax = 0;
      this._bindFleet(tr, set, set.service === "go" ? 0 : ++viaN);
    }
  }
  /** Stand a set on a free stabling track of its yard, nose to the dead end, ready for a morning release. */
  _spawnInYard(set, trip) {
    const y = this.yardRec(trip.yard); if (!y) return null;
    const track = y.tracks.find((t) => t.role === "stabling" && !this._yardBlocked(t.id, set.id)); if (!track) return null;
    const E = this.net.edges[track.id], tr = this.makeTrain({ id: set.id, label: trip.id, steps: [[track.id, 1]], s: E.length - 8, facing: 1, stock: set.service === "go" ? "go" : "via" });
    tr.ma = tr.s; tr.phase = "standing"; tr.stage = "line_idle"; tr.sim.setBrake(1); tr.line = true; tr.set = set; tr.tripIdx = 0;
    this._beginTrip(tr, trip); tr.waitUntil = trip.dep; tr.pax = 0; tr.yv = { yard: trip.yard, steps: [], i: 0, done: true, phase: "out", track: track.id, log: [], visitAt: 0 };
    this.emit("spawn", { train: tr.id, cp: trip.yard }); tr._yardHome = track;
    return tr;
  }
  /** Stand a set on a free platform track of a control point, facing the direction of its first trip. */
  _spawnAtCp(set, trip, used) {
    const info = this.cps[set.home]; if (!info?.platformTracks?.length) return null;
    const d = this.order.indexOf(trip.stops[1]?.cp ?? trip.dest) > this.order.indexOf(set.home) ? 1 : -1;
    const tracks = [...info.platformTracks, ...info.tracks.filter((t) => !info.platformTracks.includes(t))], n = (used[set.home] = (used[set.home] ?? 0) + 1) - 1;     // platform tracks first, then loops / sidings of the same place
    const tid = tracks.find((t, i) => i >= n % tracks.length && this._trackFree(t, set.id)) ?? tracks.find((t) => this._trackFree(t, set.id)); if (!tid) return null;
    const steps = this._trackPath(tid, d), tk = info.doc.tracks[tid], face = info.doc.faces.find((f) => f.track_id === tid);
    const tr = this.makeTrain({ id: set.id, label: trip.id, steps, s: 0, facing: d > 0 ? 1 : -1, stock: set.service === "go" ? "go" : "via" });
    const L = tr.L, sc = face ? (face.s0 + face.s1) / 2 : tk.length / 2, sFront = d > 0 ? sc + L / 2 : tk.length - (sc - L / 2);
    tr.sim.y[0] = d > 0 ? this._pathS(steps, tid, sc + L / 2) : sFront; tr.sim._refresh();
    tr.ma = tr.s; tr.phase = "standing"; tr.stage = "line_idle"; tr.sim.setBrake(1); tr.line = true;
    this._beginTrip(tr, trip); tr.waitUntil = trip.dep - 300; tr.pax = 0; this.emit("spawn", { train: tr.id, cp: set.home });
    return tr;
  }
}
Object.assign(NetWorld.prototype, shuntOps, yardOps, controlOps, lineOps, dispatchOps, mobilizeOps, tmsOps);
for (const mix of [opsOps, commandOps, bookingOps, radioOps, customOps]) for (const k of Object.keys(Object.getOwnPropertyDescriptors(mix))) Object.defineProperty(NetWorld.prototype, k, Object.getOwnPropertyDescriptor(mix, k));   // keeps the `ops` getter a getter

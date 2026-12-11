// RegionWorld: ONE persistent railway simulation for the whole Brockville - Smiths Falls - Ottawa line (110.6 km).
// It extends the Ottawa World (detailed station operations, interlocking, passengers, comms) with a line layer:
//   * the global graph (build.js) instead of the Ottawa-only network, so a train is one object from Brockville to Ottawa;
//   * a rolling movement-authority dispatcher for the single-track line with meets at the passing places (BRK, L0, SF, Dwyer Hill,
//     Richmond, FF) and a one-direction-at-a-time rule per stretch between passing places (deadlock-free by construction);
//   * timetable-driven service assignments (services.js): one set runs several trips in a row;
//   * station stops with a persistent passenger ledger and staff per station.
// Nothing about the view lives here: the simulation never learns which location the user is looking at.
import { doorPlan, glbDoorPlan, isRevenueTrip } from "../network/doorside.js";
import { World } from "../sim/world.js";
import { PathTrack, APP_PIECE } from "../sim/network.js";
import { KMH } from "../sim/geo.js";
import { buildRegionNetwork } from "./build.js";
import { tripsFrom, roster, fmtClock, DAY_START } from "./services.js";

const HOLD_TRIGGER_M = 3500;            // extend the movement authority when it is closer than this (ahead of the front)
const MIN_DWELL = 45;                    // s at a line station
const BOARD_GRACE_S = 30;                 // s after the passenger numbers are through that the doors wait for passengers still walking to them
const FLOW_PAX_PER_S = 1.1;              // boarding / alighting rate at the doors of a whole train (assumed)
const HOP_REACH = 8000;                  // m of authority granted at a time

export class RegionWorld extends World {
  /** `net` / `trips` let a larger network (network/world.js: Ottawa - Union - Sarnia) reuse this line layer on its own graph and timetable. */
  constructor({ RA, D, seed = 7, auto = true, dayIndex = 0, net = null, trips = null, fleetScenario = null, continuous = false } = {}) {
    const g = net ?? buildRegionNetwork(RA, D);
    super({ RA, seed, script: false, auto, net: g, fleetScenario, continuous });
    this.D = D; this.G = D.geometry; this.order = this.G.order; this.hopReach = HOP_REACH; this.nextId = 1;
    this._cp();
    this._stretches();
    this._lineSignals();
    this.trips = trips ?? tripsFrom(D.timetables[dayIndex]); this.ros = roster(this.trips);
    this.stations = this._stations();
    this.stats = { arrivals: 0, departures: 0, meets: 0, holdsForMeet: 0, delaySum: 0 };
    this.trips.forEach((x) => (x.state = "scheduled"));
    this._seedFleet();
  }

  // ------------------------------------------------------------------ static structure
  _cp() {
    const D = this.D, out = {};
    for (const id of this.order) {
      const c = this.G.cps[id], doc = D.cps[id] ?? null;
      const info = { id, name: c.name, kind: c.kind, s0: c.s0, length: c.length, idx: this.order.indexOf(id), doc, passing: !!doc, origin: c.origin, heading: c.heading };
      if (doc) {
        const main = doc.routes.filter((r) => Object.values(r.switch_positions).every((p) => p === "normal"))[0];
        info.main = main?.to_track ?? `${id}.T1`;
        info.tracks = Object.keys(doc.tracks);
        info.platformTracks = [...new Set(doc.faces.map((f) => `${id}.T${f.track}`))];
      }
      out[id] = info;
    }
    this.cps = out;
  }
  _stretches() {
    this.stretchOf = {}; this.stretchList = [];
    const pass = this.order.filter((c) => this.cps[c].passing);
    for (let i = 0; i + 1 < pass.length; i++) {
      const a = pass[i], b = pass[i + 1], id = `${a}>${b}`, edges = [];
      for (let k = this.cps[a].idx; k <= this.cps[b].idx; k++) {
        const cp = this.order[k];
        if (!this.cps[cp].passing) edges.push(`${cp}.T1`);
        if (k < this.cps[b].idx) edges.push(`SEC.${cp}-${this.order[k + 1]}`);
      }
      if (b === "OTT") edges.push(...this.net.appPieces);
      for (const e of edges) this.stretchOf[e] = id;
      this.stretchList.push({ id, a, b, edges });
    }
    this.passing = pass;
  }
  _lineSignals() {
    const b = this.D.blockSignals.signals, by = { 1: [], [-1]: [] };
    for (const s of b) by[s.direction].push(s);
    for (const dir of [1, -1]) by[dir].sort((x, y) => (x.chainage - y.chainage) * dir);
    const mk = (s, dir, i, list) => {
      const edge = s.edge, E = this.net.edges[edge], sec = this._nextEdgeFrom(edge, dir);
      return { id: s.id, label: s.id, kind: "mast", edge, dir, s: dir > 0 ? s.edge_s : E.length - s.edge_s, track: null, held: false, line: true, protects: sec ? [sec] : [], next: null };
    };
    for (const dir of [1, -1]) {
      const list = by[dir].map((s, i) => mk(s, dir, i)); list.forEach((sg, i) => (sg.next = list[i + 1]?.id ?? null));
      for (const sg of list) { this.signals.push(sg); this.ss.signals[sg.id] = { id: sg.id, controlled: false, protects: sg.protects, nextSignal: sg.next }; }
    }
  }
  _nextEdgeFrom(edge, dir) {                     // the section after a block window in the direction of travel (for signal protection)
    const E = this.net.edges[edge], n = dir > 0 ? E.end_node : E.start_node;
    return this.net.endsAt(n).map((r) => r[0]).find((e) => e !== edge && this.net.edges[e].kind === "section") ?? null;
  }
  _stations() {
    const out = {};
    for (const id of ["OTT", "FF", "SF", "BRK"]) {
      const c = this.cps[id];
      out[id] = { id, name: c.name.replace(" (model boundary)", ""), waiting: 0, boarded: 0, alighted: 0, trainsServed: 0, last: null,
        staff: id === "OTT" ? null : [{ id: `${id}-agent`, role: "station", name: `${c.name.replace(" (model boundary)", "")} station agent`, task: "idle" }, { id: `${id}-plat`, role: "platform", name: `${id} platform attendant`, task: "idle" }] };
    }
    return out;
  }
  /** Name of the place a point is at (for message tags and the navigation list): nearest control point by chainage. */
  placeNameAt(edgeId) {
    const e = this.net.edges[edgeId]; if (!e) return null;
    if (e.cp && this.cps[e.cp]?.passing) return this.cps[e.cp].name.replace(" (model boundary)", "");
    const idx = e.kind === "section" ? this.order.indexOf(edgeId.slice(4).split("-")[0]) : e.cp ? this.order.indexOf(e.cp) : 0;
    const pass = this.passing.map((c) => this.cps[c]), here = this.cps[this.order[idx]];
    const near = pass.reduce((a, b) => (Math.abs(b.idx - idx) < Math.abs(a.idx - idx) ? b : a));
    return `near ${near.name.replace(" (model boundary)", "")}`;
  }
  tagMessage(m) {
    if (m.where || !m.train) return;
    const tr = [...this.trains.values()].find((t) => t.label === m.train || t.id === m.train);
    if (!tr || tr.phase === "gone") return;
    const [, st] = this._frontEdge(tr); m.where = this.placeNameAt(st[0]); m.trainId = tr.id;
  }

  // ------------------------------------------------------------------ fleet and services
  _seedFleet() {
    // initial positions: S1 stands at an Ottawa platform for the 04:56 departure; the other Ottawa sets are stabled in the yard / on far platforms.
    const spots = [{ track: 2, kind: "platform" }, { track: 7, kind: "yard" }, { track: 6, kind: "yard" }, { track: 5, kind: "platform" }, { track: 4, kind: "platform" }];
    let o = 0;
    for (const set of this.ros.sets) {
      const first = set.trips[0];
      const tr = set.home === "OTT" ? this._spawnOttawa(set, first, spots[o++ % spots.length]) : this._spawnBrockville(set, first);
      if (!tr) throw new Error(`could not place set ${set.id} at ${set.home}`);
      tr.set = set; tr.tripIdx = 0; tr.line = true; tr.pax = 0;
    }
  }
  _spawnOttawa(set, trip, spot) {
    const r = this.spawnStabled({ track: spot.track, facing: 1, label: set.id, plan: this._planFor(trip, "service") });
    if (!r.ok) return null;
    const tr = r.train; tr.label = trip.id; this._beginTrip(tr, trip);
    if (spot.kind === "yard") { tr.job = "prepare"; tr.readyAt = Math.max(60, trip.dep - 1500); }
    else { tr.job = "service"; tr.readyAt = trip.dep; }
    tr.stage = "stabled"; return tr;
  }
  _spawnBrockville(set, trip) {
    const info = this.cps.BRK, tracks = info.platformTracks, tid = tracks[this.ros.sets.indexOf(set) % tracks.length] ?? tracks[0];
    const want = this._berth(tid, -1, 0.5, "BRK"); if (!want) return null;
    const steps = this._trackPath(tid, +1);
    const tr = this.makeTrain({ id: set.id, label: trip.id, steps, s: 0, facing: 1 });
    // the set stands on the track with its front at the east berth (facing east: ready to leave towards Ottawa)
    const L = tr.L, face = info.doc.faces.find((f) => `BRK.T${f.track}` === tid), sc = (face.s0 + face.s1) / 2, sFront = sc + L / 2;
    tr.sim.y[0] = this._pathS(steps, tid, sFront); tr.sim._refresh();
    tr.ma = tr.s; tr.phase = "standing"; tr.stage = "line_idle"; tr.sim.setBrake(1); tr.line = true;
    this._beginTrip(tr, trip); tr.waitUntil = trip.dep - 300; tr.pax = 0; this.emit("spawn", { train: tr.id, cp: "BRK" });
    return tr;
  }
  _cpOfTrack(tid) { return tid.split(".")[0]; }
  _trackPath(tid, dir) { const es = this.D.cps[this._cpOfTrack(tid)].tracks[tid].edges.map((p) => p.edge); return dir > 0 ? es.map((e) => [e, 1]) : [...es].reverse().map((e) => [e, -1]); }
  _pathS(steps, tid, sTrack) {                    // path chainage of track chainage sTrack on a (+1) track path
    let off = 0;
    for (const [e] of steps) { const E = this.net.edges[e]; if (E.trackS && sTrack >= E.trackS[0] - 1e-6 && sTrack <= E.trackS[1] + 1e-6) return off + (sTrack - E.trackS[0]); off += E.length; }
    return off;
  }
  _planFor(trip, kind, next = null) {
    const first = trip.stops[0], last = trip.stops[trip.stops.length - 1];
    return { kind, board: first.board, alight: last.alight, dwell: 230, prepare: 420, trip: trip.id };
  }
  _beginTrip(tr, trip) {
    tr.label = trip.id; tr.trip = trip; trip.state = "assigned"; tr.notBefore = trip.dep; tr.stopIdx = 0; tr.pax = tr.pax ?? 0;
    tr.plan = tr.plan ?? this._planFor(trip, "service");
    tr.plan.board = trip.stops[0].board;
  }
  nextTrip(tr) { return tr.set?.trips[tr.tripIdx + 1] ?? null; }

  // ------------------------------------------------------------------ line dispatch (1 Hz, called from World.dispatch)
  dispatch() {
    this._prio = [...this.trains.values()].filter((t) => t.phase !== "gone").sort((a, b) => (a.trip?.dep ?? 0) - (b.trip?.dep ?? 0) || a.id.localeCompare(b.id));
    for (const e of this.script) if (!e.done && this.t >= e.t) { const r = e.fn(); if (r !== false) e.done = true; }
    this.comms.tick();
    for (const tr of this._prio) { this._trimRoute(tr); this._lineTick(tr); this._dispatchTrain(tr); }
    this._invariants(); this._watchdog();
  }
  _watchdog() {                                   // a train that has been stationary under a live trip for > 40 min without a reason is reported
    for (const tr of this.trains.values()) {
      if (tr.phase === "gone") continue;
      if (tr.moving || ["stabled", "line_idle", "at_stop", "line_stop", "wait_depart", "yard_work"].includes(tr.stage)) { tr.stillSince = this.t; continue; }
      tr.stillSince ??= this.t;
      if (this.t - tr.stillSince > 2400 && !tr.stallLogged) { tr.stallLogged = true; this.emit("STALL", { train: tr.id, stage: tr.stage, reasons: tr.lastReasons?.slice(0, 2) }); this.stalls = (this.stalls ?? 0) + 1; }
      if (tr.moving) tr.stallLogged = false;
    }
  }
  _dir(tr) { return this._frontEdge(tr)[1][1]; }
  _lineTick(tr) {
    switch (tr.stage) {
      case "line_idle": if (this.t >= (tr.waitUntil ?? 0) && !tr.holdDep) this._startLeg(tr); break;
      case "line_stop": this._lineStop(tr); break;
      case "line_hold": if (this.t >= (tr.nextTry ?? 0)) { tr.nextTry = this.t + 5; this._startLeg(tr, true); } break;
      case "moving": case "wait_route":
        if (tr.lineLeg) this._extend(tr);
        if (tr.want?.type === "home" && this._appCoord(tr) < APP_PIECE * 9 + 1) { tr.stage = "approach"; tr.homeRequested = true; tr.lineLeg = false; }
        break;
    }
  }
  /** Rolling authority: when the granted authority runs short of the horizon, re-plan the leg and ask for more. */
  _extend(tr) {
    if (!tr.hopId && !tr.maHold) {                   // a leg whose first request was refused: ask again (it used to wait for ever)
      if (tr.stage === "wait_route" && this.t >= (tr.nextTry ?? 0)) { tr.nextTry = this.t + 5; this._startLeg(tr, true); }
      return;
    }
    const gap = tr.ma - tr.s, trig = Math.max(HOLD_TRIGGER_M, tr.v * tr.v / (2 * this.brakePlan) * 2.2 + 600);
    if (!(tr.maHold || !tr.hopId) || gap > trig || this.t < (tr.nextTry ?? 0)) return;
    tr.nextTry = this.t + 2;
    const want = this._planLeg(tr);
    if (!want) { tr.lastReasons = [this._noPlanWhy?.(tr) ?? "no destination ahead in the direction of travel"]; return; }
    tr.want = want;
    const r = this.requestHop(tr, want, true);
    if (r.granted) { tr.stage = "moving"; tr.stoppedWaitingSince = 0; tr.delayReported = false; } else this._maybeDelay(tr, r.reasons);
  }
  _startLeg(tr, retry = false) {
    const want = this._planLeg(tr); if (!want) { if (tr.stage === "line_stop") { tr.lastReasons = []; return; } tr.lastReasons = [tr.stage === "line_hold" && tr.holdWhy ? tr.holdWhy : this._noPlanWhy?.(tr) ?? "no destination ahead in the direction of travel"]; return; }
    tr.want = want; tr.lineLeg = true;
    if (!retry) { tr.legStart = this.t; tr.stoppedWaitingSince = 0; if (tr.trip && tr.trip.state !== "complete") tr.trip.state = "running"; }
    const r = this.requestHop(tr, want, true);
    if (r.granted) { tr.stage = "moving"; tr.phase = "moving"; tr.delayReported = false; tr.sim.setBrake(0); this._afterHop(tr); }
    else { tr.stage = tr.stage === "line_hold" ? "line_hold" : "wait_route"; this._maybeDelay(tr, r.reasons); }
  }

  // ------------------------------------------------------------------ planning
  /** Where is a point of the graph in the order of control points: index just ahead (in the direction d) of an edge. */
  _aheadIndex(edgeId, d) {
    const E = this.net.edges[edgeId];
    if (E.kind === "section") return this.order.indexOf(edgeId.slice(4).split("-")[0]) + (d > 0 ? 1 : 0);
    if (E.kind === "approach") return this.order.indexOf("B32") + (d > 0 ? 1 : 0);
    return this.order.indexOf(E.cp) + d;
  }
  /** Direction currently held by other trains on a stretch (covering it or holding a route into it): Map(trainId -> dir). */
  stretchUse(stretchId, exceptId) { const m = new Map(); for (const [id, u] of this.stretchUseEx(stretchId, exceptId)) m.set(id, u.d); return m; }
  /** As stretchUse, plus each train's lead position along the stretch (edge index; the index grows towards Ottawa): Map(id -> {d, lead}). */
  stretchUseEx(stretchId, exceptId) {
    const use = new Map(), st = this.stretchList.find((s) => s.id === stretchId), pos = (st._pos ??= new Map(st.edges.map((e, i) => [e, i])));
    const note = (o, e, d) => { const i = pos.get(e); const u = use.get(o.id) ?? { d, lead: d > 0 ? -1 : 1e9 }; u.d = d; u.lead = d > 0 ? Math.max(u.lead, i) : Math.min(u.lead, i); use.set(o.id, u); };
    for (const o of this.trains.values()) {
      if (o.id === exceptId || o.phase === "gone") continue;
      const cov = o.coverage();
      for (const [e, d] of o.steps) if (pos.has(e) && (cov.has(e) || this._inRoute(o, e))) note(o, e, d);
      const r = o.hopId && this.il.routes[o.hopId];
      if (r && this.il.active[o.hopId]) for (const [e, d] of r.path) if (pos.has(e)) note(o, e, d);
    }
    return use;
  }
  /** Lead position of a train that is already inside a stretch (null when it is not on it). */
  _leadIn(st, tr) {
    const pos = (st._pos ??= new Map(st.edges.map((e, i) => [e, i]))); let lead = null;
    for (const [e, d] of tr.steps) { const i = pos.get(e); if (i === undefined || !tr.coverage().has(e)) continue; lead = lead === null ? i : d > 0 ? Math.max(lead, i) : Math.min(lead, i); }
    return lead;
  }
  _inRoute(o, e) { const r = o.hopId && this.il.active[o.hopId] && this.il.routes[o.hopId]; return !!r && r.edges.has(e); }
  /** Route check used by World._tryRoute: single-track stretches carry one direction of traffic at a time. */
  extraRouteCheck(tr, path) {
    const seen = new Set();
    for (const [e, d] of path) {
      const sid = this.stretchOf[e]; if (!sid || seen.has(sid)) continue; seen.add(sid);
      const st = this.stretchList.find((x) => x.id === sid), mine = this._leadIn(st, tr), rLead = mine ?? (d > 0 ? -1 : 1e9);
      // only trains that FACE each other conflict: one that is already past, or moving away from, the requester does not
      for (const [oid, u] of this.stretchUseEx(sid, tr.id)) if (u.d !== d && (d > 0 ? u.lead >= rLead : u.lead <= rLead)) return `${sid.replace(">", "–")} is single track and in use by ${this.trains.get(oid).label} running the other way`;
    }
    return null;
  }
  _stretchAfter(cp, d) { return this.stretchList.find((s) => (d > 0 ? s.a === cp : s.b === cp)) ?? null; }
  _planLeg(tr) {
    const [, st] = this._frontEdge(tr), d = st[1];
    if (tr.stage === "line_hold" && tr.want?.purpose === "hold" && !tr.holdReleased) { /* re-evaluated below */ }
    for (let k = this._aheadIndex(st[0], d); k >= 0 && k < this.order.length; k += d) {
      const cp = this.order[k], info = this.cps[cp];
      if (!(info.decision ?? info.passing)) continue;
      const disp = this._disposition(tr, info, d);
      if (disp.kind === "pass") continue;
      return disp.want;
    }
    return null;
  }
  /** What the train does at the next passing place: stop (call / terminal), home (Ottawa), hold for a meet, or run through. */
  _disposition(tr, info, d) {
    const cp = info.id, trip = tr.trip;
    if (cp === "OTT" && d > 0) return { kind: "home", want: { type: "home", purpose: "home", cp } };
    const isStop = trip && (trip.dest === cp && d === (trip.dest === "OTT" ? 1 : -1) || trip.stops.slice(tr.stopIdx + 1).some((s) => s.cp === cp));
    if (isStop && trip.dest === cp && tr.stage === "line_hold" && tr.want?.purpose === "hold" && !info.platformTracks.some((t) => this._trackFree(t, tr.id))) return { kind: "hold", want: tr.want };   // keep waiting where it stands
    if (this.holdForBusyStop && isStop && info.platformTracks.length && !info.platformTracks.some((t) => this._trackFree(t, tr.id))) {
      // every platform track of this stop is taken: wait on a free non-platform track of the CP (never in the single-track stretch, where
      // it would block the train that has to leave the platform - the meet deadlock a multi-day run found at Stratford), else queue as before
      if (tr.stage === "line_hold" && tr.want?.purpose === "hold" && tr.want.cp === cp) return { kind: "hold", want: tr.want };     // keep waiting where it stands
      const w = this._holdWant(tr, info, d); if (w) return { kind: "hold", want: w };
    }
    if (isStop) { const w = this._stopWant(tr, info, d); if (w) return { kind: "stop", want: w }; }
    if (trip && trip.dest === cp && isStop) {                    // never run through its own destination: wait for a track there (it used to carry on past the terminus)
      const w = (tr.stage === "line_hold" && tr.want?.cp === cp ? tr.want : null) ?? this._holdWant(tr, info, d, true);
      tr.holdWhy = `waiting to enter ${info.name}: no track there can take the train now`;
      if (w) return { kind: "hold", want: w };
      return { kind: "stop", want: tr.want?.cp === cp ? tr.want : this._stopWant(tr, { ...info, platformTracks: info.tracks }, d) ?? tr.want };
    }
    if (!info.doc || !this._stretchAfter(cp, d)) return { kind: "pass" };
    const st = this._stretchAfter(cp, d);
    // terminal capacity: never let a train into a single-track stretch whose far end has no free platform track for it (otherwise it
    // blocks the stretch while the sets it needs to wait for cannot leave - a deadlock found by the 24 h regression)
    let ni = this.order.indexOf(cp) + d; while (this.order[ni] && !this.cps[this.order[ni]].passing) ni += d;
    const next = this.order[ni], term = trip && next && trip.dest === next && this.cps[next]?.doc;
    if (term && !this.cps[next].platformTracks.some((t) => this._trackFree(t, tr.id))) { const w = this._holdWant(tr, info, d); if (w) return { kind: "hold", want: w }; }
    // downstream room: never enter a single-track stretch unless the passing place at its far end will have a track for this train, counting the
    // trains already in the stretch heading the same way (otherwise it meets trains waiting there to come the other way and nobody can move)
    if (this.downstreamRoom && next && this.cps[next]?.doc && !this._leadIn(st, tr) && tr.stage !== "moving") {
      const far = this.cps[next], free = far.tracks.filter((t) => this._trackFree(t, tr.id)).length;
      // every train already committed to arriving there: in this stretch heading the same way, and in the stretch beyond it coming towards it
      const beyond = this._stretchAfter(next, d), committed = new Set();
      for (const [id, u] of this.stretchUseEx(st.id, tr.id)) if (u.d === d) committed.add(id);
      if (beyond) for (const [id, u] of this.stretchUseEx(beyond.id, tr.id)) if (u.d === -d) committed.add(id);
      for (const id of [...committed]) { const o = this.trains.get(id); if (o?.want?.cp === next && o.want.track && !this._trackFree(o.want.track, tr.id)) committed.delete(id); }   // already holds its track there (counted in free)
      const ahead = committed.size;
      if (free - ahead < 1) {
        const w = (tr.stage === "line_hold" && tr.want?.purpose === "hold" && tr.want.cp === cp ? tr.want : null) ?? this._holdWant(tr, info, d) ?? (this.holdOnMain ? this._holdWant(tr, info, d, true) : null);
        if (w) { tr.holdWhy = `waiting at ${info.name}: no free track at ${far.name} beyond the single-track section (${free} free, ${ahead} already heading there)`; return { kind: "hold", want: w }; }
      }
    }
    if (this.stretchUse(st.id, tr.id).size && [...this.stretchUse(st.id, tr.id).values()].some((x) => x !== d)) {
      // meet: wait in the loop; with every loop taken wait on the main track of this place rather than block the stretch behind us (the Breslau deadlock of the high-frequency run)
      const w = this._holdWant(tr, info, d) ?? (this.holdOnMain ? this._holdWant(tr, info, d, true) : null); if (w) return { kind: "hold", want: w };
    }
    return { kind: "pass" };
  }
  _trackFree(tid, exceptId) {
    const doc = this.D.cps[this._cpOfTrack(tid)], edges = new Set(doc.tracks[tid].edges.map((p) => p.edge));
    for (const o of this.trains.values()) {
      if (o.id === exceptId || o.phase === "gone") continue;
      if ([...o.coverage()].some((e) => edges.has(e))) return false;
      if (o.want?.cp === this._cpOfTrack(tid) && o.want.track === tid) return false;
      const r = o.hopId && this.il.active[o.hopId] && this.il.routes[o.hopId]; if (r && [...r.edges].some((e) => edges.has(e))) return false;
    }
    return true;
  }
  /** (edge, local) of a front position sf on track tid for travel direction d; null when sf falls outside the track's pieces. */
  _berth(tid, d, fraction, cp, sFront = null, L = 151.3) {
    const doc = this.D.cps[cp], tk = doc.tracks[tid];
    const sf = sFront ?? (tk.length * fraction + d * L / 2);
    const piece = tk.edges.find((p) => sf >= p.s0 - 1e-6 && sf <= p.s1 + 1e-6); if (!piece) return null;
    return { edge: piece.edge, local: d > 0 ? sf - piece.s0 : piece.s1 - sf, sf };
  }
  _stopWant(tr, info, d) {
    const cp = info.id, doc = info.doc, L = tr.L;
    const opposed = (() => { for (const sid of [this._stretchAfter(cp, 1), this._stretchAfter(cp, -1)]) if (sid && [...this.stretchUse(sid.id, tr.id).values()].some((x) => x !== d)) return true; return false; })();
    const cand = info.platformTracks.slice().sort((a, b) => ((a === info.main) - (b === info.main)) * (opposed ? 1 : -1));   // opposed traffic: leave the main track free
    const tid = cand.find((t) => this._trackFree(t, tr.id)) ?? cand[0];
    const face = doc.faces.find((f) => `${cp}.T${f.track}` === tid), sc = (face.s0 + face.s1) / 2, sf = sc + d * L / 2;
    const b = this._berth(tid, d, 0, cp, sf, L); if (!b) return null;
    return { type: "cpberth", purpose: "stop", cp, track: tid, edge: b.edge, dir: d, local: b.local };
  }
  _holdWant(tr, info, d, allowMain = false) {
    const cp = info.id, cand = allowMain ? [...info.tracks.filter((t) => t !== info.main), info.main] : info.tracks.filter((t) => t !== info.main);
    const tid = cand.find((t) => this._trackFree(t, tr.id)); if (!tid) return null;
    const b = this._berth(tid, d, 0.5, cp, null, this.trainLengthBerth ? tr.L : 151.3); if (!b) return null;
    return { type: "cpberth", purpose: "hold", cp, track: tid, edge: b.edge, dir: d, local: b.local };
  }

  // ------------------------------------------------------------------ arrival, stops, hand-over with the Ottawa station logic
  _isBlockEdge(e) {
    if (e.startsWith("OTT.APP.")) return true;
    const E = this.net.edges[e];
    if (!["section", "block"].includes(E.kind)) return false;
    return !(this.cps[E.start_node.split(".")[0]]?.passing || this.cps[E.end_node.split(".")[0]]?.passing);     // never stop just outside a passing place
  }
  _onArrive(tr, goal) {
    if (goal.type !== "cpberth") { super._onArrive(tr, goal); return this._onArriveOttawa(tr); }
    tr.phase = "standing"; tr.lineLeg = false;
    if (goal.purpose === "hold") { tr.stage = "line_hold"; tr.nextTry = this.t + 5; tr.holdSince = this.t; this.stats.holdsForMeet++; this.emit("hold", { train: tr.id, cp: goal.cp, why: tr.holdWhy ?? null }); return; }
    this._enterLineStop(tr, goal);
  }
  _enterLineStop(tr, goal) {
    const st = this.stations[goal.cp], trip = tr.trip, call = trip.stops.find((s) => s.cp === goal.cp);
    tr.stage = "line_stop"; tr.stopT = this.t; tr.stopCp = goal.cp; tr.stopTrack = goal.track; tr.doorsOpened = false; tr.closed = false; tr.flow = null; tr.flowDoneAt = null; tr.riders = null; tr.doorPlan = null;
    tr.terminal = trip.dest === goal.cp;
    this.stats.arrivals++;
    if (call?.arr != null) { tr.lateS = this.t - call.arr; this.stats.delaySum += Math.max(0, tr.lateS); }
    this.comms.say("operator", `${tr.label} (driver)`, `${tr.label} stopped at ${st?.name ?? goal.cp}${goal.track ? `, track ${goal.track.split(".T")[1]}` : ""}.`, { train: tr.label });
  }
  /** Platform-side door plan at a line station (null where the station carries no platform geometry: legacy all-door behaviour). */
  _doorPlanAt(tr) {
    const env = this.D.stationEnv, rec = env?.stations?.[env?.byCp?.[tr.stopCp]];
    if (!rec || typeof tr.stopTrack !== "string") return null;
    if (rec.visual === "glb") return glbDoorPlan({ net: this.net, rec, trackKey: tr.stopTrack, poses: tr.carPoses(), cars: tr.cars });
    return doorPlan({ F: this.net.frame, rec, trackKey: tr.stopTrack, poses: tr.carPoses(), cars: tr.cars });
  }
  _doorMaskFor(tr) {
    if (typeof tr.stopTrack !== "string") return super._doorMaskFor(tr);
    const plan = this._doorPlanAt(tr); tr.doorPlan = plan; return plan?.mask ?? null;
  }
  _lineStop(tr) {
    const st = this.stations[tr.stopCp], trip = tr.trip, i = trip.stops.findIndex((s) => s.cp === tr.stopCp), call = trip.stops[i];
    const age = this.t - tr.stopT;
    if (!isRevenueTrip(trip)) {                              // positioning / yard / staging: stops are not passenger stops, doors stay shut, nobody boards
      if (!tr.flow) tr.flow = { alight: 0, board: 0, total: 0, done: 0, nonRevenue: true };
      tr.doorsOpened = true; tr.closed = true;
      const dep = call?.dep, ready = this.t >= (dep ?? 0) - 25 && !tr.holdDep && age >= MIN_DWELL - 5;
      if (ready || tr.terminal) { tr.stage = "line_depart"; tr.closeAt = this.t; }
      return;
    }
    if (!tr.doorsOpened && age >= 5) {
      if (!this._setDoors(tr, true)) return;
      tr.doorsOpened = true; tr.openedAt = this.t;
      const alight = Math.min(tr.pax, call.alight), board = Math.min(call.board, Math.max(st.waiting + call.board, 0));
      tr.flow = { alight, board, total: alight + board, done: 0 };
    }
    if (tr.doorsOpened && !tr.closed && tr.flow) {
      const want = Math.min(tr.flow.total, Math.floor((this.t - tr.openedAt) * FLOW_PAX_PER_S));
      if (want > tr.flow.done) {
        const dn = want - tr.flow.done, a0 = Math.min(dn, Math.max(0, tr.flow.alight - Math.min(tr.flow.done, tr.flow.alight)));
        tr.pax = Math.max(0, tr.pax - a0); st.alighted += a0; const b = dn - a0; tr.pax += b; st.boarded += b; tr.flow.done = want;
      }
      const flowNumbers = tr.flow.done >= tr.flow.total; if (flowNumbers) tr.flowDoneAt ??= this.t;
      // boarding is complete when the numbers are through AND the passengers queued at the open doors have actually boarded (bounded: nobody holds a train for ever)
      const flowDone = flowNumbers && (!this.riders || this.riders.settled(tr) || this.t - tr.flowDoneAt > BOARD_GRACE_S), dep = call.dep, minOpen = this.t - tr.openedAt >= MIN_DWELL - 5;
      if (flowDone && minOpen && !tr.terminal) {
        const ready = this.t >= (dep ?? 0) - 25 && !tr.holdDep;
        if (ready) { this._setDoors(tr, false); tr.stage = "line_depart"; tr.closeAt = this.t; st.trainsServed++; st.last = { train: tr.label, t: this.t, boarded: tr.flow.board, alighted: tr.flow.alight }; this._stationSay(tr, st, call); }
      } else if (flowDone && tr.terminal && minOpen) { this._setDoors(tr, false); tr.stage = "line_depart"; tr.closeAt = this.t; st.trainsServed++; this._stationSay(tr, st, call); }
    }
  }
  _stationSay(tr, st, call) {
    this.comms.say("station", `${st.name} station agent`, `${tr.label}: ${tr.flow.alight} alighted, ${tr.flow.board} boarded${tr.lateS > 90 ? `, ${Math.round(tr.lateS / 60)} min late` : ""}.`, { train: tr.label });
  }
  _dispatchTrain(tr) {
    if (tr.lineLeg && (tr.stage === "moving" || tr.stage === "wait_route")) return;           // the line layer owns the authority of a train on the line
    if (tr.stage === "line_depart" && tr.doorP.every((p) => p <= 0.001) && this.t - tr.closeAt >= 6) {
      if (tr.terminal) this._terminate(tr);
      else { tr.stopIdx = tr.trip.stops.findIndex((s) => s.cp === tr.stopCp); this.stats.departures++; this._startLeg(tr); }
      return;
    }
    super._dispatchTrain(tr);
  }
  _needTurn(tr, next) {
    const here = this.order.indexOf(tr.stopCp), to = this.order.indexOf(next.stops[1]?.cp ?? next.dest);
    if (here < 0 || to < 0 || to === here) return true;
    return this._dir(tr) !== (to > here ? 1 : -1);
  }
  /** The trip has reached its last stop: the set is free for its next assignment. */
  _terminate(tr) {
    const trip = tr.trip; trip.state = "complete"; tr.pax = 0;
    const next = this.nextTrip(tr);
    this.comms.say("operator", `${tr.label} (driver)`, `${tr.label} terminated at ${this.stations[tr.stopCp]?.name ?? tr.stopCp}.${next ? ` Set ${tr.id} next works ${next.id} at ${fmtClock(next.dep)}.` : ""}`, { train: tr.label, kind: "complete" });
    if (!this.smartTurn || !next || this._needTurn(tr, next)) this.changeEnds(tr);        // network: a set that carries on in the direction it arrived does not reverse (Sarnia - Union - Ottawa)
    if (next) { tr.tripIdx++; this._beginTrip(tr, next); tr.plan = this._planFor(next, "service"); tr.waitUntil = next.dep - 300; tr.stage = "line_idle"; tr.want = null; tr.goal = null; }
    else { tr.stage = "line_idle"; tr.waitUntil = Infinity; }
  }
  /** Ottawa -> line: a set leaving Ottawa for Fallowfield continues on the line (it is NOT removed). */
  _departed(tr) {
    if (tr.visit) { tr.pax = tr.visit.stats().boarded; tr.visit.closeNow(); this.visits.delete(tr.id); tr.visit = null; }
    const trip = tr.trip; this.stats.departures++;
    this.comms.say("operator", `${tr.label} (driver)`, `${tr.label} departed Ottawa with ${tr.pax} aboard, proceeding to ${this.stations[trip.stops[1]?.cp]?.name ?? trip.dest}.`, { train: tr.label, kind: "complete" });
    tr.stage = "moving"; tr.leaving = false; tr.want = null; tr.goal = null; tr.maHold = true; tr.stopIdx = 0; tr.lineLeg = true; tr.target = undefined; tr.nextTry = 0;
    trip.state = "running";
  }
  /** Trips that arrive at Ottawa: the platform plan comes from the set's roster (turn round for a close next trip, else yard). */
  _planOttawaArrival(tr) {
    const next = this.nextTrip(tr), trip = tr.trip, arr = trip.arr ?? this.t;
    const close = next && next.origin === "OTT" && next.dep - arr < 55 * 60;
    tr.plan = { kind: close ? "turnaround" : "terminate", alight: tr.pax, board: close ? next.stops[0].board : 0, dwell: 200, prepare: 300, trip: trip.id };
    if (close) { tr.nextTripAtOtt = next; }
  }
  _onArriveOttawa(tr) {                          // after Ottawa's own logic parked the set in the yard: roster-driven readiness
    const next = this.nextTrip(tr);
    if (tr.stage === "stabled" && tr.job === "prepare" && !next) { tr.job = "stored"; tr.readyAt = Infinity; tr.waitUntil = Infinity; return; }   // no further trip on its roster: the set stays in the yard (it used to be sent out again)
    if (tr.stage === "stabled" && tr.job === "prepare" && next) { tr.readyAt = Math.max(this.t + 240, next.dep - 1500); tr.plan = this._planFor(next, "service"); tr.tripIdx++; this._beginTrip(tr, next); }
  }
}

// terminate / turnaround hand-over hooks around the inherited Ottawa logic
const _askPlatform = World.prototype._askPlatform;
RegionWorld.prototype._askPlatform = function (tr) {
  if (tr.line && tr.trip && tr.trip.dest === "OTT" && tr.trip.state === "running" && !tr.planned) { tr.planned = true; this._planOttawaArrival(tr); }
  return _askPlatform.call(this, tr);
};
const _askDepart = World.prototype._askDepart;
RegionWorld.prototype._askDepart = function (tr, why) {
  if (why === "stop" && tr.notBefore != null && this.t < tr.notBefore - 30 && !tr.plan?.kind?.startsWith("terminate")) { tr.nextAsk = tr.notBefore - 30; return; }
  return _askDepart.call(this, tr, why);
};
const _enterStop = World.prototype._enterStop;
RegionWorld.prototype._enterStop = function (tr, n) {
  if (tr.nextTripAtOtt && tr.plan?.kind === "turnaround") { const nx = tr.nextTripAtOtt; tr.nextTripAtOtt = null; tr.tripIdx++; this._beginTrip(tr, nx); tr.plan.kind = "turnaround"; tr.plan.alight = tr.plan.alight; }
  tr.planned = false;
  if (n <= 5 && tr.trip?.dest === "OTT" && tr.trip.state === "running" && !tr.nextTripAtOtt) tr.trip.state = "complete";      // a train from Brockville has reached its Ottawa platform
  if (tr.job === "prepare" && n <= 5) tr.job = null;       // the prepared set reached its platform: from here it departs for the line (the base logic would send it back to the neck)
  return _enterStop.call(this, tr, n);
};
const _onArriveBase = World.prototype._onArrive;

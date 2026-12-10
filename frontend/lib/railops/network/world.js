// NetWorld: the ONE simulation of the connected Ottawa - Brockville - Toronto Union - Sarnia network.
// It is the same engine as the Ottawa station world (sim/world.js: physics, interlocking, movement authority, doors, passengers, comms)
// through the same line layer RailOps already ran on Ottawa - Brockville (region/world.js), applied to one graph built from RailwayAssets'
// rail-network export (network/build.js). There is no second simulation engine: one World, one clock (`t`), one graph, one interlocking.
import { RegionWorld } from "../region/world.js";
import { APP_PIECE } from "../sim/network.js";
import { PathTrack } from "../sim/network.js";
import { buildNetNetwork } from "./build.js";
import { buildOrder, buildCps } from "./cps.js";
import { roster } from "../region/services.js";
import { viaScenario, goScenario } from "./services.js";
const defaultTrips = (days = 1) => [...viaScenario({ days }), ...goScenario({ days })].sort((a, b) => a.dep - b.dep);
import { listNetPlaces } from "./places.js";

function prepare({ RA, D, N, S }) {
  const order = buildOrder(N, D), netCps = buildCps(N, D, order), net = buildNetNetwork(RA, D, N, S);
  const geometry = { ...D.geometry, order, cps: { ...D.geometry.cps } }, cps = { ...D.cps };
  for (const c of Object.values(netCps)) {
    geometry.cps[c.id] = { name: c.name, kind: c.kind, s0: c.x0, length: c.length, origin: null, heading: c.heading, tracks: c.window.tracks };
    cps[c.id] = c.doc;
    for (const [eid, e] of Object.entries(c.doc.edges)) { const E = net.edges[eid]; E.trackS = e.track_s; E.track = e.track; }
  }
  // direction preference on double track (ASSUMED convention, see docs): track 1 carries traffic away from Ottawa, track 2 towards it
  net.costFn = (id, d) => {
    const E = net.edges[id], L = E.length + (net.occ?.has(id) ? 4e5 : 0);          // prefer a free parallel track over one another train is standing on
    if (!E.exported) return L;
    if (E.kind === "crossover") return L + 1500;
    if (!E.trackNo || E.trackNo > 2) return L;
    const w = E.cp ? net.N.windows.find((x) => x.id === E.cp) : null;
    if (w && w.tracks < 2) return L;
    const xo = E.kind === "crossover" ? 1500 : 0;                              // a crossover costs like 1.5 km of running: no zig-zagging between the tracks
    return (d > 0) === (E.trackNo === 2) ? L + xo : L * 1.5 + xo;                       // +1 = towards Ottawa
  };
  return { net, D: { ...D, geometry, cps, netCps, N, S } };
}

export class NetWorld extends RegionWorld {
  requestHop(tr, goal, quiet = false) { this.net.occ = this.occupiedExcluding(tr.id); try { return super.requestHop(tr, goal, quiet); } finally { this.net.occ = null; } }
  constructor({ RA, D, N, S, seed = 7, trips = null, auto = true, ...rest } = {}) {
    const p = prepare({ RA, D, N, S });
    super({ RA, D: p.D, seed, auto, net: p.net, trips: trips ?? defaultTrips(), ...rest });
    this.N = N; this.S = S; this.smartTurn = true; this.holdForBusyStop = true; this.trainLengthBerth = true;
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
          if (net.edges[`SEC.${cp}-${nb}`]) edges.push(`SEC.${cp}-${nb}`);          // existing corridor: one single-track section edge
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
    if (E.kind === "link") return this.order.indexOf("KGS.brockville") + (d > 0 ? 1 : 0) - 0;
    if (E.exported) return this.order.indexOf(E.cp ?? "UNI.union") + d;
    return super._aheadIndex(edgeId, d);
  }
  _isBlockEdge(e) {
    if (e.startsWith("OTT.APP.")) return true;
    const E = this.net.edges[e];
    return E.exported ? E.kind === "block" : super._isBlockEdge(e);
  }
  placeNameAt(edgeId) {
    const E = this.net.edges[edgeId]; if (!E) return null;
    if (E.exported && E.cp && this.cps[E.cp]) return this.cps[E.cp].name;
    if (E.exported && this.sectionOf[edgeId] !== undefined) { const a = this.cps[this.order[this.sectionOf[edgeId]]], b = this.cps[this.order[this.sectionOf[edgeId] + 1]]; return `between ${a.name} and ${b.name}`; }
    return super.placeNameAt(edgeId);
  }

  // ------------------------------------------------------------------ placing sets
  _seedFleet() {
    const spots = [{ track: 2, kind: "platform" }, { track: 7, kind: "yard" }, { track: 6, kind: "yard" }, { track: 5, kind: "platform" }, { track: 4, kind: "platform" }];
    let o = 0; const used = {};
    for (const set of this.ros.sets) {
      const first = set.trips[0];
      let tr = null;
      if (set.home === "OTT") tr = this._spawnOttawa(set, first, spots[o++ % spots.length]);
      else tr = this._spawnAtCp(set, first, used);
      if (!tr) { set.unplaced = true; continue; }
      tr.set = set; tr.tripIdx = 0; tr.line = true; tr.pax = 0;
    }
  }
  /** Stand a set on a free platform track of a control point, facing the direction of its first trip. */
  _spawnAtCp(set, trip, used) {
    const info = this.cps[set.home]; if (!info?.platformTracks?.length) return null;
    const d = this.order.indexOf(trip.stops[1]?.cp ?? trip.dest) > this.order.indexOf(set.home) ? 1 : -1;
    const tracks = info.platformTracks, n = (used[set.home] = (used[set.home] ?? 0) + 1) - 1;
    const tid = tracks.find((t, i) => i >= n % tracks.length && this._trackFree(t, set.id)) ?? tracks.find((t) => this._trackFree(t, set.id)); if (!tid) return null;
    const steps = this._trackPath(tid, d), tk = info.doc.tracks[tid], face = info.doc.faces.find((f) => f.track_id === tid);
    const tr = this.makeTrain({ id: set.id, label: trip.id, steps, s: 0, facing: d > 0 ? 1 : -1, stock: set.service === "go" ? "go" : "via" });
    const L = tr.L, sc = (face.s0 + face.s1) / 2, sFront = d > 0 ? sc + L / 2 : tk.length - (sc - L / 2);
    tr.sim.y[0] = d > 0 ? this._pathS(steps, tid, sc + L / 2) : sFront; tr.sim._refresh();
    tr.ma = tr.s; tr.phase = "standing"; tr.stage = "line_idle"; tr.sim.setBrake(1); tr.line = true;
    this._beginTrip(tr, trip); tr.waitUntil = trip.dep - 300; tr.pax = 0; this.emit("spawn", { train: tr.id, cp: set.home });
    return tr;
  }
}

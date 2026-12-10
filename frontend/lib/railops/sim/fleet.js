// RailOps persistent vehicle lifecycle.
//
// The Fleet is the authority for PHYSICAL identity: every locomotive, coach and cab car is a Vehicle with a permanent id, every
// formed consist is a Trainset with a permanent id, and neither ever disappears. Train numbers, service assignments and the
// simulation's own train ids (V1, V8 ...) are separate, transient things that point at trainsets:
//
//   Vehicle  --member of-->  Trainset  --runs-->  Assignment (train number, corridor, from, to)  --is driven by--> sim Train (world.js)
//
// A trainset is always in exactly one place: on a modelled network (the RailOps world), at a node of the scenario (a station or yard
// that is not modelled in 3D, e.g. Toronto Union), held at a network boundary waiting to enter, or in transit on a corridor between
// nodes. Leaving the modelled network is an explicit boundary crossing that keeps the set accounted for; nothing is deleted.
//
// The Fleet does not do physics or interlocking: the World feeds it measurements (distance, fuel, passengers, pose) and tells it
// what the dispatcher is doing; the Fleet records the state and enforces the lifecycle rules and conservation.
import { STATES, TRANSITIONS, SERVICEABLE_STATES, defaultScenario } from "./fleet-scenario.js";
export { STATES, TRANSITIONS, defaultScenario };
export { continuousScenario } from "./fleet-scenario.js";

const HIST_CAP = 400, LOG_CAP = 4000;
const pad = (n, w) => String(n).padStart(w, "0");
const ok = (extra = {}) => ({ ok: true, ...extra });
const no = (reason) => ({ ok: false, reason });

/** The default Venture consist (RailwayAssets' via-rail.venture-standard-6): locomotive, four coaches, cab car. */
export const VENTURE_TEMPLATE = [
  { kind: "loco", spec: "via-rail.siemens-scv42", label: "SCV-42" },
  { kind: "coach", spec: "via-rail.siemens-venture-coach", label: "coach-1" },
  { kind: "coach", spec: "via-rail.siemens-venture-coach", label: "coach-2" },
  { kind: "coach", spec: "via-rail.siemens-venture-coach", label: "coach-3" },
  { kind: "coach", spec: "via-rail.siemens-venture-coach", label: "coach-4" },
  { kind: "cab", spec: "via-rail.siemens-venture-cab-car", label: "cab-car" },
];
const PREFIX = { loco: "LOC", coach: "CAR", cab: "CAB" };

export class Fleet {
  /**
   * @param scenario  nodes / corridors / boundaries / fleet composition (see fleet-scenario.js)
   * @param template  consist template (default: Venture standard 6)
   * @param spec      { fuelCapacityKg } read from the RailwayAssets locomotive specification by the World (default 6954 kg)
   * @param now       () => simulated seconds
   */
  constructor({ scenario = defaultScenario(), template = VENTURE_TEMPLATE, spec = {}, now = () => 0, _empty = false } = {}) {
    this.scenario = scenario; this.template = template; this.now = now; this.t = now();
    this.fuelCapacityKg = spec.fuelCapacityKg ?? 6954;
    this.nodes = scenario.nodes; this.corridors = scenario.corridors;
    this.boundaries = Object.fromEntries(Object.entries(scenario.boundaries ?? {}).map(([id, b]) => [id, { id, ...b }]));
    this.vehicles = new Map(); this.trainsets = new Map(); this.assignments = new Map();
    this.log = []; this.listeners = new Set(); this.anomalies = [];
    this.seq = { assignment: 0, number: {}, vehicle: { loco: 0, coach: 0, cab: 0 } };
    this.planner = null;
    if (!_empty) this._build();
    this.expected = { trainsets: this.trainsets.size, vehicles: this.vehicles.size };
  }

  // ------------------------------------------------------------------------------------------------------------ construction
  _newVehicle(kind, tpl, loc) {
    const n = ++this.seq.vehicle[kind], id = `${PREFIX[kind]}-${pad(n, kind === "coach" ? 3 : 2)}`;
    const v = {
      id, kind, spec: tpl.spec, label: tpl.label, trainsetId: null, slot: null, loc: loc ?? null,
      odometerM: 0, fuelKg: kind === "loco" ? this.fuelCapacityKg * (this.scenario.fleet?.fuelStartFraction ?? 0.85) : null,
      fuelUsedKg: 0, engineWorkJ: 0, hotelJ: 0, occupancy: 0,
      mech: { condition: "serviceable", doorLocked: false, defects: [], lastServiceT: 0, lastServiceOdometerM: 0, services: 0 },
      lastPose: null, lastSeen: null, counters: { services: 0, turnarounds: 0, maintenance: 0 }, history: [],
    };
    this.vehicles.set(id, v); return v;
  }
  _build() {
    const sc = this.scenario.fleet; let index = 0;
    for (const grp of sc.homes) for (let k = 0; k < grp.count; k++) {
      const vs = this.template.map((tpl) => this._newVehicle(tpl.kind, tpl)), id = `TS-${pad(index + 1, 2)}`;
      const place = grp.place ?? "yard", loc = place === "modelled" ? { kind: "modelled", network: grp.node, trainId: null, place: "unplaced" } : { kind: "node", node: grp.node, place: place === "inbound" ? "station" : place };
      const state = grp.state ?? (place === "modelled" ? STATES.STORED : STATES.AWAITING_REASSIGNMENT);
      const ts = { id, index, vehicles: vs.map((v) => v.id), state, stateSince: this.t, loc, assignment: null, assignmentHistory: [], timers: {},
        homeNode: grp.node, pattern: this.scenario.patternOf ? this.scenario.patternOf(index) : "B", legIndex: 0, holdUntil: null, yardVisited: false, trainId: null, rendered: false, history: [], counters: { services: 0, turnarounds: 0, maintenance: 0, boundaryCrossings: 0 } };
      vs.forEach((v, slot) => { v.trainsetId = id; v.slot = slot; });
      this.trainsets.set(id, ts); index++;
      this._note(ts, "created", { node: grp.node, place });
    }
    for (const g of sc.spareCoaches ?? []) for (let k = 0; k < g.count; k++) {
      const tpl = this.template.find((x) => x.kind === "coach"), v = this._newVehicle("coach", tpl, { kind: "node", node: g.node, place: "yard" });
      this._vnote(v, "created", { node: g.node, spare: true });
    }
  }

  // ------------------------------------------------------------------------------------------------------------ small helpers
  get(id) { return this.trainsets.get(id) ?? null; }
  vehicle(id) { return this.vehicles.get(id) ?? null; }
  vehiclesOf(ts) { return ts.vehicles.map((id) => this.vehicles.get(id)); }
  trainsetOf(vehicleId) { const v = this.vehicles.get(vehicleId); return v?.trainsetId ? this.trainsets.get(v.trainsetId) : null; }
  list() { return [...this.trainsets.values()]; }
  byTrainId(trainId) { for (const ts of this.trainsets.values()) if (ts.trainId === trainId) return ts; return null; }
  on(fn) { this.listeners.add(fn); return () => this.listeners.delete(fn); }
  _emit(kind, data = {}) { const e = { t: this.now(), kind, ...data }; this.log.push(e); if (this.log.length > LOG_CAP) this.log.shift(); for (const f of this.listeners) f(e); return e; }
  _push(arr, e) { arr.push(e); if (arr.length > HIST_CAP) arr.shift(); }
  _note(ts, ev, data = {}) { const e = { t: this.now(), ev, ...data }; this._push(ts.history, e); for (const id of ts.vehicles) this._push(this.vehicles.get(id).history, { ...e, trainset: ts.id }); }
  _vnote(v, ev, data = {}) { this._push(v.history, { t: this.now(), ev, ...data }); }
  where(ts) { const l = ts.loc; return l.kind === "node" ? `${l.node}/${l.place}` : l.kind === "modelled" ? `${l.network}/modelled` : l.kind === "boundary" ? `${l.boundary}/boundary` : `${l.corridor}/transit`; }
  /** Does this trainset have a vehicle that blocks service? */
  defective(ts) { return this.vehiclesOf(ts).some((v) => v.mech.condition === "defective" || v.mech.condition === "in_maintenance"); }
  occupancy(ts) { return this.vehiclesOf(ts).reduce((a, v) => a + v.occupancy, 0); }
  distanceM(ts) { return Math.max(...this.vehiclesOf(ts).map((v) => v.odometerM)); }

  // ------------------------------------------------------------------------------------------------------------ lifecycle
  /** Validated lifecycle transition. `walk: true` takes the shortest legal path when the direct step is not allowed. */
  setState(tsId, state, why = "", { walk = false, timers = null } = {}) {
    const ts = this.trainsets.get(tsId); if (!ts) return no("no such trainset");
    if (!TRANSITIONS[state]) return no(`unknown state ${state}`);
    if (ts.state === state) { if (timers) ts.timers = { ...timers }; return ok({ state }); }
    if (!TRANSITIONS[ts.state].includes(state)) {
      if (!walk) return no(`${ts.state} -> ${state} is not a legal transition`);
      const path = this._path(ts.state, state); if (!path) return no(`no legal path ${ts.state} -> ${state}`);
      for (const s of path.slice(1, -1)) this._apply(ts, s, `${why} (via ${s})`, null);
    }
    this._apply(ts, state, why, timers); return ok({ state });
  }
  _path(from, to) {
    const q = [[from]], seen = new Set([from]);
    while (q.length) { const p = q.shift(), cur = p[p.length - 1]; if (cur === to) return p; for (const n of TRANSITIONS[cur]) if (!seen.has(n)) { seen.add(n); q.push([...p, n]); } }
    return null;
  }
  _apply(ts, state, why, timers) {
    const from = ts.state; ts.state = state; ts.stateSince = this.now(); ts.timers = timers ? { ...timers } : {};
    if (state === STATES.DEADHEADING || state === STATES.MAINTENANCE || state === STATES.STORED || state === STATES.OUT_OF_SERVICE) this._clearOccupancy(ts);
    if (state === STATES.TURNING_AROUND) { ts.counters.turnarounds++; for (const v of this.vehiclesOf(ts)) v.counters.turnarounds++; }
    this._note(ts, "state", { from, to: state, why, at: this.where(ts) });
    this._emit("state", { trainset: ts.id, from, to: state, why });
  }
  _clearOccupancy(ts) { for (const v of this.vehiclesOf(ts)) v.occupancy = 0; }

  // ------------------------------------------------------------------------------------------------------------ service assignments
  /** Assign a trainset to a (corridor, from, to) service. A train number is a label for the working, not an identity of the set. */
  assignService(tsId, spec) {
    const ts = this.trainsets.get(tsId); if (!ts) return no("no such trainset");
    if (ts.assignment) return no(`${ts.id} is already assigned to ${this.assignments.get(ts.assignment).trainNumber}`);
    if (!SERVICEABLE_STATES.has(ts.state)) return no(`${ts.id} is ${ts.state}`);
    if (this.defective(ts)) return no(`${ts.id} has a vehicle that is defective or in maintenance`);
    const { corridor, from, to, passengers = true } = spec, c = this.corridors[corridor];
    if (!c || !((c.a === from && c.b === to) || (c.b === from && c.a === to))) return no(`corridor ${corridor} does not connect ${from} and ${to}`);
    const here = ts.loc.kind === "node" ? ts.loc.node : ts.loc.kind === "modelled" ? ts.loc.network : null;
    if (here !== from) return no(`${ts.id} is at ${this.where(ts)}, not at ${from}`);
    const n = (this.seq.number[corridor] = (this.seq.number[corridor] ?? 100) + 1);
    const a = { id: `SVC-${pad(++this.seq.assignment, 5)}`, trainNumber: spec.trainNumber ?? `${corridor}-${n}`, corridor, from, to, passengers, load: passengers ? (spec.load ?? this.scenario.loads?.default ?? 60) : 0,
      status: "assigned", assignedT: this.now(), departedT: null, completedT: null, trainsetId: ts.id };
    this.assignments.set(a.id, a); ts.assignment = a.id;
    this._note(ts, "assigned", { assignment: a.id, trainNumber: a.trainNumber, corridor, from, to });
    this._emit("assign", { trainset: ts.id, assignment: a.id, trainNumber: a.trainNumber, corridor, from, to });
    if (spec.autoPrepare !== false && ts.loc.kind === "node" && (ts.state === STATES.STORED || ts.state === STATES.AWAITING_REASSIGNMENT)) {
      this.setState(ts.id, STATES.PREPARING, "preparing for assigned service", { timers: { prepareUntil: this.now() + (spec.prepareS ?? this.scenario.timing.prepareS) } });
    } else if (spec.autoPrepare !== false && ts.loc.kind === "node" && ts.state === STATES.TURNING_AROUND && !ts.timers.turnUntil) {
      ts.timers.turnUntil = this.now() + this.scenario.timing.turnaroundS;
    }
    return ok({ assignment: a });
  }
  cancelAssignment(tsId, why = "cancelled") {
    const ts = this.trainsets.get(tsId); if (!ts?.assignment) return no("no active assignment");
    const a = this.assignments.get(ts.assignment); if (a.status === "running") return no("the service is already running");
    a.status = "cancelled"; a.completedT = this.now(); ts.assignmentHistory.push(a.id); ts.assignment = null;
    this._note(ts, "assignment_cancelled", { assignment: a.id, why }); this._emit("assignment_cancelled", { trainset: ts.id, assignment: a.id, why });
    return ok();
  }
  /** The service has ended at its destination (called by the Fleet on arrival at an abstract node, or by the World at the platform). */
  serviceArrived(tsId, { disposition = "hold" } = {}) {
    const ts = this.trainsets.get(tsId); if (!ts) return no("no such trainset");
    const a = ts.assignment ? this.assignments.get(ts.assignment) : null;
    if (a) {
      a.status = "completed"; a.completedT = this.now(); ts.assignmentHistory.push(a.id); ts.assignment = null;
      ts.counters.services++; for (const v of this.vehiclesOf(ts)) v.counters.services++;
      this._note(ts, "service_completed", { assignment: a.id, trainNumber: a.trainNumber, at: this.where(ts), disposition });
      this._emit("service_completed", { trainset: ts.id, assignment: a.id, trainNumber: a.trainNumber, disposition });
    }
    return ok({ assignment: a });
  }

  // ------------------------------------------------------------------------------------------------------------ boundary crossings
  /** A set leaves the modelled network through a boundary; it stays accounted for, in transit, until it reaches the far node. */
  leaveNetwork(tsId, boundaryId, { why = "departed", towards = null } = {}) {
    const ts = this.trainsets.get(tsId), b = this.boundaries[boundaryId];
    if (!ts) return no("no such trainset"); if (!b) return no(`unknown boundary ${boundaryId}`);
    if (ts.loc.kind !== "modelled") return no(`${ts.id} is not on a modelled network`);
    const cor = this.corridors[b.corridor], dest = towards ?? (cor.a === b.node ? cor.b : cor.a), runS = cor.runS;
    if (!ts.assignment) { const r = this.assignService(ts.id, { corridor: b.corridor, from: b.node, to: dest, passengers: this.occupancy(ts) > 0, autoPrepare: false }); if (!r.ok) return r; }
    const asg = this.assignments.get(ts.assignment);
    if (![STATES.IN_SERVICE, STATES.DEADHEADING].includes(ts.state)) this.setState(ts.id, asg.passengers ? STATES.IN_SERVICE : STATES.DEADHEADING, "departed the modelled network", { walk: true });
    const a = this.assignments.get(ts.assignment); a.status = "running"; a.departedT = this.now();
    const was = ts.loc; ts.loc = { kind: "transit", corridor: b.corridor, from: b.node, to: dest, boundary: b.id, departT: this.now(), arriveT: this.now() + runS };
    ts.trainId = null; ts.counters.boundaryCrossings++;
    this._note(ts, "left_network", { boundary: b.id, to: dest, arriveT: ts.loc.arriveT, why, last: was.place });
    this._emit("left_network", { trainset: ts.id, boundary: b.id, to: dest, arriveT: ts.loc.arriveT, why });
    return ok({ arriveT: ts.loc.arriveT });
  }
  /** The oldest trainset waiting at a boundary to enter a modelled network (or null). The caller then spawns it and calls enterNetwork. */
  peekInbound(boundaryId) {
    return this.list().filter((ts) => ts.loc.kind === "boundary" && ts.loc.boundary === boundaryId).sort((a, b) => a.loc.since - b.loc.since || (a.id < b.id ? -1 : 1))[0] ?? null;
  }
  enterNetwork(tsId, boundaryId, { trainId = null, place = "approach" } = {}) {
    const ts = this.trainsets.get(tsId), b = this.boundaries[boundaryId];
    if (!ts || !b) return no("no such trainset or boundary"); if (ts.loc.kind !== "boundary" || ts.loc.boundary !== boundaryId) return no(`${ts.id} is not waiting at ${boundaryId}`);
    ts.loc = { kind: "modelled", network: b.node, trainId, place, boundary: b.id }; ts.trainId = trainId; ts.counters.boundaryCrossings++;
    this._note(ts, "entered_network", { boundary: b.id, trainId }); this._emit("entered_network", { trainset: ts.id, boundary: b.id, trainId });
    return ok();
  }
  /** Bind a trainset to a train that the World has put on its tracks (initial sets, user placement). */
  bindTrain(tsId, trainId, { network = null, place = "yard" } = {}) {
    const ts = this.trainsets.get(tsId); if (!ts) return no("no such trainset");
    const net = network ?? (ts.loc.kind === "modelled" ? ts.loc.network : ts.loc.kind === "node" ? ts.loc.node : null);
    ts.loc = { kind: "modelled", network: net, trainId, place }; ts.trainId = trainId;
    this._note(ts, "bound", { trainId, place }); this._emit("bound", { trainset: ts.id, trainId, place });
    return ok();
  }
  /** Take a set that is stored at a node (not on a modelled network) for placement on that network by the user. */
  /** A set that belongs to a modelled network (scenario place "modelled") but has not been put on its tracks yet. */
  claimUnplaced(network) { return this.list().filter((ts) => ts.loc.kind === "modelled" && ts.loc.network === network && ts.loc.place === "unplaced").sort((a, b) => (a.id < b.id ? -1 : 1))[0] ?? null; }
  claimForPlacement(node) {
    return this.list().filter((ts) => ts.loc.kind === "node" && ts.loc.node === node && !ts.assignment && [STATES.STORED, STATES.AWAITING_REASSIGNMENT].includes(ts.state) && !this.defective(ts))
      .sort((a, b) => (a.state === b.state ? (a.id < b.id ? -1 : 1) : a.state === STATES.STORED ? -1 : 1))[0] ?? null;
  }
  /** The World has stopped modelling this train object (e.g. rendering unloaded); the trainset is untouched. */
  unbindTrain(tsId) { const ts = this.trainsets.get(tsId); if (ts) { ts.trainId = null; if (ts.loc.kind === "modelled") ts.loc = { ...ts.loc, trainId: null }; } }
  setRendered(tsId, on) { const ts = this.trainsets.get(tsId); if (ts) ts.rendered = !!on; }

  // ------------------------------------------------------------------------------------------------------------ abstract-node operations
  /** Move a set between the station and the yard of a node (abstract nodes; the modelled network does this physically). */
  moveWithinNode(tsId, place) {
    const ts = this.trainsets.get(tsId); if (!ts || ts.loc.kind !== "node") return no("not at a node");
    if (place === "yard" && !this.nodes[ts.loc.node].yard) return no(`${ts.loc.node} has no yard`);
    if (ts.state === STATES.IN_SERVICE) return no("in service");
    ts.loc = { ...ts.loc, place }; this._note(ts, "moved", { place, node: ts.loc.node }); this._emit("moved", { trainset: ts.id, node: ts.loc.node, place }); return ok();
  }
  /** Begin a service from an abstract node: the set must be awaiting departure with an assignment. */
  depart(tsId, { arriveT = null } = {}) {
    const ts = this.trainsets.get(tsId); if (!ts) return no("no such trainset");
    if (ts.loc.kind !== "node") return no(`${ts.id} is not at a node`);
    if (ts.state !== STATES.AWAITING_DEPARTURE) return no(`${ts.id} is ${ts.state}, not awaiting departure`);
    if (!ts.assignment) return no(`${ts.id} has no assignment`);
    const a = this.assignments.get(ts.assignment), c = this.corridors[a.corridor];
    this.setState(ts.id, a.passengers ? STATES.IN_SERVICE : STATES.DEADHEADING, `${a.trainNumber} departs ${a.from}`);
    if (a.passengers) this._board(ts, a.load);
    a.status = "running"; a.departedT = this.now();
    ts.loc = { kind: "transit", corridor: a.corridor, from: a.from, to: a.to, boundary: null, departT: this.now(), arriveT: arriveT ?? this.now() + c.runS };
    this._note(ts, "departed_node", { from: a.from, to: a.to, trainNumber: a.trainNumber }); this._emit("departed_node", { trainset: ts.id, from: a.from, to: a.to, assignment: a.id });
    return ok({ arriveT: ts.loc.arriveT });
  }
  boardPassengers(tsId, n) { const ts = this.trainsets.get(tsId); if (!ts) return no("no such trainset"); if ([STATES.DEADHEADING, STATES.MAINTENANCE, STATES.STORED, STATES.OUT_OF_SERVICE].includes(ts.state)) return no(`${ts.state} sets carry no passengers`); this._board(ts, n); return ok(); }
  _board(ts, n) {
    const pax = this.vehiclesOf(ts).filter((v) => v.kind !== "loco"); let left = n;
    for (const v of pax) v.occupancy = 0;
    for (let i = 0; left > 0; i = (i + 1) % pax.length) { pax[i].occupancy++; left--; }
  }
  /** Set the passengers aboard each vehicle (index = slot). Deadheading, stored and maintenance sets carry none. */
  setOccupancy(tsId, perVehicle) {
    const ts = this.trainsets.get(tsId); if (!ts) return no("no such trainset");
    if ([STATES.DEADHEADING, STATES.MAINTENANCE, STATES.STORED, STATES.OUT_OF_SERVICE].includes(ts.state)) return no(`${ts.state} sets carry no passengers`);
    this.vehiclesOf(ts).forEach((v, i) => { v.occupancy = v.kind === "loco" ? 0 : Math.max(0, Math.round(perVehicle[i] ?? 0)); });
    return ok();
  }

  // ------------------------------------------------------------------------------------------------------------ time
  /** Advance fleet-owned processes (transit, preparation, turnaround, maintenance). The modelled network is driven by the World. */
  advance(t = this.now()) {
    this.t = t;
    for (const ts of [...this.trainsets.values()]) {
      if (ts.loc.kind === "transit" && t >= ts.loc.arriveT) this._arrive(ts);
      const tm = ts.timers;
      if (tm.prepareUntil != null && t >= tm.prepareUntil && ts.state === STATES.PREPARING) {
        this._refuelIfLow(ts);
        this.setState(ts.id, ts.assignment ? STATES.AWAITING_DEPARTURE : STATES.AWAITING_REASSIGNMENT, "prepared");
      } else if (tm.turnUntil != null && t >= tm.turnUntil && ts.state === STATES.TURNING_AROUND) {
        this.setState(ts.id, ts.assignment ? STATES.AWAITING_DEPARTURE : STATES.AWAITING_REASSIGNMENT, "turned round");
      } else if (tm.maintUntil != null && t >= tm.maintUntil && ts.state === STATES.MAINTENANCE) this._finishMaintenance(ts);
      else if (tm.returnUntil != null && t >= tm.returnUntil && ts.state === STATES.RETURNING) this.setState(ts.id, STATES.AWAITING_REASSIGNMENT, "returned to operation");
    }
    if (this.planner) this.planner.plan(t);
  }
  _arrive(ts) {
    const l = ts.loc, node = this.nodes[l.to];
    if (node.modelled) {
      const b = Object.values(this.boundaries).find((x) => x.node === l.to && x.corridor === l.corridor);
      if (!b) { this.anomalies.push({ t: this.now(), msg: `no boundary into ${l.to} from ${l.corridor}` }); ts.loc = { kind: "node", node: l.to, place: "station" }; return; }
      ts.loc = { kind: "boundary", boundary: b.id, direction: "in", since: l.arriveT, corridor: l.corridor };
      this._note(ts, "boundary_pending", { boundary: b.id }); this._emit("boundary_pending", { trainset: ts.id, boundary: b.id });
      return;
    }
    ts.loc = { kind: "node", node: l.to, place: "station" };
    const km = this.corridors[l.corridor].km; if (km) this.record(ts.id, { distanceM: km * 1000, fuelKg: km * (this.scenario.servicing.fuelKgPerKm ?? 0) });   // the run itself is not modelled: credit its length
    this._note(ts, "arrived_node", { node: l.to, corridor: l.corridor }); this._emit("arrived_node", { trainset: ts.id, node: l.to });
    this.serviceArrived(ts.id, { disposition: "hold" });
    this._clearOccupancy(ts);                                         // passengers alight at the terminal
    this.setState(ts.id, STATES.AWAITING_REASSIGNMENT, `arrived at ${l.to}`, { walk: true });
  }

  // ------------------------------------------------------------------------------------------------------------ servicing / maintenance
  needsService(ts) {
    const sv = this.scenario.servicing, vs = this.vehiclesOf(ts), loco = vs.find((v) => v.kind === "loco");
    if (vs.some((v) => v.mech.condition === "defective")) return "defect";
    if (loco && loco.fuelKg < this.fuelCapacityKg * sv.fuelLowFraction) return "fuel";
    if (vs.some((v) => v.odometerM - v.mech.lastServiceOdometerM >= sv.intervalKm * 1000)) return "interval";
    return null;
  }
  /** Take a set out for servicing (`kind: 'servicing'`), inspection or repair. Refused while it is running a service. */
  startMaintenance(tsId, { kind = "servicing", durationS = null, work = "" } = {}) {
    const ts = this.trainsets.get(tsId); if (!ts) return no("no such trainset");
    if ([STATES.IN_SERVICE, STATES.DEADHEADING, STATES.TURNING_AROUND].includes(ts.state)) return no(`${ts.id} is ${ts.state.replace("_", " ")}; finish the working first`);
    if (ts.state === STATES.MAINTENANCE) return no("already in maintenance");
    if (ts.loc.kind === "transit" || ts.loc.kind === "boundary") return no("not at a place with a workshop");
    const node = ts.loc.kind === "node" ? ts.loc.node : ts.loc.network;
    if (!this.nodes[node]?.workshop) return no(`${node} has no workshop`);
    if (ts.assignment) { const r = this.cancelAssignment(ts.id, `maintenance (${kind})`); if (!r.ok) return r; }
    const dur = durationS ?? (kind === "servicing" ? this.scenario.timing.servicingS : this.scenario.timing.maintenanceS);
    const r = this.setState(ts.id, STATES.MAINTENANCE, `${kind}${work ? `: ${work}` : ""}`, { walk: true, timers: { maintUntil: this.now() + dur } }); if (!r.ok) return r;
    ts.counters.maintenance++; for (const v of this.vehiclesOf(ts)) { v.mech.condition = "in_maintenance"; v.counters.maintenance++; }
    this._note(ts, "maintenance_started", { kind, durationS: dur, work }); this._emit("maintenance_started", { trainset: ts.id, kind, until: this.now() + dur });
    return ok({ until: this.now() + dur });
  }
  _finishMaintenance(ts) {
    for (const v of this.vehiclesOf(ts)) { if (v.mech.condition === "in_maintenance") v.mech.condition = "serviceable"; v.mech.defects = []; v.mech.lastServiceT = this.now(); v.mech.lastServiceOdometerM = v.odometerM; v.mech.services++; }
    this._refuel(ts);
    this.setState(ts.id, STATES.RETURNING, "maintenance complete", { timers: { returnUntil: this.now() + this.scenario.timing.returnS } });
    this._note(ts, "maintenance_done", {}); this._emit("maintenance_done", { trainset: ts.id });
  }
  _refuelIfLow(ts) { const loco = this.vehiclesOf(ts).find((v) => v.kind === "loco"); if (loco && loco.fuelKg < this.fuelCapacityKg * 0.4) this._refuel(ts); }
  _refuel(ts) { const loco = this.vehiclesOf(ts).find((v) => v.kind === "loco"); if (loco) loco.fuelKg = Math.max(loco.fuelKg, this.fuelCapacityKg * this.scenario.servicing.refuelFraction); }
  /** Record a defect on one vehicle. 'minor' keeps it in service (degraded); 'major' makes the whole set unavailable for new workings. */
  reportDefect(vehicleId, { desc = "defect", severity = "major" } = {}) {
    const v = this.vehicles.get(vehicleId); if (!v) return no("no such vehicle");
    v.mech.defects.push({ desc, severity, t: this.now() });
    if (severity === "major" && v.mech.condition !== "in_maintenance") v.mech.condition = "defective"; else if (v.mech.condition === "serviceable") v.mech.condition = "degraded";
    this._vnote(v, "defect", { desc, severity }); this._emit("defect", { vehicle: v.id, trainset: v.trainsetId, desc, severity });
    const ts = v.trainsetId ? this.trainsets.get(v.trainsetId) : null;
    if (ts?.assignment && severity === "major" && this.assignments.get(ts.assignment).status === "assigned") this.cancelAssignment(ts.id, `defect on ${v.id}`);
    return ok();
  }
  setDoorLock(vehicleId, locked) { const v = this.vehicles.get(vehicleId); if (!v) return no("no such vehicle"); v.mech.doorLocked = !!locked; return ok(); }
  /** Replace a vehicle in a consist: the old one leaves for the pool at the same node, the spare takes its slot. Both stay accounted for. */
  swapVehicle(tsId, outId, inId) {
    const ts = this.trainsets.get(tsId), out = this.vehicles.get(outId), inn = this.vehicles.get(inId);
    if (!ts || !out || !inn) return no("unknown trainset or vehicle");
    if (out.trainsetId !== ts.id) return no(`${out.id} is not in ${ts.id}`); if (inn.trainsetId) return no(`${inn.id} is not a spare`);
    if (out.kind !== inn.kind) return no("vehicle kinds differ");
    if (ts.loc.kind !== "node" || inn.loc?.kind !== "node" || inn.loc.node !== ts.loc.node) return no("the set and the spare must be at the same node");
    if (![STATES.STORED, STATES.AWAITING_REASSIGNMENT, STATES.MAINTENANCE, STATES.OUT_OF_SERVICE].includes(ts.state)) return no(`${ts.id} is ${ts.state}`);
    if (inn.mech.condition === "defective") return no(`${inn.id} is defective`);
    const slot = out.slot, loc = { kind: "node", node: ts.loc.node, place: "yard" };
    ts.vehicles[slot] = inn.id; inn.trainsetId = ts.id; inn.slot = slot; inn.loc = null; out.trainsetId = null; out.slot = null; out.loc = loc;
    if (ts.state === STATES.MAINTENANCE) inn.mech.condition = "in_maintenance";
    this._vnote(out, "detached", { from: ts.id, slot }); this._vnote(inn, "attached", { to: ts.id, slot });
    this._note(ts, "consist_changed", { slot, out: out.id, in: inn.id }); this._emit("consist_changed", { trainset: ts.id, slot, out: out.id, in: inn.id });
    return ok();
  }

  // ------------------------------------------------------------------------------------------------------------ measurements from the World
  /** Add what a set did since the last sample: distance (m), fuel used (kg), engine work (J), hotel energy (J). Every vehicle in the set runs the distance. */
  record(tsId, { distanceM = 0, fuelKg = 0, engineJ = 0, hotelJ = 0 } = {}) {
    const ts = this.trainsets.get(tsId); if (!ts) return;
    for (const v of this.vehiclesOf(ts)) {
      v.odometerM += distanceM; v.hotelJ += hotelJ;
      if (v.kind === "loco") { v.fuelUsedKg += fuelKg; v.fuelKg = Math.max(0, v.fuelKg - fuelKg); v.engineWorkJ += engineJ; }
    }
  }
  /** Last known poses of the vehicles (world x, y, yaw), kept when the set leaves the modelled network. */
  recordPose(tsId, poses) {
    const ts = this.trainsets.get(tsId); if (!ts) return;
    this.vehiclesOf(ts).forEach((v, i) => { const p = poses[i]; if (p) { v.lastPose = { x: p.x, y: p.y, yaw: p.yaw }; v.lastSeen = { t: this.now(), loc: this.where(ts) }; } });
  }

  // ------------------------------------------------------------------------------------------------------------ accounting
  inventory() {
    const inv = { trainsets: this.trainsets.size, vehicles: this.vehicles.size, spareVehicles: 0, byState: {}, byKind: {}, trainsetsByLocation: {}, vehiclesByLocation: {} };
    const key = (loc) => loc.kind === "node" ? `node:${loc.node}` : loc.kind === "modelled" ? `modelled:${loc.network}` : loc.kind === "boundary" ? `boundary:${loc.boundary}` : `transit:${loc.corridor}`;
    for (const ts of this.trainsets.values()) { inv.byState[ts.state] = (inv.byState[ts.state] ?? 0) + 1; const k = key(ts.loc); inv.trainsetsByLocation[k] = (inv.trainsetsByLocation[k] ?? 0) + 1; }
    for (const v of this.vehicles.values()) {
      inv.byKind[v.kind] = (inv.byKind[v.kind] ?? 0) + 1;
      const loc = v.trainsetId ? this.trainsets.get(v.trainsetId).loc : v.loc; if (!v.trainsetId) inv.spareVehicles++;
      const k = key(loc); inv.vehiclesByLocation[k] = (inv.vehiclesByLocation[k] ?? 0) + 1;
    }
    return inv;
  }
  /** Conservation and consistency check. Returns { ok, problems[] }; nothing may be missing, duplicated or invented. */
  audit() {
    const p = [], seen = new Map();
    if (this.trainsets.size !== this.expected.trainsets) p.push(`trainset count ${this.trainsets.size} != ${this.expected.trainsets}`);
    if (this.vehicles.size !== this.expected.vehicles) p.push(`vehicle count ${this.vehicles.size} != ${this.expected.vehicles}`);
    const trainIds = new Map();
    for (const ts of this.trainsets.values()) {
      if (!TRANSITIONS[ts.state]) p.push(`${ts.id}: bad state ${ts.state}`);
      const l = ts.loc;
      if (l.kind === "node" && !this.nodes[l.node]) p.push(`${ts.id}: unknown node ${l.node}`);
      else if (l.kind === "transit" && (!this.corridors[l.corridor] || l.arriveT == null)) p.push(`${ts.id}: bad transit`);
      else if (l.kind === "boundary" && !this.boundaries[l.boundary]) p.push(`${ts.id}: unknown boundary`);
      else if (!["node", "transit", "boundary", "modelled"].includes(l.kind)) p.push(`${ts.id}: no location`);
      if (l.kind === "modelled" && l.trainId) { if (trainIds.has(l.trainId)) p.push(`train ${l.trainId} bound to ${trainIds.get(l.trainId)} and ${ts.id}`); trainIds.set(l.trainId, ts.id); }
      if (ts.assignment) { const a = this.assignments.get(ts.assignment); if (!a || a.trainsetId !== ts.id || !["assigned", "running"].includes(a.status)) p.push(`${ts.id}: bad active assignment`); }
      if (ts.vehicles.length !== this.template.length) p.push(`${ts.id}: ${ts.vehicles.length} vehicles`);
      ts.vehicles.forEach((id, slot) => {
        const v = this.vehicles.get(id); if (!v) { p.push(`${ts.id}: missing vehicle ${id}`); return; }
        if (seen.has(id)) p.push(`${id} is in ${seen.get(id)} and ${ts.id}`); seen.set(id, ts.id);
        if (v.trainsetId !== ts.id || v.slot !== slot) p.push(`${id}: membership mismatch`);
        if (v.kind !== this.template[slot].kind) p.push(`${id}: kind ${v.kind} in slot ${slot}`);
      });
      if (ts.state === STATES.DEADHEADING && this.occupancy(ts) > 0) p.push(`${ts.id}: deadheading with passengers`);
      if ([STATES.MAINTENANCE, STATES.STORED, STATES.OUT_OF_SERVICE].includes(ts.state) && this.occupancy(ts) > 0) p.push(`${ts.id}: ${ts.state} with passengers`);
    }
    for (const v of this.vehicles.values()) {
      if (!v.trainsetId) { if (seen.has(v.id)) p.push(`${v.id} both spare and in ${seen.get(v.id)}`); if (v.loc?.kind !== "node" || !this.nodes[v.loc.node]) p.push(`${v.id}: spare without a location`); }
      else if (!seen.has(v.id)) p.push(`${v.id} claims ${v.trainsetId} but is not in its consist`);
      if (v.odometerM < 0 || (v.fuelKg != null && v.fuelKg < 0)) p.push(`${v.id}: negative counters`);
    }
    for (const a of this.assignments.values()) if (["assigned", "running"].includes(a.status) && this.trainsets.get(a.trainsetId)?.assignment !== a.id) p.push(`${a.id}: active but not held by ${a.trainsetId}`);
    return { ok: p.length === 0, problems: p };
  }

  // ------------------------------------------------------------------------------------------------------------ persistence
  /** JSON-serialisable state. Independent of anything rendered: restoring it reproduces every identity, state and counter. */
  snapshot() {
    const clean = (ts) => { const { rendered, ...rest } = ts; return rest; };
    return JSON.parse(JSON.stringify({ v: 1, scenario: this.scenario.id, t: this.now(), expected: this.expected, seq: this.seq, fuelCapacityKg: this.fuelCapacityKg,
      trainsets: this.list().map(clean), vehicles: [...this.vehicles.values()], assignments: [...this.assignments.values()], log: this.log.slice(-500), anomalies: this.anomalies }));
  }
  static restore(snap, opts = {}) {
    const f = new Fleet({ ...opts, _empty: true, spec: { fuelCapacityKg: snap.fuelCapacityKg } });
    f.seq = snap.seq; f.expected = snap.expected; f.log = snap.log ?? []; f.anomalies = snap.anomalies ?? [];
    for (const v of snap.vehicles) f.vehicles.set(v.id, v);
    for (const ts of snap.trainsets) f.trainsets.set(ts.id, { ...ts, rendered: false });
    for (const a of snap.assignments) f.assignments.set(a.id, a);
    return f;
  }
}

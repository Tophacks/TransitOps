// NetFleet: the persistent rolling-stock registry of the unified network. It is inventory and lifecycle only (no motion, no timetable):
// the simulation (NetWorld) moves trains; this says which physical vehicles exist, how they are formed into consists and where each
// consist is. Fleet size is independent of services: vehicles not in a service are parked in yards, never deleted.
//
//   * VIA Venture: 32 permanent trainsets of 6 vehicles (locomotive, 4 coaches, cab car). A trainset is never split.
//   * GO Transit: 91 locomotives and 979 coaches/cab cars. A consist is ASSEMBLED from compatible stock (loco + n coaches + cab car) and
//     dissolved back into the yard pool, so 91 locomotives are NOT 91 consists and the same coach can be in different consists on
//     different days.
//   * The targets are MODELLING TARGETS taken from the project brief, not confirmed fleet allocations (configurable below).
//   * Yards have capacities (in consists, from the RailwayAssets yard specs: stabling tracks x units per track); a vehicle or consist can
//     never be placed in a yard that is full.
export const TARGETS = { viaSets: 32, goLocomotives: 91, goCoachesAndCabs: 979, goCabCars: 150 };       // goCabCars: ASSUMED share of the 979

const pad = (n, w) => String(n).padStart(w, "0");
const VIA_PER_SET = 6, GO_UNIT_VEHICLES = 13;                                                          // capacity unit: one consist (GO: loco + 12 cars)

export class NetFleet {
  /** @param yards  { id: { units, kind: "via"|"go"|"station", operator } }  capacity in consists */
  constructor({ targets = TARGETS, yards = {}, now = () => 0, place = null } = {}) {
    this.targets = { ...TARGETS, ...targets }; this.yards = Object.fromEntries(Object.entries(yards).map(([id, y]) => [id, { id, ...y }]));
    this.yards["via.elsewhere"] ??= { id: "via.elsewhere", units: 1e6, kind: "offmodel", operator: "VIA Rail", note: "VIA stock based outside the modelled Ottawa - Sarnia network (Montreal, Quebec, Windsor ...): accounted for, never deleted" };
    this.now = now; this.vehicles = new Map(); this.consists = new Map(); this.log = [];
    this.expected = { vehicles: 0 };
    this._build(place);
    this.expected.vehicles = this.vehicles.size;
  }
  _cap(node) { const y = this.yards[node]; return y ? y.units * (y.kind === "via" ? VIA_PER_SET : GO_UNIT_VEHICLES) : Infinity; }
  vehiclesAt(node) { let n = 0; for (const v of this.vehicles.values()) { const loc = v.consist ? this.consists.get(v.consist)?.loc : v.loc; if (loc?.kind === "node" && loc.node === node) n++; } return n; }
  _fits(node, n) { return this.vehiclesAt(node) + n <= this._cap(node); }
  _veh(id, kind, stock, spec) { const v = { id, kind, stock, spec, consist: null, loc: null, odometerM: 0, services: 0, condition: "serviceable" }; this.vehicles.set(id, v); return v; }
  _emit(ev, data) { this.log.push({ t: this.now(), ev, ...data }); if (this.log.length > 4000) this.log.shift(); }

  _build(place) {
    const { viaSets, goLocomotives, goCoachesAndCabs, goCabCars } = this.targets;
    const viaYards = Object.values(this.yards).filter((y) => y.kind === "via" || y.id === "OTT.yard" || y.id === "UNI.union");
    const goYards = Object.values(this.yards).filter((y) => y.kind === "go" && !y.planned);
    // VIA: permanent trainsets, placed round-robin in the VIA yards with room
    for (let i = 1; i <= viaSets; i++) {
      const vs = [this._veh(`VIA-SCV-${pad(i, 2)}`, "loco", "via", "via-rail.siemens-scv42")];
      for (let k = 1; k <= 4; k++) vs.push(this._veh(`VIA-VC-${pad((i - 1) * 4 + k, 3)}`, "coach", "via", "via-rail.siemens-venture-coach"));
      vs.push(this._veh(`VIA-CAB-${pad(i, 2)}`, "cab", "via", "via-rail.siemens-venture-cab-car"));
      const id = `TS-${pad(i, 2)}`, node = place?.via?.(i) ?? viaYards.find((y) => this._cap(y.id) - this.vehiclesAt(y.id) >= VIA_PER_SET * (y.reserve ?? 0) + VIA_PER_SET)?.id ?? "via.elsewhere";
      const c = { id, stock: "via", permanent: true, vehicles: vs.map((v) => v.id), loc: { kind: "node", node }, home: node, trainId: null, state: "stored" };
      vs.forEach((v) => (v.consist = id)); this.consists.set(id, c);
    }
    // GO: loose pool of locomotives and cars at yards
    const cabs = goCabCars, coaches = goCoachesAndCabs - goCabCars;
    const loose = [];
    for (let i = 1; i <= goLocomotives; i++) loose.push(this._veh(`GO-MP-${pad(i, 3)}`, "loco", "go", "go-transit.mp40ph-3c"));
    for (let i = 1; i <= coaches; i++) loose.push(this._veh(`GO-BL-${pad(i, 3)}`, "coach", "go", "go-transit.bilevel-coach"));
    for (let i = 1; i <= cabs; i++) loose.push(this._veh(`GO-CAB-${pad(i, 3)}`, "cab", "go", "go-transit.bilevel-cab-car"));
    // deal the stock to the GO yards in train-sized batches (1 loco + coaches + cab), always to the yard with the most room, so every yard holds formable consists
    const pools = { loco: loose.filter((v) => v.kind === "loco"), coach: loose.filter((v) => v.kind === "coach"), cab: loose.filter((v) => v.kind === "cab") };
    const room = (y) => this._cap(y.id) - this.vehiclesAt(y.id);
    const give = (y, v) => { v.loc = { kind: "node", node: y.id }; };
    while (pools.loco.length + pools.coach.length + pools.cab.length) {
      const y = goYards.reduce((a, b) => (room(b) > room(a) ? b : a)); let r = room(y); if (r <= 0) break;
      const batch = [pools.loco.pop(), ...pools.coach.splice(-10), pools.cab.pop()].filter(Boolean);
      for (const v of batch) { if (room(y) > 0) give(y, v); else (pools[v.kind] ??= []).push(v); }
    }
    for (const k of Object.keys(pools)) for (const v of pools[k]) v.loc = { kind: "node", node: "UNSTORED" };      // only if the yards cannot hold the targets: the audit reports it
  }
  _firstFit(list, n) { return list.find((y) => this._fits(y.id, n)); }

  // ------------------------------------------------------------------ GO consists
  /** Assemble a GO consist at a yard from the pool there: one locomotive, n coaches and a cab car. Fails (nothing changes) if the stock is not there. */
  assemble(id, node, { coaches = 9 } = {}) {
    if (this.consists.has(id)) return { ok: false, reason: `${id} exists` };
    const pool = [...this.vehicles.values()].filter((v) => !v.consist && v.stock === "go" && v.loc?.kind === "node" && v.loc.node === node && v.condition === "serviceable");
    const loco = pool.find((v) => v.kind === "loco"), cab = pool.find((v) => v.kind === "cab"), cars = pool.filter((v) => v.kind === "coach").slice(0, coaches);
    if (!loco || !cab || cars.length < coaches) return { ok: false, reason: `not enough stock at ${node}` };
    const vs = [loco, ...cars, cab], c = { id, stock: "go", permanent: false, vehicles: vs.map((v) => v.id), loc: { kind: "node", node }, home: node, trainId: null, state: "formed" };
    vs.forEach((v) => { v.consist = id; v.loc = null; }); this.consists.set(id, c); this._emit("assembled", { consist: id, node, vehicles: c.vehicles });
    return { ok: true, consist: c };
  }
  /** Gather loose, serviceable vehicles of one yard pool into a rake (a cut: not a train until it is whole). Fails (nothing changes) if any is not there. */
  rake(id, vids, node) {
    if (this.consists.has(id)) return { ok: false, reason: `${id} exists` };
    const vs = vids.map((v) => this.vehicles.get(v)); if (!vs.length || vs.some((v) => !v)) return { ok: false, reason: "unknown vehicle" };
    if (vs.some((v) => v.consist || v.loc?.kind !== "node" || v.loc.node !== node || v.condition !== "serviceable")) return { ok: false, reason: `not all loose and serviceable at ${node}` };
    if (new Set(vs.map((v) => v.stock)).size !== 1) return { ok: false, reason: "mixed stock" };
    const c = { id, stock: vs[0].stock, permanent: false, vehicles: [...vids], loc: { kind: "node", node }, home: node, trainId: null, state: "cut", cut: true };
    vs.forEach((v) => { v.consist = id; v.loc = null; }); this.consists.set(id, c); this._emit("raked", { consist: id, node, vehicles: vids }); return { ok: true, consist: c };
  }
  /** Assemble a GO consist from specific vehicles (booked earlier) standing loose at `node`. Fails (nothing changes) if any is not there or not usable. */
  assembleFrom(id, node, vehicleIds) {
    if (this.consists.has(id)) return { ok: false, reason: `${id} exists` };
    const vs = vehicleIds.map((v) => this.vehicles.get(v));
    if (vs.some((v) => !v || v.consist || v.stock !== "go" || v.loc?.kind !== "node" || v.loc.node !== node || v.condition !== "serviceable")) return { ok: false, reason: `booked vehicles are no longer all at ${node}` };
    if (vs[0].kind !== "loco" || vs.at(-1).kind !== "cab" || vs.filter((v) => v.kind === "loco").length !== 1) return { ok: false, reason: "not loco + coaches + cab" };
    const c = { id, stock: "go", permanent: false, vehicles: vehicleIds.slice(), loc: { kind: "node", node }, home: node, trainId: null, state: "formed" };
    vs.forEach((v) => { v.consist = id; v.loc = null; }); this.consists.set(id, c); this._emit("assembled", { consist: id, node, vehicles: c.vehicles });
    return { ok: true, consist: c };
  }
  /** Return a GO consist's vehicles to the pool of a yard (which must have room). */
  dissolve(id, node = null) {
    const c = this.consists.get(id); if (!c || c.permanent) return { ok: false, reason: "no such dissolvable consist" };
    if (c.loc.kind !== "node") return { ok: false, reason: "consist is not at a yard" };
    node ??= c.loc.node; if (node !== c.loc.node) return { ok: false, reason: "move it there first" };
    for (const vid of c.vehicles) { const v = this.vehicles.get(vid); v.consist = null; v.loc = { kind: "node", node }; }
    this.consists.delete(id); this._emit("dissolved", { consist: id, node }); return { ok: true };
  }
  /** Move a consist to a yard node, refusing if the yard is full. */
  place(id, node) {
    const c = this.consists.get(id); if (!c) return { ok: false, reason: "no such consist" };
    if (!(this.yards[node] || node)) return { ok: false, reason: "unknown node" };
    const had = c.loc.kind === "node" && c.loc.node === node; if (!had && !this._fits(node, c.vehicles.length)) return { ok: false, reason: `${node} is full` };
    c.loc = { kind: "node", node }; this._emit("placed", { consist: id, node }); return { ok: true };
  }
  /** The consist is being driven by simulation train `trainId` (it is physically in the network, at a control point). */
  enterNetwork(id, trainId) { const c = this.consists.get(id); if (!c) return { ok: false, reason: "no such consist" }; c.loc = { kind: "network", trainId }; c.trainId = trainId; this._emit("entered", { consist: id, trainId }); return { ok: true }; }
  /** Leave the network over an explicit boundary (e.g. BND.usrc-west-oakville towards the VIA Toronto Maintenance Centre): still accounted for. */
  leaveNetwork(id, boundary, towards) { const c = this.consists.get(id); if (!c) return { ok: false, reason: "no such consist" }; c.loc = { kind: "boundary", boundary, towards }; c.trainId = null; c.state = "external"; this._emit("left", { consist: id, boundary, towards }); return { ok: true }; }
  returnToNetwork(id, boundary) { const c = this.consists.get(id); if (!c || c.loc.kind !== "boundary" || c.loc.boundary !== boundary) return { ok: false, reason: "not at that boundary" }; c.loc = { kind: "boundary-inbound", boundary }; c.state = "serviced"; for (const vid of c.vehicles) { const v = this.vehicles.get(vid); v.services++; } this._emit("returned", { consist: id, boundary }); return { ok: true }; }
  /** The consist stands in a yard (physically: its train is on that yard track). Refused when the yard is full. */
  settle(id, node, { track = null, trainId = null, state = "stored", role = null } = {}) {
    const c = this.consists.get(id); if (!c) return { ok: false, reason: "no such consist" };
    const had = c.loc.kind === "node" && c.loc.node === node; if (!had && !this._fits(node, c.vehicles.length)) return { ok: false, reason: `${node} is full` };
    c.loc = { kind: "node", node, track, role, physical: true }; c.trainId = trainId; c.state = state; this._emit("settled", { consist: id, node, track, role, state }); return { ok: true };
  }

  // ------------------------------------------------------------------ cuts (shunting): split, join, extract, reinstate
  // A shunted consist is a CUT: an ordered run of vehicles that stands at a yard. Splitting and joining only re-partition the vehicles of a
  // yard (never create, copy or delete one), so conservation (audit) always holds. VIA Venture trainsets are fixed formations: they are
  // split only for maintenance and must be restored to exactly their formation (`formation`) before they run again.
  _atYard(c) { return c.loc?.kind === "node" && c.state !== "external" && c.trainId == null; }
  /** Uncouple between vehicle index `at-1` and `at`. The part toward the ladder end (higher indexes) becomes a new consist `<id>.<n>`. */
  split(id, at, { maintenance = false } = {}) {
    const c = this.consists.get(id); if (!c) return { ok: false, code: "no-consist", reason: "no such consist" };
    if (!this._atYard(c)) return { ok: false, code: "in-service", reason: `${id} is not standing in a yard` };
    if (at <= 0 || at >= c.vehicles.length) return { ok: false, code: "bad-index", reason: `cannot uncouple at ${at}` };
    if (c.permanent && !maintenance) return { ok: false, code: "fixed-formation", reason: `${id} is a fixed VIA Venture formation` };
    const nid = `${id}.${(c.cuts = (c.cuts ?? 0) + 1)}`, outer = c.vehicles.splice(at);
    if (c.permanent) { c.formation ??= [...c.vehicles, ...outer]; c.permanent = false; c.cutFrom = id; }
    const o = { id: nid, stock: c.stock, permanent: false, vehicles: outer, loc: { ...c.loc }, home: c.home, trainId: null, state: "cut", cut: true, formation: c.formation, cutFrom: c.cutFrom ?? (c.stock === "go" ? null : id) };
    for (const vid of outer) this.vehicles.get(vid).consist = nid;
    c.cut = true; c.state = "cut"; this.consists.set(nid, o); this._emit("split", { consist: id, outer: nid, at });
    return { ok: true, outer: nid };
  }
  /** Couple consist b behind consist a (same yard, same coupler type). A complete GO consist (loco ... cab) or the original VIA formation stops being a cut. */
  join(aId, bId) {
    const a = this.consists.get(aId), b = this.consists.get(bId); if (!a || !b) return { ok: false, code: "no-consist", reason: "no such consist" };
    if (aId === bId) return { ok: false, code: "same", reason: "a consist cannot couple to itself" };
    if (!this._atYard(a) || !this._atYard(b) || a.loc.node !== b.loc.node) return { ok: false, code: "elsewhere", reason: "both must stand in the same yard" };
    if (a.permanent || b.permanent) return { ok: false, code: "fixed-formation", reason: "a fixed VIA formation is not coupled to anything" };
    if (a.stock !== b.stock) return { ok: false, code: "incompatible", reason: `${a.stock} and ${b.stock} stock have different couplers` };
    const vs = [...a.vehicles, ...b.vehicles], kinds = vs.map((v) => this.vehicles.get(v).kind), locos = kinds.filter((k) => k === "loco").length;
    if (locos > 1 || (locos === 1 && kinds[0] !== "loco" && kinds.at(-1) !== "loco")) return { ok: false, code: "bad-order", reason: "a locomotive can only be at an end of the consist" };
    if (a.stock === "via" && (a.cutFrom ?? a.id) !== (b.cutFrom ?? b.id)) return { ok: false, code: "fixed-formation", reason: "VIA vehicles only re-couple into their own formation" };
    a.vehicles = vs; for (const v of b.vehicles) this.vehicles.get(v).consist = aId; this.consists.delete(bId);
    const whole = a.stock === "via" ? a.formation && a.vehicles.join() === a.formation.join() : kinds[0] === "loco" && kinds.at(-1) === "cab";
    if (whole) { a.cut = false; a.state = "stored"; if (a.stock === "via") { a.permanent = true; delete a.cutFrom; delete a.formation; } } else a.cut = true;
    this._emit("join", { consist: aId, with: bId }); return { ok: true };
  }
  /** Take one defective vehicle out of its consist (it becomes a loose vehicle of the yard pool). The remainder is re-partitioned into one or two cuts. */
  extract(vehicleId, { maintenance = false } = {}) {
    const v = this.vehicles.get(vehicleId); if (!v?.consist) return { ok: false, code: "loose", reason: "vehicle is not in a consist" };
    const c = this.consists.get(v.consist); if (!this._atYard(c)) return { ok: false, code: "in-service", reason: `${c.id} is not standing in a yard` };
    if (c.permanent && !maintenance) return { ok: false, code: "fixed-formation", reason: `${c.id} is a fixed VIA Venture formation` };
    const i = c.vehicles.indexOf(vehicleId), before = c.vehicles.slice(0, i), after = c.vehicles.slice(i + 1), node = c.loc.node;
    if (c.permanent) { c.formation = [...c.vehicles]; c.permanent = false; c.cutFrom = c.id; }
    const out = [];
    v.consist = null; v.loc = { kind: "node", node };
    c.vehicles = before; if (after.length) { const nid = `${c.id}.${(c.cuts = (c.cuts ?? 0) + 1)}`, o = { ...c, id: nid, vehicles: after, trainId: null, loc: { ...c.loc } }; for (const x of after) this.vehicles.get(x).consist = nid; this.consists.set(nid, o); out.push(nid); }
    if (c.vehicles.length) { c.cut = true; c.state = "cut"; out.unshift(c.id); } else this.consists.delete(c.id);
    for (const id of out) { const k = this.consists.get(id); k.cut = true; k.state = "cut"; }
    this._emit("extracted", { vehicle: vehicleId, from: c.id, node }); return { ok: true, consists: out };
  }
  /** Put a repaired vehicle back where it was in its VIA formation (or at the end of a GO rake): the vehicle must be loose at the same yard. */
  reinstate(vehicleId, consistId, { index = null } = {}) {
    const v = this.vehicles.get(vehicleId), c = this.consists.get(consistId); if (!v || !c) return { ok: false, code: "no-consist", reason: "unknown vehicle or consist" };
    if (v.consist || v.loc?.node !== c.loc?.node) return { ok: false, code: "elsewhere", reason: "vehicle must be loose at the consist's yard" };
    if (v.condition !== "serviceable") return { ok: false, code: "defective", reason: "vehicle is not repaired" };
    const at = index ?? (c.formation ? c.formation.indexOf(vehicleId) : c.vehicles.length); if (at < 0) return { ok: false, code: "not-ours", reason: `${vehicleId} does not belong to ${consistId}` };
    c.vehicles.splice(Math.min(at, c.vehicles.length), 0, vehicleId); v.consist = c.id; v.loc = null;
    if (c.formation && c.vehicles.join() === c.formation.join()) { c.permanent = c.stock === "via"; c.cut = false; c.state = "stored"; if (c.stock === "via") { delete c.cutFrom; delete c.formation; } }
    this._emit("reinstated", { vehicle: vehicleId, consist: consistId }); return { ok: true };
  }
  addDistance(id, m) { const c = this.consists.get(id); if (!c) return; for (const vid of c.vehicles) this.vehicles.get(vid).odometerM += m; }

  // ------------------------------------------------------------------ conservation
  audit() {
    const p = [], seen = new Set();
    if (this.vehicles.size !== this.expected.vehicles) p.push(`vehicle count ${this.vehicles.size} != ${this.expected.vehicles}`);
    for (const c of this.consists.values()) {
      if (!["node", "network", "boundary", "boundary-inbound"].includes(c.loc?.kind)) p.push(`${c.id}: no location`);
      if (c.loc.kind === "node" && this.yards[c.loc.node] === undefined && c.loc.node != null && !["OTT.yard", "UNI.union"].includes(c.loc.node)) p.push(`${c.id}: unknown node ${c.loc.node}`);
      if (c.stock === "via" && !c.cut && c.vehicles.length !== VIA_PER_SET) p.push(`${c.id}: VIA trainset has ${c.vehicles.length} vehicles`);
      if (c.stock === "go" && !c.cut) { const ks = c.vehicles.map((id) => this.vehicles.get(id)?.kind); if (ks[0] !== "loco" || ks.at(-1) !== "cab" || ks.filter((k) => k === "loco").length !== 1) p.push(`${c.id}: not loco + cars + cab`); }
      for (const vid of c.vehicles) { const v = this.vehicles.get(vid); if (!v) { p.push(`${c.id}: missing ${vid}`); continue; } if (seen.has(vid)) p.push(`${vid} in two consists`); seen.add(vid); if (v.consist !== c.id) p.push(`${vid}: membership mismatch`); if (v.stock !== c.stock) p.push(`${vid}: incompatible stock in ${c.id}`); }
    }
    for (const v of this.vehicles.values()) {
      if (v.consist) { if (!seen.has(v.id)) p.push(`${v.id} claims ${v.consist}`); }
      else if (v.loc?.kind !== "node" || v.loc.node === "UNSTORED" || v.loc.node == null) p.push(`${v.id}: not accounted for (${JSON.stringify(v.loc)})`);
    }
    for (const y of Object.values(this.yards)) if (this.vehiclesAt(y.id) > this._cap(y.id)) p.push(`${y.id}: over capacity ${this.vehiclesAt(y.id)} > ${this._cap(y.id)}`);
    return { ok: p.length === 0, problems: p };
  }
  inventory() {
    const by = { via: { loco: 0, coach: 0, cab: 0 }, go: { loco: 0, coach: 0, cab: 0 } };
    for (const v of this.vehicles.values()) by[v.stock][v.kind]++;
    const inConsist = { via: 0, go: 0 }, loose = { via: 0, go: 0 }; for (const v of this.vehicles.values()) (v.consist ? inConsist : loose)[v.stock]++;
    return { by, viaTrainsets: [...this.consists.values()].filter((c) => c.stock === "via").length, goConsists: [...this.consists.values()].filter((c) => c.stock === "go").length, inConsist, loose, targets: this.targets };
  }
  snapshot() { return JSON.parse(JSON.stringify({ targets: this.targets, yards: this.yards, vehicles: [...this.vehicles.values()], consists: [...this.consists.values()], log: this.log.slice(-200) })); }
  static restore(s, { now = () => 0 } = {}) {
    const f = new NetFleet({ targets: { viaSets: 0, goLocomotives: 0, goCoachesAndCabs: 0, goCabCars: 0 }, yards: s.yards, now });
    f.targets = s.targets; f.vehicles = new Map(s.vehicles.map((v) => [v.id, v])); f.consists = new Map(s.consists.map((c) => [c.id, c])); f.log = s.log; f.expected = { vehicles: f.vehicles.size }; return f;
  }
}

/** Yard capacities (consists) from the RailwayAssets yard specifications: stabling tracks x units per track. `specs` holds all 19 yard specs keyed by id;
 *  `N` is the network export (which of them are attached to the graph: `attached`). Disconnected yards still hold stock; they are just not on the graph. */
export function yardCapacities(N, specs, extra = {}) {
  const out = { ...extra }, attached = new Set(N.yards.map((y) => y.id));
  for (const [id, sp] of Object.entries(specs)) {
    const L = sp.layout ?? {}, groups = L.groups?.value ?? [], upt = L.units_per_track?.value ?? 1;
    const stabling = groups.filter(([role]) => role === "stabling").reduce((a, [, n]) => a + n, 0);
    out[id] = { units: stabling * upt, reserve: id.startsWith("via.") || /rmf/.test(id) ? 3 : 0, kind: id.startsWith("via.") ? "via" : id.startsWith("go.") ? "go" : "up", planned: /planned/.test(id), attached: attached.has(id), operator: sp.operators?.[0] ?? null };
  }
  return out;
}

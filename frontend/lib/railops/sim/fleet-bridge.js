// The seam between the RailOps World (authoritative physics, interlocking, dispatcher) and the Fleet (authoritative vehicle identity).
// The World calls the small hooks below; the bridge translates what a sim Train is doing into fleet lifecycle states, measurements
// (distance, fuel, passengers, pose), boundary crossings and servicing. The World's own behaviour is not changed by the fleet,
// except that a set can only appear if a trainset exists for it (no train is ever created from nothing) and that a set taken out
// for maintenance stays on its yard track and is skipped by the dispatcher.
import { STATES } from "./fleet-scenario.js";
import { RotationPlanner } from "./fleet-planner.js";

export const BOUNDARY = "OTT.W", NETWORK = "OTT";

export class FleetBridge {
  constructor(world, { continuous = false } = {}) {
    this.w = world; this.f = world.fleet; this.continuous = continuous; this.rotation = new RotationPlanner(this.f);
    if (continuous) this.f.planner = this.rotation;           // the planner drives the sets that are NOT on the modelled network
    this.problems = []; this._auditAt = 0; this.purgeAfterS = 120;
    this.f.on((e) => this._onFleet(e));
  }
  get boundary() { return this.f.boundaries[BOUNDARY]; }
  trainsetOf(tr) { return tr.trainset ? this.f.get(tr.trainset) : null; }

  // ----------------------------------------------------------------------------------------------------------- binding
  /** Put an existing trainset on the modelled network as the sim train `tr`. */
  bind(tr, ts, place) {
    tr.trainset = ts.id; this.f.bindTrain(ts.id, tr.id, { network: NETWORK, place });
    this.f.vehiclesOf(ts).forEach((v, i) => { if (v.mech.doorLocked && tr.cars[i]?.hasDoors) tr.lockedCars.add(i); });
    this._mark(tr); this.sync(tr);
  }
  /** A scripted/planned arrival reached the boundary: the trainset enters, carrying its passengers. */
  arrive(tr, ts, plan) {
    tr.trainset = ts.id; tr.fleetRole = "arriving"; this.f.enterNetwork(ts.id, BOUNDARY, { trainId: tr.id, place: "approach" });
    this.f.vehiclesOf(ts).forEach((v, i) => { if (v.mech.doorLocked && tr.cars[i]?.hasDoors) tr.lockedCars.add(i); });
    this._mark(tr); this.sync(tr);
    if (this.f.occupancy(ts) === 0 && plan?.alight) this.f.boardPassengers(ts.id, plan.alight);
  }
  /** Demonstration scenario: the sets waiting at Toronto run to the boundary and arrive at the given times. */
  scheduleInbound(times, loads = []) {
    const sets = this.f.list().filter((x) => x.loc.kind === "node" && x.loc.node === "TOR" && x.state === STATES.AWAITING_REASSIGNMENT).sort((a, b) => (a.id < b.id ? -1 : 1));
    times.forEach((t, i) => {
      const ts = sets[i]; if (!ts) return;
      const r = this.f.assignService(ts.id, { corridor: this.boundary.corridor, from: "TOR", to: NETWORK, load: loads[i] ?? undefined, autoPrepare: false });
      if (!r.ok) return;
      this.f.setState(ts.id, STATES.AWAITING_DEPARTURE, "scheduled inbound", { walk: true }); this.f.depart(ts.id, { arriveT: t });
    });
  }

  // ----------------------------------------------------------------------------------------------------------- measurements
  _mark(tr) { const sim = tr.sim, en = sim.energy(); tr._mark = { sim, odo: sim.odometer, fuel: en.fuel_mass, eng: en.engine, hotel: en.hotel }; }
  sample(tr, { pose = true } = {}) {
    const ts = this.trainsetOf(tr); if (!ts) return;
    const sim = tr.sim, en = sim.energy(), cur = { sim, odo: sim.odometer, fuel: en.fuel_mass, eng: en.engine, hotel: en.hotel }, m = tr._mark;
    if (m && m.sim === sim) this.f.record(ts.id, { distanceM: cur.odo - m.odo, fuelKg: cur.fuel - m.fuel, engineJ: cur.eng - m.eng, hotelJ: cur.hotel - m.hotel });
    tr._mark = cur;
    if (pose && tr.phase !== "gone") this.f.recordPose(ts.id, tr.carPoses());
  }

  // ----------------------------------------------------------------------------------------------------------- lifecycle mapping
  stateFor(tr) {
    const pl = tr.plan ?? {}, role = tr.fleetRole;
    switch (tr.stage) {
      case "stabled": return tr.job === "prepare" ? STATES.PREPARING : STATES.AWAITING_DEPARTURE;
      case "maintenance": return null;                                          // owned by the fleet (maintenance / returning)
      case "approach": return STATES.IN_SERVICE;
      case "wait_assign": case "wait_route": case "moving": return role === "to-yard" || role === "yard-out" ? STATES.DEADHEADING : STATES.IN_SERVICE;
      case "at_stop": return pl.kind === "turnaround" ? STATES.TURNING_AROUND : STATES.IN_SERVICE;
      case "wait_depart": return STATES.AWAITING_DEPARTURE;
      case "turning": return role === "to-yard" ? STATES.TURNING_AROUND : STATES.TURNING_AROUND;
      default: return null;
    }
  }
  sync(tr) {
    const ts = this.trainsetOf(tr); if (!ts || tr.phase === "gone") return;
    if ([STATES.MAINTENANCE, STATES.RETURNING, STATES.OUT_OF_SERVICE].includes(ts.state)) return;
    const want = this.stateFor(tr); if (want) this.f.setState(ts.id, want, `${tr.id} ${tr.stage}`, { walk: true });
    if ((tr.stage === "at_stop" || tr.stage === "wait_depart") && this.w.visits.get(tr.id)) {
      const per = tr.cars.map((_, i) => { const c = this.w.carInfo(tr.id, i); return c ? c.boarded + c.alighting : 0; });
      this.f.setOccupancy(ts.id, per);
    }
  }
  /** Dispatcher hooks. */
  beginDeparture(tr, why, toYard) { tr.fleetRole = toYard && tr.plan?.kind === "terminate" ? "to-yard" : why === "yard" ? "yard-out" : "leaving"; }
  atStop(tr) {
    const ts = this.trainsetOf(tr); if (!ts) return;
    tr.fleetRole = "platform";
    const a = ts.assignment ? this.f.assignments.get(ts.assignment) : null;
    if (a && a.to === NETWORK) this.f.serviceArrived(ts.id, { disposition: tr.plan?.kind === "turnaround" ? "turnaround" : "yard" });
    if (!ts.assignment && (tr.plan?.board ?? 0) > 0) {
      const r = this.rotation.assignNext(ts, { autoPrepare: false });
      if (r.ok) this.f.assignments.get(ts.assignment).load = tr.plan.board;
    }
    this.sync(tr);
  }
  /** The set has left the modelled network through the boundary (or is otherwise removed): it is accounted for, in transit. */
  removed(tr, why) {
    const ts = this.trainsetOf(tr); if (!ts) return;
    this.sample(tr); tr.goneAt = this.w.t;
    if (why === "departed") this.f.leaveNetwork(ts.id, BOUNDARY, { why });
    else this.f.unbindTrain(ts.id);
  }
  lockChanged(tr, i) { const ts = this.trainsetOf(tr); if (ts) this.f.setDoorLock(ts.vehicles[i], tr.lockedCars.has(i)); }

  // ----------------------------------------------------------------------------------------------------------- servicing
  /** Take a parked set out of service for servicing/repair; it stays on its yard track and the dispatcher skips it. */
  sendToMaintenance(trId, opts = {}) {
    const tr = this.w.trains.get(trId), ts = tr && this.trainsetOf(tr); if (!ts) return { ok: false, reason: "no such set" };
    if (tr.stage !== "stabled" || tr.moving) return { ok: false, reason: `${tr.label} is not parked in the yard` };
    const r = this.f.startMaintenance(ts.id, opts); if (!r.ok) return r;
    tr.stage = "maintenance"; tr.job = null; tr.readyAt = Infinity; tr.asked = false; tr.nextAsk = 0;
    this.w.comms.say("yard", "Yard operator", `${tr.label} (${ts.id}) taken out of service for ${opts.kind ?? "servicing"}${opts.work ? `: ${opts.work}` : ""}. Back at ${Math.round((r.until - this.w.t) / 60)} min.`, { train: tr.label });
    return { ok: true, until: r.until };
  }
  _onFleet(e) {
    if (e.kind !== "state" || e.to !== STATES.AWAITING_REASSIGNMENT || e.from !== STATES.RETURNING) return;
    const tr = [...this.w.trains.values()].find((t) => t.trainset === e.trainset && t.stage === "maintenance"); if (!tr) return;
    tr.stage = "stabled"; tr.job = "prepare"; tr.readyAt = this.w.t + 60; tr.plan = { kind: "service", board: 70, alight: 0, dwell: 240 };
    this.w.comms.say("yard", "Yard operator", `${tr.label} (${e.trainset}) returned to operation; being prepared.`, { train: tr.label });
  }

  // ----------------------------------------------------------------------------------------------------------- 1 Hz
  /** Before the dispatcher: advance fleet-owned processes. */
  pre() { this.f.advance(this.w.t); }
  /** After the dispatcher: samples, lifecycle sync, servicing decisions, inbound arrivals, bookkeeping. */
  post() {
    const w = this.w;
    for (const tr of w.trains.values()) {
      if (tr.phase === "gone" || !tr.trainset) continue;
      this.sample(tr); this.sync(tr);
      if (tr.stage === "stabled" && tr.job === "prepare" && !tr.moving && !tr.asked && this.f.needsService(this.trainsetOf(tr))) this.sendToMaintenance(tr.id, { kind: "servicing", work: `due: ${this.f.needsService(this.trainsetOf(tr))}` });
    }
    if (this.continuous && this.f.peekInbound(BOUNDARY)) w.spawnArrival({});
    if (this.continuous) for (const [id, tr] of w.trains) if (tr.phase === "gone" && w.t - (tr.goneAt ?? w.t) > this.purgeAfterS) { w.trains.delete(id); w.visits.delete(id); }
    if (w.t >= this._auditAt) {
      this._auditAt = w.t + 60;
      const a = this.f.audit(); if (!a.ok) for (const p of a.problems) if (!this.problems.includes(p)) { this.problems.push(p); w.emit("FLEET_VIOLATION", { problem: p }); }
    }
  }
}

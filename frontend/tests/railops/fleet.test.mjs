// Persistent vehicle lifecycle (RailOps fleet): identity, conservation, assignments, turnaround, maintenance, boundaries,
// multi-day operation and persistence when rendered assets are unloaded. Pure fleet tests: no physics, no RailwayAssets.
import test from "node:test";
import assert from "node:assert/strict";
import { Fleet, STATES, TRANSITIONS, defaultScenario } from "../../lib/railops/sim/fleet.js";
import { RotationPlanner } from "../../lib/railops/sim/fleet-planner.js";

const clock = () => { const c = { t: 0, now: () => c.t, to(t) { c.t = t; return c; } }; return c; };
const make = (o = {}) => { const c = clock(); const f = new Fleet({ now: c.now, ...o }); return { c, f }; };
const advanceTo = (c, f, t, step = 60) => { while (c.t < t) { c.t = Math.min(t, c.t + step); f.advance(c.t); } };
const ok = (r) => { assert.equal(r.ok, true, r.reason); return r; };

test("the fleet is built once: every vehicle and trainset has a unique permanent identity and the audit is clean", () => {
  const { f } = make();
  assert.equal(f.trainsets.size, 13); assert.equal(f.vehicles.size, 13 * 6 + 2);
  assert.equal(new Set(f.vehicles.keys()).size, f.vehicles.size);
  const inv = f.inventory();
  assert.deepEqual(inv.byKind, { loco: 13, coach: 13 * 4 + 2, cab: 13 });
  assert.equal(inv.spareVehicles, 2);
  assert.equal(Object.values(inv.vehiclesByLocation).reduce((a, b) => a + b, 0), f.vehicles.size);
  assert.deepEqual(f.audit(), { ok: true, problems: [] });
  for (const ts of f.list()) assert.deepEqual(f.vehiclesOf(ts).map((v) => v.kind), ["loco", "coach", "coach", "coach", "coach", "cab"]);
});

test("lifecycle transitions are validated; illegal ones are refused and `walk` takes a legal path", () => {
  const { f } = make();
  const id = "TS-12";                                                    // stored at the Ottawa depot
  assert.equal(f.get(id).state, STATES.STORED);
  assert.equal(f.setState(id, STATES.IN_SERVICE).ok, false, "stored -> in service is not legal");
  ok(f.setState(id, STATES.PREPARING)); ok(f.setState(id, STATES.AWAITING_DEPARTURE)); ok(f.setState(id, STATES.IN_SERVICE));
  ok(f.setState(id, STATES.TURNING_AROUND)); ok(f.setState(id, STATES.DEADHEADING)); ok(f.setState(id, STATES.AWAITING_REASSIGNMENT));
  ok(f.setState(id, STATES.MAINTENANCE)); assert.equal(f.setState(id, STATES.IN_SERVICE).ok, false);
  ok(f.setState(id, STATES.RETURNING)); ok(f.setState(id, STATES.OUT_OF_SERVICE)); ok(f.setState(id, STATES.STORED));
  ok(f.setState(id, STATES.IN_SERVICE, "walk", { walk: true }));
  assert.equal(f.get(id).state, STATES.IN_SERVICE);
  const seen = new Set(f.get(id).history.filter((h) => h.ev === "state").map((h) => h.to));
  for (const s of Object.values(STATES)) assert.ok(seen.has(s) || s === STATES.STORED, `state ${s} was visited`);
  for (const [from, tos] of Object.entries(TRANSITIONS)) for (const to of tos) assert.ok(TRANSITIONS[to], `${from} -> ${to} names a real state`);
  assert.ok(f.audit().ok);
});

test("a train number is not an identity: one set runs many workings and one number is run by different sets", () => {
  const { c, f } = make();
  const id = "TS-13";                                                    // stored at Toronto
  const numbers = [];
  for (let day = 0; day < 3; day++) {
    for (const [corridor, from, to] of [["TOR-SAR", "TOR", "SAR"], ["TOR-SAR", "SAR", "TOR"]]) {
      const r = ok(f.assignService(id, { corridor, from, to, trainNumber: `X-${day}` })); numbers.push(r.assignment.trainNumber);
      advanceTo(c, f, c.t + 1200); assert.equal(f.get(id).state, STATES.AWAITING_DEPARTURE);
      ok(f.depart(id)); assert.equal(f.get(id).loc.kind, "transit"); advanceTo(c, f, c.t + 1600);
      assert.equal(f.get(id).loc.node, to);
    }
  }
  assert.equal(f.get(id).assignmentHistory.length, 6); assert.equal(f.get(id).counters.services, 6);
  // the same number on different sets
  ok(f.assignService("TS-12", { corridor: "OTT-TOR", from: "OTT", to: "TOR", trainNumber: "SHARED" }));
  ok(f.assignService("TS-13", { corridor: "TOR-SAR", from: "TOR", to: "SAR", trainNumber: "SHARED" }));
  assert.equal([...f.assignments.values()].filter((a) => a.trainNumber === "SHARED").length, 2);
  assert.equal(f.assignService("TS-13", { corridor: "TOR-SAR", from: "TOR", to: "SAR" }).ok, false, "one active assignment per set");
  assert.equal(f.assignService("TS-01", { corridor: "TOR-SAR", from: "TOR", to: "SAR" }).ok, false, "set is not at Toronto");
  assert.ok(f.audit().ok);
});

test("an Ottawa-Toronto set can stay at Union Station, enter the yard, or be reassigned to Toronto-Sarnia; vehicles keep their identity", () => {
  const { c, f } = make();
  const ts = f.get("TS-01"); const vehicles = [...ts.vehicles];
  ok(f.bindTrain("TS-01", "V2", { place: "platform" }));
  ok(f.setState("TS-01", STATES.PREPARING)); ok(f.setState("TS-01", STATES.AWAITING_DEPARTURE));
  ok(f.assignService("TS-01", { corridor: "OTT-TOR", from: "OTT", to: "TOR", trainNumber: "OT-1", autoPrepare: false }));
  ok(f.setState("TS-01", STATES.IN_SERVICE)); f.setOccupancy("TS-01", [0, 20, 20, 10, 10, 0]);
  f.record("TS-01", { distanceM: 3000, fuelKg: 12 });
  ok(f.leaveNetwork("TS-01", "OTT.W"));
  assert.equal(ts.loc.kind, "transit"); assert.equal(f.audit().ok, true, "still accounted for while outside the modelled network");
  assert.equal(f.inventory().trainsetsByLocation["transit:OTT-TOR"], 1);
  advanceTo(c, f, 2000);
  assert.deepEqual(ts.loc, { kind: "node", node: "TOR", place: "station" });
  assert.equal(f.occupancy(ts), 0, "passengers alighted at Toronto"); assert.equal(ts.state, STATES.AWAITING_REASSIGNMENT);
  assert.deepEqual(ts.vehicles, vehicles, "same vehicles in the same slots");
  // option 1: stay at the station;  option 2: yard;  option 3: Toronto-Sarnia
  ok(f.moveWithinNode("TS-01", "yard")); assert.equal(ts.loc.place, "yard"); ok(f.moveWithinNode("TS-01", "station"));
  ok(f.assignService("TS-01", { corridor: "TOR-SAR", from: "TOR", to: "SAR", trainNumber: "TS-1" }));
  advanceTo(c, f, c.t + 1000); ok(f.depart("TS-01")); advanceTo(c, f, c.t + 1600);
  assert.equal(ts.loc.node, "SAR");
  const loco = f.vehicle(vehicles[0]); assert.equal(loco.odometerM, 3000); assert.equal(loco.fuelUsedKg, 12);
  assert.deepEqual(ts.vehicles, vehicles);
  assert.ok(f.audit().ok);
});

test("maintenance: a running set is refused, a parked one goes through maintenance -> returning -> reassignment with reset counters", () => {
  const { c, f } = make();
  ok(f.assignService("TS-13", { corridor: "TOR-SAR", from: "TOR", to: "SAR" })); advanceTo(c, f, 1000); ok(f.depart("TS-13"));
  assert.equal(f.startMaintenance("TS-13").ok, false, "cannot be taken out while in service");
  advanceTo(c, f, c.t + 1700);
  f.record("TS-13", { distanceM: 7000e3 / 1000 * 1000, fuelKg: 6000 });
  assert.equal(f.needsService(f.get("TS-13")), "fuel");
  ok(f.reportDefect(f.get("TS-13").vehicles[2], { desc: "door fault", severity: "major" }));
  assert.equal(f.assignService("TS-13", { corridor: "TOR-SAR", from: "SAR", to: "TOR" }).ok, false, "SAR has no workshop but a defective set can't take a working either");
  const r = f.startMaintenance("TS-13"); assert.equal(r.ok, false, "Sarnia has no workshop");
  ok(f.assignService("TS-12", { corridor: "OTT-TOR", from: "OTT", to: "TOR" }));
  const m = ok(f.startMaintenance("TS-12", { kind: "repair", durationS: 7200 }));
  assert.equal(f.get("TS-12").assignment, null, "its assignment was withdrawn"); assert.equal(f.get("TS-12").state, STATES.MAINTENANCE);
  assert.ok(f.vehiclesOf(f.get("TS-12")).every((v) => v.mech.condition === "in_maintenance"));
  advanceTo(c, f, m.until - 1); assert.equal(f.get("TS-12").state, STATES.MAINTENANCE);
  advanceTo(c, f, m.until + 1, 1); assert.equal(f.get("TS-12").state, STATES.RETURNING);
  advanceTo(c, f, c.t + 700); assert.equal(f.get("TS-12").state, STATES.AWAITING_REASSIGNMENT);
  assert.ok(f.vehiclesOf(f.get("TS-12")).every((v) => v.mech.condition === "serviceable" && v.mech.services === 1));
  assert.ok(f.audit().ok);
});

test("a defective car is swapped for a spare: nothing is created or lost, both vehicles keep their history", () => {
  const { c, f } = make();
  const ts = f.get("TS-12"), bad = ts.vehicles[2], spare = [...f.vehicles.values()].find((v) => !v.trainsetId && v.loc.node === "OTT");
  ok(f.reportDefect(bad, { desc: "bogie", severity: "major" }));
  assert.equal(f.assignService("TS-12", { corridor: "OTT-TOR", from: "OTT", to: "TOR" }).ok, false);
  ok(f.swapVehicle("TS-12", bad, spare.id));
  assert.equal(ts.vehicles[2], spare.id); assert.equal(f.vehicle(bad).trainsetId, null); assert.equal(f.vehicle(bad).loc.node, "OTT");
  assert.equal(f.vehicles.size, 80); assert.ok(f.audit().ok);
  assert.equal(f.swapVehicle("TS-12", ts.vehicles[0], spare.id).ok, false, "a coach cannot replace a locomotive");
  ok(f.assignService("TS-12", { corridor: "OTT-TOR", from: "OTT", to: "TOR" }));
});

test("deadheading carries no passengers and the audit rejects an inconsistent fleet", () => {
  const { f } = make();
  ok(f.setState("TS-12", STATES.PREPARING)); ok(f.setState("TS-12", STATES.AWAITING_DEPARTURE)); ok(f.setState("TS-12", STATES.IN_SERVICE));
  ok(f.setOccupancy("TS-12", [0, 10, 10, 10, 10, 0])); assert.equal(f.occupancy(f.get("TS-12")), 40);
  ok(f.setState("TS-12", STATES.DEADHEADING)); assert.equal(f.occupancy(f.get("TS-12")), 0);
  assert.equal(f.setOccupancy("TS-12", [0, 5, 0, 0, 0, 0]).ok, false);
  f.vehicles.get("LOC-01").trainsetId = "TS-02"; assert.equal(f.audit().ok, false);
});

// A stand-in for the modelled Ottawa network so that whole days can run in milliseconds: it accepts arrivals at the boundary, holds
// them at a platform, then either turns them round or sends them to the yard and out again, exactly the contract the World follows.
function stubOttawa(f, c, planner) {
  const busy = new Map();
  return () => {
    for (let ts; (ts = f.peekInbound("OTT.W")); ) { ok(f.enterNetwork(ts.id, "OTT.W", { trainId: `V-${ts.id}` })); f.setState(ts.id, STATES.IN_SERVICE, "arrived", { walk: true }); busy.set(ts.id, { until: c.t + 600, plan: planner.arrivalPlan(ts) }); f.setOccupancy(ts.id, [0, 15, 15, 15, 15, 0]); }
    for (const [id, b] of [...busy]) {
      const ts = f.get(id); if (c.t < b.until) continue;
      if (b.stage === "yard") { // prepared: next working
        ok(f.setState(id, STATES.AWAITING_DEPARTURE, "prepared", { walk: true })); f.setOccupancy(id, [0, 15, 15, 15, 15, 0]); ok(f.leaveNetwork(id, "OTT.W")); busy.delete(id); continue;
      }
      f.serviceArrived(id, {}); f.setOccupancy(id, [0, 0, 0, 0, 0, 0]);
      if (b.plan.kind === "turnaround") { ok(f.setState(id, STATES.TURNING_AROUND, "turn", { walk: true })); const r = planner.assignNext(ts, { autoPrepare: false }); assert.ok(r.ok, r.reason); ok(f.setState(id, STATES.AWAITING_DEPARTURE)); f.setOccupancy(id, [0, 15, 15, 15, 15, 0]); ok(f.leaveNetwork(id, "OTT.W")); busy.delete(id); }
      else {
        ok(f.setState(id, STATES.DEADHEADING, "to yard", { walk: true })); ok(f.setState(id, STATES.AWAITING_REASSIGNMENT));
        ts.loc = { ...ts.loc, place: "yard" };
        if (f.needsService(ts)) { ok(f.startMaintenance(id, { kind: "servicing" })); busy.delete(id); stubMaint.add(id); continue; }
        const r = planner.assignNext(ts, { autoPrepare: false }); assert.ok(r.ok, r.reason); ok(f.setState(id, STATES.PREPARING)); b.stage = "yard"; b.until = c.t + 900;
      }
    }
    for (const id of [...stubMaint]) { const ts = f.get(id); if (ts.state === STATES.AWAITING_REASSIGNMENT) { stubMaint.delete(id); const r = planner.assignNext(ts, { autoPrepare: false }); assert.ok(r.ok, r.reason); ok(f.setState(id, STATES.PREPARING)); busy.set(id, { until: c.t + 900, stage: "yard", plan: { kind: "terminate" } }); } }
  };
}
const stubMaint = new Set();

test("continuous operation over five simulated days: nothing is created or lost, every set keeps working, boundaries are crossed both ways", () => {
  stubMaint.clear();
  const sc = defaultScenario(); sc.fleet.homes = [{ count: 4, node: "OTT", place: "yard" }, { count: 5, node: "TOR", place: "yard" }, { count: 1, node: "SAR", place: "yard" }]; sc.nodes.SAR.yard = true; sc.fleet.spareCoaches = [];
  const { c, f } = make({ scenario: sc });
  f.planner = new RotationPlanner(f);
  const stub = stubOttawa(f, c, f.planner);
  // Ottawa sets start at the boundary side: send them in service to Toronto to start the rotation
  for (const ts of f.list().filter((x) => x.loc.node === "OTT")) { ts.loc = { kind: "modelled", network: "OTT", trainId: null, place: "yard" }; ok(f.setState(ts.id, STATES.PREPARING)); ok(f.setState(ts.id, STATES.AWAITING_DEPARTURE)); ok(f.assignService(ts.id, { corridor: "OTT-TOR", from: "OTT", to: "TOR", autoPrepare: false })); ok(f.leaveNetwork(ts.id, "OTT.W")); }
  const DAY = 86400, DAYS = 5, snapshots = [], odo = new Map();
  for (let step = 0; c.t < DAYS * DAY; step++) {
    c.t += 30; f.advance(c.t); stub();
    for (const ts of f.list()) if (ts.loc.kind === "transit" && ts.state === STATES.IN_SERVICE) f.record(ts.id, { distanceM: 30 * 30, fuelKg: 30 * 0.05 });   // 30 m/s while running
    if (step % 120 === 0) { const a = f.audit(); assert.ok(a.ok, `t=${c.t}: ${a.problems.join("; ")}`); const inv = f.inventory(); assert.equal(inv.trainsets, 10); assert.equal(inv.vehicles, 60); snapshots.push(inv); }
    for (const v of f.vehicles.values()) { assert.ok(v.odometerM >= (odo.get(v.id) ?? 0), `${v.id} odometer went backwards`); odo.set(v.id, v.odometerM); }
  }
  assert.ok(f.audit().ok);
  const sets = f.list();
  for (const ts of sets) assert.ok(ts.counters.services >= 6, `${ts.id} completed only ${ts.counters.services} services in ${DAYS} days`);
  assert.ok(sets.some((ts) => ts.pattern === "A" && f.assignments.size && ts.assignmentHistory.some((id) => f.assignments.get(id).corridor === "TOR-SAR")), "some sets ran Toronto-Sarnia");
  assert.ok(sets.some((ts) => ts.assignmentHistory.some((id) => f.assignments.get(id).to === "OTT")), "sets came back to Ottawa");
  assert.ok(sets.reduce((a, ts) => a + ts.counters.boundaryCrossings, 0) >= 20, "boundary crossings recorded");
  assert.ok(sets.some((ts) => ts.counters.maintenance > 0), "servicing happened");
  const states = new Set(f.log.filter((e) => e.kind === "state").map((e) => e.to)); assert.ok(states.size >= 6, [...states].join());
  // distance is conserved with the set: every vehicle in a set has the same odometer as its set mates (no swaps happened)
  for (const ts of sets) { const d = new Set(f.vehiclesOf(ts).map((v) => v.odometerM)); assert.equal(d.size, 1, `${ts.id} consist odometers differ`); }
  assert.deepEqual(f.anomalies, []);
});

test("snapshots survive 'unloading' everything that is rendered: restore reproduces identities, state, history and counters", () => {
  const { c, f } = make();
  f.planner = new RotationPlanner(f);
  for (const ts of f.list()) f.setRendered(ts.id, true);
  ok(f.assignService("TS-13", { corridor: "TOR-SAR", from: "TOR", to: "SAR" })); advanceTo(c, f, 4000);
  f.record("TS-13", { distanceM: 1234, fuelKg: 3 });
  for (const ts of f.list()) f.setRendered(ts.id, false);                      // the scene is torn down / the camera moved away
  const snap = JSON.stringify(f.snapshot()), g = Fleet.restore(JSON.parse(snap), { now: c.now });
  assert.deepEqual(JSON.parse(JSON.stringify(g.snapshot())), JSON.parse(snap));
  assert.equal(g.audit().ok, true); assert.equal(g.vehicle("LOC-13").odometerM, 1234);
  assert.deepEqual(g.inventory(), f.inventory());
  advanceTo(c, g, 9000); assert.ok(g.audit().ok);
});

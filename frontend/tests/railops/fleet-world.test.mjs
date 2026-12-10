// The fleet inside the integrated RailOps World (real physics, interlocking and dispatcher on the vendored RailwayAssets modules):
// conservation, identity, boundary crossings, turnaround, maintenance, persistence when rendering is unloaded, and long operation.
import test from "node:test";
import assert from "node:assert/strict";
import { getRA } from "./_ra.mjs";
import { World } from "../../lib/railops/sim/world.js";
import { Fleet, STATES, defaultScenario, continuousScenario } from "../../lib/railops/sim/fleet.js";

const RA = await getRA();
const run = (w, sec) => { for (let i = 0; i < sec * 10; i++) w.substep(); };
const fresh = (o = {}) => new World({ RA, ...o });
const states = (ts) => ts.history.filter((h) => h.ev === "state").map((h) => h.to);

test("demonstration: the fleet is conserved, every sim train is bound to one real trainset, and nothing is created or lost", () => {
  const w = fresh(); const before = w.fleet.inventory(); const ids = [...w.fleet.vehicles.keys()].sort(); const sets = w.fleet.list().map((t) => [t.id, [...t.vehicles]]);
  for (let k = 0; k < 40; k++) {
    run(w, 60);
    const a = w.fleet.audit(); assert.ok(a.ok, `t=${w.t}: ${a.problems.join("; ")}`);
    const inv = w.fleet.inventory(); assert.equal(inv.trainsets, before.trainsets); assert.equal(inv.vehicles, before.vehicles);
    const bound = [...w.trains.values()].filter((t) => t.phase !== "gone").map((t) => t.trainset); assert.equal(new Set(bound).size, bound.length, "one trainset per sim train");
  }
  assert.deepEqual([...w.fleet.vehicles.keys()].sort(), ids, "same vehicle ids");
  assert.deepEqual(w.fleet.list().map((t) => [t.id, [...t.vehicles]]), sets, "no vehicle moved between sets");
  assert.equal(w.violations, 0); assert.deepEqual(w.bridge.problems, []); assert.deepEqual(w.fleet.anomalies, []);
  // 6 sets were on the tracks, 5 arrived through the boundary, 3 stored elsewhere: 14 sets, all accounted for
  const byLoc = w.fleet.inventory().trainsetsByLocation; assert.equal(Object.values(byLoc).reduce((a, b) => a + b, 0), 14);
});

test("leaving the modelled network is an explicit boundary crossing: the set stays accounted for, in transit, with its vehicles and measurements", () => {
  const w = fresh(); run(w, 1500);
  const left = w.fleet.log.filter((e) => e.kind === "left_network"); assert.ok(left.length >= 1, "a set departed");
  const e = left[0], ts = w.fleet.get(e.trainset);
  assert.equal(e.boundary, "OTT.W"); assert.ok(["transit", "node", "boundary", "modelled"].includes(ts.loc.kind));
  assert.ok(w.fleet.inventory().trainsetsByLocation["transit:OTT-TOR"] >= 1, "in transit on the corridor, not deleted");
  const sim = [...w.trains.values()].find((t) => t.id === w.fleet.log.find((x) => x.kind === "bound" && x.trainset === ts.id)?.trainId);
  assert.ok(sim?.phase === "gone" || !sim, "its sim train is gone from the world");
  const loco = w.fleet.vehicle(ts.vehicles[0]);
  assert.ok(loco.odometerM > 500, `odometer ${loco.odometerM}`); assert.ok(loco.fuelUsedKg > 0, "fuel used recorded"); assert.ok(loco.lastPose && Number.isFinite(loco.lastPose.x), "last known position kept");
  assert.ok(w.fleet.occupancy(ts) > 0 || ts.assignment, "passengers aboard travel with it");
  const first = ts.history.find((h) => h.ev === "left_network"); assert.ok(first && first.to === "TOR");
  // every vehicle of the set kept the same distance as its set mates
  assert.equal(new Set(w.fleet.vehiclesOf(ts).map((v) => Math.round(v.odometerM))).size, 1);
});

test("lifecycle in the world: terminate -> yard -> prepared -> service, and turnaround at the platform, with valid transitions throughout", () => {
  const w = fresh(); run(w, 4300);
  const seqs = w.fleet.list().map((t) => states(t));
  const has = (seq, ...want) => { let i = 0; for (const s of seq) if (s === want[i]) i++; return i === want.length; };
  assert.ok(seqs.some((s) => has(s, "in_service", "awaiting_departure", "deadheading", "turning_around", "deadheading", "preparing", "awaiting_departure", "deadheading", "in_service")), "terminated set: arrives, goes to the yard, is prepared and returns to service");
  assert.ok(seqs.some((s) => has(s, "in_service", "turning_around", "awaiting_departure", "in_service")), "turnaround at the platform");
  const walked = w.fleet.log.filter((e) => e.kind === "state" && /via/.test(e.why) && e.from !== "stored"); assert.deepEqual(walked.map((e) => `${e.trainset} ${e.from}>${e.to}`), [], "only the initial stored->preparing set-up needed a walk");
  const done = w.fleet.list().find((t) => t.counters.services >= 1); assert.ok(done, "a working was completed");
  const a = [...w.fleet.assignments.values()]; assert.ok(a.some((x) => x.status === "completed" && x.to === "OTT"), "an inbound working completed at Ottawa");
  assert.ok(a.some((x) => x.status === "running" && x.from === "OTT" || x.departedT), "an outbound working ran");
});

test("passenger occupancy follows the passenger simulation and is not created or lost across the boundary", () => {
  const w = fresh(); run(w, 330);
  const atStop = w.fleet.list().filter((t) => t.trainId && w.trains.get(t.trainId)?.stage === "at_stop");
  assert.ok(atStop.length >= 1);
  const ts = atStop.find((t) => w.fleet.occupancy(t) > 0) ?? atStop[0]; assert.ok(w.fleet.occupancy(ts) >= 0);
  run(w, 1100);
  const out = w.fleet.log.find((e) => e.kind === "left_network"); assert.ok(out);
  assert.ok(w.fleet.occupancy(w.fleet.get(out.trainset)) > 0, "boarded passengers leave with the set");
});

test("maintenance: a parked set is taken out of the dispatcher's hands, serviced, returned to operation and prepared again", () => {
  const sc = defaultScenario(); sc.timing.returnS = 60;
  const w = fresh({ fleetScenario: sc }); run(w, 20);
  const tr = w.trains.get("V6"), ts = w.fleet.get(tr.trainset); assert.equal(tr.stage, "stabled");
  const r = w.sendToMaintenance("V6", { durationS: 400, work: "brake inspection" }); assert.equal(r.ok, true, r.reason);
  assert.equal(ts.state, STATES.MAINTENANCE); assert.equal(tr.stage, "maintenance");
  run(w, 380); assert.equal(tr.stage, "maintenance", "the dispatcher leaves it alone even after its original ready time (330 s)"); assert.equal(tr.moving, false);
  run(w, 120); assert.ok([STATES.RETURNING, STATES.AWAITING_REASSIGNMENT, STATES.PREPARING].includes(ts.state), ts.state);
  run(w, 200); assert.notEqual(tr.stage, "maintenance");
  run(w, 900);
  const seq = states(ts); assert.ok(seq.includes("maintenance") && seq.includes("returning_to_operation"), seq.join());
  assert.ok(seq.lastIndexOf("in_service") > seq.indexOf("returning_to_operation"), "back in passenger service afterwards");
  assert.ok(w.fleet.vehiclesOf(ts).every((v) => v.mech.services === 1 && v.mech.condition === "serviceable"));
  assert.ok(w.fleet.audit().ok); assert.equal(w.violations, 0);
  const busy = fresh(); run(busy, 700);                                                       // a set dwelling at a platform / on the move is in service: refused
  const inService = [...busy.trains.values()].find((t) => t.phase !== "gone" && ["at_stop", "moving", "wait_route"].includes(t.stage)); assert.ok(inService);
  assert.equal(busy.sendToMaintenance(inService.id, {}).ok, false);
});

test("persistence when rendered assets are unloaded: tearing down every render object leaves the fleet untouched and operation continues", () => {
  const w = fresh(); run(w, 600);
  // a stand-in for view/actors.js: one handle per live sim train, disposed when the train leaves the scene
  const scene = new Map(); const sync = () => { const seen = new Set(); for (const tr of w.trains.values()) { if (tr.phase === "gone") continue; seen.add(tr.id); if (!scene.has(tr.id)) { scene.set(tr.id, { meshes: tr.cars.length }); w.fleet.setRendered(tr.trainset, true); } } for (const [id] of [...scene]) if (!seen.has(id)) { w.fleet.setRendered(w.trains.get(id)?.trainset, false); scene.delete(id); } };
  sync(); assert.ok(scene.size > 0 && w.fleet.list().some((t) => t.rendered));
  const strip = (s) => { const c = JSON.parse(JSON.stringify(s)); delete c.log; delete c.t; return c; };
  const before = strip(w.fleet.snapshot());
  for (const t of w.fleet.list()) w.fleet.setRendered(t.id, false); scene.clear();            // unload everything: camera elsewhere / scene disposed
  assert.deepEqual(strip(w.fleet.snapshot()), before, "identities, states, counters and positions are not part of the render layer");
  assert.ok(w.fleet.audit().ok); assert.equal(w.fleet.vehicles.size, 86);
  const g = Fleet.restore(JSON.parse(JSON.stringify(w.fleet.snapshot())), { now: () => w.t });   // and a cold restore from the persisted state agrees
  assert.deepEqual(strip(g.snapshot()), before); assert.deepEqual(g.inventory(), w.fleet.inventory());
  const loco = w.fleet.vehicle("LOC-02"); const d0 = loco.odometerM;
  run(w, 600); sync(); assert.ok(w.fleet.audit().ok); assert.ok(loco.odometerM >= d0, "vehicles keep accumulating while nothing is rendered");
  assert.equal(w.violations, 0);
});

test("placing a set takes an existing trainset (none is invented); door locks belong to the vehicle", () => {
  const w = fresh({ script: false });
  w.fleet.setDoorLock(w.fleet.get("TS-01").vehicles[2], true);
  const r = w.spawnVenture({ track: 3, u: 850, facing: 1 }); assert.equal(r.ok, true, r.reason);
  assert.equal(r.train.trainset, "TS-01"); assert.ok(r.train.lockedCars.has(2), "the locked car is still locked");
  assert.equal(w.fleet.get("TS-01").loc.kind, "modelled"); assert.equal(w.fleet.inventory().trainsets, 14);
  w.toggleCarLock(r.train.id, 3); assert.equal(w.fleet.vehicle(w.fleet.get("TS-01").vehicles[3]).mech.doorLocked, true);
  // 6 unplaced Ottawa sets + 2 stored at the depot = 8 can be placed; the 9th has no trainset
  let placed = 1; for (const [track, u] of [[4, 850], [5, 850], [6, 900], [7, 900], [8, 900], [2, 850], [1, 850]]) { const x = w.spawnVenture({ track, u, facing: 1 }); if (x.ok) placed++; else assert.match(x.reason, /trainset|occupied|fit|route/); }
  assert.ok(placed <= 8, `placed ${placed}`); assert.ok(w.fleet.audit().ok);
});

// 24 simulated hours of continuous operation through the real World: no scripted demo, the planner rotates sets over Ottawa-Toronto and Toronto-Sarnia.
const HOURS = Number(process.env.RAILOPS_HOURS ?? 48);
test(`continuous operation for ${HOURS} simulated hours (${(HOURS / 24).toFixed(1)} days): conservation holds, every set keeps working, sets cross the boundary both ways and are serviced`, { timeout: 15 * 60e3 }, () => {
  const sc = continuousScenario(); sc.servicing.intervalKm = 1500;                              // so servicing happens within the run
  const w = fresh({ continuous: true, fleetScenario: sc });
  const odo = new Map(); let lastSets = null;
  for (let h = 0; h < HOURS; h++) {
    run(w, 3600);
    const a = w.fleet.audit(); assert.ok(a.ok, `hour ${h}: ${a.problems.join("; ")}`);
    const inv = w.fleet.inventory(); assert.equal(inv.trainsets, 12); assert.equal(inv.vehicles, 12 * 6 + 2);
    for (const v of w.fleet.vehicles.values()) { assert.ok(v.odometerM >= (odo.get(v.id) ?? 0), `${v.id} odometer went backwards`); odo.set(v.id, v.odometerM); }
    const sets = w.fleet.list().map((t) => [t.id, [...t.vehicles].join()]).join("|"); if (lastSets) assert.equal(sets, lastSets, "vehicle identity is stable"); lastSets = sets;
  }
  assert.equal(w.violations, 0, "no occupancy violation"); assert.deepEqual(w.bridge.problems, []); assert.deepEqual(w.fleet.anomalies, []);
  const sets = w.fleet.list(), log = w.fleet.log;
  const crossIn = w.events.filter((e) => e.kind === "spawn" && e.approach).length, crossOut = w.events.filter((e) => e.kind === "despawn").length;
  assert.ok(crossIn >= HOURS / 3 && crossOut >= HOURS / 3, `boundary crossings in=${crossIn} out=${crossOut}`);
  for (const ts of sets) if (ts.state !== STATES.STORED) assert.ok(ts.counters.services >= Math.floor(HOURS / 12), `${ts.id} ran only ${ts.counters.services} workings`);
  assert.ok(sets.some((t) => t.assignmentHistory.some((id) => w.fleet.assignments.get(id).corridor === "TOR-SAR")), "Toronto-Sarnia workings ran");
  assert.ok(sets.some((t) => t.assignmentHistory.some((id) => w.fleet.assignments.get(id).corridor === "OTT-TOR" && w.fleet.assignments.get(id).to === "TOR") && t.assignmentHistory.some((id) => w.fleet.assignments.get(id).to === "OTT")), "Ottawa-Toronto then back");
  if (HOURS >= 24) { assert.ok(sets.some((t) => t.counters.maintenance > 0), "servicing happened"); assert.ok(log.some((e) => e.kind === "maintenance_done")); }
  const seen = new Set(log.filter((e) => e.kind === "state").map((e) => e.to)); for (const s of ["in_service", "awaiting_departure", "deadheading", "turning_around", "preparing", "awaiting_reassignment"]) assert.ok(seen.has(s), `state ${s} reached`);
  assert.ok(w.trains.size < 12, `gone trains are purged (${w.trains.size})`);
});

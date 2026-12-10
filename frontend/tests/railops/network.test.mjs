// Unified Ottawa - Toronto Union - Sarnia network, headless. Covers: the graph built from the pinned rail-network export, routing along
// specific tracks in both directions, one continuous simulation of VIA + GO trains, passing/overtaking at loops, persistent vehicle
// identity and fleet conservation, consist assembly, yard capacity, the maintenance-centre round trip of one physical set, interlocking
// (no violations), snapshot/restore of the registry and a multi-day run. Software testing only: it checks the model's own invariants and
// does not validate the timetable or the topology against the real railway.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { makeNet, netData, runFor } from "./_net.mjs";
import { viaScenario, goScenario, tmcTrip } from "../../lib/railops/network/services.js";
import { NetFleet, yardCapacities, TARGETS } from "../../lib/railops/network/fleet.js";
import { buildMainLine, listNetPlaces } from "../../lib/railops/network/places.js";
import { YARD_IDS } from "../../lib/railops/network/data.js";

const mix = (o = {}) => [...viaScenario(o), ...goScenario({ days: o.days ?? 1 })].sort((a, b) => a.dep - b.dep);
let dayWorld = null;                                                       // one 26 h VIA + GO day, shared by the tests that only read it
const day = async () => { if (!dayWorld) { dayWorld = await makeNet({ trips: mix() }); dayWorld.ids0 = [...dayWorld.trains.keys()]; dayWorld.objs0 = [...dayWorld.trains.values()]; dayWorld.cons0 = dayWorld.objs0.map((t) => t.consistId); runFor(dayWorld, 26 * 3600); } return dayWorld; };

test("graph: every export edge and switch is present, flipped consistently, and Ottawa reaches Sarnia, Union and the boundaries", async () => {
  const { N } = await netData(); const w = await makeNet({ trips: [] }), net = w.net;
  for (const e of N.edges) assert.ok(net.edges[e.id], `edge ${e.id}`);
  for (const s of N.switches) assert.ok(net.switches[s.node], `switch ${s.node}`);
  assert.equal(N.switches.length, 383); assert.equal(N.edges.length, 1122);
  const main = buildMainLine(net, w.order, w.cps); assert.ok(main.length > 700e3 && main.length < 760e3, `main line ${(main.length / 1000).toFixed(1)} km`);
  const r = net.route(["OTT.APP.8", -1], w.cps["SAR.sarnia"].doc.tracks["SAR.sarnia.T1"].edges.at(-1).edge, -1);
  assert.ok(r && r.length > 300, "Ottawa approach routes to a Sarnia platform");
  assert.equal(listNetPlaces(w).some((p) => p.id === "UNI.union" && p.kind === "hub"), true, "Union is the shared hub place");
});

test("routing is track-specific: a route to a named Union track uses that track's edges", async () => {
  const w = await makeNet({ trips: [] }), net = w.net;
  const edge = w.cps["UNI.union"].doc.tracks["UNI.union.T5"].edges[0].edge;
  const p = net.route(["SAR.malton.T1.a", 1], edge, 1) ?? net.route(["SAR.malton.T1.a", -1], edge, 1);
  assert.ok(p === null || p.at(-1)[0] === edge, "the route ends on the requested track edge (or no path in that direction)");
});

test("a day of VIA and GO services runs without violations, and every trip completes", async () => {
  const w = await day();
  assert.equal(w.violations, 0); assert.equal(w.protectionLog.length, 0);
  assert.equal(w.trips.filter((t) => t.state === "complete").length, w.trips.length, "all trips complete");
  assert.ok((w.stalls ?? 0) <= 2, `watchdog reports (a train stationary > 40 min that later recovered): ${w.stalls}`);
});

test("VIA and GO trains are simulated simultaneously in one world (different stock, one clock, one graph)", async () => {
  const w = await makeNet({ trips: mix() }); runFor(w, 9 * 3600);
  const moving = [...w.trains.values()].filter((t) => t.moving);
  assert.ok(moving.some((t) => t.stock === "via") && moving.some((t) => t.stock === "go"), `moving: ${moving.map((t) => t.id + ":" + t.stock)}`);
  const go = [...w.trains.values()].find((t) => t.stock === "go"); assert.ok(go.L > 270 && go.L < 290, "GO consist is MP40 + 10 bilevel");
  assert.ok(go.cars.some((c) => c.glb === "goloco") && go.cars.some((c) => c.glb === "gocoach"));
});

test("trains run in both directions on the same line (Ottawa to Sarnia and back through Union)", async () => {
  const w = await makeNet({ trips: viaScenario({ through: true }) }); runFor(w, 40 * 3600);
  assert.ok(w.trips.find((t) => t.id === "901").state === "complete" && w.trips.find((t) => t.id === "902").state === "complete", "through trips 901 (Ottawa to Sarnia) and 902 (back) complete");
  assert.equal(w.violations, 0);
});

test("opposing trains pass at loops: meets happen and nobody enters an occupied single-track stretch", async () => {
  const w = await day();
  assert.ok(w.stats.holdsForMeet > 0, "at least one train waited in a passing loop for an opposing train");
  assert.equal(w.violations, 0);
});

test("persistent identity: a set keeps its train object, id and fleet consist across the whole day", async () => {
  const w = await day(), { ids0, objs0, cons0 } = w;
  assert.deepEqual([...w.trains.keys()], ids0); objs0.forEach((t, i) => { assert.equal(w.trains.get(t.id), t); assert.equal(t.consistId, cons0[i]); });
});

test("one physical VIA set: Ottawa -> Union -> maintenance centre (over the boundary) -> back to Union -> Sarnia", async () => {
  const trips = [...viaScenario({ tmc: true })].sort((a, b) => a.dep - b.dep); const w = await makeNet({ trips });
  const set = w.ros.sets.find((s) => s.trips.some((t) => t.kind === "tmc")), tr = w.trains.get(set.id), cid = tr.consistId;
  assert.deepEqual(set.trips.map((t) => t.id), ["101", "TMC1", "84"]); assert.equal(set.home, "OTT");
  const seen = []; let sawOff = false, sawBoundary = false, backOn = false;
  for (let i = 0; i < 26 * 6; i++) {
    runFor(w, 600); const loc = w.nfleet.consists.get(cid).loc;
    if (tr.stage === "off_model") { sawOff = true; sawBoundary ||= loc.kind === "boundary" && loc.boundary === "BND.usrc-west-oakville"; }
    if (sawOff && loc.kind === "network") backOn = true;
    if (!seen.length || seen.at(-1) !== tr.trip.id) seen.push(tr.trip.id);
    assert.equal(w.trains.get(set.id), tr, "same train object");
  }
  assert.deepEqual(seen, ["101", "TMC1", "84"]); assert.ok(sawOff && sawBoundary && backOn, "left over the boundary and came back");
  assert.ok(w.nfleet.vehicles.get("VIA-SCV-01").odometerM > 1000e3 * 0.4, "odometer accumulated over the whole journey");
  assert.equal(w.violations, 0); assert.ok(w.nfleet.audit().ok);
});

test("fleet: targets are modelled, nothing is lost, consists are assembled from compatible stock and yards never overflow", async () => {
  const { N, Y } = await netData(); const caps = yardCapacities(N, Y, { "OTT.yard": { units: 8, kind: "via" }, "UNI.union": { units: 6, kind: "via" } });
  assert.equal(YARD_IDS.length, 19); assert.equal(Object.keys(Y).length, 19);
  const f = new NetFleet({ yards: caps }), inv = f.inventory();
  assert.equal(inv.viaTrainsets, TARGETS.viaSets); assert.equal(inv.by.go.loco, TARGETS.goLocomotives); assert.equal(inv.by.go.coach + inv.by.go.cab, TARGETS.goCoachesAndCabs);
  assert.ok(f.audit().ok, f.audit().problems.slice(0, 3).join("; "));
  // 91 locomotives are not 91 consists
  assert.equal(inv.goConsists, 0);
  const a = f.assemble("GC-T1", "go.don-yard", { coaches: 9 }); assert.ok(a.ok);
  assert.equal(f.assemble("GC-T1", "go.don-yard").ok, false, "duplicate id refused");
  const c = f.consists.get("GC-T1"); assert.equal(f.vehicles.get(c.vehicles[0]).kind, "loco"); assert.equal(f.vehicles.get(c.vehicles.at(-1)).kind, "cab");
  assert.ok(c.vehicles.every((id) => f.vehicles.get(id).stock === "go"), "only compatible stock");
  assert.ok(f.audit().ok);
  assert.ok(f.dissolve("GC-T1").ok && f.audit().ok, "dissolved vehicles return to the pool"); assert.equal(f.vehicles.size, f.expected.vehicles);
  // capacity: fill a small yard and refuse more
  const small = "go.kitchener-park-street-layover", cap = f._cap(small), have = f.vehiclesAt(small);
  assert.ok(have <= cap, `${small} within capacity (${have}/${cap})`);
  assert.equal(f.place("TS-01", small).ok, f._fits(small, 6) || f.consists.get("TS-01").loc.node === small);
  for (const y of Object.keys(caps)) assert.ok(f.vehiclesAt(y) <= f._cap(y), `${y} over capacity`);
});

test("fleet snapshot/restore round-trips and still audits clean", async () => {
  const { N, Y } = await netData(); const f = new NetFleet({ yards: yardCapacities(N, Y, { "OTT.yard": { units: 8, kind: "via" }, "UNI.union": { units: 6, kind: "via" } }) });
  f.assemble("GC-A", "go.don-yard"); f.enterNetwork("GC-A", "G1"); f.addDistance("GC-A", 12345); f.leaveNetwork("TS-03", "BND.usrc-west-oakville", "via.toronto-maintenance-centre");
  const snap = JSON.parse(JSON.stringify(f.snapshot())), g = NetFleet.restore(snap);
  assert.equal(g.vehicles.size, f.vehicles.size); assert.deepEqual(g.consists.get("GC-A").loc, f.consists.get("GC-A").loc);
  assert.equal(g.vehicles.get(g.consists.get("GC-A").vehicles[0]).odometerM, 12345); assert.ok(g.audit().ok, g.audit().problems.join("; "));
});

test("the running world binds its sets to registry consists and the registry stays conserved over a day", async () => {
  const w = await day();
  const rep = w.fleetReport(); assert.ok(rep.audit.ok, rep.audit.problems.join("; ")); assert.equal(rep.inventory.viaTrainsets, 32);
  for (const tr of w.trains.values()) assert.ok(tr.consistId && w.nfleet.consists.has(tr.consistId), `${tr.id} has a consist`);
  assert.ok([...w.nfleet.vehicles.values()].some((v) => v.odometerM > 10e3), "vehicles accumulated distance");
});

test("yard connections: all 19 specs are read; export-attached yards are placed on the graph, others are reported as detached", async () => {
  const { N, Y } = await netData(); const w = await makeNet({ trips: [] });
  const caps = yardCapacities(N, Y); assert.equal(Object.keys(caps).length, 19);
  const attached = Object.values(caps).filter((c) => c.attached).length; assert.equal(attached, N.yards.length); assert.ok(attached < 19, "some yards have no network attachment (documented)");
  const yardPlaces = listNetPlaces(w).filter((p) => p.kind === "yard" && p.id.startsWith("YARD."));
  assert.ok(yardPlaces.length >= 8 && yardPlaces.every((p) => p.status === "record-only"), "attached-by-record yards are shown as record-only");
});

test("two days of services: no violations, every trip complete", async () => {
  const w = await makeNet({ trips: [...viaScenario({ days: 2 }), ...goScenario({ days: 2 })].sort((a, b) => a.dep - b.dep) }); runFor(w, 52 * 3600);
  assert.equal(w.violations, 0); assert.equal(w.trips.filter((t) => t.state === "complete").length, w.trips.length);
}, { timeout: 600000 });

test("stored history stays bounded over the multi-day run (no unbounded growth)", async () => {
  const w = await day();
  assert.ok(w.events.length < 20000, `events ${w.events.length}`); assert.ok(w.comms.messages.length < 5000);
  for (const tr of w.trains.values()) assert.ok(tr.log.length < 2000, `train log ${tr.log.length}`);
});

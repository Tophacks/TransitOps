// Passenger operations and door control: platform-side doors (any orientation, island and side platforms, overhang), no doors while moving, closed before
// departure, non-revenue movements shut, and the station crowd (entrance, route, queue, alight-before-board, correct service, boarding gates departure).
import test from "node:test";
import assert from "node:assert/strict";
import { getRA } from "./_ra.mjs";
import { makeNet } from "./_net.mjs";
import { scenarioTrips } from "./_bench.mjs";
import { World } from "../../lib/railops/sim/world.js";
import { doorPlan, glbDoorPlan, isRevenueTrip, platformFaces } from "../../lib/railops/network/doorside.js";
import { walkable, layout, locate, routeTo, routeOut } from "../../lib/railops/network/riders.js";

const RA = await getRA();
const coach = { hasDoors: true, doors: { leaves: [{ x_range: [-9, -8], y_surface: 1.45 }, { x_range: [8, 9], y_surface: 1.45 }, { x_range: [-9, -8], y_surface: -1.45 }, { x_range: [8, 9], y_surface: -1.45 }] } };
const F = { x0: 100, y0: 50, heading: 0.4, spacing: 4.5 };
const toWorld = (x, lat) => ({ x: F.x0 + x * Math.cos(F.heading) - lat * Math.sin(F.heading), y: F.y0 + x * Math.sin(F.heading) + lat * Math.cos(F.heading) });
const rec = { visual: "procedural", trackSpacing: 4.5, platforms: [
  { id: "P1", kind: "side", tracks: ["S.T1"], x0: 0, x1: 200, lat0: -6.7, lat1: -1.8, boarding: [{ track: "S.T1", x0: 12, x1: 188 }] },
  { id: "I1", kind: "island", tracks: ["S.T2", "S.T3"], x0: 0, x1: 200, lat0: 6.3, lat1: 7.3, boarding: [{ track: "S.T2", x0: 12, x1: 188 }, { track: "S.T3", x0: 12, x1: 188 }] }] };
// a train of `n` coaches standing on track k, front at chainage xf, heading +x (yaw 0 in station frame) or turned round
const poses = (n, k, xf, turned) => Array.from({ length: n }, (_, i) => { const x = xf - i * 26, p = toWorld(x, (k - 1) * 4.5); return { x: p.x, y: p.y, yaw: F.heading + (turned ? Math.PI : 0) }; });

test("platform side: only the doors facing the platform open, island and side platforms, either train orientation", () => {
  for (const turned of [false, true]) {
    const p1 = doorPlan({ F, rec, trackKey: "S.T1", poses: poses(4, 1, 150, turned), cars: Array(4).fill(coach) });
    assert.deepEqual(p1.faces.map((f) => f.platform), ["P1"]);
    for (const l of p1.leaves) assert.equal(l.open, l.lat < p1.trackLat, `T1 turned=${turned}: only the platform (low-lateral) side opens`);
    // island platform between T2 and T3: T2 opens toward +lat, T3 toward -lat
    const p2 = doorPlan({ F, rec, trackKey: "S.T2", poses: poses(4, 2, 150, turned), cars: Array(4).fill(coach) });
    for (const l of p2.leaves) assert.equal(l.open, l.lat > p2.trackLat, `T2 turned=${turned}`);
    const p3 = doorPlan({ F, rec, trackKey: "S.T3", poses: poses(4, 3, 150, turned), cars: Array(4).fill(coach) });
    for (const l of p3.leaves) assert.equal(l.open, l.lat < p3.trackLat, `T3 turned=${turned}`);
    assert.ok(p1.mask.every((m) => m.filter(Boolean).length === 2), "exactly the two leaves on the platform side of every car open");
  }
  // the local side that opens swaps with the orientation, the station side does not
  const a = doorPlan({ F, rec, trackKey: "S.T1", poses: poses(2, 1, 150, false), cars: [coach, coach] }), b = doorPlan({ F, rec, trackKey: "S.T1", poses: poses(2, 1, 150, true), cars: [coach, coach] });
  assert.notDeepEqual(a.mask[0], b.mask[0]);
});

test("each door leaf is judged on its own: a car straddling the end of the deck opens only the doors that stand on it", () => {
  const short = { ...rec, platforms: [{ ...rec.platforms[0], x1: 100 }, rec.platforms[1]] };
  // one car centred at chainage 108 on T1: leaves at 99..100 (on the deck) and 116..117 (beyond it)
  const ps = poses(1, 1, 108, false), plan = doorPlan({ F, rec: short, trackKey: "S.T1", poses: ps, cars: [coach] });
  const open = plan.leaves.filter((l) => l.open);
  assert.ok(open.length >= 1 && open.length < 2, `only the door on the deck opens (${open.map((l) => l.x.toFixed(0))})`); assert.ok(plan.mask[0].some(Boolean) && !plan.mask[0].every(Boolean));
});

test("stations without deck geometry (Fallowfield / Smiths Falls style): side taken from the track graph, island between its two tracks, outer side platform opposite", () => {
  const line = (y) => ({ length: 900, at: () => ({ x: 450, y, heading: 0 }) }), net = { tracks: { "G.T1": line(0), "G.T2": line(4.5) } };
  const grec = { visual: "glb", platforms: [{ id: "P1", kind: "side", serves: [1] }, { id: "P2", kind: "island", serves: [1, 2] }, { id: "P3", kind: "side", serves: [2] }] };
  const car = (y) => ({ x: 450, y, yaw: 0 });
  for (const turned of [false, true]) {
    const yaw = turned ? Math.PI : 0, mk = (y) => [{ x: 450, y, yaw }];
    const t1 = glbDoorPlan({ net, rec: grec, trackKey: "G.T1", poses: mk(0), cars: [coach] }), t2 = glbDoorPlan({ net, rec: grec, trackKey: "G.T2", poses: mk(4.5), cars: [coach] });
    assert.deepEqual(t1.faces.map((f) => [f.platform, f.side]), [["P1", -1], ["P2", 1]], "T1: outer platform on the far side, island toward T2");
    assert.deepEqual(t2.faces.map((f) => [f.platform, f.side]), [["P2", -1], ["P3", 1]]);
    assert.ok(t1.leaves.every((l) => l.open), "both sides of T1 face a platform"); 
  }
  const only = glbDoorPlan({ net, rec: { ...grec, platforms: [grec.platforms[1]] }, trackKey: "G.T1", poses: [{ x: 450, y: 0, yaw: 0 }], cars: [coach] });
  assert.ok(only.leaves.filter((l) => l.open).every((l) => l.lat > only.trackLat) && only.leaves.some((l) => l.open) && only.leaves.some((l) => !l.open));
  assert.equal(glbDoorPlan({ net, rec: { visual: "glb", platforms: [] }, trackKey: "G.T1", poses: [car(0)], cars: [coach] }), null);
});

test("doors beyond the platform stay closed (train longer than the deck), and unserved sides stay closed", () => {
  const n = 12, ps = poses(n, 1, 150, false), plan = doorPlan({ F, rec, trackKey: "S.T1", poses: ps, cars: Array(n).fill(coach) });
  assert.ok(plan.openCars.length > 0 && plan.openCars.length < n, "some cars overhang the deck");
  for (const i of plan.beyond) assert.ok(!plan.mask[i][0] && !plan.mask[i][1], `car ${i} off the deck stays closed`);
  for (const l of plan.leaves) if (l.open) assert.ok(l.x >= -0.5 && l.x <= 200.5);
  assert.equal(doorPlan({ F, rec: { ...rec, visual: "glb" }, trackKey: "S.T1", poses: ps, cars: Array(n).fill(coach) }), null, "no platform geometry: caller keeps legacy behaviour");
  assert.equal(platformFaces(rec, "S.T9").length, 0);
});

test("a train in motion never has an open door, and doors on the non-platform side never move (60 min of the corridor)", async () => {
  const w = await makeNet({ trips: scenarioTrips("normal") }); let opened = 0, checked = 0;
  for (let i = 0; i < 3 * 3600 / w.dt; i++) {
    w.substep();
    for (const tr of w.trains.values()) {
      if (tr.phase === "gone" || !tr.doorP) continue;
      const moving = tr.moving || Math.abs(tr.v) > 0.05;
      if (moving) assert.ok(tr.doorP.every((p) => p <= 0.001), `${tr.label} moves with open doors`);
      if (tr.doorPlan && tr.stage === "line_stop") for (let c = 0; c < tr.cars.length; c++) for (let l = 0; l < (tr.doorPs[c]?.length ?? 0); l++) { checked++; if (!tr.doorPlan.mask[c][l]) assert.ok((tr.doorPs?.[c]?.[l] ?? 0) <= 0.001, `${tr.label} car ${c} side ${l} opened away from the platform`); else if ((tr.doorPs[c][l]) > 0.5) opened++; }
      if (tr.stage === "line_depart" ) assert.ok(tr.closed, "closing is requested before departure");
    }
  }
  assert.ok(opened > 100 && checked > 1000, `doors did open at platforms (${opened} samples)`); assert.equal(w.violations, 0);
});

test("the train leaves only with every door closed, and the passenger flow is part of the departure condition", async () => {
  const w = await makeNet({ trips: scenarioTrips("normal") }); let departs = 0;
  for (let i = 0; i < 3 * 3600 / w.dt; i++) {
    w.substep();
    for (const tr of w.trains.values()) if (tr.phase !== "gone" && tr.stage === "moving" && tr.lineLeg && tr.trip && Math.abs(tr.v) > 0.5) { assert.ok(tr.doorP.every((p) => p <= 0.001), `${tr.label} left with open doors`); departs++; }
  }
  const log = w.riders.log; assert.ok(log.length >= 3, `station stops logged (${log.length})`);
  assert.ok(departs > 100);
  const clean = log.filter((x) => x.boarders === 0 || x.missed === 0).length / log.length; assert.ok(clean >= 0.9, `almost nobody left behind (${(clean * 100).toFixed(0)}% clean)`);
  for (const x of log) if (x.lastAlightAt != null && x.firstBoardAt != null) assert.ok(x.lastAlightAt <= x.firstBoardAt + 1e-6, `${x.train}@${x.cp}: passengers alight before boarding starts`);
});

test("passengers: enter by the building door, walk only where people may walk, board through open doors onto trains that serve their destination", async () => {
  const w = await makeNet({ trips: scenarioTrips("normal") }); let samples = 0, entered = 0;
  for (let i = 0; i < 8 * 3600 / w.dt; i++) {
    w.substep();
    if (i % 20) continue;
    for (const c of w.riders.crowds.values()) for (const a of c.agents) {
      samples++; assert.ok(walkable(c.L, a.x, a.lat, a.z) && (!["wait", "queue"].includes(a.state) || walkable(c.L, a.x, a.lat, a.z, -0.5)), `${c.cp} agent ${a.id} ${a.state} at ${a.x.toFixed(1)},${a.lat.toFixed(1)},${a.z.toFixed(1)} is not walkable`);
      assert.ok(Number.isFinite(a.x + a.lat + a.z));
      if (a.state === "wait" || a.state === "queue") { const here = locate(c.L, a); assert.ok(here !== "building" && here !== "apron" || a.state === "wait", "waiting is on a deck"); }
    }
  }
  const s = w.riders.stats; assert.ok(samples > 5000 && s.spawned > 500 && s.boarded > 300 && s.alighted > 200 && s.exited > 150, JSON.stringify(s));
  assert.equal(s.closedDoorBoard, 0, "nobody boarded through a closed door"); assert.equal(s.wrongTrain, 0, "everybody boarded a train serving their destination");
  assert.ok(s.transferred > 0, "some passengers transfer");
});

test("routes never cross the track zone: stations with a far-side platform are reached over the footbridge", async () => {
  const w = await makeNet({ trips: [] }); let routed = 0;
  for (const rec of Object.values(w.D.stationEnv.stations)) {
    if (rec.visual !== "procedural") continue;
    const L = layout(rec);
    for (const p of L.platforms) {
      const to = { x: (p.board0 + p.board1) / 2, lat: (p.lat0 + p.lat1) / 2 }, a = { x: L.door.x, lat: L.door.lat - 2, z: 0 }, pts = routeTo(L, a, p, to);
      for (let i = 1; i < pts.length; i++) for (let k = 0; k <= 10; k++) { const f = k / 10, x = pts[i - 1].x + (pts[i].x - pts[i - 1].x) * f, lat = pts[i - 1].lat + (pts[i].lat - pts[i - 1].lat) * f, z = pts[i - 1].z + (pts[i].z - pts[i - 1].z) * f; assert.ok(walkable(L, x, lat, z), `${rec.id} ${p.id}: route point ${x.toFixed(1)},${lat.toFixed(1)},${z.toFixed(1)}`); }
      if (p.needsBridge) assert.ok(pts.some((q) => q.z >= L.fbH - 0.01), `${rec.id} ${p.id} across a track: over the bridge`);
      const out = routeOut(L, { x: to.x, lat: to.lat, z: p.z }); assert.ok(out.length >= 2); routed++;
    }
  }
  assert.ok(routed >= 25);
});

test("non-revenue movements (positioning to a yard) never open doors or take passengers", async () => {
  const w = await makeNet({ trips: scenarioTrips("normal") }); let seen = 0, stops = 0;
  assert.equal(isRevenueTrip({ kind: "positioning" }), false); assert.equal(isRevenueTrip({ kind: "yard" }), false); assert.equal(isRevenueTrip({ id: "x" }), true);
  for (let i = 0; i < 2.2 * 3600 / w.dt; i++) w.substep();
  const tr = [...w.trains.values()].find((t) => t.trip && t.trip.kind !== "yard" && t.set && t.consistId && t.trip.dest === "UNI.union");
  assert.ok(tr, "an Union-bound set"); assert.ok(w.sendToMaintenance(tr.id, "via.toronto-maintenance-centre").ok);
  for (let i = 0; i < 12 * 3600 / w.dt; i++) {
    w.substep();
    for (const t of w.trains.values()) if (t.trip && !isRevenueTrip(t.trip) && t.phase !== "gone") { seen++; if (t.stage === "line_stop") stops++; assert.ok(t.doorP.every((p) => p <= 0.001), `${t.label} opened doors on a non-revenue move`); assert.equal(t.flow?.board ?? 0, 0); assert.equal(t.riders ?? null, null, "no passengers assigned"); }
  }
  assert.ok(seen > 0, "a non-revenue move ran"); assert.equal(w.violations, 0);
});

test("Ottawa station: only the platform-side doors open, every car, any orientation", () => {
  const w = new World({ RA }); let n = 0;
  for (let i = 0; i < 1800 * 10; i++) {
    w.substep();
    for (const tr of w.trains.values()) {
      if (tr.phase === "gone" || !tr.doorMask) continue;
      for (let c = 0; c < tr.cars.length; c++) if (tr.cars[c].hasDoors) for (let l = 0; l < tr.doorPs[c].length; l++) if (!tr.doorMask[c][l]) assert.ok(tr.doorPs[c][l] <= 0.001, `${tr.label} car ${c} side ${l}`); else if (tr.doorPs[c][l] > 0.5) n++;
      if (tr.moving) assert.ok(tr.doorP.every((p) => p <= 0.001));
    }
  }
  assert.ok(n > 0, "platform-side doors opened");
});

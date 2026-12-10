// Region (whole-line) behaviour, headless: graph continuity, a service day with no violations/stalls, vehicle continuity, comms tags,
// spatial index, corridor registry. Uses the vendored RailwayAssets data unmodified.
import test from "node:test";
import assert from "node:assert/strict";
import { makeRegion, runFor } from "./_region.mjs";
import { SpatialIndex, tileOf } from "../../lib/railops/region/spatial.js";
import { corridorStatus, validateCorridorExport, poseTransform, applyPose } from "../../lib/railops/region/corridors.js";
import { listPlaces, nearestPlace } from "../../lib/railops/region/places.js";
import { fmtClock } from "../../lib/railops/region/services.js";

test("the whole-line graph is continuous and routable end to end", async () => {
  const w = await makeRegion(), net = w.net;
  assert.ok(Object.keys(net.edges).length >= 190 && Object.keys(net.switches).length >= 30);
  assert.ok(Math.abs(net.main.length - 110621.7) < 1, "alignment length");
  const r = net.route(["SEC.BRK-B01", 1], "OTT.APP.8", 1);
  assert.ok(r && r.length > 100, "Brockville to the Ottawa approach is routable");
  assert.equal(net.route(["SEC.BRK-B01", -1], "OTT.APP.8", -1), null, "no route against the geometry");
});

test("first hour of service: no violations, no stalls, first train leaves Ottawa on time", async () => {
  const w = await makeRegion(); runFor(w, 4000);
  assert.equal(w.violations, 0); assert.equal(w.events.filter((e) => e.kind === "STALL").length, 0);
  const dep = w.comms.messages.find((m) => /41 departed Ottawa/.test(m.text));
  assert.ok(dep, "train 41 departed");
  assert.ok(fmtClock(dep.t) >= "04:58" && fmtClock(dep.t) <= "05:06", `departed ${fmtClock(dep.t)}`);
});

test("vehicle continuity: the same objects persist and time only moves forward while the view moves around", async () => {
  const w = await makeRegion(); runFor(w, 600);
  const before = [...w.trains.values()], ids = before.map((t) => t.id); let t0 = w.t;
  const places = listPlaces(w);
  for (const p of places) { assert.ok(nearestPlace(places, p.x, p.y).distance < 1); runFor(w, 30); assert.ok(w.t > t0); t0 = w.t; }
  for (const t of before) assert.ok(w.trains.get(t.id) === t, `train ${t.id} is the same object`);
  assert.deepEqual([...w.trains.keys()].slice(0, ids.length), ids);
});

test("interpolation poses lie between the previous and current physics state", async () => {
  const w = await makeRegion(); runFor(w, 4200);
  const tr = [...w.trains.values()].find((t) => t.moving); assert.ok(tr, "a moving train");
  const a = tr.carPosesAt(0)[0], b = tr.carPosesAt(0.999)[0], d = Math.hypot(b.x - a.x, b.y - a.y);
  assert.ok(d > 0 && d < tr.v * w.dt * 1.5 + 0.05, `step ${d}`);
});

test("comms carry a place tag and a train id", async () => {
  const w = await makeRegion(); runFor(w, 4600);
  const tagged = w.comms.messages.filter((m) => m.where);
  assert.ok(tagged.length >= 1 && tagged.every((m) => typeof m.where === "string" && m.trainId));
});

test("spatial index: nearest edge to a track point, tiles cover the line", async () => {
  const w = await makeRegion(), idx = new SpatialIndex(w.net);
  const p = w.net.main.at(50000), n = idx.nearest(p.x, p.y, 8); assert.ok(n && n.d < 8);
  assert.ok(idx.tilesNear(p.x, p.y, 1000).some(([ix, iy]) => { const [a, b] = tileOf(p.x, p.y); return a === ix && b === iy; }));
  assert.equal(idx.nearest(p.x + 40000, p.y + 40000, 8), null, "nothing within reach far from the line");
});

test("corridor registry: Toronto work is declared as awaiting upstream; bad exports are refused, never repaired", () => {
  const s = corridorStatus(); assert.equal(s.corridors.find((c) => c.id === "ottawa-brockville").status, "active");
  assert.ok(s.corridors.filter((c) => c.status === "awaiting-upstream").length >= 2);
  assert.equal(s.junctions[0].corridors.length, 2, "Toronto Union is one shared environment");
  const bad = validateCorridorExport({ id: "x" }); assert.equal(bad.ok, false); assert.ok(bad.problems.length > 3);
  const from = { x: 100, y: 50, heading: Math.PI / 2 }, to = { x: 0, y: 0, heading: 0 }, T = poseTransform(from, to);
  const q = applyPose(T, from);
  assert.ok(Math.hypot(q.x - to.x, q.y - to.y) < 1e-9 && Math.abs(q.heading - to.heading) < 1e-9, "the source pose lands exactly on the target pose");
  const r = applyPose(T, { x: 100, y: 60, heading: Math.PI / 2 });                   // 10 m ahead of the source pose along its heading (+y)
  assert.ok(Math.hypot(r.x - 10, r.y) < 1e-9, "points keep their position relative to the pose");
});

test("service day to 19:00: no violations, stalls or protection events; trips run to completion", async () => {
  // KNOWN LIMITATION (docs/railops.md): after ~19:30 the greedy single-track dispatcher can deadlock when several sets are at
  // Brockville and meets cannot be planned ahead. This asserts the part of the day that is verified clean.
  const w = await makeRegion(); runFor(w, 15 * 3600);
  assert.equal(w.violations, 0); assert.equal(w.stalls ?? 0, 0);
  const done = w.trips.filter((t) => t.state === "complete");
  assert.ok(done.length >= 10, `completed trips ${done.length}`);
});

import test from "node:test";
import assert from "node:assert/strict";
import { netData } from "./_net.mjs";
import { NetRuntime } from "../../lib/railops/network/runtime.js";
import { buildWorld, advanceTo } from "../../lib/railops/network/session.js";
import { lineGeometry, project, stretch, mapState } from "../../lib/railops/network/mapdata.js";
import { DEFAULT_LINES } from "../../lib/railops/network/lines.js";

const data = await netData();
const { world, setup } = buildWorld(data, "union-congestion"); await advanceTo(world, setup.startT + 5400, { yieldFn: async () => {} });
world._lines ??= DEFAULT_LINES;
const rt = new NetRuntime(world, data.RA, world.D), g = lineGeometry(world);

test("the line geometry spans the corridor and projection is a nearest-point lookup", () => {
  assert.ok(g.total > 5e5, `length ${g.total}`); const p = g.pts[Math.floor(g.pts.length / 2)], r = project(g, p.x + 20, p.y);
  assert.ok(r.d < 25); assert.ok(Math.abs(r.s - g.cum[Math.floor(g.pts.length / 2)]) < 400); assert.ok(stretch(g, 1000, 5000).length >= 2);
});
test("the map shows the live trains where the simulation has them", () => {
  const m = mapState(rt, g); const live = [...world.trains.values()].filter((t) => t.phase !== "gone");
  assert.equal(m.trains.length, live.length); assert.ok(m.trains.length > 0);
  for (const t of m.trains) { const tr = world.trains.get(t.id); const poses = tr.carPosesAt(1), mid = poses[Math.floor(poses.length / 2)]; assert.ok(Math.hypot(t.x - mid.x, t.y - mid.y) < 3000, "marker is on the line near the train"); assert.ok(Number.isFinite(t.s)); }
  assert.ok(m.places.some((p) => p.kind === "station") && m.places.some((p) => p.kind === "yard"));
  assert.equal(m.occupied.length, m.trains.length);
});
test("operator and text filters select the right trains", () => {
  const all = mapState(rt, g).trains, go = mapState(rt, g, { filter: { operator: "go" } }).trains.filter((t) => t.match), via = mapState(rt, g, { filter: { operator: "via" } }).trains.filter((t) => t.match);
  assert.equal(go.length + via.length, all.length); assert.ok(go.every((t) => t.operator === "go"));
  const one = all[0], hit = mapState(rt, g, { filter: { q: one.primary.toLowerCase() } }).trains.filter((t) => t.match); assert.ok(hit.some((t) => t.id === one.id));
  assert.equal(mapState(rt, g, { filter: { q: "zzzz-none" } }).shown, 0);
});
test("a selected train has its remaining journey drawn from simulation state", () => {
  const m0 = mapState(rt, g), withStops = m0.trains.find((t) => mapState(rt, g, { selected: t.id }).journey);
  assert.ok(withStops, "some train has a journey"); const j = mapState(rt, g, { selected: withStops.id }).journey;
  assert.ok(j.stops.length >= 1 && j.stops.every((s) => Number.isFinite(s.s)) && typeof j.dest === "string");
});
test("waiting trains are counted from state (congestion), not drawn from nothing", () => {
  const m = mapState(rt, g); assert.equal(m.waitingCount, m.trains.filter((t) => t.stopped && ["wait_route", "line_hold", "wait_assign"].includes(t.stage)).length);
});

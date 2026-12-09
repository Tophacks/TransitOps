// User dispatching on Brockville - Ottawa (no timetable): new trains, sending an idle train back, taking it off.
import test from "node:test";
import assert from "node:assert/strict";
import { RailOpsEngine } from "../lib/railops/engine.ts";
import { buildCorridorDispatchScenario } from "../lib/railops/scenarios/via-brockville-ottawa.ts";
import { findMeets } from "../lib/railops/meets.ts";
import { loadCorridorData } from "./helpers/corridor.mjs";
import { bundle } from "./helpers/engine.mjs";

const data = loadCorridorData();
const run = (e, until, every = 600) => { while (e.t < until - 1 && !e.finished) e.advanceTo(Math.min(until, e.t + every)); };

test("dispatch: line starts empty and never finishes on its own", () => {
  const e = new RailOpsEngine(buildCorridorDispatchScenario(data), bundle, { traceEveryS: 5 });
  assert.equal(e.snapshot().trains.length, 0);
  e.advanceTo(120);
  assert.equal(e.finished, false);
  assert.match(e.command({ type: "dispatch", from: "ottawa", to: "ottawa" }), /already there/);
  assert.match(e.command({ type: "dispatch", from: "nowhere", to: "ottawa" }), /unknown station/);
});

test("dispatch: two opposing trains meet at a passing place and both arrive; send back; remove", () => {
  const e = new RailOpsEngine(buildCorridorDispatchScenario(data), bundle, { traceEveryS: 5 });
  const a = e.command({ type: "dispatch", from: "brockville", to: "ottawa" });
  const b = e.command({ type: "dispatch", from: "ottawa", to: "brockville" });
  assert.equal(a, "D1"); assert.equal(b, "D2");
  run(e, 3 * 3600);
  const snap = e.snapshot();
  const A = snap.trains.find((t) => t.id === "D1"), B = snap.trains.find((t) => t.id === "D2");
  assert.equal(A.state, "arrived", `D1 ${A.state}`); assert.equal(B.state, "arrived", `D2 ${B.state}`);
  assert.equal(A.atStationId, "ottawa"); assert.equal(B.atStationId, "brockville");
  const meets = findMeets(e);
  assert.equal(meets.length, 1);
  assert.notEqual(meets[0].kind, "line", "opposing trains passed on single track");
  // a stop record exists for every station on the all-stops run
  assert.deepEqual(e.stopRecords.filter((r) => r.trainsetId === "D1").map((r) => r.stationId), ["brockville", "smiths-falls", "fallowfield", "ottawa"]);

  assert.match(e.command({ type: "remove", trainId: "D3" }), /unknown/);
  assert.equal(e.command({ type: "send", trainId: "D1", to: "smiths-falls", stops: "express" }), "ok");
  const t0 = e.t;
  run(e, t0 + 2 * 3600);
  const A2 = e.snapshot().trains.find((t) => t.id === "D1");
  assert.equal(A2.state, "arrived"); assert.equal(A2.atStationId, "smiths-falls");
  assert.equal(A2.locoLeading, false, "the consist reversed at Ottawa (push-pull)");
  assert.ok(!e.stopRecords.some((r) => r.serviceId === "Train 1 #2" && r.stationId === "fallowfield"), "express run stopped at Fallowfield");
  assert.equal(e.command({ type: "remove", trainId: "D1" }), "ok");
  assert.equal(e.snapshot().trains.some((t) => t.id === "D1"), false);
  assert.ok(e.snapshot().blocks.every((blk) => !blk.trainIds.includes("D1")));
});

test("dispatch: three trains one way and one the other never lock up at a passing place", () => {
  // Regression: two followers once filled both Smiths Falls platforms while an opposing train waited on the
  // single line for one of them. A train now only enters a single-track section if the far end is secured.
  const e = new RailOpsEngine(buildCorridorDispatchScenario(data), bundle, {});
  for (const [from, to] of [["brockville", "ottawa"], ["brockville", "ottawa"], ["brockville", "ottawa"], ["ottawa", "brockville"]])
    e.command({ type: "dispatch", from, to });
  run(e, 4 * 3600);
  const snap = e.snapshot();
  for (const t of snap.trains) assert.equal(t.state, "arrived", `${t.id} ${t.state} ${t.waitReason ?? ""}`);
  const ott = snap.blocks.find((b) => b.id === "OTT");
  assert.equal(new Set(ott.platforms.map((p) => p.id)).size, 3, "each train has its own platform at Ottawa");
});

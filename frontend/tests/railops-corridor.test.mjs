// Brockville - Ottawa corridor (RailwayAssets corridor channel). Also the compatibility test run by
// `tools/railwayassets/sync.mjs evaluate --channel corridor` against a staged candidate.
import test from "node:test";
import assert from "node:assert/strict";
import { RailOpsEngine } from "../lib/railops/engine.ts";
import { buildCorridorNetwork, buildCorridorScenario, corridorPlaceNames, CORRIDOR_DAYS } from "../lib/railops/scenarios/via-brockville-ottawa.ts";
import { findMeets } from "../lib/railops/meets.ts";
import { readFileSync } from "node:fs";
import { loadCorridorData } from "./helpers/corridor.mjs";
import { bundle } from "./helpers/engine.mjs";

const data = loadCorridorData();

test("corridor network: four stations in order, contiguous blocks, passing places, ~110 km", () => {
  const { network } = buildCorridorNetwork(data);
  const ids = network.stations.map((s) => s.id);
  assert.deepEqual(ids, ["brockville", "smiths-falls", "fallowfield", "ottawa"]);
  for (let i = 1; i < network.stations.length; i++) assert.ok(network.stations[i].chainageM > network.stations[i - 1].chainageM);
  const L = network.blocks.at(-1).s1;
  assert.ok(L > 108000 && L < 112000, `length ${L}`);
  for (let i = 1; i < network.blocks.length; i++) assert.ok(Math.abs(network.blocks[i].s0 - network.blocks[i - 1].s1) < 1e-6);
  const loops = network.blocks.filter((b) => b.kind === "loop").map((b) => b.id);
  assert.deepEqual(loops, ["L0", "L1", "L2"]);
  assert.deepEqual(network.stations.map((s) => s.platforms.length), [3, 2, 2, 5]);
  // Upstream chainage of stations (cp centres / Ottawa building) maps within 0.5 % of the RailOps chainage
  const g = data.geometry;
  const ott = network.stations.at(-1);
  assert.ok(Math.abs(ott.chainageM - g.cps.OTT.building_chainage) / g.cps.OTT.building_chainage < 0.005);
  // every single-track block belongs to a section between two passing places
  for (const b of network.blocks.filter((x) => x.tracks === 1)) assert.match(b.sectionId, /^SEC-/);
});

test("corridor timetable: services follow VIA's published stops for every day", () => {
  for (const { day } of CORRIDOR_DAYS) {
    const sc = buildCorridorScenario(data, day);
    const tt = data.timetables[day];
    assert.equal(sc.services.length, tt.trains.length);
    for (const s of sc.services) {
      for (let i = 1; i < s.stops.length; i++) assert.ok((s.stops[i].arr ?? 0) >= (s.stops[i - 1].dep ?? 0), `${s.id} times not increasing`);
      assert.equal(s.dir, s.stops[0].stationId === "brockville" ? 1 : -1);
    }
  }
});

test("weekday simulation: every VIA train enters, runs and leaves; no conflict; arrivals close to schedule", () => {
  const sc = buildCorridorScenario(data, "2026-12-09");
  const e = new RailOpsEngine(sc, bundle);
  let maxTrains = 0;
  while (!e.finished) {
    e.advanceTo(e.t + 30);
    const snap = e.snapshot();
    maxTrains = Math.max(maxTrains, snap.trains.length);
    // single-track blocks are never held by two trains, and a single-line section is never used in both directions
    for (const b of snap.blocks) if (b.tracks === 1) assert.ok(b.trainIds.length <= 1, `two trains in ${b.id} at ${e.t}`);
  }
  assert.ok(e.t < sc.durationS, "scenario did not complete within its duration");
  // trains still in the model at the end have all arrived at their last stop
  assert.equal(e.retiredCount + e.snapshot().trains.filter((t) => t.state === "arrived").length, sc.services.length);
  assert.equal(e.snapshot().trains.length, sc.services.length - e.retiredCount);
  assert.ok(maxTrains >= 2);
  // arrivals at the last stop: compare with VIA's scheduled time
  const finals = e.stopRecords.filter((r) => r.schedDep === null && r.actArr !== null);
  assert.equal(finals.length, sc.services.length);
  const late = finals.map((r) => r.actArr - r.schedArr);
  const worst = Math.max(...late);
  assert.ok(worst < 25 * 60, `worst arrival ${Math.round(worst / 60)} min late`);
  // most trains (timetable padding) arrive no more than 5 min late
  assert.ok(late.filter((x) => x <= 300).length >= sc.services.length - 3);
  // crossings: only where there are two tracks, and the shipped forecast (Corridor 3D, time-distance) is current
  const meets = findMeets(e, corridorPlaceNames(data));
  assert.ok(meets.length >= 3, "trains cross somewhere");
  for (const m of meets) assert.notEqual(m.kind, "line", `${m.a} x ${m.b} crossed on single line ${m.blockId}`);
  const shipped = JSON.parse(readFileSync(new URL("../lib/railops/scenarios/corridor-meets.json", import.meta.url), "utf8")).days["2026-12-09"];
  assert.deepEqual(meets.map((m) => `${m.clock} ${m.a} ${m.b} ${m.blockId}`), shipped.map((m) => `${m.clock} ${m.a} ${m.b} ${m.blockId}`),
    "corridor-meets.json is stale: run node tools/railops/forecast-meets.mjs");
});

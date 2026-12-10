// Phase 6: line management and service frequencies.
import test from "node:test";
import assert from "node:assert/strict";
import { makeNet, runFor } from "./_net.mjs";
import { DEFAULT_LINES, planLine, outboundTimes, lineStops, analyseLines, assignTrips, lineOfTrip, fmtHM } from "../../lib/railops/network/lines.js";
import { viaScenario, goScenario } from "../../lib/railops/network/services.js";

const clone = (o) => JSON.parse(JSON.stringify(o));

test("line definition -> trips: stops, express pattern, frequency periods, disabled lines", () => {
  const l = clone(DEFAULT_LINES[1]); assert.deepEqual(lineStops(l).map((s) => s.key).slice(0, 3), ["union", "brampton", "georgetown"]);
  const ex = { ...l, skip: ["brampton", "georgetown", "guelph", "stratford", "st-marys", "strathroy"], pattern: "express" }; assert.ok(lineStops(ex).length < lineStops(l).length);
  assert.ok(planLine(ex)[0].stops.length < planLine(l)[0].stops.length);
  const f = { ...l, mode: "frequency", periods: [{ name: "peak", from: "06:00", to: "09:00", headwayMin: 30 }, { name: "off", from: "09:30", to: "15:30", headwayMin: 60 }] };
  assert.equal(outboundTimes(f).length, 7 + 7); assert.equal(fmtHM(outboundTimes(f)[0]), "06:00");
  assert.equal(planLine({ ...l, enabled: false }).length, 0);
  const t = planLine(l); assert.equal(t.length, 4); assert.ok(t.every((x) => x.lineId === l.id && x.arr > x.dep));
});

test("default lines describe the default scenario (same service, endpoints and times)", () => {
  const trips = [...viaScenario({ days: 1 }), ...goScenario({ days: 1 })];
  for (const t of trips) if (t.kind !== "yard") assert.ok(lineOfTrip(t, DEFAULT_LINES), `${t.id} belongs to a line`);
  for (const l of DEFAULT_LINES) assert.equal(planLine(l).length, outboundTimes(l).length * 2);
});

test("analysis: sets needed grow with frequency; capacity, utilisation and missed departures against a fixed fleet; no stock is created", () => {
  const base = clone(DEFAULT_LINES), dense = clone(DEFAULT_LINES); dense[1].mode = "frequency"; dense[1].periods = [{ name: "peak", from: "06:00", to: "20:00", headwayMin: 60 }];
  const a = analyseLines(base), b = analyseLines(dense, { fleetSets: { via: a.services.via.setsNeeded, go: 99 } });
  assert.ok(b.services.via.setsNeeded > a.services.via.setsNeeded, "more departures need more sets");
  assert.ok(b.services.via.missed.length > 0 && b.services.via.fleetShort, "a fleet capped at today's sets misses the extra departures");
  assert.equal(a.services.via.missed.length, 0);
  const l = b.lines.find((x) => x.id === "via-uni-sar"); assert.ok(l.minFleetPeak >= 2 && l.peakSeatsPerHourEachWay >= l.seatsPerTrain);
  assert.ok(b.services.go.utilization > 0 && b.services.go.utilization <= 1);
});

test("analysis finds platform and single-track meet conflicts", async () => {
  const w = await makeNet({ trips: [] }), L = clone(DEFAULT_LINES);
  L[0].times = ["06:00"]; L[1].times = ["06:10", "06:11", "06:12"]; L[1].returnOffsetMin = 1;   // three Toronto - Sarnia trains out and back inside minutes at Union
  const r = analyseLines(L, { world: w }); assert.ok(r.conflicts.some((c) => c.kind === "platform"), JSON.stringify(r.conflicts).slice(0, 300));
  const M = clone(DEFAULT_LINES); M[1].times = ["07:30"]; M[1].returnOffsetMin = 0; const m = analyseLines(M, { world: w }); assert.ok(m.conflicts.some((c) => c.kind === "meet"), "opposing trains in a single-track stretch");
});

test("applyLines on the RUNNING world: future trips replaced, same trains, same clock, unserved reported, missed counted after their time", async () => {
  const w = await makeNet({ trips: viaScenario({ days: 1 }) }); runFor(w, 3600);
  const ids = [...w.trains.keys()], t0 = w.t, nSets = w.ros.sets.length;
  const L = clone(DEFAULT_LINES); L[1].mode = "frequency"; L[1].periods = [{ name: "all day", from: "08:00", to: "20:00", headwayMin: 60 }];
  const r = w.applyLines(L, { lead: 600, mobilize: false });             // reassignment among working sets only (fleet mobilization: fleet-alloc.test.mjs)
  assert.ok(r.planned > 0); assert.equal(w.ros.sets.length, nSets, "no stock created"); assert.deepEqual([...w.trains.keys()], ids); assert.equal(w.t, t0);
  assert.ok(r.unserved.length > 0, "extra Toronto-Sarnia departures cannot all be served by the existing sets"); assert.ok(r.unserved.every((u) => u.reason));
  runFor(w, 12 * 3600); assert.equal(w.violations, 0); assert.ok(w.missedDepartures().length > 0);
  const served = w.ros.sets.flatMap((s) => s.trips).filter((t) => t.lineId === "via-uni-sar" && t.state === "complete"); assert.ok(served.length >= 2, "new plan trips actually ran");
});

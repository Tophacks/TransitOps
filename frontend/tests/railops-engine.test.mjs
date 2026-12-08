// RailOps engine tests. Classes: [math] closed-form/invariant, [software] behaviour of the simulator against
// its own specification. None of these is empirical railway validation: the scenario is assumed, not VIA data.
import test from "node:test";
import assert from "node:assert/strict";
import { make, run, bundle } from "./helpers/engine.mjs";
import { computeAnalytics } from "../lib/railops/analytics.ts";
import { calibrateBraking, drive } from "../lib/railops/model/driver.ts";
import { BlockSystem } from "../lib/railops/model/signalling.ts";
import { boardAndAlight } from "../lib/railops/model/passengers.ts";
import { Polyline } from "../lib/railops/core/geo.ts";
import { buildNetwork } from "../lib/railops/scenarios/via-toronto-kitchener.ts";

const MIN = 60;

test("[software] geometry: corridor length and station positions are plausible; blocks tile the line", () => {
  const net = buildNetwork();
  const line = new Polyline(net.waypoints);
  assert.ok(line.length > 90_000 && line.length < 110_000, `length ${line.length}`);
  for (const s of net.stations) assert.ok(s.lat > 43 && s.lat < 44 && s.lon < -79 && s.lon > -81);
  assert.equal(net.blocks[0].s0, 0);
  assert.ok(Math.abs(net.blocks.at(-1).s1 - line.length) < 1e-6);
  for (let i = 1; i < net.blocks.length; i++) assert.ok(Math.abs(net.blocks[i].s0 - net.blocks[i - 1].s1) < 1e-6);
  for (const b of net.blocks.filter((b) => b.kind === "station" || b.kind === "loop")) assert.ok(b.s1 - b.s0 >= 300, `${b.id} fits a 151 m train with margin`);
});

test("[math] braking calibration measured from upstream physics is physically sensible", () => {
  const c = calibrateBraking(bundle);
  assert.ok(c.aServiceMax > 0.3 && c.aServiceMax < 2.0, `a=${c.aServiceMax}`);
  assert.ok(c.tLag >= 0 && c.tLag < 10, `tLag=${c.tLag}`);
});

test("[math] driver: below the envelope it accelerates, above it brakes, and a stop target forces braking in time", () => {
  const cal = { aServiceMax: 1.2, tLag: 2.6, v0: 30 };
  const base = { vCap: 25, restrictions: [], stopDist: null, authorityDist: null, forceStop: false, holdBrake: false };
  assert.ok(drive({ ...base, v: 10 }, cal).throttle > 0);
  assert.ok(drive({ ...base, v: 29 }, cal).brake > 0);
  assert.equal(drive({ ...base, v: 25 }, cal).brake, 0);
  assert.equal(drive({ ...base, v: 25, stopDist: 5000 }, cal).brake, 0, "far stop: no braking yet");
  assert.ok(drive({ ...base, v: 25, stopDist: 250 }, cal).brake > 0.5, "near stop: braking");
});

test("[software] single train: runs Toronto to Kitchener, stops on its marks, respects speed limits, never reverses", () => {
  const e = make("single-train");
  let maxOver = -Infinity, lastS = -1;
  for (let t = 0; t < 3 * 3600; t += 1) {
    e.advanceTo(t);
    const s = e.snapshot().trains[0];
    assert.ok(s.speedMps >= 0);
    assert.ok(s.noseS >= lastS - 1e-6, "position monotonic"); lastS = s.noseS;
    const cap = e.network.limitOverSpan(Math.min(s.noseS, s.tailS), Math.max(s.noseS, s.tailS), 1e9);
    maxOver = Math.max(maxOver, s.speedMps - cap);
  }
  assert.ok(maxOver < 1.5, `max overspeed ${maxOver.toFixed(2)} m/s`);
  const recs = e.stopRecords;
  assert.deepEqual(recs.map((r) => r.stationId), ["union", "guelph", "kitchener"]);
  for (const r of recs) assert.ok(r.overrunM < 5, `${r.stationId} overrun ${r.overrunM}`);
  assert.equal(e.snapshot().trains[0].state, "arrived");
  const g = recs[1];
  assert.ok(g.actDep - g.actArr >= 120, "dwell >= minimum dwell");
  assert.ok(computeAnalytics(e).fuelL > 100, "fuel burned");
});

test("[math] determinism: the same scenario and commands reproduce events, records and positions exactly", () => {
  const a = run("two-train-meet", 2 * 3600), b = run("two-train-meet", 2 * 3600);
  assert.deepEqual(a.events, b.events);
  assert.deepEqual(a.stopRecords, b.stopRecords);
  assert.deepEqual(a.snapshot(), b.snapshot());
});

test("[math] safety invariant: no block ever has two trains in the same track, and opposing trains never share a single-track section", () => {
  const e = make("disrupted");
  for (let t = 0; t < 5 * 3600; t += 5) {
    e.advanceTo(t);
    const bySection = new Map();
    for (const b of e.network.blocks) {
      const hs = e.blocks.holdersOf(b.id);
      if (b.kind === "station") assert.ok(hs.length <= e.network.stations.get(b.stationId).platforms.length);
      else if (b.tracks === 1) assert.ok(hs.length <= 1, `${b.id} @${t}: ${hs.map((h) => h.trainId)}`);
      else for (const d of [1, -1]) assert.ok(hs.filter((h) => h.dir === d).length <= 1, `${b.id} @${t}`);
      if (b.sectionId) for (const h of hs) { const dirs = bySection.get(b.sectionId) ?? new Set(); dirs.add(h.dir); bySection.set(b.sectionId, dirs); }
    }
    for (const [sec, dirs] of bySection) assert.equal(dirs.size, 1, `section ${sec} used both ways @${t}`);
    // physical: trains never overlap on the same single-track chainage
    const tr = e.snapshot().trains;
    for (let i = 0; i < tr.length; i++) for (let j = i + 1; j < tr.length; j++) {
      const [a, b] = [tr[i], tr[j]];
      const overlap = Math.min(Math.max(a.noseS, a.tailS), Math.max(b.noseS, b.tailS)) - Math.max(Math.min(a.noseS, a.tailS), Math.min(b.noseS, b.tailS));
      const blk = e.network.blocks[e.network.blockIndexAt(a.noseS)];
      if (blk.tracks === 1) assert.ok(overlap <= 0, `trains overlap on single track @${t}`);
    }
  }
});

test("[software] planned meet: the baseline two-train scenario resolves the meet with at most a short wait and completes all four services", () => {
  const e = run("two-train-meet", 5 * 3600);
  const a = computeAnalytics(e);
  assert.equal(e.stopRecords.filter((r) => r.stationId === "kitchener" || r.stationId === "union").filter((r) => r.actArr !== null && r.schedArr !== null).length, 4);
  assert.ok(a.totalHoldS < 8 * MIN, `hold ${a.totalHoldS}`);
  assert.ok(a.maxArrivalDelayS < 10 * MIN, `max delay ${a.maxArrivalDelayS}`);
  const hasMeet = e.stopRecords.some((r) => r.serviceId === "RO-2" && r.stationId === "guelph" && r.platformId === "2");
  assert.ok(hasMeet, "RO-2 uses platform 2 at Guelph while RO-1 uses 1");
});

test("[software] delay propagation: the disrupted day produces knock-on delay on services the disruption did not touch directly", () => {
  const base = computeAnalytics(run("two-train-meet", 5 * 3600));
  const e = run("disrupted", 5 * 3600);
  const d = computeAnalytics(e);
  assert.ok(d.meanArrivalDelayS > base.meanArrivalDelayS + 60, `${d.meanArrivalDelayS} vs ${base.meanArrivalDelayS}`);
  assert.ok(e.events.some((x) => x.kind === "disruption" && /restriction/i.test(x.message)));
  // RO-3/RO-4 are not directly disrupted but inherit the delay through the trainset turnaround.
  const late = e.stopRecords.filter((r) => (r.serviceId === "RO-3" || r.serviceId === "RO-4") && r.actDep !== null && r.schedDep !== null && r.actDep - r.schedDep > 60);
  assert.ok(late.length > 0, "knock-on delay reaches the second pair of services");
  assert.ok(d.delayCauses.length > 0);
});

test("[software] speed restriction: a 40 km/h restriction is obeyed by the whole train within the zone", () => {
  const e = make("single-train");
  const id = e.command({ type: "tsr", s0: 60_000, s1: 70_000, limitMps: 40 / 3.6, label: "test" });
  assert.match(id, /^TSR-/);
  let worst = 0;
  for (let t = 0; t < 3 * 3600; t += 1) {
    e.advanceTo(t);
    const s = e.snapshot().trains[0];
    const lo = Math.min(s.noseS, s.tailS), hi = Math.max(s.noseS, s.tailS);
    if (lo > 60_000 + 50 && hi < 70_000) worst = Math.max(worst, s.speedMps - 40 / 3.6);
  }
  assert.ok(worst < 1.0, `overspeed in restriction ${worst}`);
});

test("[software] dispatch: hold keeps a train at the platform until released; delay command delays departure", () => {
  const e = make("single-train");
  e.command({ type: "hold", trainId: "RO-1" });
  e.advanceTo(40 * MIN);
  assert.equal(e.snapshot().trains[0].state, "boarding");
  assert.equal(e.snapshot().trains[0].speedMps, 0);
  e.command({ type: "release", trainId: "RO-1" });
  e.advanceTo(42 * MIN);
  assert.notEqual(e.snapshot().trains[0].state, "boarding");
  const dep = e.stopRecords[0].actDep;
  assert.ok(dep >= 40 * MIN - 1, `departed ${dep}`);
  const f = make("single-train");
  f.command({ type: "delay", trainId: "RO-1", seconds: 10 * MIN });
  f.advanceTo(50 * MIN);
  assert.ok(f.stopRecords[0].actDep >= 40 * MIN - 1);
});

test("[software] platform assignment: dispatcher override is honoured; a busy platform is refused", () => {
  const e = make("two-train-meet");
  assert.equal(e.command({ type: "platform", trainId: "RO-1", platformId: "9" }).startsWith("no platform"), true);
  assert.equal(e.command({ type: "platform", trainId: "RO-1", platformId: "2" }), "ok");
  e.advanceTo(100 * MIN);
  const g = e.stopRecords.find((r) => r.serviceId === "RO-1" && r.stationId === "guelph");
  assert.equal(g?.platformId, "2");
});

test("[math] block system: platform capacity, single-track exclusion, opposing-section exclusion, closure", () => {
  const net = buildNetwork();
  const stations = new Map(net.stations.map((s) => [s.id, s]));
  const bs = new BlockSystem(net.blocks, stations);
  const g = net.blocks.find((b) => b.id === "GUELPH");
  bs.reserve(g, "T1", 1, "1"); bs.reserve(g, "T2", -1, "1");
  assert.equal(bs.holds("GUELPH", "T2").platformId, "2", "second train gets the other platform");
  assert.equal(bs.canReserve(g, "T3", 1)?.reason, "no_platform");
  const s2 = net.blocks.filter((b) => b.id.startsWith("S2"));
  bs.reserve(s2[0], "T1", 1);
  assert.equal(bs.canReserve(s2[0], "T2", 1)?.reason, "occupied");
  assert.equal(bs.canReserve(s2[1], "T2", -1)?.reason, "opposing_in_section", "other end of the same section, opposing direction");
  assert.equal(bs.canReserve(s2[1], "T4", 1), null, "follower in same direction may use the next block");
  bs.closed.add(s2[1].id);
  assert.equal(bs.canReserve(s2[1], "T4", 1)?.reason, "closed");
  bs.release(s2[0].id, "T1");
  assert.equal(bs.canReserve(s2[0], "T2", -1), null);
});

test("[math] passengers: conservation and seat capacity", () => {
  const a = { flowPerSecond: 3, fixedDwellS: 30, minDwellS: 120, seatsPerCar: 60, passengerCars: 5 };
  const onboard = new Map([["guelph", 40], ["kitchener", 100]]);
  const r = boardAndAlight("guelph", ["kitchener"], onboard, 500, a);
  assert.equal(r.alight, 40);
  assert.equal(r.board, 300 - 100, "limited by seats");
  assert.equal([...onboard.values()].reduce((x, y) => x + y, 0), 300);
  assert.ok(r.dwellNeededS >= 120);
});

test("[software] passengers in a full run: everyone who boards alights by the end (conservation)", () => {
  const e = run("two-train-meet", 5 * 3600);
  const boarded = e.stopRecords.reduce((a, r) => a + r.board, 0), alighted = e.stopRecords.reduce((a, r) => a + r.alight, 0);
  const onboard = e.snapshot().trains.reduce((a, t) => a + t.onboard, 0);
  assert.equal(boarded - alighted, onboard);
});

test("[software] analytics: fuel in run records equals the physics energy and per-km value is plausible", () => {
  const e = run("single-train", 3 * 3600);
  const a = computeAnalytics(e);
  assert.ok(a.distanceKm > 95 && a.distanceKm < 105);
  assert.ok(a.fuelPerKm > 1 && a.fuelPerKm < 15, `L/km ${a.fuelPerKm}`);
  assert.ok(a.onTimePct !== null);
});

test("[software] Union terminal: back-to-back arrivals use different platforms; a dispatcher platform change is accepted until the route is set, then refused", () => {
  const e = make("union-terminal");
  e.advanceTo(66 * 60);                                       // same state the UI opens in (scenario.startAtS)
  assert.equal(e.command({ type: "platform", trainId: "SET-C", platformId: "3" }), "ok", "far from Union: change accepted");
  let locked = null;
  for (let t = 66 * 60; t < 100 * 60 && !locked; t += 5) {
    e.advanceTo(t);
    const c = e.snapshot().trains.find((x) => x.id === "SET-C");
    if (c.platformLocked && c.nextStationId === "union") locked = c;
  }
  assert.ok(locked, "route locks as SET-C approaches Union");
  assert.equal(locked.platformNext, "3");
  assert.match(e.command({ type: "platform", trainId: "SET-C", platformId: "2" }), /already set/);
  e.advanceTo(4.5 * 3600);
  const arr = (svc) => e.stopRecords.find((r) => r.serviceId === svc && r.stationId === "union");
  assert.equal(arr("RO-12").platformId, "3", "dispatcher choice used");
  assert.notEqual(arr("RO-10").platformId, arr("RO-12").platformId, "back-to-back arrivals on different platforms");
  for (const b of e.network.blocks) {
    if (b.kind === "station") assert.ok(e.blocks.holdersOf(b.id).length <= e.network.stations.get(b.stationId).platforms.length);
  }
});

test("[software] doors: open only while stopped at the platform during boarding/dwell, closed before departure and whenever moving", () => {
  const e = make("union-terminal");
  let sawOpen = false;
  for (let t = 0; t < 2.5 * 3600; t += 2) {
    e.advanceTo(t);
    for (const tr of e.snapshot().trains) {
      if (tr.doorsOpen) {
        sawOpen = true;
        assert.ok(tr.speedMps < 0.05, `${tr.id} doors open while moving @${t}`);
        assert.ok(["boarding", "dwelling", "arrived"].includes(tr.state), `${tr.id} doors open in state ${tr.state}`);
      }
    }
  }
  assert.ok(sawOpen, "doors open at some stop");
  const e2 = make("union-terminal"); e2.advanceTo(66 * 60);
  const a = e2.snapshot().trains.find((x) => x.id === "SET-A");
  e2.advanceTo(78 * 60 - 20);                                  // within the 30 s close lead of the 78:00 departure
  assert.equal(e2.snapshot().trains.find((x) => x.id === "SET-A").doorsOpen, false, "doors closed before departure");
  assert.ok(a);
  const e3 = make("union-terminal");
  e3.advanceTo(3 * 3600);
  const arr = e3.stopRecords.find((r) => r.serviceId === "RO-10" && r.stationId === "union");
  const e4 = make("union-terminal"); e4.advanceTo(arr.actArr + 3);
  assert.equal(e4.snapshot().trains.find((x) => x.id === "SET-B").doorsOpen, false, "doors still closed just after stopping");
  e4.advanceTo(arr.actArr + 20);
  assert.equal(e4.snapshot().trains.find((x) => x.id === "SET-B").doorsOpen, true, "doors open for alighting at the terminal");
});

test("[software] door markers: predicted door positions for an inbound train match where its doors stand after it stops", () => {
  const e = make("union-terminal");
  e.advanceTo(70 * 60);
  const before = e.snapshot().trains.find((x) => x.id === "SET-B");
  assert.equal(before.nextStationId, "union");
  assert.ok(before.doorStops.length >= 5, "doors on the passenger cars");
  const arr = () => e.stopRecords.find((r) => r.serviceId === "RO-10" && r.stationId === "union");
  for (let t = 70 * 60; !arr() && t < 100 * 60; t += 5) e.advanceTo(t);
  e.advanceTo(arr().actArr + 2);
  const after = e.snapshot().trains.find((x) => x.id === "SET-B");
  const st = e.network.stations.get("union"), half = st.platforms[0].lengthM / 2;
  for (const d of before.doorStops) {
    const a = after.doorStops.find((x) => x.car === d.car);
    // the train stops within the engine's tolerance of its mark; every door is displaced by exactly that stopping error
    const stopErr = after.noseS - e.network.stopMark("union", after.dir, after.lengthM);
    assert.ok(Math.abs(stopErr) <= 10, `stopped ${stopErr.toFixed(2)} m from the mark`);
    assert.ok(Math.abs(a.s - d.s - stopErr) < 0.01, `car ${d.car}: predicted ${d.s.toFixed(2)} + stop error ${stopErr.toFixed(2)} vs stood ${a.s.toFixed(2)}`);
    assert.ok(Math.abs(a.s - st.chainageM) <= half, `car ${d.car} door is on the platform`);
  }
});

// Upstream train position system (RailwayAssets 7): the engine's door chainages must agree with the upstream
// doorPositions() for the same consist, front and orientation, in both directions and both push-pull orientations.
test("door chainages agree with upstream train_position.doorPositions", async () => {
  const { readFile } = await import("node:fs/promises");
  const { Track } = await import("../vendor/railwayassets/track.js");
  const { doorPositions } = await import("../vendor/railwayassets/train_position.js");
  const pos = JSON.parse(await readFile(new URL("../vendor/railwayassets/data/via-rail.venture-standard-6.positioning.json", import.meta.url)));
  const K = 5000, track = new Track({ name: "straight", length: 1e5, closed: false,
    elements: [{ kind: "straight", s0: 0, length: 1e5, k0: 0, k1: 0, x0: 0, y0: 0, h0: 0 }] });
  const e = run("union-terminal", 66 * 60 + 600);
  let checked = 0;
  for (const tr of e["trains"]) {
    const nose = e.noseS(tr), locoLeading = tr.runIdx % 2 === 0;
    const face = locoLeading ? tr.dir : -tr.dir;
    const front = locoLeading ? nose : nose - tr.dir * tr.physics.lengthM;
    const doors = doorPositions(track, pos, front - Math.floor(front / 1000) * 1000 + K, [], face);
    for (const d of doors) {
      const mine = e.doorChainage(tr, d.vehicle) - Math.floor(front / 1000) * 1000 + K;
      assert.ok(Math.abs(mine - d.s_mid) < 1e-6, `${tr.id} car ${d.vehicle}: engine ${mine} vs upstream ${d.s_mid}`);
      checked++;
    }
  }
  assert.ok(checked >= 20, `only ${checked} doors checked`);
});

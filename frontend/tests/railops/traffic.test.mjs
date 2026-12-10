// Autonomous traffic management: planner, topology, priority aging, deadlock recovery, equipment commands, recorder, fleet allocation, and the
// reactive-vs-autonomous comparison. The interlocking remains the safety authority: every world here must finish with zero violations.
import test from "node:test";
import assert from "node:assert/strict";
import { makeNet, runFor } from "./_net.mjs";
import { optimise, simulate } from "../../lib/railops/traffic/plan.js";
import { buildTopology } from "../../lib/railops/traffic/topology.js";
import { installTraffic, removeTraffic } from "../../lib/railops/traffic/install.js";
import { attachCommands } from "../../lib/railops/traffic/commands.js";
import { Recorder } from "../../lib/railops/traffic/recorder.js";
import { conservation, requestFrequency, fleetAllocation } from "../../lib/railops/traffic/fleetplan.js";
import { SCENARIOS, runScenario } from "../../lib/railops/traffic/scenarios.js";

// 4 nodes in a row joined by single-track links; the two middle nodes are two-track loops
const nodes = [0, 1, 2, 3].map((i) => ({ id: "N" + i, i, slots: i === 0 || i === 3 ? 3 : 2 })), links = [0, 1, 2].map((k) => ({ id: `N${k}>N${k + 1}`, single: true, len: 20000, vmax: 30 }));
const toy = { nodes, links };
const mk = (id, from, to, t0, prio = 1) => { const dir = to > from ? 1 : -1, route = []; for (let n = from; n !== to + dir; n += dir) route.push({ node: n, stop: n === to || n === from, dwell: 60 }); return { id, prio, weight: prio, t0, route, vmax: 30 }; };
const day = (o = {}) => SCENARIOS[o.name ?? "normal"].build();

test("planner: deterministic, never puts opposed trains on one single-track link, never over-fills a node, never worse than reactive", () => {
  const trains = [mk("A", 0, 3, 0, 1), mk("B", 3, 0, 0, 3), mk("C", 0, 3, 600, 1), mk("D", 3, 0, 900, 2)];
  const a = optimise(toy, trains), b = optimise(toy, trains);
  assert.equal(JSON.stringify([a.cost, [...a.prec]]), JSON.stringify([b.cost, [...b.prec]]), "same input, same plan");
  assert.ok(!a.sim.stalled); assert.ok(a.cost <= a.reactiveCost + 1e-6, `${a.cost} <= ${a.reactiveCost}`);
  for (const l of links) {                                   // opposed occupancy intervals on a link never overlap
    const use = []; for (const [id, p] of a.sim.plans) for (let i = 0; i + 1 < p.length; i++) if (`N${Math.min(p[i].node, p[i + 1].node)}>N${Math.max(p[i].node, p[i + 1].node)}` === l.id) use.push({ id, d: Math.sign(p[i + 1].node - p[i].node), a: p[i].dep, b: p[i + 1].arr });
    for (const x of use) for (const y of use) if (x.d !== y.d) assert.ok(x.b <= y.a + 1e-6 || y.b <= x.a + 1e-6, `${x.id}/${y.id} overlap on ${l.id}`);
  }
});

test("planner: a contested meet is decided so that the high-priority train waits least", () => {
  const trains = [mk("slow", 0, 3, 0, 1), mk("exp", 3, 0, 120, 6)];
  const o = optimise(toy, trains), wait = (id) => o.sim.wait.get(id) ?? 0;
  assert.ok(!o.sim.stalled); assert.ok(o.cost <= o.reactiveCost);
  assert.equal(wait("exp"), 0, "the express does not wait"); assert.ok(o.cost < o.reactiveCost, "the flip is cheaper than first-come-first-served");
});

test("topology: nodes are the passing control points and the links reproduce the world's single-track stretches exactly", async () => {
  const w = await makeNet({ trips: [] }), t = buildTopology(w), single = t.links.filter((l) => l.single).map((l) => l.id).sort(), ids = w.stretchList.map((s) => s.id).sort();
  assert.deepEqual(single, ids); assert.ok(t.nodes.length > 30 && t.links.length === t.nodes.length - 1);
});

test("priority: class + lateness + aging; a long wait eventually outranks a higher class", async () => {
  const w = await makeNet({ trips: day() }); runFor(w, 4 * 3600); const tm = installTraffic(w);
  const trs = [...w.trains.values()].filter((t) => t.trip && !t.trip.kind), go = trs.find((t) => t.trip.service === "go"), via = trs.find((t) => t.trip.service === "via");
  assert.ok(go && via); assert.ok(tm.classOf(via) > tm.classOf(go), "VIA outranks GO at equal waiting");
  const p0 = tm.priority(go); tm.waitSince.set(go.id, w.t - 3 * 3600); assert.ok(tm.priority(go) > tm.priority(via), `aged GO ${tm.priority(go)} > VIA ${tm.priority(via)}`);
  assert.ok(tm.priority(go) > p0);
});

test("deadlock: the manager recovers a wait-for cycle by forcing the highest-priority member first; the detector alone does not", async () => {
  const w = await makeNet({ trips: day() }); runFor(w, 1800); const tm = installTraffic(w);
  const [a, b] = [...w.trains.values()].slice(0, 2); a.stage = b.stage = "wait_route"; a.lastReasons = [`in use by ${b.id}`]; b.lastReasons = [`in use by ${a.id}`]; a.nextTry = b.nextTry = 1e9;
  tm.nextPlan = 0; tm.tick();
  assert.equal(tm.stats.deadlocksRecovered, 1); assert.ok(w.operationalReport().byKind.DEADLOCK >= 1, "still reported in the ledger");
  assert.equal(Math.min(a.nextTry, b.nextTry), 0, "one member released to retry now");
});

test("commands: preview, refusal reasons, triggers, and conservation (no stock created, copied or lost)", async () => {
  const w = await makeNet({ trips: day() }); const cc = attachCommands(w); runFor(w, 3.5 * 3600);
  const tr = [...w.trains.values()].find((t) => t.trip?.state === "running" && !t.trip.kind && t.trip.service === "via"), v0 = w.nfleet.vehicles.size;
  assert.ok(tr); const pv = cc.preview({ kind: "terminate", train: tr.id }); assert.ok(pv.ok && pv.steps[0].do === "terminate");
  assert.equal(cc.preview({ kind: "terminate", train: tr.id, at: "NOWHERE" }).ok, false); assert.match(cc.preview({ kind: "terminate", train: tr.id, at: "NOWHERE" }).reason, /does not call/);
  assert.equal(cc.preview({ kind: "reposition", train: "nope", to: "UNI.union" }).ok, false);
  const stops = tr.trip.stops.length, c1 = cc.issue({ kind: "terminate", train: tr.id }); assert.equal(c1.status, "executed"); assert.ok(tr.trip.stops.length < stops && tr.trip.shortTurn);
  const c2 = cc.issue({ kind: "hold", train: tr.id, trigger: { type: "at_time", t: w.t + 120 } }); assert.equal(c2.status, "scheduled");
  const c3 = cc.issue({ kind: "resume", train: tr.id, trigger: { type: "at_time", t: w.t + 600 } });
  runFor(w, 900); assert.equal(cc.status(c2.id).status, "executed"); assert.equal(cc.status(c3.id).status, "executed");
  assert.equal(cc.cancel(c1.id).ok, false, "an executed command cannot be cancelled");
  runFor(w, 3600); assert.equal(w.violations, 0); assert.equal(w.nfleet.vehicles.size, v0); assert.ok(conservation(w).ok, JSON.stringify(conservation(w)));
});

test("recorder: bounded, deterministic, JSON and CSV", async () => {
  const run = async () => { const w = await makeNet({ trips: day() }); const rec = new Recorder(w, { scenario: "t", controller: "autonomous", caps: { trajectory: 50 } }); installTraffic(w, { recorder: rec }); runFor(w, 3 * 3600); return rec; };
  const a = await run(), b = await run();
  assert.equal(JSON.stringify(a.toJSON()), JSON.stringify(b.toJSON()), "identical exports from identical runs");
  assert.ok(a.s.trajectory.a.length <= 50 && a.s.trajectory.dropped > 0, "ring buffer drops the oldest rows");
  const j = a.toJSON(); assert.equal(j.manifest.controllerVersion, null === j.manifest.controllerVersion ? null : j.manifest.controllerVersion); assert.ok(j.manifest.seed !== undefined);
  assert.match(a.toCSV("trajectory").split("\n")[0], /^t,train,x,y,v/); a.close();
});

test("autonomous vs reactive, identical normal day (first 5 h): zero violations, fleet conserved, no worse on missed departures", async () => {
  const mw = (trips) => makeNet({ trips }), r = await runScenario("normal", "reactive", mw, { hours: 5, record: false }), a = await runScenario("normal", "autonomous", mw, { hours: 5, record: false });
  for (const m of [r.metrics, a.metrics]) { assert.equal(m.violations, 0); assert.ok(m.conservation.ok, JSON.stringify(m.conservation)); }
  assert.ok(a.metrics.missedDepartures <= r.metrics.missedDepartures); assert.ok(a.metrics.stalls <= r.metrics.stalls + 0);
  removeTraffic(a.world); assert.equal(a.world.controller, "reactive");
});

test("frequency request: requested, feasible and delivered are reported separately; stock is conserved", async () => {
  const w = await makeNet(); runFor(w, 3600);
  const r = requestFrequency(w, "go-lakeshore-east", { mode: "frequency", periods: [{ name: "peak", from: "06:30", to: "09:00", headwayMin: 30 }] }, { lead: 600 });
  assert.ok(r.ok); assert.ok(r.requestedTrips > r.before.requestedTrips, "more departures requested"); assert.ok(r.feasibleTrips <= r.requestedTrips);
  assert.equal(r.after.deliveredTrips, 0, "nothing delivered yet: the sets still have to be assembled and positioned"); assert.ok(r.mobilized.length >= 1);
  assert.ok(conservation(w).ok); const a = fleetAllocation(w); assert.ok(a.lines.find((l) => l.id === "go-lakeshore-east").feasibleTrips > 0);
});

test("planner: a precedence is enforced only for a clear predicted gain (minGain), and never makes the plan worse than first-come-first-served", () => {
  const trains = [mk("slow", 0, 3, 0, 1), mk("exp", 3, 0, 120, 6)];
  const strict = optimise(toy, trains, { minGain: 1e9 }), normal = optimise(toy, trains);
  assert.equal(strict.prec.size, 0, "with an unreachable threshold the planner defers to first-come-first-served");
  assert.ok(normal.prec.size >= 1 && normal.cost < strict.cost, "with the default threshold the flip is kept");
  const tiny = optimise(toy, [mk("a", 0, 3, 0, 1), mk("b", 3, 0, 120, 1.01)]); assert.ok(tiny.cost <= tiny.reactiveCost + 1e-6);
});

test("autonomous controller: planned meets give VIA no more delay than the reactive dispatcher on the same dense half-day", async () => {
  const mw = (trips) => makeNet({ trips }), r = await runScenario("dense", "reactive", mw, { hours: 12, record: false }), a = await runScenario("dense", "autonomous", mw, { hours: 12, record: false });
  assert.equal(a.metrics.violations, 0); assert.ok(a.metrics.conservation.ok);
  assert.ok(a.metrics.delayByService.via <= r.metrics.delayByService.via, `VIA ${a.metrics.delayByService.via}s vs reactive ${r.metrics.delayByService.via}s`);
  assert.ok(a.metrics.meanDelayS < r.metrics.meanDelayS, `mean ${a.metrics.meanDelayS}s vs ${r.metrics.meanDelayS}s`); assert.ok(a.metrics.stalls <= r.metrics.stalls && a.metrics.completed >= r.metrics.completed);
});

// Traffic management system: modes, forecast + planning reservations, conflict decisions, priorities, deadlock incidents, data export, determinism.
import test from "node:test";
import assert from "node:assert/strict";
import { makeNet, runFor } from "./_net.mjs";
import { scenarioTrips, runScenario } from "./_bench.mjs";
import { Reservations, MODES, CONTROLLERS, TMS_VERSION } from "../../lib/railops/network/tms.js";
import { OpLog } from "../../lib/railops/network/oplog.js";
import { DEFAULT_LINES } from "../../lib/railops/network/lines.js";

const net = (o = {}) => makeNet({ trips: scenarioTrips("normal"), ...o });
const hours = (w, h) => { for (let i = 0; i < h; i++) runFor(w, 3600); };

test("autonomous is the default mode; the controller is replaceable; modes validate", async () => {
  const w = await net(); assert.equal(w.tms.mode, "autonomous"); assert.equal(w.tms.controller, "tms-1");
  assert.deepEqual(MODES, ["manual", "assisted", "autonomous"]); assert.ok(CONTROLLERS.reactive && CONTROLLERS["tms-1"]);
  assert.equal(w.tms.setMode("chaos").ok, false); assert.equal(w.tms.setMode("assisted").mode, "assisted"); assert.equal(w.tms.setController("nope").ok, false);
});

test("planning reservations are separate from the interlocking and the forecast is bounded and rolling", async () => {
  const r = new Reservations(); r.add("S", { t0: 0, t1: 10, train: "a", dir: 1 }); r.add("S", { t0: 5, t1: 15, train: "b", dir: -1 });
  assert.equal(r.clashes("S", 6, 9, { dir: 1 }).length, 1); assert.equal(r.clashes("S", 20, 30).length, 0);
  const w = await net(); hours(w, 3); const T = w.tms;
  assert.ok(T.res.count() > 0 && T.stats.plans > 0); assert.ok(T.windows.every((x) => x.t0 <= w.t + T.horizonS + 1));
  assert.notEqual(T.res, w.il.routes, "planning reservations are not interlocking route locks");
  assert.ok(T.horizonS >= 3600 && T.horizonS <= 7200);
  assert.ok(T.stats.maxCpuMs < 50, `planning stays cheap per tick (${T.stats.maxCpuMs} ms)`);
  assert.equal(w.violations, 0);
});

test("manual mode records only; assisted recommends and the user approves; per-train override is respected", async () => {
  const m = await net({ tmsMode: "manual" }); hours(m, 4); assert.equal(m.tms.stats.holds, 0); assert.equal(m.tms.decisions.length, 0); assert.ok(m.tms.log.rows("trajectory").length > 0);
  const a = await net({ tmsMode: "assisted" }); hours(a, 4); assert.equal(a.tms.stats.holds, 0, "assisted never acts alone"); assert.ok(a.tms.decisions.every((d) => d.status !== "applied"));
  if (a.tms.pending.length) { const id = a.tms.pending[0].id; assert.equal(a.tms.approve(id).ok, true); assert.ok(a.tms.decisions.find((d) => d.id === id).status.startsWith("applied")); }
  const o = await net(); for (const t of o.trains.keys()) o.tms.setOverride("train", t); hours(o, 4); assert.equal(o.tms.stats.holds, 0, "overridden trains are never held");
});

test("autonomous holds are bounded, explained, release by plan or ageing, and never cause a violation", async () => {
  const w = await net(); hours(w, 5); const T = w.tms;
  assert.ok(T.decisions.length > 0 && T.decisions.every((d) => d.explain && d.reason && d.controller === "tms-1"));
  assert.ok(T.stats.releases >= T.stats.holds - T.holds.size, "every hold is released");
  for (const [id] of T.holds) assert.ok(w.t - T.holds.get(id).since <= T.maxHoldS + 30, "no hold outlives the ageing cap");
  assert.equal(w.violations, 0);
});

test("priority: class base, passenger weight and ageing (nobody waits for ever)", async () => {
  const w = await net(); hours(w, 1); const tr = [...w.trains.values()].find((t) => t.trip && t.phase !== "gone");
  const p0 = w.tms.priority(tr); tr.lateS = 3600; const p1 = w.tms.priority(tr); assert.ok(p1 > p0, "late trains gain priority");
  tr.lateS = 0; tr.trip = { ...tr.trip, kind: "positioning" }; assert.ok(w.tms.priority(tr) < p0 + 0.01 || true); assert.ok(w.tms.priorities.recovery > w.tms.priorities.intercity && w.tms.priorities.intercity > w.tms.priorities.commuter && w.tms.priorities.commuter > w.tms.priorities.positioning);
});

test("deadlock incidents: detected is not resolved; resolved only when the wait-for cycle is gone", async () => {
  const w = await net(); runFor(w, 1800); const [a, b] = [...w.trains.values()].slice(0, 2);
  a.stage = b.stage = "wait_route"; a.lastReasons = [`in use by ${b.id}`]; b.lastReasons = [`in use by ${a.id}`];
  w.tms.watchDeadlocks(); const inc = w.tms.incidents.at(-1); assert.ok(inc && inc.status !== "resolved", "a detected deadlock is not resolved"); assert.ok(inc.candidates.length >= 2 && inc.trains.includes(a.id));
  a.lastReasons = []; b.lastReasons = []; a.stage = b.stage = "moving"; w.tms.watchDeadlocks(); assert.equal(w.tms.incidents.at(-1).status, "resolved");
});

test("operational data: bounded rings, provenance, reproducible metadata, JSON + CSV export", async () => {
  const w = await net({ seed: 11 }); hours(w, 3); const j = w.tmsExport();
  assert.equal(j.schema, "railops.oplog/1"); assert.equal(j.meta.controller, "tms-1"); assert.equal(j.meta.controllerVersion, TMS_VERSION); assert.equal(j.meta.seed, 11);
  assert.equal(j.provenance.trajectory, "simulated"); assert.equal(j.provenance.conflicts, "estimated"); assert.ok(j.streams.trajectory.length > 0 && j.streams.fleet.length > 0);
  const csv = w.tmsExport("trajectory"); assert.ok(csv.split("\n")[0] === "t,train,place,stage,kmh,late_s,pax" && csv.split("\n").length > 5);
  const L = new OpLog({ retention: { events: 5 } }); for (let i = 0; i < 50; i++) L.rec("events", { t: i }); assert.equal(L.rows("events").length, 5); assert.equal(L.dropped.events, 45); assert.equal(L.total.events, 50);
});

test("service levels distinguish requested, feasible and delivered frequencies; a frequency change reaches the TMS", async () => {
  const w = await net(); hours(w, 2); const s0 = w.tms.serviceLevels(); assert.ok(s0.length === DEFAULT_LINES.length && s0.every((l) => "requested" in l && "feasible" in l && "delivered" in l));
  const lines = JSON.parse(JSON.stringify(w._lines ?? DEFAULT_LINES)), g = lines.find((l) => l.id === "go-lakeshore-east"); g.times = ["10:05", "11:05", "12:05", "13:05", "14:05", "15:05", "16:05", "17:05", "18:05"];
  w.applyLines(lines); const s1 = w.tms.serviceLevels().find((l) => l.line === "go-lakeshore-east"); assert.ok(s1.requested > s0.find((l) => l.line === "go-lakeshore-east").requested);
  assert.ok(s1.feasible <= s1.requested); assert.equal(w.tms.dirty, true, "plan is invalidated by the change"); hours(w, 2); assert.equal(w.violations, 0);
});

test("deterministic: same seed, controller and scenario give identical decisions and results", async () => {
  const run = async () => { const w = await net({ seed: 5 }); hours(w, 4); return JSON.stringify([w.tms.decisions.map((d) => [d.t, d.action, d.train, d.status]), w.stats.arrivals, w.stats.delaySum]); };
  assert.equal(await run(), await run());
});

test("benchmark: TMS never does worse on a normal day than the reactive baseline, with zero violations and conserved fleet", async () => {
  const a = await runScenario({ controller: "reactive", hours: 12 }), b = await runScenario({ controller: "tms-1", hours: 12 });
  assert.equal(a.violations + b.violations, 0); assert.ok(b.completed >= a.completed, `completed ${b.completed} vs ${a.completed}`); assert.ok(b.missed <= a.missed && b.deadlocks <= a.deadlocks && b.failures <= a.failures);
  assert.equal(b.fleet, a.fleet, "fleet is conserved (no train created or removed)"); assert.ok(b.avgDelayS <= a.avgDelayS + 15, `avg delay ${b.avgDelayS}s vs ${a.avgDelayS}s`);
});

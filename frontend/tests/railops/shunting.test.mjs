// Physical yard shunting: planning (blockers, scratch tracks), step-by-step execution, coupling, conservation, refusals, movement protection.
import test from "node:test";
import assert from "node:assert/strict";
import { makeNet, runFor } from "./_net.mjs";
import { moveSeconds, SHUNTERS, vehicleSpec } from "../../lib/railops/network/shunting.js";

const DON = "go.don-yard";
const net = () => makeNet({ trips: [] });
const finish = (w, id, maxMin = 240) => { for (let m = 0; m < maxMin; m++) { runFor(w, 60); const j = w.shunting.jobs.find((x) => x.id === id); if (["done", "refused"].includes(j.status)) return j; } return w.shunting.jobs.find((x) => x.id === id); };

test("dynamics come from the spec: heavier cuts and weaker shunters take longer; limits are yard speed", () => {
  const a = SHUNTERS["yard-switcher-1200"], b = SHUNTERS["railcar-mover-light"];
  assert.ok(moveSeconds(200, 600, a) > moveSeconds(200, 0, a)); assert.ok(moveSeconds(200, 300, b) > moveSeconds(200, 300, a));
  assert.ok(moveSeconds(1000, 0, a) >= 1000 / (a.yardKmh / 3.6)); assert.ok(a.provenance.startsWith("ASSUMED") && b.provenance.startsWith("ASSUMED"));
  assert.ok(vehicleSpec({ stock: "go", kind: "coach" }).lengthM > 20);
});

test("a quiet world has no shunting state: ordinary operation is untouched until a request is made", async () => {
  const w = await net(); runFor(w, 3600); assert.equal(w.shunting.yards.size, 0); assert.equal(w._yardOccupant("YD.go.don-yard.T1.b", null), null);
});

test("assemble a GO consist: blockers are cleared and returned, vehicles keep ids, the shunter and cuts are observable, consist is formed, fleet conserved", async () => {
  const w = await net(), before = JSON.stringify([...w.nfleet.vehicles.keys()]);
  const r = w.shuntRequest({ kind: "assemble", yard: DON, coaches: 9 }); assert.ok(r.ok, r.reason); assert.ok(r.job.steps >= 3 && r.job.plan.some((p) => /blocking/.test(p)) && r.job.plan.at(-1).startsWith("form"));
  let sawShunter = false, phases = new Set(), ev = []; w.on((e) => { if (/couple|uncouple|shunt_|consist_formed/.test(e.kind)) ev.push(e.kind); });
  for (let m = 0; m < 180; m++) { runFor(w, 30); const p = w.shunting.poses(DON); if (p?.some((x) => x.kind === "shunter")) sawShunter = true; if (w.shunting.yards.get(DON).shunter.phaseName) phases.add(w.shunting.yards.get(DON).shunter.phaseName); if (w.shunting.jobs[0].status === "done") break; }
  const j = w.shunting.jobs[0]; assert.equal(j.status, "done", j.reason); assert.ok(sawShunter); for (const ph of ["running light", "coupling", "pulling", "pushing", "uncoupling"]) assert.ok(phases.has(ph), `phase ${ph} observed`);
  assert.ok(ev.includes("couple") && ev.includes("uncouple") && ev.includes("consist_formed"));
  const c = w.nfleet.consists.get(j.result.consist); assert.equal(c.vehicles.length, 11); assert.equal(w.nfleet.vehicles.get(c.vehicles[0]).kind, "loco"); assert.equal(w.nfleet.vehicles.get(c.vehicles.at(-1)).kind, "cab");
  assert.equal(JSON.stringify([...w.nfleet.vehicles.keys()]), before, "no vehicle created or removed"); assert.deepEqual(w.nfleet.audit(), { ok: true, problems: [] }); assert.deepEqual(w.shunting.audit(), { ok: true, problems: [] }); assert.equal(w.violations, 0);
  const ids = w.shunting.poses(DON).map((p) => p.id); assert.equal(new Set(ids).size, ids.length, "each vehicle is drawn once");
  const T = w.shunting.yards.get(DON).tracks[j.result.track]; assert.deepEqual(T.list, c.vehicles, "consist stands on its track in order");
});

test("stage, turnaround preparation and disassembly of the assembled consist; stored vehicles return to the pool", async () => {
  const w = await net(); const a = w.shuntRequest({ kind: "assemble", yard: DON, coaches: 6 }); assert.ok(a.ok); const cid = finish(w, a.job.id).result.consist;
  const s = w.shuntRequest({ kind: "stage", yard: DON, consist: cid }); assert.ok(s.ok, s.reason); assert.equal(finish(w, s.job.id).status, "done"); assert.equal(w.nfleet.consists.get(cid).state, "staged");
  const t = w.shuntRequest({ kind: "turnaround", yard: DON, consist: cid }); assert.ok(t.ok); assert.equal(finish(w, t.job.id).status, "done"); assert.equal(w.nfleet.consists.get(cid).state, "ready");
  const d = w.shuntRequest({ kind: "disassemble", yard: DON, consist: cid }); assert.ok(d.ok); assert.equal(finish(w, d.job.id).status, "done"); assert.equal(w.nfleet.consists.has(cid), false);
  assert.ok(w.nfleet.audit().ok && w.shunting.audit().ok); assert.equal(w.violations, 0);
});

test("refusals carry reasons: unknown yard/kind, permanent VIA trainset, insufficient stock, unknown consist", async () => {
  const w = await net();
  assert.match(w.shuntRequest({ kind: "assemble", yard: "go.nowhere" }).reason, /unknown yard/); assert.match(w.shuntRequest({ kind: "polish", yard: DON }).reason, /unknown request/);
  assert.match(w.shuntRequest({ kind: "assemble", yard: DON, coaches: 400 }).reason, /not enough serviceable GO stock/); assert.match(w.shuntRequest({ kind: "disassemble", yard: DON, consist: "TS-01" }).reason, /permanent trainset/);
  assert.match(w.shuntRequest({ kind: "stage", yard: DON, consist: "nope" }).reason, /no consist/);
  const via = w.shuntRequest({ kind: "reposition", yard: "via.toronto-maintenance-centre", vehicles: ["VIA-VC-001"], track: "T1" }); assert.equal(via.ok, false); assert.match(via.reason, /permanent trainset|not in/);
  assert.ok(w.shunting.stats.refused >= 5); assert.ok(w.shunting.jobs.every((j) => j.status === "refused" && j.reason));
});

test("movement protection: a move waits while a live train holds a track it needs, then proceeds; trains see shunting tracks as occupied", async () => {
  const w = await net(); const r = w.shuntRequest({ kind: "assemble", yard: DON, coaches: 4 }); assert.ok(r.ok);
  const real = w._yardOccupant.bind(w); let block = true; w._yardOccupant = (t, e, o) => (block && o?.shunt === false ? { id: "T-live" } : real(t, e, o));
  runFor(w, 600); const j = w.shunting.jobs[0]; assert.equal(j.status, "waiting"); assert.match(j.wait, /in use by a train/); assert.equal(w.shunting.stats.moves, 0, "nothing moved while protected");
  block = false; assert.equal(finish(w, j.id).status, "done");
  const T = w.shunting.yards.get(DON).tracks[j.result.track]; assert.ok(real(T.id, null), "the allocator sees vehicles on the track as occupied");
});

test("high-priority job overtakes the queue; queued job can be cancelled; busy job cannot", async () => {
  const w = await net(); const a = w.shuntRequest({ kind: "assemble", yard: DON, coaches: 3 }), b = w.shuntRequest({ kind: "assemble", yard: DON, coaches: 3, priority: 5 });
  assert.ok(a.ok && b.ok); runFor(w, 30); const jobs = w.shunting.jobs; assert.equal(jobs.find((j) => j.id === b.job.id).status, "running"); assert.equal(w.shuntCancel(b.job.id).ok, false); assert.equal(w.shuntCancel(a.job.id).ok, true);
});

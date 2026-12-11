// Playback speed: higher speeds run the SAME fixed-step simulation more often per frame. The state reached, the events emitted, boarding and
// fleet conservation must not depend on the speed; pause stops time; a device that cannot keep up gets a lower limit, not wrong results.
import test from "node:test";
import assert from "node:assert/strict";
import { netData } from "./_net.mjs";
import { NetRuntime } from "../../lib/railops/network/runtime.js";
import { SPEEDS } from "../../lib/railops/region/runtime.js";
import { buildWorld, advanceTo, stateDigest } from "../../lib/railops/network/session.js";
import { explainTrain } from "../../lib/railops/network/explain.js";

const data = await netData();
const mk = async (preset = "go-rush") => { const { world, setup } = buildWorld(data, preset); await advanceTo(world, setup.startT, { yieldFn: async () => {} }); return new NetRuntime(world, data.RA, world.D); };
const finish = (w, t) => { while (w.t < t - 1e-6) w.substep(); };
const run = (rt, simSeconds, scale, fps = 60) => {
  const w = rt.world, events = []; w.on((e) => events.push(e?.type ?? e?.kind ?? "e")); rt.setSpeed(scale);
  const t0 = w.t, target = t0 + simSeconds - 1; while (w.t < target) rt.step(1 / fps);
  finish(w, t0 + simSeconds); return { digest: stateDigest(w), events: events.length, stats: JSON.stringify(w.stats), audit: w.fleetReport().audit.ok, viol: w.operationalReport().violations };
};

test("the offered speeds are 1,2,4,8,16,32,60", () => assert.deepEqual(SPEEDS, [1, 2, 4, 8, 16, 32, 60]));

test("every speed reaches the identical state, events, boarding statistics and fleet audit", async () => {
  const ref = run(await mk(), 600, 1);
  for (const s of SPEEDS.slice(1)) {
    const r = run(await mk(), 600, s);
    assert.equal(r.digest, ref.digest, `x${s}: train state differs from x1`);
    assert.equal(r.events, ref.events, `x${s}: event count differs`);
    assert.equal(r.stats, ref.stats, `x${s}: statistics differ`);
    assert.notEqual(r.audit, false); assert.equal(r.viol, 0);
  }
});

test("the same state is reached with a stuttering frame rate (30 fps, 144 fps) at x60", async () => {
  const a = run(await mk(), 300, 60, 30), b = run(await mk(), 300, 60, 144), c = run(await mk(), 300, 1, 60);
  assert.equal(a.digest, c.digest); assert.equal(b.digest, c.digest);
});

test("two hours at x60: no safety violations and the fleet is conserved", async () => {
  const rt = await mk("union-congestion"), r = run(rt, 7200, 60);
  assert.equal(r.viol, 0); assert.notEqual(r.audit, false);
  const f = rt.world.fleetReport(); assert.ok(f.audit.ok !== false);
});

test("pause stops simulated time and resume continues it", async () => {
  const rt = await mk("morning"), w = rt.world; rt.setSpeed(8); rt.pause(); const t = w.t; for (let i = 0; i < 120; i++) rt.step(1 / 60); assert.equal(w.t, t);
  assert.equal(rt.paused, true); rt.resume(); for (let i = 0; i < 60; i++) rt.step(1 / 60); assert.ok(w.t > t + 5);
  assert.equal(rt.setSpeed(8).ok && rt.paused, false);
});

test("an unsupported speed is refused, and a device that cannot keep up is limited rather than inaccurate", async () => {
  const rt = await mk("morning"); assert.equal(rt.setSpeed(3).ok, false); assert.equal(rt.setSpeed(61).ok, false);
  rt.setSpeed(60); const H = rt.health;
  for (let i = 0; i < 400; i++) { H.effectiveScale = 5; H.budgetHits++; rt._govern(1 / 20); }       // a slow device: budget exhausted, only x5 achieved
  assert.ok(rt.speed < 60 && rt.maxSpeed < 60, `speed ${rt.speed}`); assert.ok(rt.speedLimited);
  const r = rt.setSpeed(60); assert.equal(r.ok, false); assert.match(r.reason, /cannot run/);
  assert.equal(rt.stepSpeed(-1).ok, true);
});

test("explainTrain answers for every train in a day of running, in plain words", async () => {
  const rt = await mk("morning"), w = rt.world, stages = new Set();
  for (let k = 0; k < 40; k++) { for (let i = 0; i < 12000; i++) w.substep(); for (const tr of w.trains.values()) { const e = explainTrain(w, tr); stages.add(tr.stage); assert.ok(e.state && e.why, `stage ${tr.stage}`); assert.doesNotMatch(JSON.stringify(e), /undefined|NaN|\[object|T\d\b|wait_route|line_hold/); } }
  assert.ok(stages.size >= 5, [...stages].join());
});

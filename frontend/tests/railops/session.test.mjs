// Presets, journal and checkpoints: restoring is a deterministic rebuild verified by a digest, never a transplant of vehicle positions.
import test from "node:test";
import assert from "node:assert/strict";
import { netData } from "./_net.mjs";
import { DEFAULT_LINES } from "../../lib/railops/network/lines.js";
import { PRESETS, presetSetup, presetById } from "../../lib/railops/network/presets.js";
import { buildWorld, advanceTo, makeCheckpoint, validateCheckpoint, restoreCheckpoint, stateDigest } from "../../lib/railops/network/session.js";

const data = await netData();
const noYield = async () => {};

test("every preset builds, starts at its clock and runs an hour without safety violations", async () => {
  for (const p of PRESETS) {
    const { world } = buildWorld(data, p.id);
    await advanceTo(world, presetSetup(p.id).startT + 1800, { yieldFn: noYield });
    const rep = world.operationalReport();
    assert.equal(rep.violations, 0, `${p.id}: safety violations`);
    assert.ok(world.fleetReport().audit.ok !== false, `${p.id}: fleet audit`);
    assert.ok(["typical", "hypothetical"].includes(p.basis));
  }
});

test("the single-track variant is a different network from the double-track one", () => {
  const a = buildWorld(data, "track-double").world, b = buildWorld(data, "track-single").world;
  assert.ok(Object.keys(a.net.edges).length > Object.keys(b.net.edges).length);
  assert.equal(presetById("track-single").basis, "typical"); assert.equal(presetById("track-double").basis, "hypothetical");
});

test("the same inputs give the same state (determinism is what checkpoints rely on)", async () => {
  const w1 = buildWorld(data, "go-rush").world, w2 = buildWorld(data, "go-rush").world;
  await advanceTo(w1, 9000, { yieldFn: noYield }); await advanceTo(w2, 9000, { yieldFn: noYield });
  assert.equal(stateDigest(w1), stateDigest(w2));
});

test("checkpoint -> restore reproduces the state, including a plan change and a queued command made mid-run", async () => {
  const { world } = buildWorld(data, "morning");
  await advanceTo(world, 9000, { yieldFn: noYield });
  const lines = JSON.parse(JSON.stringify(world._lines ?? DEFAULT_LINES)); lines[2].mode = "frequency"; lines[2].periods = [{ name: "x", from: "08:00", to: "12:00", headwayMin: 30 }];
  assert.ok(world.applyLines(lines).ok !== false);
  const tr = [...world.trains.values()].find((t) => t.phase !== "gone" && t.trip);
  if (tr) world.scheduleCommand(tr.id, "hold", {}, { mode: "in", minutes: 20 });
  await advanceTo(world, 11000, { yieldFn: noYield });
  const cp = makeCheckpoint(world, { name: "mid", preset: "morning" });
  assert.ok(cp.journal.length >= 2);
  const r = await restoreCheckpoint(data, JSON.parse(JSON.stringify(cp)), { yieldFn: noYield });
  assert.ok(r.ok, r.reason);
  assert.equal(stateDigest(r.world), stateDigest(world));
  // and both continue identically
  await advanceTo(world, 12000, { yieldFn: noYield }); await advanceTo(r.world, 12000, { yieldFn: noYield });
  assert.equal(stateDigest(r.world), stateDigest(world));
});

test("a tampered or stale checkpoint is refused and never produces a world", async () => {
  const { world } = buildWorld(data, "morning"); await advanceTo(world, 6000, { yieldFn: noYield });
  const cp = makeCheckpoint(world, { preset: "morning" });
  const bad = await restoreCheckpoint(data, { ...cp, digest: "deadbeef" }, { yieldFn: noYield });
  assert.equal(bad.ok, false); assert.match(bad.reason, /not restored/); assert.equal(bad.world, undefined);
  assert.equal(validateCheckpoint({ ...cp, t: -5 }).ok, false);
  assert.equal(validateCheckpoint({ ...cp, preset: "nope" }).ok, false);
  assert.equal(validateCheckpoint("{not json").ok, false);
  assert.equal(validateCheckpoint({ ...cp, journal: [{ t: 1, k: "rm -rf", x: 1 }] }).ok, false);
  assert.equal(validateCheckpoint({ ...cp, journal: [{ t: 1e9, k: "cancel", id: "a" }] }).ok, false);
});

// RailwayAssets compatibility tests.
//
// These pin what RailOps relies on. They run (a) in CI against the vendored import, and (b) from
// `node tools/railwayassets/sync.mjs evaluate` against a candidate upstream commit staged in a temp dir.
//
// Test names tagged "[drift]" compare against golden numbers recorded from the pinned upstream commit. A legitimate
// upstream physics improvement WILL change them: `evaluate` reports them as drift to review (not as incompatibility),
// and the golden file is regenerated deliberately with `UPDATE_GOLDEN=1 npm run test:railops`.
//
// Validation class of each test is stated in its name: [math] mathematical/closed-form, [software] software
// validation of the integration, [drift] regression against recorded upstream output. Nothing here is
// empirical railway validation.
import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { CAPABILITIES } from "../lib/railops/upstream/capabilities.ts";
import { loadBundle, loadTrackModule, readJson, EVALUATING, REPO_ROOT, REPO_FRONTEND, UPSTREAM_FRONTEND } from "./helpers/upstream.mjs";

const bundle = await loadBundle();
const GOLDEN = join(REPO_FRONTEND, "tests/fixtures/railops-upstream-golden.json");

test("[software] contract: lab consist describes the six-vehicle VIA set", () => {
  const c = bundle.consist;
  assert.equal(c.consist_id, "via-rail.venture-standard-6");
  assert.equal(c.vehicles.length, 6);
  assert.deepEqual(c.vehicles.map((v) => v.spec), [
    "via-rail.siemens-scv42", ...Array(4).fill("via-rail.siemens-venture-coach"), "via-rail.siemens-venture-cab-car"]);
  assert.equal(c.vehicles[5].reversed, true, "cab car is reversed in the consist");
  assert.equal(c.units.length, 1, "one powered unit");
  const sum = c.vehicles.reduce((a, v) => a + v.length, 0);
  assert.ok(Math.abs(sum - c.length) < 0.01, `vehicle lengths ${sum} vs consist length ${c.length}`);
  assert.ok(Math.abs(c.vehicles.reduce((a, v) => a + v.mass, 0) - c.mass) < 1, "vehicle masses sum to consist mass");
});

test("[software] contract: every consist vehicle has approved asset metadata with sockets and a wheelset radius", () => {
  for (const v of bundle.consist.vehicles) {
    const m = bundle.metadata[v.spec];
    assert.ok(m, `metadata for ${v.spec}`);
    assert.equal(m.status, "FOUNDER APPROVED", `${v.spec} approval status`);
    const sk = Object.fromEntries(m.sockets.map((s) => [s.id, s.position]));
    assert.ok(sk.bogie_A_pivot && sk.bogie_B_pivot, `${v.spec} bogie pivots`);
    assert.ok(m.components.some((c) => c.kind === "wheelset_pivot" && c.rolling_radius > 0), `${v.spec} wheelset radius`);
  }
});

test("[software] vendored files match the lock (no local edits to upstream files)", { skip: EVALUATING }, () => {
  const lock = bundle.lock;
  for (const f of lock.files) {
    const p = join(REPO_ROOT, f.dest);
    assert.ok(existsSync(p), `${f.dest} exists`);
    assert.equal(createHash("sha256").update(readFileSync(p)).digest("hex"), f.sha256, `${f.dest} sha256`);
  }
  assert.match(lock.upstream.commit, /^[0-9a-f]{40}$/);
});

test("[software] GLB assets are real glTF binaries at every LOD, and smaller LODs are smaller", () => {
  for (const v of ["via-rail.siemens-scv42", "via-rail.siemens-venture-coach", "via-rail.siemens-venture-cab-car"]) {
    const sizes = [0, 1, 2].map((lod) => {
      const buf = readFileSync(join(UPSTREAM_FRONTEND, `public/railwayassets/glb/${v}.lod${lod}.glb`));
      assert.equal(buf.subarray(0, 4).toString("latin1"), "glTF", `${v} lod${lod} magic`);
      assert.equal(buf.readUInt32LE(4), 2, "glTF version 2");
      assert.equal(buf.readUInt32LE(8), buf.length, "glTF length field matches file size (not an LFS pointer)");
      return buf.length;
    });
    assert.ok(sizes[0] > sizes[1] && sizes[1] > sizes[2], `${v} LOD sizes ${sizes}`);
  }
});

test("[math] adapter: physics is deterministic (bit-identical repeat)", () => {
  const run = () => {
    const p = bundle.createPhysics({ dtS: 0.1 });
    p.setControls({ throttle: 1, brake: 0, dynamicBrake: 0 });
    for (let i = 0; i < 600; i++) p.step();
    p.setControls({ throttle: 0, brake: 0.6, dynamicBrake: 0.6 });
    for (let i = 0; i < 400; i++) p.step();
    return [p.positionM, p.velocityMps, p.energy().fuelKg];
  };
  assert.deepEqual(run(), run());
});

test("[math] adapter: speed never goes negative under braking and the train stops", () => {
  const p = bundle.createPhysics({ dtS: 0.1, v0: 25 });
  p.setControls({ throttle: 0, brake: 1, dynamicBrake: 0 });
  let minV = Infinity;
  for (let i = 0; i < 5000 && p.velocityMps > 0; i++) { p.step(); minV = Math.min(minV, p.velocityMps); }
  assert.equal(p.velocityMps, 0);
  assert.ok(minV >= 0);
});

test("[math] adapter: emergency braking stops in a shorter distance than service braking", () => {
  const stop = (emerg) => {
    const p = bundle.createPhysics({ dtS: 0.05, v0: 30 });
    if (emerg) p.emergencyStop(true); else p.setControls({ throttle: 0, brake: 1, dynamicBrake: 0 });
    const s0 = p.positionM;
    for (let i = 0; i < 20000 && p.velocityMps > 0; i++) p.step();
    return p.positionM - s0;
  };
  const [svc, em] = [stop(false), stop(true)];
  assert.ok(em < svc, `emergency ${em.toFixed(0)} m < service ${svc.toFixed(0)} m`);
});

test("[math] adapter: gradient plumbing; coasting uphill decelerates faster than level by about g*sin(theta)", () => {
  const decel = (g) => {
    const p = bundle.createPhysics({ dtS: 0.1, v0: 20, gradient: g });
    p.setControls({ throttle: 0, brake: 0, dynamicBrake: 0 });
    for (let i = 0; i < 100; i++) p.step();
    return (20 - p.velocityMps) / 10;
  };
  const extra = decel(0.01) - decel(0);
  const expected = 9.80665 * Math.sin(Math.atan(0.01));
  assert.ok(extra > 0.8 * expected && extra < 1.1 * expected, `extra decel ${extra.toFixed(4)} vs g*sin = ${expected.toFixed(4)}`);
});

test("[math] adapter: fuel and traction energy are non-decreasing; litres follow the upstream density", () => {
  const p = bundle.createPhysics({ dtS: 0.1 });
  p.setControls({ throttle: 1, brake: 0, dynamicBrake: 0 });
  let last = p.energy();
  for (let i = 0; i < 3000; i++) {
    p.step();
    if (i % 100 === 0) { const e = p.energy(); assert.ok(e.fuelKg >= last.fuelKg && e.tractionJ >= last.tractionJ); last = e; }
  }
  assert.ok(Math.abs(last.fuelL - (last.fuelKg / 835) * 1000) < 1e-9);
  assert.ok(last.fuelL > 0);
});

test("[math] upstream alignment port: straight track places a vehicle on the axis; the R600 oval closes", async () => {
  const { Track, vehiclePose } = await loadTrackModule();
  const straight = new Track(bundle.tracks.tracks.straight);
  const p = vehiclePose(straight, 123.4, 12.44);
  assert.ok(Math.abs(p.x - 123.4) < 1e-9 && Math.abs(p.y) < 1e-9 && Math.abs(p.yaw) < 1e-12);
  const oval = new Track(bundle.tracks.tracks.oval600);
  assert.ok(oval.closed);
  const a = oval.at(0), b = oval.at(oval.length - 1e-6);
  assert.ok(Math.hypot(a.x - b.x, a.y - b.y) < 1e-3, "oval closes");
});

test("[software] capability register: every non-integrated capability cites a documented upstream requirement", () => {
  const doc = readFileSync(join(REPO_ROOT, "docs/railops/UPSTREAM_INTEGRATION_REQUIREMENTS.md"), "utf8");
  const ids = new Set();
  for (const c of CAPABILITIES) {
    assert.ok(!ids.has(c.id), `duplicate capability ${c.id}`); ids.add(c.id);
    if (c.status !== "INTEGRATED") {
      assert.match(c.requirement ?? "", /^UR-\d\d$/, `${c.id} needs a requirement id`);
      assert.ok(doc.includes(`## ${c.requirement}`), `${c.requirement} documented for ${c.id}`);
      assert.ok(c.replaceWhen, `${c.id} needs a replaceWhen trigger`);
    }
  }
});

// -------------------------------------------------------------------------------- drift against recorded upstream output
function goldenScenarios() {
  const out = {};
  {
    const p = bundle.createPhysics({ dtS: 0.1 });
    p.setControls({ throttle: 1, brake: 0, dynamicBrake: 0 });
    for (let i = 0; i < 1200; i++) p.step();
    const e = p.energy();
    out.accelerate_120s = { s: p.positionM, v: p.velocityMps, fuelKg: e.fuelKg, tractionMJ: e.tractionJ / 1e6 };
  }
  {
    const p = bundle.createPhysics({ dtS: 0.05, v0: 30 });
    p.setControls({ throttle: 0, brake: 1, dynamicBrake: 1 });
    for (let i = 0; i < 20000 && p.velocityMps > 0; i++) p.step();
    out.service_stop_from_30 = { s: p.positionM, t: p.timeS };
  }
  {
    const p = bundle.createPhysics({ dtS: 0.1, v0: 20, gradient: 0.01 });
    p.setControls({ throttle: 0, brake: 0, dynamicBrake: 0 });
    for (let i = 0; i < 600; i++) p.step();
    out.coast_uphill_60s = { s: p.positionM, v: p.velocityMps };
  }
  return out;
}

test("[drift] upstream L1 physics reproduces the recorded golden traces (tolerance 1e-9 relative)", () => {
  const now = goldenScenarios();
  if (process.env.UPDATE_GOLDEN === "1") {
    writeFileSync(GOLDEN, JSON.stringify({ upstream_commit: bundle.lock.upstream.commit, note: "Recorded output of the pinned RailwayAssets browser physics via the RailOps adapter. Regenerate deliberately: UPDATE_GOLDEN=1 npm run test:railops", scenarios: now }, null, 2) + "\n");
    return;
  }
  const golden = readJson(GOLDEN);
  for (const [name, vals] of Object.entries(golden.scenarios))
    for (const [k, v] of Object.entries(vals)) {
      const got = now[name]?.[k];
      assert.ok(got !== undefined && Math.abs(got - v) <= 1e-9 * Math.max(1, Math.abs(v)), `${name}.${k}: golden ${v}, got ${got}`);
    }
});

// Phase 1 production stability, headless: time-boxed simulation stepping (the frame loop can never be stalled by a high time scale),
// simulation errors isolated from the view, a bounded backlog, the adaptive-quality policy, and failure-tolerant asset loading.
import test from "node:test";
import assert from "node:assert/strict";
import { nodeIO } from "./_ra.mjs";
import { getNetRuntime } from "../../lib/railops/network/runtime.js";
import { MAX_BACKLOG_S } from "../../lib/railops/region/runtime.js";
import { QUALITY, nextQuality } from "../../lib/railops/view/regionview.js";
import { loadGLB, assetHealth } from "../../lib/railops/view/env.js";

const rt = () => getNetRuntime(nodeIO);

test("simulation stepping is time-boxed: a huge time scale cannot stall a frame, and the backlog is capped", async () => {
  const r = await rt(), w = r.world, scale0 = w.scale, t0 = w.t;
  try {
    w.scale = 5000;                                                    // 500 s of simulation asked for in a 0.1 s frame
    const s = performance.now(); r.step(0.1, { budgetMs: 5 }); const ms = performance.now() - s;
    assert.ok(ms < 40, `one frame of stepping took ${ms.toFixed(1)} ms (budget 5 ms + one substep)`);
    assert.ok(w.t > t0, "time still advanced");
    const s2 = performance.now(); for (let i = 0; i < 20; i++) r.step(0.1, { budgetMs: 5 }); assert.ok(performance.now() - s2 < 20 * 40, "no spiral over consecutive frames");
    assert.ok(w.acc <= MAX_BACKLOG_S + w.dt + 1e-9, `backlog capped (${w.acc.toFixed(1)} s owed)`);
    assert.ok(r.health.droppedSimSeconds > 0 && r.health.budgetHits > 0, "dropped time and budget hits are reported, not hidden");
    assert.ok(r.health.effectiveScale < 5000, "effective speed reports what was actually achieved");
  } finally { w.scale = scale0; w.acc = 0; }
});

test("a throwing substep is counted and reported; time keeps moving and the next call works", async () => {
  const r = await rt(), w = r.world, orig = w.substep, t0 = w.t, e0 = r.health.simErrors; let n = 0;
  w.substep = function () { if (n++ === 2) { this.t += this.dt; throw new Error("injected"); } return orig.call(this); };
  const quiet = console.error; console.error = () => {};
  try { r.step(1.0); } finally { w.substep = orig; console.error = quiet; }
  assert.equal(r.health.simErrors, e0 + 1); assert.match(r.health.lastSimError.message, /injected/);
  assert.ok(w.t >= t0 + 0.95, `all ten substeps of the second ran (t +${(w.t - t0).toFixed(2)} s)`);
  const t1 = w.t; r.step(0.5); assert.ok(w.t > t1, "stepping continues normally afterwards");
});

test("adaptive quality steps down on slow frames, up only after sustained fast frames, and stays in range", () => {
  assert.equal(nextQuality(0, 45), 1); assert.equal(nextQuality(QUALITY.length - 1, 80), QUALITY.length - 1);
  assert.equal(nextQuality(2, 12, { fastFor: 1 }), 2, "one fast sample is not enough");
  assert.equal(nextQuality(2, 12, { fastFor: 3 }), 1); assert.equal(nextQuality(0, 10, { fastFor: 9 }), 0);
  assert.equal(nextQuality(1, 22), 1, "between thresholds: no change (no oscillation)");
  for (const q of QUALITY) assert.ok(q.pixelRatio > 0 && q.shadowSize >= 512);
});

test("a model that cannot be loaded becomes a recorded placeholder instead of failing the view", async () => {
  const f0 = assetHealth.failed.length, warn = console.warn; console.warn = () => {};
  try {
    let calls = 0; const failing = { load: async () => { calls++; throw new Error("404"); }, retryMs: 5 };
    const g = await loadGLB("exports/glb/does-not-exist.glb", failing); assert.equal(calls, 3, "three attempts");
    assert.equal(g.isGroup, true); assert.equal(g.userData.missingAsset, "exports/glb/does-not-exist.glb");
    assert.equal(assetHealth.failed.length, f0 + 1); assert.ok(assetHealth.retried >= 2, "retried before giving up");
    assert.equal(await loadGLB("exports/glb/does-not-exist.glb", failing), g, "cached: not retried every frame");
  } finally { console.warn = warn; }
});

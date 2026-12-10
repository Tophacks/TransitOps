// Track rendering continuity in a real browser (needs the dev server and a WebGL-capable Chromium; swiftshader is fine).
//   BASE_URL=http://localhost:3100 node e2e/verify-track-continuity.mjs [outDir]
// 1. skeleton scan   every edge of the whole Ottawa - Toronto - Sarnia graph is sampled every 10 m: the always-resident skeleton must cover it
// 2. follow trains   VIA 101 (Ottawa -> Fallowfield and on) and VIA 200 (Fallowfield -> Ottawa) are followed at x8, x32 and x64 simulation
//                    speed; every frame the front, middle and rear of the train are probed: track must be drawn under each, and the full
//                    detail layer must be there once the train is within 2.5 km of the view
// 3. camera flights  flights Ottawa -> Fallowfield -> Smiths Falls -> Union -> Sarnia: the destination's detailed tile must be fully
//                    drawn on the frame the camera arrives (preloaded), and the focus is never over a bare skeleton for more than a moment
import { mkdirSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
const require = createRequire(import.meta.url);
let playwright; try { playwright = require("playwright"); } catch { playwright = require(process.env.PLAYWRIGHT_MODULE ?? "/opt/node-tools/node_modules/playwright"); }
const BASE = process.env.BASE_URL ?? "http://localhost:3100", OUT = path.resolve(process.argv[2] ?? "track-verify"); mkdirSync(OUT, { recursive: true });
const SPEEDS = (process.env.SPEEDS ?? "8,32,64").split(",").filter(Boolean).map(Number);
let failed = 0; const check = (n, ok, d = "") => { console.log(`${ok ? "PASS" : "FAIL"}  ${n}${d ? "  - " + d : ""}`); if (!ok) failed++; };
const browser = await playwright.chromium.launch({ args: ["--use-angle=swiftshader", "--enable-unsafe-swiftshader", "--ignore-gpu-blocklist"] });
const page = await browser.newPage({ viewport: { width: 480, height: 300 } });
const errors = []; page.on("pageerror", (e) => errors.push(String(e).slice(0, 300))); page.on("console", (m) => { if (m.type() === "error" && !/favicon/.test(m.text())) errors.push(m.text().slice(0, 300)); });
await page.goto(BASE + "/railops", { waitUntil: "load" });
await page.waitForFunction(() => window.__railops, null, { timeout: 280000 }); await page.waitForTimeout(1500);

// ---- 1. skeleton scan
const scan = await page.evaluate(() => {
  const { world, view } = window.__railops, net = world.net, T = view.tracks; let n = 0, miss = 0; const bad = [];
  for (const E of Object.values(net.edges)) for (let u = 0; u <= E.length; u += 10) { const p = E.geom.at(Math.min(u, E.length)); n++; if (!T.probe(p.x, p.y).skeleton) { miss++; if (bad.length < 5) bad.push(`${E.id}@${u | 0}`); } }
  return { n, miss, bad, chunks: T.stats.skeletonChunks, instances: T.stats.skeletonInstances, ms: T.stats.skeletonMs };
});
check("S1 skeleton covers every edge of the whole network (10 m samples)", scan.miss === 0, `${scan.n} samples, ${scan.miss} uncovered ${scan.bad.join(" ")}; ${scan.chunks} chunks, ${scan.instances} instances, built in ${scan.ms.toFixed(0)} ms`);

// ---- 2. follow trains at increasing speed, both directions
const follow = (dirn, scale) => page.evaluate(async ({ dirn, scale }) => {
  const { world, view, rt } = window.__railops, T = view.tracks, label = dirn === "out" ? "101" : "200", ott = rt.places.find((p) => p.id === "OTT"), ff = rt.places.find((p) => p.id === "FF");
  const tr0 = [...world.trains.values()].find((t) => t.label === label);
  const start = dirn === "out" ? 7250 : 25700;      // VIA 200 enters the 16 km around Ottawa at about t = 25 720 s
  while (world.t < start) world.substep();                                            // fast-forward the simulation to just before the train moves
  const rec = { frames: 0, bare: 0, noDetail: 0, partial: 0, ahead: 0, worstMs: 0, maxStepM: 0, samples: [], tilesBuilt0: T.stats.built, maxQueued: 0, maxDeferred: 0 };
  const orig = view._frame.bind(view); let prev = null, travelled = 0;
  view._frame = (now) => {
    const a = performance.now(); orig(now); rec.worstMs = Math.max(rec.worstMs, performance.now() - a); rec.frames++;
    const tr = world.trains.get(tr0.id); if (!tr || tr.phase === "gone") return;
    const poses = tr.carPosesAt(view._alpha), fo = view._focusWorld();
    for (const p of [poses[0], poses[poses.length >> 1], poses[poses.length - 1]]) {
      const r = T.probe(p.x, p.y);
      if (!r.skeleton && !r.detail) { rec.bare++; if (rec.samples.length < 6) rec.samples.push({ t: world.t | 0, x: p.x | 0, y: p.y | 0 }); }
      if (rec.frames > 12 && Math.hypot(p.x - fo.x, p.y - fo.y) < 2500) { if (!r.detail) rec.noDetail++; else if (r.fade < 0.999) rec.partial++; }
    }
    // the train's planned path ahead (next 1.5 km): detail geometry must be resident before the train gets there
    const q = tr.path.at(Math.min(tr.path.length, tr.s + 1000)); const ra = T.probe(q.x, q.y); if (!ra.detail) rec.ahead++;
    rec.maxQueued = Math.max(rec.maxQueued, T.stats.queued); rec.maxDeferred = Math.max(rec.maxDeferred, T.stats.deferred);
    const f = poses[0]; if (prev) { const d = Math.hypot(f.x - prev.x, f.y - prev.y); rec.maxStepM = Math.max(rec.maxStepM, d); if (d < 2000) travelled += d; } prev = f;
  };
  const p0 = world.trains.get(tr0.id).carPosesAt(0)[0]; world.scale = scale; view.goTo({ x: p0.x, y: p0.y, heading: p0.yaw ?? 0 }, { instant: true }); view.follow(tr0.id);
  const t0 = performance.now(); let reachedFF = false;
  while (performance.now() - t0 < 1200000) {
    await new Promise((r) => setTimeout(r, 400)); const tr = world.trains.get(tr0.id); if (!tr || tr.phase === "gone") break;
    const p = tr.carPosesAt(0)[0], dOtt = Math.hypot(p.x - ott.x, p.y - ott.y), dFF = Math.hypot(p.x - ff.x, p.y - ff.y);
    if (dirn === "out" && dOtt > 14500) { reachedFF = true; if (dOtt > 16500) break; }
    if (dirn === "in" && dOtt < 400 && Math.abs(tr.v) < 1) { reachedFF = true; break; }
    if (dirn === "in" && dFF < 400) reachedFF = true;
  }
  world.scale = 1; view._frame = orig; view.unfollow(); const tr = world.trains.get(tr0.id);
  return { ...rec, travelledKm: travelled / 1000, reachedFF, built: T.stats.built - rec.tilesBuilt0, evicted: T.stats.evicted, resident: T.tiles.size, stats: { ...T.stats }, simT: world.t };
}, { dirn, scale });
for (const dirn of ["out", "in"]) for (const scale of SPEEDS) {
  await page.goto(BASE + "/railops", { waitUntil: "load" }); await page.waitForFunction(() => window.__railops, null, { timeout: 280000 }); await page.waitForTimeout(1500);   // a fresh simulation per run
  const r = await follow(dirn, scale);
  console.log(`  ${dirn === "out" ? "Ottawa -> Fallowfield" : "Fallowfield -> Ottawa"} x${scale}: ${r.frames} frames, ${r.travelledKm.toFixed(1)} km followed, ${r.built} tiles built, worst frame ${r.worstMs.toFixed(0)} ms, max step ${r.maxStepM.toFixed(0)} m/frame, max queue ${r.maxQueued}`);
  check(`F${dirn}${scale}j the train never jumps (largest per-frame step, m; a 160 km/h train covers 6.4 s x 44 m/s = 285 m per frame at x64, so < 400 m)`, r.maxStepM < 400, `${r.maxStepM.toFixed(0)} m`);
  check(`F${dirn}${scale}0 the train was really followed (> 10 km), so the checks below are not vacuous`, r.travelledKm > 10, `${r.travelledKm.toFixed(1)} km`);
  check(`F${dirn}${scale}a no frame with bare ground under the train (front, middle, rear)`, r.bare === 0, r.samples.map((s) => JSON.stringify(s)).join(" "));
  check(`F${dirn}${scale}b detailed track under the train whenever it is within 2.5 km of the view`, r.noDetail === 0, `${r.noDetail} probes without detail, ${r.partial} mid-fade`);
  check(`F${dirn}${scale}c detail already resident 1 km ahead of the train`, r.ahead === 0, `${r.ahead} frames`);
  check(`F${dirn}${scale}d the run reached the other end`, r.reachedFF, `${r.travelledKm.toFixed(1)} km`);
  await page.screenshot({ path: path.join(OUT, `follow-${dirn}-x${scale}.png`) });
}

// ---- 3. camera flights between stations: the destination is preloaded
const places = ["OTT", "FF", "SF", "UNI.union", "SAR.sarnia", "OTT"];
let worstBare = 0, lateDetail = 0, flights = 0;
for (let i = 0; i + 1 < places.length; i++) {
  const r = await page.evaluate(async (id) => {
    const { rt, view } = window.__railops, T = view.tracks, pl = rt.places.find((q) => q.id === id); rt.setFocus("place", id);
    const p = view.index.nearest(pl.x, pl.y, 400) ?? pl;                              // the rails nearest to the place
    let bareFrames = 0, frames = 0, arrived = null; const orig = view._frame.bind(view);
    view._frame = (now) => { orig(now); frames++; const f = view._focusWorld(), r = T.probe(f.x, f.y); const onTrack = view.index.nearest(f.x, f.y, 1.5); if (onTrack && !r.skeleton && !r.detail) bareFrames++;
      if (!view.fly && !arrived) arrived = { ...T.probe(p.x, p.y), frames }; };
    view.goTo(pl, { dist: 60 });
    const t0 = performance.now(); while (!arrived && performance.now() - t0 < 30000) await new Promise((r) => setTimeout(r, 100));
    await new Promise((r) => setTimeout(r, 1200)); view._frame = orig; const f = T.probe(p.x, p.y);
    return { bareFrames, arrived, after: f, frames };
  }, places[i + 1]); flights++;
  worstBare = Math.max(worstBare, r.bareFrames);
  const ok = r.arrived && r.arrived.detail === 2; if (!ok) lateDetail++;
  console.log(`  flight to ${places[i + 1]}: ${r.frames} frames, bare-focus frames ${r.bareFrames}, on arrival detail=${r.arrived?.detail} fade=${r.arrived?.fade?.toFixed(2)}`);
  await page.screenshot({ path: path.join(OUT, `flight-${i}-${places[i + 1].replace(/\W/g, "_")}.png`) });
}
check("C1 the focus is never over bare ground during a flight", worstBare === 0, `worst ${worstBare} frames`);
check("C2 the destination's full-detail tile is drawn when the camera arrives", lateDetail === 0, `${lateDetail}/${flights} late`);
const perf = await page.evaluate(() => window.__railops.view.perf()); console.log("  perf", JSON.stringify(perf));
check("P1 95th-percentile tile build under 15 ms", perf.tileBuildMsP95 < 15, `p95 ${perf.tileBuildMsP95.toFixed(1)} ms, max ${perf.tileBuildMsMax.toFixed(1)} ms (max includes one-off GC / CPU-contention spikes under software GL)`);
check("E1 no page errors", errors.length === 0, errors.slice(0, 3).join(" | "));
await browser.close(); process.exit(failed ? 1 : 0);

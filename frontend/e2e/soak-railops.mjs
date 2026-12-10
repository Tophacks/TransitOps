// Extended-session soak test: follow long-distance trains for hours of simulated time while sampling frame cost, simulation cost,
// GPU objects (three.js renderer.info), scene size, streamed tiles, lineside objects and the JS heap. Frames are stepped at a simulated
// 60 fps with the draw loop stopped (software WebGL cannot run real time); one frame in every chunk is actually rendered so GPU uploads
// are counted. Writes a JSON report and prints a table; fails if memory keeps growing or a frame loop error occurs.
//   BASE_URL=http://localhost:3100 SCALE=20 CHUNKS=40 node e2e/soak-railops.mjs [out.json]
import { writeFileSync } from "node:fs";
import { createRequire } from "node:module";
const require = createRequire(import.meta.url);
let playwright; try { playwright = require("playwright"); } catch { playwright = require(process.env.PLAYWRIGHT_MODULE ?? "/opt/node-tools/node_modules/playwright"); }
const BASE = process.env.BASE_URL ?? "http://localhost:3100", SCALE = +(process.env.SCALE ?? 20), CHUNKS = +(process.env.CHUNKS ?? 40), FRAMES = +(process.env.FRAMES ?? 600), START = +(process.env.START_T ?? 5 * 3600);
const OUT = process.argv[2] ?? "soak-report.json";

const browser = await playwright.chromium.launch({ args: ["--use-angle=swiftshader", "--enable-unsafe-swiftshader", "--ignore-gpu-blocklist", "--enable-precise-memory-info", "--js-flags=--expose-gc"] });
const page = await browser.newPage({ viewport: { width: 1100, height: 650 } });
const pageErrors = []; page.on("pageerror", (e) => pageErrors.push(String(e).slice(0, 200)));
await page.goto(BASE + "/railops?debug=1", { waitUntil: "load" });
await page.waitForFunction(() => window.__railops?.view?.tracks, null, { timeout: 240000 }); await page.waitForTimeout(1000);
await page.evaluate(([start, scale]) => {
  const { view: v, world: w } = window.__railops; v.renderer.setAnimationLoop(null);
  const render = v.renderer.render.bind(v.renderer); let draw = false; v.renderer.render = (s, c) => { if (draw) render(s, c); };
  let now = performance.now(); const errs = [];
  while (w.t < start) { try { w.substep(); } catch (e) { errs.push(String(e).slice(0, 160)); } }
  const pickLongest = () => { let best = null, rem = 0; for (const tr of w.trains.values()) { if (tr.phase === "gone" || !tr.path || tr.v < 1) continue; const r = tr.path.length - tr.s; if (r > rem) { rem = r; best = tr; } } return best; };
  window.__soak = {
    errs, follows: 0,
    chunk(n) {
      const tr = v.following && w.trains.get(v.following);
      if (!tr || tr.phase === "gone" || tr.v < 0.5) { const nt = pickLongest(); if (nt) { v.follow(nt.id); this.follows++; } }
      w.scale = scale; let frameMs = 0, worst = 0;
      for (let i = 0; i < n; i++) { now += 1000 / 60; const t0 = performance.now(); try { v._frame(now); } catch (e) { errs.push(String(e).slice(0, 160)); } const ms = performance.now() - t0; frameMs += ms; worst = Math.max(worst, ms); }
      draw = true; now += 1000 / 60; try { v._frame(now); } catch (e) { errs.push(String(e).slice(0, 160)); } draw = false;
      let objects = 0; v.scene.traverse(() => objects++);
      const m = v.renderer.info.memory, p = v.renderer.info.programs?.length ?? 0;
      return { t: Math.round(w.t), following: v.following, frameAvgMs: +(frameMs / n).toFixed(2), frameWorstMs: +worst.toFixed(1), geometries: m.geometries, textures: m.textures, programs: p, objects,
        tiles: v.tracks.tiles.size, signals: v.signals.size, switches: v.switches.size, trains: [...w.trains.values()].filter((t) => t.phase !== "gone").length,
        heapMB: performance.memory ? +(performance.memory.usedJSHeapSize / 1048576).toFixed(1) : null, errors: errs.length, health: v.health ? { ...v.health, lastError: undefined } : null };
    },
  };
}, [START, SCALE]);
const rows = [];
for (let c = 0; c < CHUNKS; c++) {
  if (c % 5 === 0) await page.evaluate(() => window.gc?.());
  const r = await page.evaluate((n) => window.__soak.chunk(n), FRAMES); rows.push(r);
  console.log(`${String(c).padStart(3)} t=${r.t} ${String(r.following).padEnd(10)} frame ${r.frameAvgMs}/${r.frameWorstMs} ms geo=${r.geometries} tex=${r.textures} obj=${r.objects} tiles=${r.tiles} sig=${r.signals} sw=${r.switches} heap=${r.heapMB}MB err=${r.errors}`);
}
const errs = await page.evaluate(() => window.__soak.errs.slice(0, 5));
const breakdown = await page.evaluate(() => { const { view: v } = window.__railops, out = {}; for (const c of v.scene.children) { let n = 0; c.traverse(() => n++); const k = c.name || c.userData?.layer || c.type; out[k] = (out[k] ?? 0) + n; } return Object.entries(out).sort((a, b) => b[1] - a[1]).slice(0, 12); });
console.log("scene breakdown (largest top-level groups):", JSON.stringify(breakdown));
await browser.close();
// growth over the second half (the first half includes warm-up and the first visits to new places)
const half = rows.slice(Math.floor(rows.length / 2)), first = half[0], last = half.at(-1), grow = (k) => (last[k] ?? 0) - (first[k] ?? 0);
const report = { breakdown, scale: SCALE, chunks: CHUNKS, framesPerChunk: FRAMES, rows, growthSecondHalf: { geometries: grow("geometries"), textures: grow("textures"), objects: grow("objects"), signals: grow("signals"), switches: grow("switches"), heapMB: +grow("heapMB").toFixed(1) }, errors: errs, pageErrors };
writeFileSync(OUT, JSON.stringify(report, null, 1));
console.log("growth over second half:", JSON.stringify(report.growthSecondHalf), "errors:", errs.length + pageErrors.length);
const bounded = report.growthSecondHalf.signals <= 20 && report.growthSecondHalf.switches <= 20 && report.growthSecondHalf.geometries <= 120 && Math.max(...half.map((r) => r.signals)) <= 60;
console.log(bounded && !errs.length && !pageErrors.length ? "PASS soak" : "FAIL soak"); process.exit(bounded && !errs.length && !pageErrors.length ? 0 : 1);

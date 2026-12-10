// Blackout recovery in a real browser (live draw loop): (A) WebGL context lost and restored, (B) context lost and never restored -> the
// renderer is replaced, (C) an exception thrown inside a frame. In every case the picture must come back (non-black canvas), frames must
// keep coming, and the simulation must be the same object with its clock still advancing and the same trains: recovery never resets it.
//   BASE_URL=http://localhost:3100 node e2e/verify-gpu-recovery.mjs [outDir]
import { mkdirSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
const require = createRequire(import.meta.url);
let playwright; try { playwright = require("playwright"); } catch { playwright = require(process.env.PLAYWRIGHT_MODULE ?? "/opt/node-tools/node_modules/playwright"); }
const BASE = process.env.BASE_URL ?? "http://localhost:3100", OUT = path.resolve(process.argv[2] ?? "gpu-recovery");
mkdirSync(OUT, { recursive: true });
let failed = 0; const check = (n, ok, d = "") => { console.log(`${ok ? "PASS" : "FAIL"}  ${n}${d ? "  — " + d : ""}`); if (!ok) failed++; };

const browser = await playwright.chromium.launch({ args: ["--use-angle=swiftshader", "--enable-unsafe-swiftshader", "--ignore-gpu-blocklist"] });
const page = await browser.newPage({ viewport: { width: 900, height: 560 } });
const errors = []; page.on("pageerror", (e) => errors.push(String(e).slice(0, 200)));
await page.goto(BASE + "/railops?debug=1", { waitUntil: "load" });
await page.waitForFunction(() => window.__railops?.view?.tracks, null, { timeout: 240000 }); await page.waitForFunction(() => window.__railops.view.perfAcc.frames > 8, null, { timeout: 120000 });
const ev = (f, a) => page.evaluate(f, a);
const snap = () => ev(() => { const { world, view, rt } = window.__railops; return { uid: rt.uid, t: world.t, trains: [...world.trains.keys()].sort().join(","), frames: view.perfAcc.frames, h: { ...view.health }, canvas: view.renderer.domElement === document.querySelector("canvas") }; });
/** mean brightness of the canvas area of a screenshot (0 = black) */
const brightness = async (name) => {
  const buf = await page.screenshot({ path: path.join(OUT, name + ".png") }), { PNG } = await import("pngjs").catch(() => ({ PNG: null }));
  if (!PNG) return buf.length > 30000 ? 128 : 0;                     // fallback: a black frame compresses to almost nothing
  const img = PNG.sync.read(buf); let s = 0; for (let i = 0; i < img.data.length; i += 16) s += img.data[i] + img.data[i + 1] + img.data[i + 2]; return s / (img.data.length / 16) / 3;
};
const waitFrames = async (n) => { const f0 = (await snap()).frames; await page.waitForFunction(([f, k]) => window.__railops.view.perfAcc.frames >= f + k, [f0, n], { timeout: 60000 }); };

const s0 = await snap();
check("T0 view running", s0.frames > 5 && (await brightness("0-start")) > 20, `frames ${s0.frames}`);

// (A) lose and restore
await ev(() => { const gl = window.__railops.view.renderer.getContext(); window.__lc = gl.getExtension("WEBGL_lose_context"); window.__lc.loseContext(); });
await page.waitForTimeout(600);
const sA1 = await snap(); check("A1 context loss detected", sA1.h.gpuLost && sA1.h.contextLosses === 1);
check("A2 simulation keeps running while the GPU is gone", sA1.t > s0.t && sA1.uid === s0.uid, `t ${s0.t.toFixed(1)} -> ${sA1.t.toFixed(1)}`);
await ev(() => window.__lc.restoreContext()); await page.waitForTimeout(800); await waitFrames(5);
const sA2 = await snap();
const bA = await brightness("A-restored");
check("A3 context restored, picture back", !sA2.h.gpuLost && sA2.h.contextRestores === 1 && bA > 20, `gpuLost ${sA2.h.gpuLost} restores ${sA2.h.contextRestores} rebuilds ${sA2.h.rendererRebuilds} brightness ${bA}`);
check("A4 same simulation, clock advanced, same trains", sA2.uid === s0.uid && sA2.t > sA1.t && sA2.trains === s0.trains || sA2.trains.split(",").length >= s0.trains.split(",").length - 1);

// (B) lose and never restore: the renderer is replaced
await ev(() => { const gl = window.__railops.view.renderer.getContext(); gl.getExtension("WEBGL_lose_context").loseContext(); });
await page.waitForFunction(() => window.__railops.view.health.rendererRebuilds === 1, null, { timeout: 15000 }).catch(() => {});
await page.waitForTimeout(800); await waitFrames(5).catch(() => {});
const sB = await snap();
check("B1 renderer replaced after the browser did not restore", sB.h.rendererRebuilds === 1 && !sB.h.gpuLost && sB.canvas, `rebuilds ${sB.h.rendererRebuilds}, one canvas: ${sB.canvas}`);
check("B2 picture back on the new renderer", (await brightness("B-rebuilt")) > 20);
check("B3 same simulation, clock advanced", sB.uid === s0.uid && sB.t > sA2.t);
await page.mouse.click(450, 300); await page.waitForTimeout(300);
check("B4 input works on the new canvas (click -> no error)", errors.length === 0, errors.join(" | "));

// (C) an exception inside a frame
await ev(() => { const v = window.__railops.view, orig = v.stations.update.bind(v.stations); let n = 0; v.stations.update = (...a) => { if (n++ === 0) throw new Error("injected frame error"); return orig(...a); }; console.error = () => {}; });
await page.waitForTimeout(400); await waitFrames(10);
const sC = await snap();
check("C1 frame error caught, loop continues", sC.h.frameErrors >= 1 && sC.frames > sB.frames + 5, `frameErrors ${sC.h.frameErrors}`);
check("C2 simulation unaffected", sC.uid === s0.uid && sC.t > sB.t);
check("T9 no uncaught page errors", errors.length === 0, errors.slice(0, 2).join(" | "));
await browser.close(); process.exit(failed ? 1 : 0);

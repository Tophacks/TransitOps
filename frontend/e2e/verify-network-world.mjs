// Region smoke/continuity test in a real browser: loads /railops, jumps between places, follows a train and checks that the simulation
// (runtime uid, train objects, monotonic clock) is never reset by view changes. BASE_URL=http://localhost:3100 node e2e/verify-region.mjs [outDir]
import { mkdirSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
const require = createRequire(import.meta.url);
let playwright; try { playwright = require("playwright"); } catch { playwright = require(process.env.PLAYWRIGHT_MODULE ?? "/opt/node-tools/node_modules/playwright"); }
const BASE = process.env.BASE_URL ?? "http://localhost:3100", OUT = path.resolve(process.argv[2] ?? "region-verify"); mkdirSync(OUT, { recursive: true });
let failed = 0; const check = (n, ok, d = "") => { console.log(`${ok ? "PASS" : "FAIL"}  ${n}${d ? "  — " + d : ""}`); if (!ok) failed++; };
const browser = await playwright.chromium.launch({ args: ["--use-angle=swiftshader", "--enable-unsafe-swiftshader", "--ignore-gpu-blocklist"] });
const page = await browser.newPage({ viewport: { width: 1280, height: 760 } });
const errors = [], bad = []; page.on("pageerror", (e) => errors.push(String(e).slice(0, 300)));
page.on("console", (m) => { if (m.type() === "error" && !/favicon/.test(m.text())) errors.push(m.text().slice(0, 300)); });
page.on("response", (r) => { if (r.url().includes("/railops/ra/") && r.status() >= 400) bad.push(`${r.status()} ${r.url()}`); });
const ev = (f, a) => page.evaluate(f, a), shot = (n) => page.screenshot({ path: path.join(OUT, `${n}.png`) });
await page.goto(BASE + "/railops?debug=1", { waitUntil: "load" });
await page.waitForFunction(() => window.__railops, null, { timeout: 240000 }); await page.waitForTimeout(2500); await shot("01-ottawa");
const snap = () => ev(() => { const { world, rt } = window.__railops; return { uid: rt.uid, t: world.t, ids: [...world.trains.keys()].join(","), n: world.trains.size }; });
const s0 = await snap(); check("R1 scene and runtime up", !!s0.uid && s0.n >= 3, JSON.stringify(s0));
const places = await ev(() => window.__railops.rt.places.map((p) => p.id)); check("R2 places span Ottawa, Union and Sarnia", ["OTT", "SF", "FF", "UNI.union", "SAR.sarnia", "KGS.kingston", "SAR.london"].every((x) => places.includes(x)), places.join(" "));
let last = s0.t, mono = true, same = true;
for (const id of ["SF", "KGS.kingston", "UNI.union", "SAR.london", "SAR.sarnia", "OTT"]) {
  await ev((id) => { const { rt, view } = window.__railops; const p = rt.places.find((q) => q.id === id); rt.setFocus("place", id); view.goTo(p, { instant: true }); }, id);
  await page.waitForTimeout(1800); const s = await snap();
  if (s.t < last) mono = false; if (s.uid !== s0.uid) same = false; last = s.t;
  const perf = await ev(() => window.__railops.view.perf()); console.log(`  ${id}: t=${s.t.toFixed(1)} trains=${s.n} tiles=${perf.tilesResident} draws=${perf.drawCalls} avg=${perf.avgMs.toFixed(1)}ms`);
  await shot(`loc-${id}`);
}
check("R3 clock monotonic across 5 location changes", mono); check("R4 runtime object never recreated", same);
const s1 = await snap(); check("R5 same train objects after moving around", s1.ids.startsWith(s0.ids.split(",")[0]) || s1.ids.includes(s0.ids.split(",")[0]));
// follow a moving train
const tid = await ev(() => { const { world, view } = window.__railops; const tr = [...world.trains.values()].find((t) => t.phase !== "gone" && t.moving) ?? [...world.trains.values()][0]; view.follow(tr.id); return tr.id; });
await ev(() => { window.__railops.world.scale = 8; }); await page.waitForTimeout(6000); await shot("follow"); await ev(() => { window.__railops.world.scale = 1; });
const s2 = await snap(); check("R6 following keeps clock running", s2.t > s1.t, `${s1.t.toFixed(0)} -> ${s2.t.toFixed(0)}`);
await page.keyboard.press("g"); await page.waitForTimeout(400); check("R7 location chooser opens on G", (await page.locator(".roWhere").count()) === 1); await shot("chooser"); await page.keyboard.press("Escape");
check("R8 no permanent toolbars (only brand, radio, follow pill and the collapsed side-panel icon strip)", (await page.locator("nav:not(.roStrip), .toolbar, .topbar").count()) === 0 && (await page.locator(".roStrip").count()) <= 1);
check("R9 no page errors", errors.length === 0, errors.slice(0, 3).join(" | ")); check("R10 no failed asset responses", bad.length === 0, bad.slice(0, 3).join(" | "));
await browser.close(); process.exit(failed ? 1 : 0);

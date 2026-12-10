// Dynamic fleet allocation in a real browser: raise a line's frequency on the running page and check that a set is stood up in a yard,
// leaves it and runs on the line (actual positions, not only the plan), that the fleet registry is conserved, and that the Lines panel shows
// required / assigned / reserves / mobilizations / unserved reasons. Draw loop stopped, frames stepped (software WebGL is too slow for real time).
//   BASE_URL=http://localhost:3100 node e2e/verify-fleet-allocation.mjs [outDir]
import { mkdirSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
const require = createRequire(import.meta.url);
let playwright; try { playwright = require("playwright"); } catch { playwright = require(process.env.PLAYWRIGHT_MODULE ?? "/opt/node-tools/node_modules/playwright"); }
const BASE = process.env.BASE_URL ?? "http://localhost:3100", OUT = path.resolve(process.argv[2] ?? "fleet-allocation");
mkdirSync(OUT, { recursive: true });
let failed = 0; const check = (n, ok, d = "") => { console.log(`${ok ? "PASS" : "FAIL"}  ${n}${d ? "  — " + d : ""}`); if (!ok) failed++; };

const browser = await playwright.chromium.launch({ args: ["--use-angle=swiftshader", "--enable-unsafe-swiftshader", "--ignore-gpu-blocklist"] });
const page = await browser.newPage({ viewport: { width: 1200, height: 720 } });
const errors = []; page.on("pageerror", (e) => errors.push(String(e).slice(0, 200)));
await page.goto(BASE + "/railops?debug=1", { waitUntil: "load" });
await page.waitForFunction(() => window.__railops?.view?.perfAcc?.frames > 3, null, { timeout: 240000 });
const ev = (f, a) => page.evaluate(f, a);
await ev(() => {
  const { view: v, world: w } = window.__railops; v.renderer.setAnimationLoop(null);
  const render = v.renderer.render.bind(v.renderer); let draw = false; v.renderer.render = (s, c) => { if (draw) render(s, c); };
  let now = performance.now();
  window.__fa = { stood: {}, frames(n, fps = 30) { for (let i = 0; i < n; i++) { now += 1000 / fps; v._frame(now); } }, render() { draw = true; now += 16; v._frame(now); draw = false; } };
  w.on((e) => { if (e.kind === "fleet_stood_up") { const tr = w.trains.get(e.set), [, st] = w._frontEdge(tr); window.__fa.stood[e.set] = { edge: st[0], line: w.net.edges[st[0]].line, yard: e.yard, t: w.t }; } });
  while (w.t < 3600) w.substep();
});
const before = await ev(() => { const { world: w } = window.__railops; return { veh: w.nfleet.vehicles.size, sets: w.ros.sets.length, uid: window.__railops.rt.uid }; });
// the panel holds the default lines: use the UI to change the Toronto - Sarnia headway and apply, like a user
await page.locator('button[aria-label="Lines"]').click(); await page.waitForTimeout(500);
const headway = page.locator('section.roPane input[type="number"]').nth(2);       // second line's headway (first input pair is Ottawa - Toronto)
await headway.fill("60"); await page.waitForTimeout(200);
await page.locator("section.roPane button", { hasText: "Apply to running service" }).click(); await page.waitForTimeout(500);
const out = await page.locator("section.roPane p.sub").first().textContent().catch(() => "");
check("F1 apply reports mobilized sets", /sets mobilized from yards/.test(out ?? "") && !/ 0 sets mobilized/.test(out ?? ""), out ?? "");
const mob = await ev(() => (window.__railops.world.mobilizations ?? []).map((m) => ({ set: m.set, yard: m.yard, source: m.source, firstDep: m.firstDep })));
check("F2 mobilizations booked from a connected yard", mob.length > 0 && mob.every((m) => m.yard || m.source.endsWith("train")), JSON.stringify(mob).slice(0, 240));
await page.screenshot({ path: path.join(OUT, "1-lines-panel.png") });
// run until the first mobilized set has been stood up, then until it has left the yard
let first = null;
for (let i = 0; i < 120 && !first; i++) { await ev(() => { window.__railops.world.scale = 30; window.__fa.frames(300); }); first = await ev(() => Object.entries(window.__fa.stood)[0] ?? null); }
check("F3 a mobilized set is stood up on a yard track", !!first && first[1].line === "yard", JSON.stringify(first));
if (first) {
  const id = first[0];
  await ev((id) => window.__railops.view.follow(id), id);
  let left = null;
  for (let i = 0; i < 200 && !left; i++) { await ev(() => window.__fa.frames(150)); left = await ev((id) => { const { world: w } = window.__railops, tr = w.trains.get(id); const [, st] = w._frontEdge(tr); const E = w.net.edges[st[0]]; return E.line !== "yard" ? { edge: st[0], kmh: Math.round(tr.v * 3.6), stage: tr.stage, trip: tr.trip?.id } : null; }, id); if (i === 2) { await ev(() => window.__fa.render()); await page.screenshot({ path: path.join(OUT, "2-in-yard.png") }); } }
  check("F4 the set drove out of the yard onto the network", !!left, JSON.stringify(left));
  await ev(() => window.__fa.render()); await page.screenshot({ path: path.join(OUT, "3-out-of-yard.png") });
}
const after = await ev(() => { const { world: w, rt } = window.__railops; return { veh: w.nfleet.vehicles.size, audit: w.nfleet.audit(), uid: rt.uid, viol: w.violations }; });
check("F5 fleet conserved, same simulation, no violations", after.veh === before.veh && after.audit.ok && after.uid === before.uid && after.viol === 0, JSON.stringify({ ...after, audit: after.audit.problems.slice(0, 2) }));
await page.locator('button[aria-label="Lines"]').click().catch(() => {}); await page.waitForTimeout(100);
if (!(await page.locator("section.roPane h4", { hasText: "Fleet" }).count())) await page.locator('button[aria-label="Lines"]').click();
await page.waitForTimeout(400);
const panel = await page.locator("section.roPane").textContent();
check("F6 Lines panel shows fleet status", /required \/ assigned/.test(panel) && /Mobilizations/.test(panel) && /Next departures/.test(panel), panel.slice(0, 120));
await page.screenshot({ path: path.join(OUT, "4-fleet-panel.png") });
check("F7 no page errors", errors.length === 0, errors.slice(0, 2).join(" | "));
await browser.close(); process.exit(failed ? 1 : 0);

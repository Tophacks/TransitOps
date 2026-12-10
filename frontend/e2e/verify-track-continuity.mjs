// Track continuity in a real browser: follow the first westbound train out of Ottawa (101) all the way to Fallowfield and check, after
// every frame, that every track tile within 1.5 km of the view target and every tile under the followed train is resident and visible.
// The draw loop is stopped and frames are stepped at a simulated 60 fps (software WebGL is far too slow for real time); only the
// screenshot frames are rendered. BASE_URL=http://localhost:3100 SCALE=6 node e2e/verify-track-continuity.mjs [outDir]
import { mkdirSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
const require = createRequire(import.meta.url);
let playwright; try { playwright = require("playwright"); } catch { playwright = require(process.env.PLAYWRIGHT_MODULE ?? "/opt/node-tools/node_modules/playwright"); }
const BASE = process.env.BASE_URL ?? "http://localhost:3100", OUT = path.resolve(process.argv[2] ?? "track-continuity"), SCALE = +(process.env.SCALE ?? 6);
mkdirSync(OUT, { recursive: true });
let failed = 0; const check = (n, ok, d = "") => { console.log(`${ok ? "PASS" : "FAIL"}  ${n}${d ? "  — " + d : ""}`); if (!ok) failed++; };
const OTT = { x: 28777, y: 56723 }, FF = { x: 22043, y: 43794 };

const browser = await playwright.chromium.launch({ args: ["--use-angle=swiftshader", "--enable-unsafe-swiftshader", "--ignore-gpu-blocklist"] });
const page = await browser.newPage({ viewport: { width: 1100, height: 650 } });
const errors = []; page.on("pageerror", (e) => errors.push(String(e).slice(0, 200)));
await page.goto(BASE + "/railops?debug=1", { waitUntil: "load" });
await page.waitForFunction(() => window.__railops?.view?.tracks, null, { timeout: 240000 }); await page.waitForTimeout(1000);
const ev = (f, a) => page.evaluate(f, a);

await ev(() => {
  const { view: v, world: w } = window.__railops; v.renderer.setAnimationLoop(null);
  const render = v.renderer.render.bind(v.renderer); let draw = false; v.renderer.render = (s, c) => { if (draw) render(s, c); };
  let now = performance.now(); const errs = [];
  const step = (fps) => { now += 1000 / fps; try { v._frame(now); } catch (e) { errs.push(String(e).slice(0, 160)); } };
  const TILE = 1000, samples = new Map(), gap = { frames: 0, missFrames: 0, underTrain: 0, first: null };
  const pts = (ix, iy) => { const k = `${ix},${iy}`; if (!samples.has(k)) { const o = []; for (const r of v.index.runs(ix, iy)) { const E = w.net.edges[r.edge]; for (let u = r.u0; u <= r.u1; u += 25) { const p = E.geom.at(Math.min(E.length, Math.max(0, u))); o.push([p.x, p.y]); } } samples.set(k, o); } return samples.get(k); };
  const shown = (k) => { const t = v.tracks.tiles.get(k); return !!t && t.group.visible && !!t.group.parent; };
  const audit = () => {
    gap.frames++; const tw = v._focusWorld(); let miss = 0;
    for (const [ix, iy] of v.index.tilesNear(tw.x, tw.y, 2500)) { let d = Infinity; for (const [x, y] of pts(ix, iy)) d = Math.min(d, Math.hypot(x - tw.x, y - tw.y)); if (d <= 1500 && !shown(`${ix},${iy}`)) miss++; }
    const tr = v.following && w.trains.get(v.following);
    if (tr) for (const p of tr.carPosesAt(v._alpha)) if (!shown(`${Math.floor(p.x / TILE)},${Math.floor(p.y / TILE)}`)) { gap.underTrain++; break; }
    if (miss) { gap.missFrames++; gap.first ??= { x: Math.round(tw.x), y: Math.round(tw.y), miss }; }
  };
  window.__tc = {
    errs, gap,
    ff(t) { while (w.t < t) { try { w.substep(); } catch (e) { errs.push(String(e).slice(0, 160)); break; } } return w.t; },
    frames(n, fps = 60, audited = false) { for (let i = 0; i < n; i++) { step(fps); if (audited) audit(); } },
    render() { draw = true; step(1000); draw = false; },
  };
});
await ev(() => window.__tc.ff(7350));                     // just before 101 leaves Ottawa for Toronto (network timetable)
let tid = null;
for (let i = 0; i < 300 && !tid; i++) tid = await ev(([O, F]) => {
  window.__tc.frames(120); if (window.__tc.errs.length) return "ERR";
  for (const tr of window.__railops.world.trains.values()) {
    if (tr.phase === "gone" || tr.v < 3) continue; const p = tr.carPosesAt(0)[0], dO = Math.hypot(p.x - O.x, p.y - O.y), dF = Math.hypot(p.x - F.x, p.y - F.y);
    const m = (window.__seen ??= {}); if (dO > 1300 && dF < 15500 && m[tr.id] > dF + 5) return tr.id; m[tr.id] = dF;
  }
  return null;
}, [OTT, FF]);
check("T1 a train leaves Ottawa towards Fallowfield", !!tid && tid !== "ERR", `${tid} ${(await ev(() => window.__tc.errs[0] ?? "")).slice(0, 120)}`);
if (tid && tid !== "ERR") {
  await ev(([id, sc]) => { const { world, view } = window.__railops; world.scale = sc; view.follow(id); }, [tid, SCALE]);
  let n = 0, arrived = false;
  for (let i = 0; i < 2000 && !arrived; i++) {
    const st = await ev(([id, F]) => { window.__tc.frames(300, 60, true); const tr = window.__railops.world.trains.get(id); if (!tr || tr.phase === "gone") return null; const p = tr.carPosesAt(0)[0]; return { d: Math.hypot(p.x - F.x, p.y - F.y) }; }, [tid, FF]);
    if (!st) break; arrived = st.d < 400;
    if (i % 4 === 0 || arrived) { await ev(() => window.__tc.render()); await page.screenshot({ path: path.join(OUT, `follow-${String(n++).padStart(2, "0")}.png`) }); }
  }
  const g = await ev(() => window.__tc.gap);
  check("T2 followed train reached Fallowfield", arrived);
  check("T3 track within 1.5 km of the view is never missing", g.missFrames === 0, `${g.missFrames}/${g.frames} frames ${JSON.stringify(g.first ?? "")}`);
  check("T4 track under the followed train is never missing", g.underTrain === 0, `${g.underTrain}/${g.frames} frames`);
}
check("T5 no simulation errors (e.g. sub-35 m curve radius from misplaced track)", (await ev(() => window.__tc.errs.length)) === 0, (await ev(() => window.__tc.errs[0] ?? "")));
check("T6 no page errors", errors.length === 0, errors.slice(0, 2).join(" | "));
await browser.close(); process.exit(failed ? 1 : 0);

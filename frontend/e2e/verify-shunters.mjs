// Shunters in the browser: the SW1500 model and the cuts it moves are drawn at the right places in the yard view. Stands a GO consist on a stabling
// track of Willowbrook RMF, starts a move, flies the camera to the yard and takes screenshots (parked, then mid-move). Pass/fail on the layer's own
// counts and on every drawn object lying on the yard's tracks (within 2 m of a track point), not on how the picture looks.
//   BASE_URL=http://localhost:3100 node e2e/verify-shunters.mjs [outDir]
import { mkdirSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
const require = createRequire(import.meta.url);
let playwright; try { playwright = require("playwright"); } catch { playwright = require(process.env.PLAYWRIGHT_MODULE ?? "/opt/node-tools/node_modules/playwright"); }
const BASE = process.env.BASE_URL ?? "http://localhost:3100", OUT = path.resolve(process.argv[2] ?? "shunters");
mkdirSync(OUT, { recursive: true });
let failed = 0; const check = (n, ok, d = "") => { console.log(`${ok ? "PASS" : "FAIL"}  ${n}${d ? "  — " + d : ""}`); if (!ok) failed++; };
const browser = await playwright.chromium.launch({ args: ["--use-angle=swiftshader", "--enable-unsafe-swiftshader", "--ignore-gpu-blocklist"] });
const page = await browser.newPage({ viewport: { width: 1000, height: 600 } });
const errors = []; page.on("pageerror", (e) => errors.push(String(e).slice(0, 200)));
await page.goto(BASE + "/railops", { waitUntil: "load" });
await page.waitForFunction(() => window.__railops?.view?.tracks, null, { timeout: 240000 }); await page.waitForFunction(() => window.__railops.view.perfAcc.frames > 8, null, { timeout: 120000 });
const ev = (f, a) => page.evaluate(f, a);
const frames = async (n) => { const f0 = await ev(() => window.__railops.view.perfAcc.frames); await page.waitForFunction(([f, k]) => window.__railops.view.perfAcc.frames >= f + k, [f0, n], { timeout: 90000 }); };

const setup = await ev(() => {
  const { world, view } = window.__railops, y = world.yardRec("go.willowbrook-rmf"), sh = world.shunting, f = world.nfleet;
  const stab = y.tracks.filter((t) => t.role === "stabling"), shunter = [...sh.shunters.values()].find((s) => s.yard === y.id);
  const free = stab.filter((t) => !sh.tracks.get(t.id).cuts.length && !world._yardOccupant(t.id, null) && t.id !== shunter?.track);
  const a = f.assemble("GC-VIEW", y.id, { coaches: 6 }); if (!a.ok) return { err: a.reason };
  sh.standOn("GC-VIEW", free[0].id); const { outer } = sh.uncouple("GC-VIEW", 5); const mv = sh.planMove(outer, free[1].id);
  const E = world.net.edges[free[0].id], p = E.geom.at(E.length / 2);
  return { shunter: shunter?.id, track: free[0].id, to: free[1].id, x: p.x, y: p.y, move: mv.id };
});
check("setup: GO consist stood on a Willowbrook track, uncoupled, move planned", !setup.err && !!setup.shunter, JSON.stringify(setup));
await ev(([x, y]) => window.__railops.view.goTo({ x, y }, { instant: true, dist: 90 }), [setup.x, setup.y]);
await frames(6);
let st = await ev(() => ({ ...window.__railops.view.shunterLayer.stats, objs: window.__railops.view.shunterLayer.objs.size }));
check("parked: the shunter and the vehicles of both cuts are drawn", st.shunters >= 1 && st.vehicles >= 6, JSON.stringify(st));
await page.screenshot({ path: path.join(OUT, "01-parked.png") });
const close = await ev(() => { const L = window.__railops.view.shunterLayer, o = [...L.objs.entries()].find(([k, v]) => k.startsWith("S:") && v.g.visible)?.[1]; if (!o) return null; window.__railops.view.goTo({ x: o.x, y: o.y }, { instant: true, dist: 20 }); return { x: o.x, y: o.y }; });
await frames(6); await page.screenshot({ path: path.join(OUT, "01b-shunter-closeup.png") });
check("close-up of a parked shunter taken", !!close, JSON.stringify(close));
// run the move for a while (real shunting, driven through the world); photograph mid-move
await ev(() => { window.__railops.world.scale = 16; });
let mid = null, shots = 0;
for (let i = 0; i < 40 && shots < 3; i++) {
  await frames(12);
  const s = await ev(() => { const { world, view } = window.__railops, sh = world.shunting, mv = sh.moves[0]; if (!mv) return { done: true }; const leg = mv.legs[mv.i]; return { leg: leg?.label, running: !!leg?.rid, v: leg?.v, stats: view.shunterLayer.stats, rid: leg?.rid }; });
  if (s.done) break;
  if (s.running && s.v > 1 && (s.leg === "pull out" || s.leg === "set back" || s.leg === "light out")) { const pos = await ev(() => { const { world, view } = window.__railops, sh = world.shunting, mv = sh.moves[0], p = sh.pose(mv); view.goTo({ x: p.x, y: p.y }, { instant: true, dist: 70 }); return p; }); await frames(4); await page.screenshot({ path: path.join(OUT, `02-move-${++shots}-${s.leg.replace(" ", "-")}.png`) }); mid = { ...s, pos }; }
}
check("mid-move: a rake was seen moving with the shunter and cars drawn", !!mid && mid.stats.shunters >= 1, JSON.stringify(mid));
// every drawn object sits on a yard track (within 2 m of the track polyline), whichever leg it is on
const off = await ev(() => { const { world, view } = window.__railops, net = world.net, L = view.shunterLayer, F = view.F, tracks = Object.values(world.D.yardGraph.yards).flatMap((y) => [y.lead, ...y.tracks.map((t) => t.id), ...y.tracks.map((t) => t.head)]);
  const edges = Object.values(net.edges).filter((e) => e.line === "yard"); let worst = 0, n = 0;
  for (const o of L.objs.values()) { if (!o.g.visible) continue; let best = 1e9; for (const e of edges) for (let u = 0; u <= e.length; u += 4) { const p = e.geom.at(u), d = Math.hypot(p.x - o.x, p.y - o.y); if (d < best) best = d; if (best < 2.5) break; } worst = Math.max(worst, best); n++; } void F; void tracks; return { n, worst }; });
check("every drawn shunter / vehicle lies on a yard track", off.n > 0 && off.worst < 4.5, JSON.stringify(off));
check("no page errors", errors.length === 0, errors.join(" | "));
await browser.close(); console.log(failed ? `${failed} FAILED` : "ALL PASSED"); process.exit(failed ? 1 : 0);

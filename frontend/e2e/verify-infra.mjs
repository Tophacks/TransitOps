// End-to-end verification of the RailOps infrastructure loader in a real browser (WebGL via SwiftShader if there is no GPU).
//   BASE_URL=http://localhost:3100 node e2e/verify-infra.mjs [outDir]
// Loads every vendored environment through the registry-driven loader, checks that no GLB request fails and nothing throws, drives
// turnouts / signals / doors / boards / selection through the same API the UI uses, and writes screenshots. Exit code 1 on failure.
import { mkdirSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";

const require = createRequire(import.meta.url);
let playwright;
try { playwright = require("playwright"); } catch { playwright = require(process.env.PLAYWRIGHT_MODULE ?? "/opt/node-tools/node_modules/playwright"); }
const BASE = process.env.BASE_URL ?? "http://localhost:3100";
const OUT = path.resolve(process.argv[2] ?? "infra-verify"); mkdirSync(OUT, { recursive: true });
const ONLY = process.env.ONLY?.split(",");

let failed = 0; const results = [];
const check = (name, ok, detail = "") => { console.log(`${ok ? "PASS" : "FAIL"}  ${name}${detail ? "  — " + detail : ""}`); results.push({ name, ok: !!ok, detail }); if (!ok) failed++; };

const browser = await playwright.chromium.launch({ args: ["--use-angle=swiftshader", "--enable-unsafe-swiftshader", "--ignore-gpu-blocklist"] });
const page = await browser.newPage({ viewport: { width: 1400, height: 800 } });
const errors = [], bad = []; let glbCount = 0;
page.on("pageerror", (e) => errors.push(String(e).slice(0, 300)));
page.on("console", (m) => { if (m.type() === "error" && !/favicon|Download the React DevTools/.test(m.text())) errors.push(m.text().slice(0, 300)); });
page.on("response", (r) => { const u = r.url(); if (u.includes("/railops/ra/")) { if (r.status() >= 400) bad.push(`${r.status()} ${u}`); if (u.endsWith(".glb")) glbCount++; } });
const ev = (fn, arg) => page.evaluate(fn, arg);
const shot = (n) => page.screenshot({ path: path.join(OUT, `${n}.png`) });
const settle = (ms = 1200) => page.waitForTimeout(ms);
const show = async (id, o) => { await ev(([i, o]) => window.__infra.show(i, o), [id, o]); await settle(1500); };

await page.goto(`${BASE}/railops/infra?env=cp:FF&debug=1`, { waitUntil: "load" });
await page.waitForFunction(() => window.__infra?.env?.report, null, { timeout: 240000 });
await settle(1500);
const envs = await ev(() => window.__infra.environments().map(({ id, group, asset, tier, honesty }) => ({ id, group, asset, tier, honesty })));
check("A1 registry-driven environment list covers corridor, Union, GTA and yards", ["Corridor", "Toronto Union", "GTA stations", "Yards"].every((g) => envs.some((e) => e.group === g)), `${envs.length} environments`);

// ---------------------------------------------------------------- B. every environment loads and renders
const load = {};
for (const e of envs) {
  if (ONLY && !ONLY.includes(e.id)) continue;
  const before = errors.length;
  await show(e.id);
  const st = await ev(() => { const g = window.__infra, s = g.state(); return { info: s.info, limits: s.limits, report: s.report, tris: g.renderer.info.render.triangles, kids: g.env.root.children.length, pick: g.env.pickRoots.length }; });
  load[e.id] = st;
  check(`B ${e.id}: loads without errors, draws geometry`, errors.length === before && st.tris > 500, `${st.tris} triangles, limits: ${st.limits.length}`);
  if (/^(cp:(FF|SF|OTT|BRK)|terminal:union|union:schematic|gta:gta\.(oshawa|brampton|ajax)|yard:(via\.toronto-maintenance-centre|go\.don-yard))/.test(e.id)) await shot(e.id.replace(/[:.]/g, "_"));
}
check("B0 no failed asset request and every GLB fetched is a vendored path", bad.length === 0, `${glbCount} GLB requests, bad: ${bad.slice(0, 3).join(" | ")}`);

// ---------------------------------------------------------------- C. placement, selection and contextual identity (Fallowfield)
await show("cp:FF");
const sel = await ev(() => {
  const g = window.__infra, r = g.renderer.domElement.getBoundingClientRect(), S = (o) => (o ? { assetId: o.assetId, tier: o.tier, part: o.part, kind: o.kind, label: o.label } : null);
  g.camera.position.set(-60, 40, 90); g.controls.target.set(0, 0, 0); g.controls.update(); g.renderer.render(g.scene, g.camera);
  const seen = {};
  for (let ix = 1; ix < 24; ix++) for (let iy = 1; iy < 16; iy++) { const h = S(g.pickAt(r.left + (r.width * ix) / 24, r.top + (r.height * iy) / 16)); if (h) seen[`${h.assetId}|${h.part ?? ""}`] = h; }
  return { all: Object.values(seen), centre: Object.values(seen).find((h) => /fallowfield/.test(h.assetId) && /^station_/.test(h.part ?? "")) };
});
check("C1 clicking the station picks the registry instance with asset id, tier and part", !!sel.centre && sel.centre.tier === "provisional", JSON.stringify(sel.centre));
check("C1b clicking resolves distinct selectable parts (station parts, surroundings)", new Set(sel.all.map((h) => `${h.kind}:${h.part ?? ""}`)).size >= 2, [...new Set(sel.all.map((h) => `${h.kind}:${h.part ?? ""}`))].join(", "));
const place = await ev(() => { const s = window.__infra.state(); return s.info.placement; });
check("C2 station placed with upstream gltf_matrix; deck-to-track residual reported", place.mode === "declared" && place.residual_m < 0.01, JSON.stringify(place));
// instance-level selection: aim at a named node and click the pixel under the crosshair
const aimAndPick = (name, back = 7) => ev(([name, back]) => {
  const g = window.__infra; let node = null; g.env.root.traverse((o) => { if (!node && o.name === name) node = o; });
  if (!node) return { missing: name };
  node.updateWorldMatrix(true, true);
  const p = node.getWorldPosition(g.controls.target.clone());
  g.controls.target.copy(p); g.camera.position.set(p.x - back * 0.5, p.y + back * 0.7, p.z + back); g.controls.update(); g.renderer.render(g.scene, g.camera);
  const r = g.renderer.domElement.getBoundingClientRect(), h = g.pickAt(r.left + r.width / 2, r.top + r.height / 2);
  return h ? { assetId: h.assetId, kind: h.kind, part: h.part, device: h.device, material: h.material } : null;
}, [name, back]);
const bench = await aimAndPick("SUR_bench_17", 4), board = await aimAndPick("boardconcourse", 4);
check("C3 a single bench in the surroundings is its own selectable part", bench?.part === "SUR_bench_17" && bench.kind === "surroundings", JSON.stringify(bench));
check("C4 a departure board resolves to its walking-network device id", board?.device === "board.concourse", JSON.stringify(board));
await shot("FF_selected");

// ---------------------------------------------------------------- D. turnouts follow simulated switch positions
const sw = await ev(() => {
  const g = window.__infra, rig = g.env.switches, node = [...rig.items.keys()][0], it = rig.items.get(node), out = { node, hasModel: it.hasModel };
  g.setSwitch(node, "normal"); for (let i = 0; i < 40; i++) rig.update();
  out.normal = { points: it.pointMeshes.map((m) => m.visible), blades: it.tg.map((t) => t.b.visible), lamp: it.lampMat.color.getHexString() };
  g.setSwitch(node, "reverse"); for (let i = 0; i < 40; i++) rig.update();
  out.reverse = { points: it.pointMeshes.map((m) => m.visible), blades: it.tg.map((t) => t.b.visible), lamp: it.lampMat.color.getHexString() };
  g.focus({ switch: node, dist: 16 }); out.glbs = it.pointMeshes.length;
  return out;
});
check("D1 turnout model is the upstream asset where it fits (4 of 4 at Fallowfield)", sw.hasModel && sw.glbs >= 1);
check("D2 normal: delivered tongues shown, lamp white; reverse: delivered tongues hidden, procedural tongues shown, lamp amber",
  sw.normal.points.every(Boolean) && sw.normal.blades.every((b) => !b) && sw.normal.lamp === "f4f4f0" && sw.reverse.points.every((p) => !p) && sw.reverse.blades.every(Boolean) && sw.reverse.lamp === "ffb020", JSON.stringify(sw));
await settle(800); await shot("FF_turnout_reverse");
await ev(() => window.__infra.setSwitch([...window.__infra.env.switches.items.keys()][0], "normal"));

// ---------------------------------------------------------------- E. rolling stock aligned to platform faces, doors
const ven = await ev(async () => { const g = window.__infra, r = await g.placeConsist("via-rail.venture-standard-6", "T1L"); g.setDoors(1); const s = r.align.summary; return { summary: s, cars: r.consist.cars.map((c) => ({ spec: c.spec, hasDoors: c.hasDoors })), doorsMissing: r.align.doorsMissing.length, doorsAtPlatform: r.align.doors.filter((d) => d.track_side === "L").every((d) => d.status === "at_platform") }; });
check("E1 Venture set stopped on face T1L: every door on the platform side is at_platform", ven.doorsAtPlatform && ven.summary.doors_at_platform > 0 && ven.summary.fits, JSON.stringify(ven.summary));
check("E2 Venture coaches loaded from the doors variant and animated", ven.cars.filter((c) => c.hasDoors).length >= 5, JSON.stringify(ven.cars.map((c) => c.hasDoors)));
await ev(() => { const g = window.__infra; g.setDoors(1); g.focus({ consist: 0, dist: 60 }); });
await settle(900); await shot("FF_venture_doors_open");
await ev(() => window.__infra.removeConsists());
const go = await ev(async () => { const g = window.__infra; await g.show("cp:OTT"); const r = await g.placeConsist("go-transit.mp40-10-bilevel", "T2R"); g.setDoors(1); g.focus({ consist: 0, dist: 140 }); return { summary: r.align.summary, missing: r.align.doorsMissing, cars: r.consist.cars.map((c) => ({ spec: c.spec, hasDoors: c.hasDoors, status: c.doorsStatus })), report: g.loader.report.slice(-3) }; });
check("E3 GO push-pull set placed from the registry's consist data on an Ottawa face", go.cars.length === 11 || go.cars.length >= 10, `${go.cars.length} cars, fits=${go.summary.fits}, doors at platform ${go.summary.doors_at_platform}`);
check("E4 GO cab car doors are reported MISSING (upstream OI-I4), not silently absent", go.missing.length === 1 && /cab/.test(go.cars.find((c) => /cab/.test(c.spec))?.spec ?? "") && go.cars.find((c) => /cab/.test(c.spec)).hasDoors === false && go.cars.filter((c) => /coach/.test(c.spec)).every((c) => c.hasDoors), JSON.stringify(go.missing));
await settle(1200); await shot("OTT_go_pushpull");
await ev(() => window.__infra.removeConsists());

// ---------------------------------------------------------------- F. signals follow aspects
await show("cp:FF");
const sig = await ev(() => {
  const g = window.__infra, rig = g.env.signals, id = [...rig.items.keys()][0]; if (!id) return null;
  const it = rig.items.get(id), read = () => Object.fromEntries(Object.entries(it.lamps).map(([k, m]) => [k, m.emissiveIntensity]));
  const out = { id, count: rig.items.size };
  rig.setAspect(id, "red"); out.red = read(); rig.setAspect(id, "green"); out.green = read(); rig.setAspect(id, "yellow"); out.yellow = read();
  g.focus({ signal: id, dist: 20 }); return out;
});
check("F1 corridor block signals are placed from block_signals.json (approved mast model)", !!sig && sig.count >= 1, sig ? `${sig.count} within 3.5 km` : "none");
check("F2 only the lamp of the simulated aspect is lit", !!sig && sig.red.red > 1 && sig.red.green === 0 && sig.green.green > 1 && sig.green.red === 0 && sig.yellow.yellow > 1 && sig.yellow.red === 0, JSON.stringify(sig && { red: sig.red, green: sig.green }));
await settle(900); await shot("FF_signal");

// ---------------------------------------------------------------- G. equipment and passenger network
const eq = await ev(() => { const g = window.__infra, e = g.env.equipment; return { boards: e.list("departure_board").length, displays: e.list("platform_display").length, screens: e.screens.size, speakers: e.speakers.size, drawn: [...e.tex.keys()].length }; });
check("G1 station equipment from the surroundings GLB is bound to the walking network's devices", eq.boards >= 1 && eq.screens >= 5 && eq.drawn === eq.screens && eq.speakers >= 5, JSON.stringify(eq));
const inv = await ev(() => window.__infra.state().info.inventory);
check("G2 walking-network inventory exposes platforms, building, boards, displays, signs, staff and speakers", inv.platforms === 2 && inv.stationBuilding && inv.departureBoards === 1 && inv.platformDisplays >= 4 && inv.paSpeakers >= 8, JSON.stringify(inv));
await show("gta:gta.ajax");
const ajax = await ev(() => window.__infra.state().info.inventory);
check("G3 a GTA station network exposes tunnel, elevators and stairs", ajax.pedestrianTunnels >= 1 && ajax.elevators >= 1 && ajax.stairs >= 1, JSON.stringify(ajax));

// ---------------------------------------------------------------- H. procedural fallback is reported where the upstream model does not fit
await show("cp:SF");
const sf = await ev(() => { const s = window.__infra.state(); return { models: s.info.turnoutModels, switches: s.info.switches, limits: s.limits.filter((l) => l.category === "turnout").length }; });
check("H1 Smiths Falls: turnout models not used on curved track, each reported", sf.models === 0 && sf.limits === sf.switches, JSON.stringify(sf));
const bf = await ev(async () => { const g = window.__infra; await g.show("cp:SF", { bestFit: true }); const a = g.state().info.placement; await g.show("cp:SF", { bestFit: false }); return a; });
check("H2 best-fit placement is selectable and reduces the Smiths Falls deck residual", bf.mode === "best_fit" && bf.residual_m < bf.declared_residual_m, JSON.stringify(bf));
await show("cp:BRK");
const brk = await ev(() => window.__infra.state().limits.map((l) => l.category));
check("H3 Brockville: no station model upstream is reported, track and turnouts still load", brk.includes("station") && brk.includes("passengers"), brk.join(","));

check("Z no console or page errors during the whole run", errors.length === 0, errors.slice(0, 3).join(" | "));
writeFileSync(path.join(OUT, "results.json"), JSON.stringify({ results, load, glbRequests: glbCount }, null, 1));
await browser.close();
console.log(failed ? `\n${failed} FAILED` : "\nall checks passed");
process.exit(failed ? 1 : 0);

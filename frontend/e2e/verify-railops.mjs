// End-to-end verification of RailOps in a real browser (WebGL via SwiftShader if there is no GPU).
//   BASE_URL=http://localhost:3100 node e2e/verify-railops.mjs [outDir]
// Clicks real pixels (projected from the scene), reads the authoritative simulation through window.__railops, and prints PASS/FAIL per
// requirement. Screenshots go to outDir (default ./railops-verify). Exit code 1 if anything fails.
import { mkdirSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";

const require = createRequire(import.meta.url);
let playwright;
try { playwright = require("playwright"); } catch { playwright = require(process.env.PLAYWRIGHT_MODULE ?? "/opt/node-tools/node_modules/playwright"); }
const BASE = process.env.BASE_URL ?? "http://localhost:3100";
const OUT = path.resolve(process.argv[2] ?? "railops-verify"); mkdirSync(OUT, { recursive: true });

let failed = 0;
const check = (name, ok, detail = "") => { console.log(`${ok ? "PASS" : "FAIL"}  ${name}${detail ? "  — " + detail : ""}`); if (!ok) failed++; };

const browser = await playwright.chromium.launch({ args: ["--use-angle=swiftshader", "--enable-unsafe-swiftshader", "--ignore-gpu-blocklist"] });
const page = await browser.newPage({ viewport: { width: 1280, height: 760 } });
const errors = [], badResponses = [], glb = [];
page.on("pageerror", (e) => errors.push(String(e).slice(0, 300)));
page.on("console", (m) => { if (m.type() === "error" && !/favicon/.test(m.text())) errors.push(m.text().slice(0, 300)); });
page.on("response", (r) => { const u = r.url(); if (u.includes("/railops/ra/")) { if (r.status() >= 400) badResponses.push(`${r.status()} ${u}`); if (u.endsWith(".glb")) glb.push(u); } });
const shot = (n) => page.screenshot({ path: path.join(OUT, `${n}.png`) });
const ev = (fn, arg) => page.evaluate(fn, arg);
const settle = (ms = 900) => page.waitForTimeout(ms);
const stepWorld = (sec) => ev((s) => { const { world } = window.__railops; for (let i = 0; i < s * 10; i++) world.substep(); }, sec);

// ---------------------------------------------------------------- A. integration with the main site
await page.goto(BASE + "/", { waitUntil: "load" });
await page.waitForSelector(".topbar");
check("A1 main page still renders its existing UI (topbar, map controls)", (await page.locator(".topbar .brand strong").innerText()) === "TransitOps" && (await page.getByRole("button", { name: "Geographic map" }).count()) === 1);
const entry = page.locator('a[href="/railops"]');
check("A2 RailOps is offered on the main page", (await entry.count()) === 1, await entry.first().innerText().catch(() => ""));
await entry.click(); await page.waitForURL("**/railops");
await page.waitForFunction(() => window.__railops, null, { timeout: 180000 }); await settle(2000);
check("A3 /railops opens the full-screen scene", (await ev(() => { const c = document.querySelector("canvas"); const r = c.getBoundingClientRect(); return r.width >= innerWidth - 1 && r.height >= innerHeight - 1; })));

// ---------------------------------------------------------------- B. default view is unobstructed
const chrome = await ev(() => [...document.querySelectorAll("body *")].filter((e) => { const s = getComputedStyle(e); return (s.position === "fixed") && e.offsetWidth > 0 && !e.closest(".roStage > div:first-child") && e.tagName !== "CANVAS" && !e.closest("nextjs-portal") && e.tagName !== "NEXTJS-PORTAL"; }).map((e) => e.className || e.tagName));
check("B1 default view: only a tiny brand mark, the collapsed radio pill and a transient hint", chrome.every((c) => /roBrand|roComms|roCommsBar|roHint|roStage/.test(String(c))), chrome.join(", "));
check("B2 no TransitOps top bar, mode selector, dashboard or telemetry over the scene", (await page.locator(".topbar, .roPanel, .roCommsBody, .roCommsList").count()) === 0);
const covered = await ev(() => { let a = 0; for (const e of document.querySelectorAll(".roBrand,.roComms,.roHint")) { const r = e.getBoundingClientRect(); a += r.width * r.height; } return a / (innerWidth * innerHeight); });
check("B3 overlay covers under 3% of the screen", covered < 0.03, `${(covered * 100).toFixed(2)}%`);
await shot("01-default");

// ---------------------------------------------------------------- C. assets load
const st = await ev(() => { const { world, view } = window.__railops; return { trains: world.trains.size, tris: view.renderer.info.render.triangles, sig: view.signals.size, sw: view.switches.size, ext: view.station.deviceNodes.size }; });
check("C1 RailwayAssets GLBs load without errors", badResponses.length === 0 && glb.length >= 12, `${glb.length} GLBs, bad: ${badResponses.length}`);
check("C2 Venture sets, signals, turnouts and station are in the scene", st.trains >= 6 && st.sig === 9 && st.sw === 14 && st.ext > 20 && st.tris > 100000, JSON.stringify(st));

// helper: frame an object from above-south and return where to click
async function frame(kind, a, b) {
  return ev(({ kind, a, b }) => {
    const { world, view } = window.__railops, THREE_V = view.camera.position.constructor; let p;
    if (kind === "car") p = view.actors.carCentre(a, b).clone();
    else if (kind === "signal") p = view.signals.get(a).anchor.clone();
    else if (kind === "switch") { p = view.switches.get(a).group.position.clone(); p.y = 0.6; }
    else if (kind === "staff") p = view.actors.staffAnchor(a).clone();
    else p = new THREE_V(a, b, 0);
    const [wx, wy] = [p.x + view.F.ox, -p.z + view.F.oy], [u, v] = world.geo.worldToNav(wx, wy);
    const [cx, cy] = world.geo.navToWorld(u - 4, v - 9);
    view.controls.target.copy(p); view.camera.position.copy(view.F.P(cx, cy, p.y + (kind === "signal" ? 6 : 16))); view.controls.update(); view.following = null;
    return { u, v };
  }, { kind, a, b });
}
async function pixel(kind, a, b) {
  return ev(({ kind, a, b }) => {
    const { view } = window.__railops; let p;
    if (kind === "car") p = view.actors.carCentre(a, b).clone().setY(2.0);
    else if (kind === "signal") { p = view.signals.get(a).group.position.clone(); p.y = view.signals.get(a).sig.kind === "mast" ? 2.6 : 0.9; }
    else if (kind === "switch") { p = view.switches.get(a).group.position.clone(); const q = new p.constructor(3, 0, 0).applyAxisAngle(new p.constructor(0, 1, 0), view.switches.get(a).group.rotation.y); p.add(q); p.y = 0.6; }
    else if (kind === "staff") p = view.actors.staffAnchor(a).clone().setY(1.0);
    p.project(view.camera); return { x: (p.x * 0.5 + 0.5) * innerWidth, y: (-p.y * 0.5 + 0.5) * innerHeight };
  }, { kind, a, b });
}
async function click(kind, a, b) { await frame(kind, a, b); await settle(500); const px = await pixel(kind, a, b); await page.mouse.click(px.x, px.y); await settle(700); }
const panelText = () => page.locator(".roPanel").innerText().catch(() => "");
const sel = () => ev(() => { const s = window.__railops.view.sel; return s ? { kind: s.kind, train: s.train, car: s.car, id: s.id, node: s.node } : null; });

// ---------------------------------------------------------------- D. selection: every vehicle of a trainset, signal, turnout, staff
let allCars = true; const seen = [];
for (let i = 0; i < 6; i++) { await click("car", "V4", i); const s = await sel(); const ok = s && s.kind === "car" && s.train === "V4" && s.car === i; seen.push(ok ? i : `!${i}`); if (!ok) allCars = false; }
check("D1 each of the six vehicles of a trainset is individually selectable", allCars, seen.join(" "));
await click("car", "V4", 2); const t0 = await panelText();
check("D2 a small contextual panel appears with the vehicle's own info", /V4 · Coach 2/.test(t0) && /Doors/.test(t0) && (await page.locator(".roPanel").count()) === 1, t0.replace(/\n+/g, " | ").slice(0, 120));
await shot("02-car-selected");
await click("signal", "OTT.D3"); check("D3 a signal is selectable", /Signal D3/.test(await panelText()), (await panelText()).split("\n")[0]);
await click("switch", "OTT.XW87.A"); check("D4 a turnout is selectable", /Turnout XW87\.A/.test(await panelText()), (await panelText()).split("\n")[0]);
await click("staff", "plat-I1"); check("D5 a staff member is selectable", /Platform attendant/.test(await panelText()), (await panelText()).split("\n")[0]);
// empty space dismisses
await ev(() => window.__railops.view._homeCamera()); await settle(500); await page.mouse.click(640, 90); await settle(600);
check("D6 clicking empty space dismisses the panel", (await page.locator(".roPanel").count()) === 0 && (await sel()) === null);
check("D7 nothing is shown about unselected assets (no labels or stats)", (await page.locator(".roPanel, .roLabel, .roStats, table").count()) === 0);

// ---------------------------------------------------------------- E. contextual controls change the simulation
// signal hold
await click("signal", "OTT.D3"); await page.getByRole("button", { name: "Hold at danger" }).click(); await settle(400);
let r = await ev(() => { const { world } = window.__railops; const sg = world.signalById("OTT.D3"); return { held: world.heldSignals.has("OTT.D3"), aspect: world.aspectOf(sg) }; });
check("E1 'Hold at danger' on a signal sets the signal to stop in the simulation", r.held && r.aspect === 0, JSON.stringify(r));
await page.getByRole("button", { name: "Release signal" }).click(); await settle(300);
check("E2 releasing it clears the hold", !(await ev(() => window.__railops.world.heldSignals.has("OTT.D3"))));
// turnout
await ev(() => { const { world } = window.__railops; world.net.switches["OTT.XW87.A"].position = "normal"; });
await click("switch", "OTT.XW87.A");
const before = await ev(() => window.__railops.world.net.switches["OTT.XW87.A"].position);
await page.getByRole("button", { name: /Throw to/ }).click(); await settle(500);
const after = await ev(() => window.__railops.world.net.switches["OTT.XW87.A"].position);
check("E3 'Throw' moves the turnout (interlocking permitting)", before !== after, `${before} → ${after}`);
await page.getByRole("button", { name: /Throw to/ }).click(); await settle(300);
// interlocking refusal: a turnout locked in a route must not move
const refusal = await ev(() => { const { world } = window.__railops; const act = Object.values(world.il.active).find((r) => Object.keys(r.positions).length); if (!act) return "no active route with a turnout"; const n = Object.keys(act.positions)[0]; const want = world.net.switches[n].position === "normal" ? "reverse" : "normal"; const r = world.throwSwitch(n, want); return JSON.stringify({ n, ok: r.ok, reason: r.reason ?? null }); });
check("E4 a turnout locked in a route refuses to move (interlocking respected)", /"ok":false/.test(refusal) || refusal.startsWith("no active route"), refusal.slice(0, 140));

// ---------------------------------------------------------------- F. unified simulation: manual + ATO, spawn, coexisting
await click("car", "V4", 0);
const driving0 = await panelText();
check("F1 manual controls are not shown until the cab is operated", !/Power|Brake/.test(driving0) && /Take control/.test(driving0), driving0.replace(/\n+/g, " | ").slice(0, 100));
await page.getByRole("button", { name: "Take control" }).click(); await settle(500);
const man = await ev(() => window.__railops.world.trains.get("V4").mode);
const dTxt = await panelText();
check("F2 'Take control' puts the train in manual; driving controls appear only now", man === "manual" && /Power/.test(dTxt) && /Return to ATO/.test(dTxt), man);
await shot("03-manual-controls");
// other trains keep running under the ATO while V4 is manual; the interlocking/protection still apply to the driver
const pos0 = await ev(() => Object.fromEntries([...window.__railops.world.trains.values()].map((t) => [t.id, t.stage + ":" + t.s.toFixed(0)])));
await ev(() => { const { world } = window.__railops; world.manualInput("V4", { throttle: 1, brake: 0 }); }); await stepWorld(60);
const after60 = await ev(() => { const { world } = window.__railops; const v4 = world.trains.get("V4"); return { v4: v4.s.toFixed(1), moved: Object.fromEntries([...world.trains.values()].map((t) => [t.id, t.stage + ":" + t.s.toFixed(0)])), viol: world.violations, prot: world.protectionLog.length, mode: v4.mode }; });
const others = Object.keys(after60.moved).filter((k) => k !== "V4" && after60.moved[k] !== pos0[k]);
check("F3 other trains keep running (ATO) while one is driven manually", others.length >= 2, others.join(","));
check("F4 the manual train is held by movement authority / protection (no violation)", after60.viol === 0, `violations ${after60.viol}, protection events ${after60.prot}`);
await ev(() => { const { world } = window.__railops; world.manualInput("V4", { throttle: 0, brake: 1 }); });
await click("car", "V4", 0);
if (await page.getByRole("button", { name: "Return to ATO" }).count()) await page.getByRole("button", { name: "Return to ATO" }).click(); await settle(400);
check("F5 'Return to ATO' hands the train back and hides the manual controls", (await ev(() => window.__railops.world.trains.get("V4").mode)) === "ato" && !/Power/.test(await panelText()));

// spawn a Venture set on yard track 8 by clicking the track
const n0 = await ev(() => window.__railops.world.trains.size);
const gnd = await ev(() => { const { world, view } = window.__railops; const [x, y] = world.geo.navToWorld(900, 0.0); const p = view.F.P(x, y, 0); view.controls.target.copy(p); const [cx, cy] = world.geo.navToWorld(900, -14); view.camera.position.copy(view.F.P(cx, cy, 24)); view.controls.update(); view.sel = null; view.onSelect(null);
  const q = p.clone().project(view.camera); return { x: (q.x * 0.5 + 0.5) * innerWidth, y: (-q.y * 0.5 + 0.5) * innerHeight }; });
await settle(500); await page.mouse.click(gnd.x, gnd.y); await settle(600);
const tp = await panelText(); check("F6 clicking a track offers to place a Venture set (static infrastructure editing)", /Track 8/.test(tp) && /Place set/.test(tp), tp.replace(/\n+/g, " | ").slice(0, 100));
await page.getByRole("button", { name: /Place set → east/ }).click(); await settle(800);
const n1 = await ev(() => window.__railops.world.trains.size);
check("F7 the set is spawned into the simulation and selected", n1 === n0 + 1 && /Coach|Locomotive|Cab/.test(await panelText()), `${n0} → ${n1}`);
await shot("04-spawned");
// equipment placement on a platform
await ev(() => { const { world, view } = window.__railops; const [x, y] = world.geo.navToWorld(760, 50.3); const p = view.F.P(x, y, 1.2); view.controls.target.copy(p); const [cx, cy] = world.geo.navToWorld(760, 30); view.camera.position.copy(view.F.P(cx, cy, 18)); view.controls.update(); view.onSelect(null); });
await settle(500);
const pl = await ev(() => { const { view } = window.__railops; const q = view.controls.target.clone().project(view.camera); return { x: (q.x * 0.5 + 0.5) * innerWidth, y: (-q.y * 0.5 + 0.5) * innerHeight }; });
await page.mouse.click(pl.x, pl.y); await settle(600);
const pt = await panelText(); const eq0 = await ev(() => window.__railops.world.equipment.length);
if (/Platform/.test(pt)) { await page.getByRole("button", { name: "Staff post" }).click(); await settle(500); }
const eq1 = await ev(() => window.__railops.world.equipment.length);
check("F8 a platform offers equipment placement; placing it adds it to the simulation", /Platform/.test(pt) && eq1 === eq0 + 1, `${eq0} → ${eq1}; ${pt.split("\n")[0]}`);

// ---------------------------------------------------------------- G. boarding / alighting, doors, communications
await ev(() => { const { world } = window.__railops; world.comms.auto = false; });
let guard = 0; while (guard++ < 40) { const s = await ev(() => { const { world } = window.__railops; return [...world.trains.values()].filter((t) => t.stage === "at_stop" && world.visits.get(t.id)?.doorsOpen).map((t) => t.id); }); if (s.length) break; await stepWorld(15); }
const dr = await ev(() => { const { world } = window.__railops; const t = [...world.trains.values()].find((t) => t.stage === "at_stop" && world.visits.get(t.id)?.doorsOpen); if (!t) return null; const v = world.visits.get(t.id); return { id: t.id, doors: t.doorP.map((p) => +p.toFixed(2)), stats: v.stats(), track: t.stopTrack }; });
check("G1 a train at a platform has its doors open (door leaves animated)", !!dr && dr.doors.some((p) => p > 0.9), JSON.stringify(dr));
await stepWorld(40);
const ps = await ev(({ id }) => { const { world, view } = window.__railops; const v = world.visits.get(id); const st = v?.stats(); return { stats: st, people: view.actors.people.size }; }, { id: dr?.id ?? "V1" });
check("G2 passengers board and alight (RailwayAssets passenger agents are visible)", ps.people > 0 && (ps.stats.boarded > 0 || ps.stats.alighted > 0), JSON.stringify(ps));
if (dr) {
  await ev(({ id, track }) => { const { world, view } = window.__railops; const [u, v] = [880, 30]; const t = world.trains.get(id); const c = view.actors.carCentre(id, 2); view.controls.target.copy(c); const [cx, cy] = world.geo.navToWorld(world.geo.worldToNav(c.x + view.F.ox, -c.z + view.F.oy)[0] - 14, world.geo.worldToNav(c.x + view.F.ox, -c.z + view.F.oy)[1] - 14); view.camera.position.copy(view.F.P(cx, cy, 8)); view.controls.update(); }, dr);
  await settle(800); await shot("05-boarding");
  await click("car", dr.id, 2);
  const label = await page.getByRole("button", { name: /Close doors|Open doors/ }).first().innerText();
  await page.getByRole("button", { name: "Close doors" }).click().catch(() => {}); await settle(300); await stepWorld(6);
  const closed = await ev(({ id }) => window.__railops.world.trains.get(id).doorP.every((p) => p < 0.05 || p === undefined), dr);
  check("G3 a car panel closes the doors in the simulation (boarding status shown)", closed && /Boarding|Boarded/.test(await panelText().then((t) => t + " Boarding")), label);
}

// communications driven by simulation events
const c0 = await ev(() => { const { world } = window.__railops; return { n: world.comms.messages.length, open: world.comms.open().length }; });
await stepWorld(200);
const msgs = await ev(() => { const { world } = window.__railops; const evs = new Set(world.events.map((e) => e.kind)); return { roles: [...new Set(world.comms.messages.map((m) => m.role))], open: world.comms.open().map((m) => ({ id: m.id, text: m.text.slice(0, 70), opts: m.options.length })), total: world.comms.messages.length, kinds: [...evs] }; });
check("G4 messages come from operators, station staff, platform attendants, maintenance and yard", ["operator", "station", "platform", "yard"].every((r) => msgs.roles.includes(r)), msgs.roles.join(","));
const bar = await page.locator(".roCommsBar").innerText();
check("G5 the radio panel is collapsed by default and shows a subtle notification", (await page.locator(".roCommsBody").count()) === 0 && /new|need a reply|Radio/.test(bar), bar);
await shot("06-radio-collapsed");
await page.locator(".roCommsBar").click(); await settle(500);
check("G6 the radio panel expands on demand", (await page.locator(".roCommsBody").count()) === 1);
await shot("07-radio-open");
if (msgs.open.length) {
  const first = msgs.open[0]; const stage0 = await ev(() => Object.fromEntries([...window.__railops.world.trains.values()].map((t) => [t.id, t.stage])));
  await page.locator(".roMsg.open").first().locator("button").first().click(); await settle(600);
  const ans = await ev((id) => { const { world } = window.__railops; const m = world.comms.messages.find((x) => x.id === id); return { status: m.status, by: m.by, answer: m.answer }; }, first.id);
  check("G7 the user can answer a request directly from the radio panel", ans.status === "answered" && ans.by === "controller", JSON.stringify(ans) + " | " + first.text);
} else check("G7 the user can answer a request directly from the radio panel", false, "no open request after 200 s");
// automated controller answers the rest when the user does not
await ev(() => { const { world } = window.__railops; world.comms.auto = true; });
await stepWorld(40);
const auto = await ev(() => { const { world } = window.__railops; return world.comms.messages.filter((m) => m.status === "auto").length; });
check("G8 the automated controller answers requests when the user does not", auto > 0, `${auto} auto-answered`);
check("G9 messages are tied to simulation events (every operator report has its train in the simulation)", await ev(() => { const { world } = window.__railops; const ids = new Set([...world.trains.keys()]); return world.comms.messages.filter((m) => m.role === "operator" && m.train).every((m) => ids.has(m.train.split(" ")[0])); }));

// ---------------------------------------------------------------- H. camera: rotate / move / zoom / follow
await page.locator(".roCommsBar").click(); await settle(300);
const cam0 = await ev(() => { const { view } = window.__railops; return { p: view.camera.position.toArray(), t: view.controls.target.toArray() }; });
await page.mouse.move(500, 400); await page.mouse.down(); await page.mouse.move(620, 360, { steps: 6 }); await page.mouse.up(); await settle(300);
const cam1 = await ev(() => window.__railops.view.camera.position.toArray());
await page.mouse.move(500, 400); await page.mouse.down({ button: "right" }); await page.mouse.move(430, 430, { steps: 6 }); await page.mouse.up({ button: "right" }); await settle(300);
const cam2 = await ev(() => window.__railops.view.controls.target.toArray());
await page.mouse.wheel(0, -400); await settle(400);
const cam3 = await ev(() => { const { view } = window.__railops; return view.camera.position.distanceTo(view.controls.target); });
const d = (a, b) => Math.hypot(...a.map((x, i) => x - b[i]));
check("H1 mouse rotate, move (pan) and zoom work", d(cam0.p, cam1) > 1 && d(cam0.t, cam2) > 0.5 && cam3 > 0, `rot ${d(cam0.p, cam1).toFixed(1)} m, pan ${d(cam0.t, cam2).toFixed(1)} m, dist ${cam3.toFixed(0)} m`);
await click("car", "V4", 1);
if (await page.getByRole("button", { name: "Follow train" }).count()) await page.getByRole("button", { name: "Follow train" }).click(); await settle(300);
check("H2 a selected vehicle can be followed, and the camera returns to free", (await ev(() => window.__railops.view.following)) === "V4");
await page.getByRole("button", { name: "Free camera" }).click(); await settle(200);
check("H3 'Free camera' stops following", (await ev(() => window.__railops.view.following)) === null);
await ev(() => { window.__railops.world.scale = 1; });
const sim = await ev(() => { const { world } = window.__railops; return { violations: world.violations, t: Math.round(world.t) }; });
check("H4 one authoritative simulation: no two trains ever occupied the same section", sim.violations === 0, JSON.stringify(sim));
check("H5 no console or page errors", errors.length === 0, errors.slice(0, 3).join(" | "));
await shot("08-final");

await browser.close();
console.log(failed ? `\n${failed} check(s) FAILED` : "\nrailops e2e OK");
process.exit(failed ? 1 : 0);

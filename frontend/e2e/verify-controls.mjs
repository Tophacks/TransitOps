// Browser check of the controls overhaul: standard mouse / keyboard / touch controls, toolbar, speed, camera views, operations menu, network map,
// scenarios and checkpoints, tutorial, cinematic mode, plus frame-rate under load. BASE_URL=http://localhost:3100 node e2e/verify-controls.mjs [outDir]
import { mkdirSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
const require = createRequire(import.meta.url);
let playwright; try { playwright = require("playwright"); } catch { playwright = require(process.env.PLAYWRIGHT_MODULE ?? "/opt/node-tools/node_modules/playwright"); }
const BASE = process.env.BASE_URL ?? "http://localhost:3100", OUT = path.resolve(process.argv[2] ?? "controls-verify"); mkdirSync(OUT, { recursive: true });
let failed = 0; const check = (n, ok, d = "") => { console.log(`${ok ? "PASS" : "FAIL"}  ${n}${d ? "  — " + d : ""}`); if (!ok) failed++; };
const browser = await playwright.chromium.launch({ args: ["--use-angle=swiftshader", "--enable-unsafe-swiftshader", "--ignore-gpu-blocklist"] });
const ctx = await browser.newContext({ viewport: { width: 1400, height: 820 }, deviceScaleFactor: 1 }), page = await ctx.newPage();
const errors = []; page.on("pageerror", (e) => errors.push(String(e).slice(0, 300))); page.on("console", (m) => { if (m.type() === "error" && !/favicon|Failed to load resource|GPU stall|WebGL/.test(m.text())) errors.push(m.text().slice(0, 300)); });
const shot = (n) => page.screenshot({ path: path.join(OUT, `${n}.png`) });
const ev = (f, a) => page.evaluate(f, a);
const wait = (ms) => page.waitForTimeout(ms);
const R = () => window.__railops;

await page.addInitScript(() => { try { localStorage.setItem("railops.tour.v1", "skipped"); } catch {} });
await page.goto(BASE + "/railops?debug=1", { waitUntil: "load" });
await page.waitForFunction(() => window.__railops?.view?.actors, null, { timeout: 240000 }); await wait(2500);
const uid0 = await ev(() => window.__railops.rt.uid);

// ---- toolbar, clock, speed, pause
check("toolbar is present with a clock", (await page.locator(".roBar").count()) === 1 && /\d\d:\d\d/.test(await page.locator(".roBarClock").innerText()));
const t0 = await ev(() => window.__railops.world.t); await page.keyboard.press("Space"); await wait(300); const tp = await ev(() => window.__railops.world.t); await wait(1500);
check("Space pauses the simulation", (await ev(() => window.__railops.rt.paused)) && Math.abs((await ev(() => window.__railops.world.t)) - tp) < 0.01, `t ${tp.toFixed(1)}`);
await page.keyboard.press("Space"); await wait(1200); check("Space resumes it", !(await ev(() => window.__railops.rt.paused)) && (await ev(() => window.__railops.world.t)) > tp + 0.05);
await page.keyboard.press("="); await wait(150); const sp1 = await ev(() => window.__railops.rt.speed); await page.keyboard.press("-"); await page.keyboard.press("-"); await wait(150);
check("+ and − change the speed", sp1 === 2 && (await ev(() => window.__railops.rt.speed)) === 1, `x${sp1}`);
await page.locator('.roBar button:has-text("60×")').click(); await wait(250); check("toolbar speed button sets 60×", (await ev(() => window.__railops.rt.speed)) === 60);
await ev(() => { const rt = window.__railops.rt, o = rt.step.bind(rt); window.__acc = { dt: 0, t: 0 }; rt.step = (dt, opt) => { const t0 = rt.world.t; o(dt, opt); if (!rt.paused) { window.__acc.dt += dt; window.__acc.t += rt.world.t - t0; } }; });
await wait(5000); const acc = await ev(() => window.__acc); const eff = acc.t / acc.dt;
check("60× advances about 60 simulated seconds per second of frame time", eff > 50, `x${eff.toFixed(1)} over ${acc.dt.toFixed(1)} s of frame time (frames are capped at 0.1 s, so software-GL wall time runs slower)`);
await page.keyboard.press("-"); await page.keyboard.press("-"); await page.keyboard.press("-"); await page.keyboard.press("-"); await page.keyboard.press("-"); await page.keyboard.press("-"); await wait(100);
check("speed ladder stops at ×1", (await ev(() => window.__railops.rt.speed)) === 1);

// ---- keyboard camera, typing safety
const p0 = await ev(() => window.__railops.view.camera.position.toArray()); await page.keyboard.down("KeyW"); await wait(700); await page.keyboard.up("KeyW");
const p1 = await ev(() => window.__railops.view.camera.position.toArray()); check("W moves the camera forward", Math.hypot(p1[0] - p0[0], p1[2] - p0[2]) > 2, `${Math.hypot(p1[0] - p0[0], p1[2] - p0[2]).toFixed(1)} m`);
await page.keyboard.down("KeyE"); await wait(500); await page.keyboard.up("KeyE"); const p2 = await ev(() => window.__railops.view.camera.position.y); check("E raises the camera", p2 > p1[1] + 0.5);
await page.click('button[aria-label="Radio"]'); await wait(400); const searchBox = page.locator('.roPane input[type="search"]').first();
if (await searchBox.count()) { await searchBox.click(); const pausedBefore = await ev(() => window.__railops.rt.paused); await searchBox.type("m f h r w space"); await wait(200);
  check("typing in a text field triggers no shortcut", (await ev(() => window.__railops.rt.paused)) === pausedBefore && !(await page.locator(".roHide").count()) && (await ev(() => window.__railops.view.following)) === null); await searchBox.fill(""); }
else check("radio search field exists", false);
await page.click('button[aria-label="Radio"]'); await page.mouse.click(700, 400);

// ---- find a train and project it to the screen
const where = () => ev(() => { const { view, world } = window.__railops; const tr = [...world.trains.values()].filter((t) => t.phase !== "gone").sort((a, b) => Math.abs(b.v) - Math.abs(a.v))[0]; return tr.id; });
const tid = await where(); await ev((id) => { const { view } = window.__railops; view.follow(id); }, tid); await wait(3500);
const scr = (id) => ev((id) => { const { view, world } = window.__railops; const tr = world.trains.get(id), p = tr.carPosesAt(window.__railops.view._alpha)[Math.floor(tr.cars.length / 2)], v = view.F.P(p.x, p.y, 2.3, view.camera.position.clone()); v.project(view.camera); const r = view.host.getBoundingClientRect(); return { x: r.left + (v.x * 0.5 + 0.5) * r.width, y: r.top + (-v.y * 0.5 + 0.5) * r.height, z: v.z }; }, id);
await ev(() => window.__railops.view.unfollow()); await wait(300);
let s = await scr(tid); check("the train is on screen to click", s.z < 1 && s.x > 0 && s.x < 1400 && s.y > 0 && s.y < 820, JSON.stringify(s));
await shot("01-follow");
// left click selects
await page.mouse.click(s.x, s.y); await wait(500); s = await scr(tid);
const selKind = await ev(() => window.__railops.view.sel?.kind); check("left click selects the train", selKind === "car", String(selKind));
// F follows / unfollows
await page.keyboard.press("KeyF"); await wait(400); check("F follows the selected train", (await ev(() => window.__railops.view.following)) === tid);
await page.keyboard.press("KeyF"); await wait(300); check("F again stops following", (await ev(() => window.__railops.view.following)) === null);
// right click opens the operations menu
s = await scr(tid); await ev(() => { const v = window.__railops.view, o = v.onContext; window.__ctx = []; v.onContext = (...a) => { window.__ctx.push(a[0]?.kind ?? "null"); return o(...a); }; const c = v.renderer.domElement; for (const t of ["pointerdown", "pointerup", "pointercancel"]) c.addEventListener(t, (e) => window.__ctx.push(`${t}:${e.button}:${Math.round(e.timeStamp)}`)); });
await page.mouse.click(s.x, s.y, { button: "right" }); await wait(500); console.log("INFO  ctx", JSON.stringify(await ev(() => window.__ctx)), "at", Math.round(s.x), Math.round(s.y), "top element", await ev((p) => document.elementFromPoint(p.x, p.y)?.className || document.elementFromPoint(p.x, p.y)?.tagName, s));
const menuItems = await page.locator(".roMenu [role=menuitem]").allInnerTexts(); console.log("INFO  menu:", await page.locator(".roMenu header").allInnerTexts());
check("right click opens the operations menu with train operations", menuItems.length >= 8 && menuItems.some((t) => /Follow/.test(t)) && menuItems.some((t) => /crew/.test(t)) && menuItems.some((t) => /Reassign/.test(t)) && menuItems.some((t) => /maintenance/i.test(t)), menuItems.join(" | ").slice(0, 200));
await shot("02-context-menu");
await page.locator('.roMenu [role=menuitem]:has-text("Movement authority")').click(); await wait(300); const infoText = await page.locator(".roMenuInfo").innerText(); check("menu readout explains status and movement authority", /Authority|authority/.test(infoText) && !/undefined|NaN/.test(infoText), infoText.replace(/\n/g, " | ").slice(0, 160));
await page.keyboard.press("Escape"); await wait(200); check("Escape closes the menu", (await page.locator(".roMenu").count()) === 0);
// right-drag pans without opening a menu or selecting
const c0 = await ev(() => window.__railops.view.controls.target.toArray()); await page.mouse.move(300, 500); await page.mouse.down({ button: "right" }); await page.mouse.move(420, 520, { steps: 6 }); await page.mouse.up({ button: "right" }); await wait(500);
const c1 = await ev(() => window.__railops.view.controls.target.toArray()); check("right-drag pans the camera", Math.hypot(c1[0] - c0[0], c1[2] - c0[2]) > 1, `${Math.hypot(c1[0] - c0[0], c1[2] - c0[2]).toFixed(1)} m`); check("right-drag opens no menu", (await page.locator(".roMenu").count()) === 0);
// middle-drag rotates
const az0 = await ev(() => window.__railops.view.controls.getAzimuthalAngle()); await page.mouse.move(600, 500); await page.mouse.down({ button: "middle" }); await page.mouse.move(700, 500, { steps: 6 }); await page.mouse.up({ button: "middle" }); await wait(500);
check("middle-drag rotates the camera", Math.abs((await ev(() => window.__railops.view.controls.getAzimuthalAngle())) - az0) > 0.05);
// wheel zooms
const d0 = await ev(() => window.__railops.view.camera.position.distanceTo(window.__railops.view.controls.target)); await page.mouse.move(700, 400); await page.mouse.wheel(0, -600); await wait(600);
check("scroll zooms", (await ev(() => window.__railops.view.camera.position.distanceTo(window.__railops.view.controls.target))) < d0 - 1);
// double click focuses
await ev((id) => { window.__railops.view.follow(id); }, tid); await wait(1500); await ev(() => window.__railops.view.unfollow()); s = await scr(tid);
await page.mouse.dblclick(s.x, s.y); await wait(600); check("double click focuses the camera on the train (follows it)", (await ev(() => window.__railops.view.following)) === tid);
await page.keyboard.press("KeyR"); await wait(300); check("R resets the camera and stops following", (await ev(() => window.__railops.view.following)) === null);

// ---- map
await page.keyboard.press("KeyM"); await wait(800); check("M opens the network map", (await page.locator(".roMap canvas").count()) === 1); await shot("03-map");
const mp = await ev(() => { const m = document.querySelector(".roMap canvas").getBoundingClientRect(); return { x: m.left, y: m.top, w: m.width, h: m.height }; });
const mapTrains = await ev(() => window.__railops.world.trains.size); check("the map header reports live trains", new RegExp(`${mapTrains} trains`).test(await page.locator(".roMap header small").innerText()));
await page.fill('.roMap input[type=search]', "Union"); await wait(500); check("map search lists matches", (await page.locator(".roMapRes li").count()) >= 1);
await page.locator(".roMapRes li button").first().click(); await wait(1500); check("choosing a result moves the camera there", (await ev(() => window.__railops.rt.focus?.id)) != null);
await page.fill('.roMap input[type=search]', ""); await page.locator('.roMap button:has-text("GO")').click(); await wait(500); await shot("04-map-go-filter"); await page.locator('.roMap button:has-text("All")').first().click();
await page.keyboard.press("KeyM"); await wait(300); check("M closes the map", (await page.locator(".roMap").count()) === 0);

// ---- camera views and hide
for (const v of ["Overhead", "Free"]) { await page.locator(`.roBar button:has-text("${v}")`).first().click(); await wait(1200); }
await ev(() => { window.__railops.view.clearSelection(); window.__railops.view.unfollow(); }); await page.locator('.roBar button:has-text("Cab")').click(); await wait(500); check("cab view without a selected train explains what to do", /Select a train/.test(await page.locator(".roToast").innerText().catch(() => "")));
await page.keyboard.press("KeyH"); await wait(300); check("H hides the interface", (await page.locator(".roHide").count()) === 1 && !(await page.locator(".roBar").isVisible())); await shot("05-hidden");
await page.keyboard.press("KeyH"); await wait(300); check("H shows it again", await page.locator(".roBar").isVisible());
await page.keyboard.press("Slash"); await page.keyboard.press("Shift+Slash"); await wait(400); check("? opens the controls reference", (await page.locator('[aria-label="Controls reference"]').count()) >= 1); await shot("06-help"); await page.keyboard.press("Escape"); await wait(200);

// ---- sim not restarted
check("none of this restarted the simulation", (await ev(() => window.__railops.rt.uid)) === uid0);

// ---- scenarios, checkpoints
await page.locator('.roBar button:has-text("Scenarios")').click(); await wait(500);
const cards = await page.locator(".roPresets article").count(), hyp = await page.locator('.roPresets .chip.warn').count(), typ = await page.locator('.roPresets .chip.on').count();
check("eight ready-to-play scenarios, each labelled documented-style or hypothetical", cards === 8 && hyp + typ === 8 && hyp >= 5 && typ >= 2, `${cards} cards, ${hyp} hypothetical, ${typ} typical`); await shot("07-scenarios");
const uidBefore = await ev(() => window.__railops.rt.uid);
await page.locator('.roPresets article:has-text("GO rush hour") button').click(); await page.waitForFunction((u) => window.__railops?.rt?.uid && window.__railops.rt.uid !== u && window.__railops.view?.actors, uidBefore, { timeout: 120000 }); await wait(2500);
const sc = await ev(() => ({ preset: window.__railops.rt.preset, t: window.__railops.world.t, clock: document.querySelector(".roBarClock b")?.textContent, trains: window.__railops.world.trains.size }));
check("launching a scenario starts it at its clock with trains running", sc.preset === "go-rush" && sc.t >= 5999 && /^05:4\d$/.test(sc.clock) && sc.trains > 0, JSON.stringify(sc));
await page.locator('.roBar button:has-text("Scenarios")').click(); await page.fill('input[aria-label="Checkpoint name"]', "e2e check"); await page.locator('button:has-text("Save checkpoint")').click(); await wait(400);
check("a checkpoint can be saved", (await page.locator(".roSaved li").count()) >= 1 && /Saved/.test(await page.locator(".roNote").innerText()));
const cpT = await ev(() => JSON.parse(localStorage.getItem("railops.checkpoint.v1.e2e check")).t); await page.keyboard.press("Escape"); await wait(200);
await page.keyboard.press("Digit0"); await ev(() => window.__railops.rt.setSpeed(8)); await wait(4000); await ev(() => window.__railops.rt.setSpeed(1));
await page.locator('.roBar button:has-text("Scenarios")').click(); const uidMid = await ev(() => window.__railops.rt.uid); await page.locator('.roSaved li:has-text("e2e check") button:has-text("Restore")').click();
await page.waitForFunction((u) => window.__railops?.rt?.uid && window.__railops.rt.uid !== u && window.__railops.view?.actors, uidMid, { timeout: 120000 }); await wait(1500);
const rest = await ev(() => ({ t: window.__railops.world.t, preset: window.__railops.rt.preset }));
check("restoring rebuilds the simulation at the checkpoint clock (verified, not transplanted)", Math.abs(rest.t - cpT) < 6 && rest.preset === "go-rush", `t ${rest.t.toFixed(1)} vs ${cpT}`);
// a tampered checkpoint is refused and the running simulation is untouched
const bad = await ev(() => { const c = JSON.parse(localStorage.getItem("railops.checkpoint.v1.e2e check")); c.digest = "deadbeef"; return JSON.stringify(c); }); const uidBad = await ev(() => window.__railops.rt.uid);
await page.locator('.roBar button:has-text("Scenarios")').click(); await page.setInputFiles('input[type=file]', { name: "bad.json", mimeType: "application/json", buffer: Buffer.from(bad) }); await wait(1500);
await page.waitForFunction(() => /Not restored/.test(document.querySelector(".roToast")?.textContent ?? ""), null, { timeout: 90000 }).catch(() => {});
check("a tampered checkpoint is refused and the running simulation is left alone", /Not restored/.test(await page.locator(".roToast").innerText().catch(() => "")) && (await ev(() => window.__railops.rt.uid)) === uidBad);
const junk = await page.locator('.roBar button:has-text("Scenarios")').count(); if (junk && !(await page.locator(".roCard").count())) await page.locator('.roBar button:has-text("Scenarios")').click();
await page.setInputFiles('input[type=file]', { name: "junk.json", mimeType: "application/json", buffer: Buffer.from("{not json") }); await wait(600); check("a malformed file is refused with a reason", /not valid JSON/.test(await page.locator(".roNote").innerText().catch(() => ""))); await page.keyboard.press("Escape");

// ---- tutorial
await page.keyboard.press("Shift+Slash"); await page.locator('button:has-text("Take the 1-minute tour")').click(); await wait(500);
check("the tour starts at step 1 and can be skipped", /1 \/ 7/.test(await page.locator(".roTour").innerText()) && (await page.locator('.roTour button:has-text("End tour")').count()) === 1); await shot("08-tour");
await page.locator('.roTour button:has-text("Skip step")').click(); await wait(300); await page.locator('.roTour button:has-text("Take me to a train")').click(); await wait(2500);
check("the tour advances when the thing is actually done (select, then follow)", /Follow it|Ask for actions/.test(await page.locator(".roTour b").innerText()), await page.locator(".roTour b").innerText());
await page.locator('.roTour button:has-text("End tour")').click(); await wait(200); check("ending the tour removes it", (await page.locator(".roTour").count()) === 0);

// ---- cinematic
await page.locator('.roBar button:text-is("Capture")').click(); await page.locator('button:has-text("Start automatic camera")').click(); await wait(800);
check("cinematic mode hides the interface", (await page.locator(".roHide").count()) === 1); const cA = await ev(() => window.__railops.view.camera.position.toArray()); await wait(3500); const cB = await ev(() => window.__railops.view.camera.position.toArray());
check("the automatic camera moves on its own", Math.hypot(cA[0] - cB[0], cA[1] - cB[1], cA[2] - cB[2]) > 3 && (await ev(() => window.__railops.view._cine?.shot?.kind)) != null, await ev(() => window.__railops.view._cine?.shot?.kind)); await shot("09-cinematic");
await page.mouse.move(600, 400); await page.mouse.down(); await page.mouse.up(); await wait(400); check("a click takes the camera back from the cinematic mode", (await ev(() => window.__railops.view._cine)) === null);
await wait(200); if (!(await page.locator(".roDrawer").count())) await page.locator('.roBar button:text-is("Capture")').click();
await page.locator(".roDrawer input[type=range]").fill("70"); await wait(200); check("field of view is adjustable", Math.round(await ev(() => window.__railops.view.camera.fov)) === 70);
await page.locator('.roDrawer button:has-text("Night")').click(); await wait(900); const sunN = await ev(() => window.__railops.view.sun.intensity); await page.locator('.roDrawer button:has-text("Day")').click(); await wait(300); const sunD = await ev(() => window.__railops.view.sun.intensity);
check("night lighting is darker than day lighting", sunN < 0.5 && sunD > 2, `night ${sunN.toFixed(2)} day ${sunD.toFixed(2)}`);
const dl = page.waitForEvent("download", { timeout: 15000 }); await page.locator('.roDrawer button:has-text("Screenshot")').click(); const d = await dl; check("screenshot downloads a PNG", /\.png$/.test(d.suggestedFilename()), d.suggestedFilename());
const rec = await ev(() => typeof MediaRecorder !== "undefined" && !!document.querySelector("canvas").captureStream); if (rec) { await page.locator('.roDrawer button:has-text("Record clip")').click(); await wait(2500); const dl2 = page.waitForEvent("download", { timeout: 20000 }); await page.locator('.roDrawer button:has-text("Stop recording")').click(); const d2 = await dl2; check("a recording downloads as WebM", /\.webm$/.test(d2.suggestedFilename())); } else console.log("INFO  MediaRecorder unavailable in this browser build");

// ---- perf and errors
await ev(() => window.__railops.view.resetPerf()); await wait(4000); const perf = await ev(() => { const p = window.__railops.view.perf(); return { fps: p.fps, avg: p.avgMs, worst: p.worstMs }; });
console.log(`INFO  frame ${perf.avg.toFixed(1)} ms avg, worst ${perf.worst.toFixed(0)} ms, ${perf.fps.toFixed(0)} fps (software-rendered WebGL in CI)`);
check("no page errors", errors.length === 0, errors.slice(0, 3).join(" || "));
await browser.close(); console.log(failed ? `${failed} FAILED` : "ALL PASSED"); process.exit(failed ? 1 : 0);

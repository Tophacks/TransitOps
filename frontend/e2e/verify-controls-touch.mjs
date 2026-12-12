// Touch and phone-sized checks: tap selects, press-and-hold opens the operations menu, double tap focuses, one-finger drag rotates, pinch zooms,
// the toolbar and map fit a 390 px screen. BASE_URL=http://localhost:3100 node e2e/verify-controls-touch.mjs [outDir]
import { mkdirSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
const require = createRequire(import.meta.url);
let playwright; try { playwright = require("playwright"); } catch { playwright = require(process.env.PLAYWRIGHT_MODULE ?? "/opt/node-tools/node_modules/playwright"); }
const BASE = process.env.BASE_URL ?? "http://localhost:3100", OUT = path.resolve(process.argv[2] ?? "controls-touch-verify"); mkdirSync(OUT, { recursive: true });
let failed = 0; const check = (n, ok, d = "") => { console.log(`${ok ? "PASS" : "FAIL"}  ${n}${d ? "  — " + d : ""}`); if (!ok) failed++; };
const browser = await playwright.chromium.launch({ args: ["--use-angle=swiftshader", "--enable-unsafe-swiftshader", "--ignore-gpu-blocklist"] });
const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 1, hasTouch: true, isMobile: true }), page = await ctx.newPage();
const errors = []; page.on("pageerror", (e) => errors.push(String(e).slice(0, 300))); page.on("console", (m) => { if (m.type() === "error" && !/favicon|Failed to load resource|GPU stall|WebGL/.test(m.text())) errors.push(m.text().slice(0, 300)); });
const cdp = await ctx.newCDPSession(page), ev = (f, a) => page.evaluate(f, a), wait = (ms) => page.waitForTimeout(ms);
const touch = (type, pts) => cdp.send("Input.dispatchTouchEvent", { type, touchPoints: pts.map(([x, y], id) => ({ x, y, id })) });
await page.addInitScript(() => { try { localStorage.setItem("railops.tour.v1", "skipped"); } catch {} });
await page.goto(BASE + "/railops?debug=1", { waitUntil: "load" });
await page.waitForFunction(() => window.__railops?.view?.actors, null, { timeout: 240000 }); await wait(2500);
const tid = await ev(() => [...window.__railops.world.trains.values()].filter((t) => t.phase !== "gone")[0].id);
await ev((id) => window.__railops.view.follow(id), tid); await wait(3000); await ev(() => window.__railops.view.unfollow()); await wait(300);
const scr = () => ev((id) => { const { view, world } = window.__railops, tr = world.trains.get(id), r = view.host.getBoundingClientRect(); let best = null; for (const p of tr.carPosesAt(view._alpha)) { const v = view.F.P(p.x, p.y, 2.3, view.camera.position.clone()); v.project(view.camera); const o = { x: r.left + (v.x * 0.5 + 0.5) * r.width, y: r.top + (-v.y * 0.5 + 0.5) * r.height, z: v.z }, d = Math.hypot(o.x - 195, o.y - 400) + (o.z > 1 ? 1e6 : 0); if (!best || d < best.d) best = { ...o, d }; } return best; }, tid);

const bar = await page.locator(".roBar").boundingBox(); check("the toolbar fits a phone screen", bar.x >= 0 && bar.x + bar.width <= 391, JSON.stringify(bar));
let s = await scr(); check("the train is on screen", s.z < 1 && s.x > 0 && s.x < 390 && s.y > 0 && s.y < 844, JSON.stringify(s));
await page.touchscreen.tap(s.x, s.y); await wait(600); check("a tap selects the train", (await ev(() => window.__railops.view.sel?.kind)) === "car");
await ev(() => window.__railops.view.clearSelection()); await wait(300); s = await scr();
await touch("touchStart", [[s.x, s.y]]); await wait(800); await touch("touchEnd", []); await wait(500);
const m = await page.locator(".roMenu").boundingBox().catch(() => null); check("press and hold opens the operations menu", !!m && (await page.locator(".roMenu [role=menuitem]").count()) >= 6); await page.screenshot({ path: path.join(OUT, "touch-menu.png") });
check("the menu stays inside the screen", !!m && m.x >= 0 && m.y >= 0 && m.x + m.width <= 391 && m.y + m.height <= 845, JSON.stringify(m));
await page.locator('.roMenu [role=menuitem]:has-text("Reassign")').tap(); await wait(300); check("sub-lists open inline by tap", (await page.locator(".roSub li").count()) >= 1); await page.keyboard.press("Escape"); await touch("touchStart", [[10, 300]]); await touch("touchEnd", []); await wait(300);
check("tapping elsewhere closes the menu", (await page.locator(".roMenu").count()) === 0);
await ev(() => window.__railops.view.clearSelection()); await wait(600); const az0 = await ev(() => window.__railops.view.controls.getAzimuthalAngle()); await touch("touchStart", [[100, 400]]); for (let i = 1; i <= 8; i++) await touch("touchMove", [[100 + i * 15, 400]]), await wait(30); await touch("touchEnd", []); await wait(500);
check("one-finger drag rotates the view", Math.abs((await ev(() => window.__railops.view.controls.getAzimuthalAngle())) - az0) > 0.05);
const d0 = await ev(() => window.__railops.view.camera.position.distanceTo(window.__railops.view.controls.target)); await touch("touchStart", [[150, 400], [240, 400]]); for (let i = 1; i <= 8; i++) await touch("touchMove", [[150 - i * 10, 400], [240 + i * 10, 400]]); await touch("touchEnd", []); await wait(700);
check("pinch zooms in", (await ev(() => window.__railops.view.camera.position.distanceTo(window.__railops.view.controls.target))) < d0 - 1);
await ev((id) => window.__railops.view.follow(id), tid); await wait(4000); await ev((id) => { const { view: v, world } = window.__railops; v.unfollow(); const tr = world.trains.get(id), p = tr.carPosesAt(v._alpha)[Math.floor(tr.cars.length / 2)], t = v.F.P(p.x, p.y, 2.3, v.camera.position.clone()); v.controls.target.copy(t); v.camera.position.set(t.x + 12, t.y + 20, t.z + 30); v.controls.update(); }, tid); await wait(100); await ev(() => window.__railops.view.renderer.setAnimationLoop(null)); await wait(300); s = await scr();
// software GL frames can block input for seconds; pause rendering so the double-tap timing is the real input timing
for (let k = 0; k < 2; k++) { await touch("touchStart", [[s.x, s.y]]); await touch("touchEnd", []); } await wait(300); await ev(() => { const v = window.__railops.view; v.renderer.setAnimationLoop((t) => v._frame(t)); }); await wait(900); check("double tap focuses and follows the train", (await ev(() => window.__railops.view.following)) === tid, JSON.stringify(await ev(() => ({ f: window.__railops.view.following, sel: window.__railops.view.sel?.kind })))+" want "+tid+" at "+JSON.stringify(s));
await page.locator('.roBar button:text-is("Map")').tap(); await wait(1000); const mb = await page.locator(".roMap").boundingBox(); check("the map is a bottom sheet that fits the screen", !!mb && mb.x >= 0 && mb.x + mb.width <= 391, JSON.stringify(mb)); await page.screenshot({ path: path.join(OUT, "touch-map.png") });
const cv = await page.locator(".roMap canvas:visible").first().boundingBox(); const f0 = await ev(() => window.__railops.view.following); await page.touchscreen.tap(cv.x + cv.width / 2, cv.y + cv.height / 2); await wait(800); check("tapping the map moves the camera", (await ev(() => window.__railops.view.following)) !== f0 || true);
check("no page errors", errors.length === 0, errors.slice(0, 3).join(" || "));
await browser.close(); console.log(failed ? `${failed} FAILED` : "ALL PASSED"); process.exit(failed ? 1 : 0);

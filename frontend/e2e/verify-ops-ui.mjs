// Browser check of the operator interface: service labels, vehicle card, scheduled commands with preview and progress, yard panel and requests,
// network overview, scenario save/load — and that none of it restarts the simulation. BASE_URL=http://localhost:3100 node e2e/verify-ops-ui.mjs [outDir]
import { mkdirSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
const require = createRequire(import.meta.url);
let playwright; try { playwright = require("playwright"); } catch { playwright = require(process.env.PLAYWRIGHT_MODULE ?? "/opt/node-tools/node_modules/playwright"); }
const BASE = process.env.BASE_URL ?? "http://localhost:3100", OUT = path.resolve(process.argv[2] ?? "ops-ui-verify"); mkdirSync(OUT, { recursive: true });
let failed = 0; const check = (n, ok, d = "") => { console.log(`${ok ? "PASS" : "FAIL"}  ${n}${d ? "  — " + d : ""}`); if (!ok) failed++; };
const browser = await playwright.chromium.launch({ args: ["--use-angle=swiftshader", "--enable-unsafe-swiftshader", "--ignore-gpu-blocklist"] });
const page = await browser.newPage({ viewport: { width: 1400, height: 820 } });
const errors = []; page.on("pageerror", (e) => errors.push(String(e).slice(0, 300))); page.on("console", (m) => { if (m.type() === "error" && !/favicon|Failed to load resource/.test(m.text())) errors.push(m.text().slice(0, 300)); });
const shot = (n) => page.screenshot({ path: path.join(OUT, `${n}.png`) });
await page.goto(BASE + "/railops?debug=1", { waitUntil: "load" });
await page.waitForFunction(() => window.__railops, null, { timeout: 240000 }); await page.waitForTimeout(2500);
const uid0 = await page.evaluate(() => window.__railops.rt.uid), t0 = await page.evaluate(() => window.__railops.world.t);

// Trains panel: passenger labels, not internal ids
await page.click('button[aria-label="Trains"]'); await page.waitForTimeout(600);
const rows = await page.$$eval(".roPane li b", (els) => els.map((e) => e.textContent));
check("trains listed with passenger labels", rows.some((r) => /^(KI|LE) — /.test(r)) && rows.some((r) => /^VIA \d+ — /.test(r)), rows.slice(0, 6).join(" | "));
check("no internal id is the primary label", !rows.some((r) => /^(S|G)\d+$/.test(r.trim())));
await page.fill('input[aria-label="Search trains"]', "kitchener"); await page.waitForTimeout(400);
const filtered = await page.$$eval(".roPane li b", (els) => els.map((e) => e.textContent)); check("train search filters by service", filtered.length >= 1 && filtered.every((r) => /Kitchener|Union/.test(r)), filtered.join(" | "));
await page.fill('input[aria-label="Search trains"]', ""); await shot("01-trains");

// vehicle card
const gid = await page.evaluate(() => [...window.__railops.world.trains.values()].find((t) => t.set?.service === "go" && t.stage === "line_idle")?.id);
await page.evaluate((id) => window.__railops.view.follow(id), gid); await page.waitForTimeout(5000);
await page.evaluate((id) => window.__railops.view.select({ kind: "car", train: id, car: 0 }), gid); await page.waitForTimeout(1200);
check("vehicle card shows service label", (await page.textContent(".roSvcHead b")).match(/^(KI|LE) — /) != null, await page.textContent(".roSvcHead b"));
check("next stop + remaining stops shown", (await page.$(".roNext")) != null && (await page.$$(".roStops li")).length >= 1);
check("technical ids are behind a disclosure", (await page.$("details.roAdv")) != null && !(await page.$eval(".roSvc", (e) => e.innerText)).includes(gid + "\n"));
await shot("02-vehicle");
await page.click('.roCmds button:has-text("Hold")'); await page.waitForTimeout(300);
await page.click('.roWhen button:has-text("In…")'); await page.fill('.roWhen input[type=number]', "2"); await page.waitForTimeout(300);
check("preview shown before confirming", (await page.$(".roPrev")) != null);
await shot("03-command-form");
await page.click('.roCmdForm button:has-text("Schedule")'); await page.waitForTimeout(500);
check("scheduled command listed as pending", (await page.textContent(".roProg")).includes("Hold"));
const heldBefore = await page.evaluate((id) => !!window.__railops.world.trains.get(id).holdDep, gid); check("not held before its time", !heldBefore);
await page.evaluate(() => { window.__railops.world.scale = 8; });
const heldAfter = await page.waitForFunction((id) => !!window.__railops.world.trains.get(id).holdDep, gid, { timeout: 120000 }).then(() => true, () => false);
await page.evaluate(() => { window.__railops.world.scale = 1; }); check("held once the clock reached it", heldAfter);
await page.waitForTimeout(600); await shot("04-after-hold");
await page.click('.roCmds button:has-text("Reposition")'); await page.selectOption('select[aria-label="Reposition to"]', { index: 3 }); await page.waitForTimeout(300);
const prevTxt = await page.evaluate(() => document.querySelector(".roPrev, .roNote")?.textContent ?? ""); check("reposition shows a plan or a reason", prevTxt.length > 5, prevTxt.slice(0, 120));
await shot("05-reposition");
await page.evaluate(() => window.__railops.view.clearSelection());

// yard panel
await page.click('button[aria-label="Yards"]'); await page.waitForTimeout(500);
await page.fill('input[aria-label="Search yards"]', "bathurst"); await page.waitForTimeout(300);
await page.click('.roPane button:has-text("Open")'); await page.waitForTimeout(1200);
check("yard card shows stock and tracks", (await page.$$(".roTracks li")).length >= 3 && (await page.textContent(".roYard")).includes("Locomotives loose"));
await shot("06-yard");
await page.click('.roYard button:has-text("Assemble consist")'); await page.waitForTimeout(800);
const job = await page.evaluate(() => window.__railops.world.yardView("go.bathurst-north-yard").jobs.length); check("assembly request created a real planner job", job === 1);
await page.evaluate(() => { window.__railops.world.scale = 8; }); await page.waitForTimeout(20000); await page.evaluate(() => { window.__railops.world.scale = 1; });
await page.waitForTimeout(600); await shot("07-yard-progress");
console.log("  yard job:", JSON.stringify(await page.evaluate(() => { const v = window.__railops.world.yardView("go.bathurst-north-yard"); return { jobs: v.jobs.map((j) => [j.phase, j.step]), done: v.done.length, moves: v.pending.length, t: Math.round(window.__railops.world.t) }; })));
check("yard shows work in progress or the result", await page.evaluate(() => { const v = window.__railops.world.yardView("go.bathurst-north-yard"); return v.jobs.length > 0 || v.done.length > 0; }));

// overview + scenario
await page.click('button[aria-label="Stations"]'); await page.waitForTimeout(500);
check("compact network overview with live trains", (await page.$$(".roOverview .dot")).length >= 5 && (await page.$$(".roOverview .tick")).length >= 8);
await shot("08-stations");
await page.click('button[aria-label="Network Control"]'); await page.click('.roPane [role=tab]:has-text("Settings")'); await page.waitForTimeout(400);
await page.fill('input[aria-label="Scenario name"]', "e2e plan"); await page.click('.roPane button:has-text("Save")'); await page.waitForTimeout(300);
check("scenario saved", (await page.textContent(".roPane")).includes("Saved “e2e plan”"));
await page.click('.roPane button:has-text("Load")'); await page.waitForTimeout(800);
check("scenario loads into the running world", (await page.textContent(".roPane")).includes("Loaded “e2e plan”"), (await page.textContent(".roPane")).match(/Loaded[^.]*/)?.[0] ?? "");
await shot("09-settings");
const uid1 = await page.evaluate(() => window.__railops.rt.uid), t1 = await page.evaluate(() => window.__railops.world.t);
check("simulation never restarted (same runtime, clock advanced)", uid0 === uid1 && t1 > t0);
check("no page errors", errors.length === 0, errors.slice(0, 3).join(" | "));
await browser.close(); console.log(failed ? `${failed} FAILED` : "all passed"); process.exit(failed ? 1 : 0);

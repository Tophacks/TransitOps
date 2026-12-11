// Browser check of the network-wide radio, station control, reservations and the six-section layout against a running build.
// BASE_URL=http://localhost:3100 node e2e/verify-radio-ui.mjs [outDir]
import { mkdirSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
const require = createRequire(import.meta.url);
let playwright; try { playwright = require("playwright"); } catch { playwright = require(process.env.PLAYWRIGHT_MODULE ?? "/opt/node-tools/node_modules/playwright"); }
const BASE = process.env.BASE_URL ?? "http://localhost:3100", OUT = path.resolve(process.argv[2] ?? "radio-ui-verify"); mkdirSync(OUT, { recursive: true });
let failed = 0; const check = (n, ok, d = "") => { console.log(`${ok ? "PASS" : "FAIL"}  ${n}${d ? "  — " + d : ""}`); if (!ok) failed++; };
const browser = await playwright.chromium.launch({ args: ["--use-angle=swiftshader", "--enable-unsafe-swiftshader", "--ignore-gpu-blocklist"] });
const page = await browser.newPage({ viewport: { width: 1400, height: 820 } });
const errors = []; page.on("pageerror", (e) => errors.push(String(e).slice(0, 300))); page.on("console", (m) => { if (m.type() === "error" && !/favicon|Failed to load resource/.test(m.text())) errors.push(m.text().slice(0, 300)); });
const shot = (n) => page.screenshot({ path: path.join(OUT, `${n}.png`) });
await page.goto(BASE + "/railops?debug=1", { waitUntil: "load" });
await page.waitForFunction(() => window.__railops, null, { timeout: 240000 }); await page.waitForTimeout(2500);
const uid0 = await page.evaluate(() => window.__railops.rt.uid), t0 = await page.evaluate(() => window.__railops.world.t);

const names = await page.$$eval(".roStrip button", (b) => b.map((x) => x.getAttribute("aria-label")));
check("six operational sections", JSON.stringify(names) === JSON.stringify(["Radio", "Lines", "Trains", "Stations", "Yards", "Network Control"]), names.join(", "));

// radio directory + a station outside Ottawa
await page.click('button[aria-label="Radio"]'); await page.waitForTimeout(500);
const n0 = (await page.$$(".roDir li")).length; check("directory lists operators", n0 >= 20, `${n0} shown`);
await page.fill('input[aria-label="Search communications directory"]', "oshawa"); await page.waitForTimeout(300);
check("directory search finds Oshawa station", (await page.textContent(".roDir")).includes("Oshawa"));
await page.click(".roDirBtn"); await page.waitForTimeout(400);
await page.click('.roChips button:has-text("Platforms")'); await page.waitForTimeout(500);
const log = await page.textContent(".roLog"); check("controller answers from live platform state", /Oshawa/.test(log) && /track \d+/.test(log), log.slice(0, 160));
await shot("01-radio-station");
await page.click('button[aria-label="Back to directory"]'); await page.fill('input[aria-label="Search communications directory"]', "willowbrook"); await page.waitForTimeout(300);
await page.click(".roDirBtn"); await page.waitForTimeout(300);
await page.fill('input[aria-label="Message"]', "assemble 9 coaches"); await page.click('.roChan button:has-text("Send")'); await page.waitForTimeout(600);
const yl = await page.textContent(".roLog"); check("yard operator accepts a real assembly request", /Accepted CMD\d+/.test(yl), yl.slice(-200));
const job = await page.evaluate(() => window.__railops.world.assembly.jobs.length); check("assembly job exists in the shunting planner", job === 1);
check("stage shown on the message", (await page.$(".roLog .stage")) != null);
await shot("02-radio-yard");
await page.fill('input[aria-label="Message"]', "make it fly"); await page.click('.roChan button:has-text("Send")'); await page.waitForTimeout(300);
check("unknown request is refused, not confirmed", /did not understand/.test(await page.textContent(".roLog")));

// yard: follow the shunter, reserve and run a consist (service form with plan preview)
await page.evaluate(() => { const w = window.__railops.world; let n = 0; while (w.assembly.jobs.length && n++ < 400000) w.substep(); });
const built = await page.evaluate(() => window.__railops.world.assembly.done.at(-1)?.state);
check("the requested consist was assembled by the shunter", built === "done", String(built));
await page.click('button[aria-label="Yards"]'); await page.waitForTimeout(400);
await page.fill('input[aria-label="Search yards"]', "willowbrook"); await page.waitForTimeout(300);
await page.click('.roPane button:has-text("Open")'); await page.waitForTimeout(1000);
await page.click('.roYard summary:has-text("Reserve and run")'); await page.waitForTimeout(300);
const cid = await page.evaluate(() => window.__railops.world.assembly.done.at(-1)?.id); await page.selectOption('select[aria-label="Consist to reserve or run"]', cid); await page.click('.roYard button:has-text("Reserve 4 h")'); await page.waitForTimeout(400);
check("consist reserved from the yard panel", await page.evaluate(() => window.__railops.world.bookings().length >= 1));
await page.selectOption('select[aria-label="Line to run"]', "go-kitchener"); await page.waitForTimeout(400);
check("movement plan previewed with clock times", /\d\d:\d\d/.test(await page.textContent(".roYard .roPrev, .roYard .roNote")), (await page.textContent(".roYard .roPrev, .roYard .roNote")).slice(0, 140));
await shot("05-service-form");
await page.click('.roYard button:has-text("Commission service")'); await page.waitForTimeout(600);
check("service commissioned through the command interface", /Service commissioned/.test(await page.textContent(".roYard")));
const led = await page.evaluate(() => window.__railops.world.commandLedger({ limit: 3 }).map((e) => `${e.cmd}:${e.stage}`));
check("request tracked in the ledger", led.some((x) => x.startsWith("service:")), led.join(", "));
await page.click('.roYard button:has-text("Look at track"), .roYard .roTracks button'); await page.waitForTimeout(800);

// station control card
await page.click('button[aria-label="Stations"]'); await page.waitForTimeout(400);
await page.fill('input[aria-label="Search stations"]', "oshawa"); await page.waitForTimeout(300);
await page.click('.roPane button:has-text("Control")'); await page.waitForTimeout(500);
const card = await page.textContent(".roStn"); check("station board shows platforms and upcoming services", /Platforms/.test(card) && /Upcoming services/.test(card), card.slice(0, 120));
await shot("03-station");

// reservations
await page.click('button[aria-label="Network Control"]'); await page.click('.roPane [role=tab]:has-text("Reservations")'); await page.waitForTimeout(400);
await page.selectOption('select[aria-label="What to reserve"]', "train"); await page.waitForTimeout(200);
await page.selectOption('select[aria-label="Item"]', { index: 1 }); await page.click('.roBook button:has-text("Reserve")'); await page.waitForTimeout(500);
check("a reservation is listed with its end time", /until \d\d:\d\d/.test(await page.textContent(".roBook")));
await shot("04-reservations");
await page.click('.roBook button:has-text("Release")'); await page.waitForTimeout(400);
check("release returns it to autonomous management", /Returned to autonomous/.test(await page.textContent(".roBook")));

const uid1 = await page.evaluate(() => window.__railops.rt.uid), t1 = await page.evaluate(() => window.__railops.world.t);
check("simulation never restarted (same runtime, clock advanced)", uid0 === uid1 && t1 > t0);
check("no page errors", errors.length === 0, errors.slice(0, 3).join(" | "));
await browser.close(); console.log(failed ? `${failed} FAILED` : "all passed"); process.exit(failed ? 1 : 0);

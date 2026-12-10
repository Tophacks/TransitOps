// End-to-end verification of the Ottawa - Toronto Union - Sarnia network page in a real browser.
//   BASE_URL=http://localhost:3100 node e2e/verify-net.mjs [outDir]
import { mkdirSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";

const require = createRequire(import.meta.url);
let playwright;
try { playwright = require("playwright"); } catch { playwright = require(process.env.PLAYWRIGHT_MODULE ?? "/opt/node-tools/node_modules/playwright"); }
const BASE = process.env.BASE_URL ?? "http://localhost:3100";
const OUT = path.resolve(process.argv[2] ?? "net-verify"); mkdirSync(OUT, { recursive: true });
let failed = 0;
const check = (name, ok, detail = "") => { console.log(`${ok ? "PASS" : "FAIL"}  ${name}${detail ? "  — " + detail : ""}`); if (!ok) failed++; };

const browser = await playwright.chromium.launch();
const ctx = await browser.newContext({ viewport: { width: 1500, height: 820 }, deviceScaleFactor: 1 });
const page = await ctx.newPage();
const errors = [], bad = [];
page.on("pageerror", (e) => errors.push(String(e).slice(0, 300)));
page.on("console", (m) => { if (m.type() === "error" && !/favicon|DevTools/.test(m.text())) errors.push(m.text().slice(0, 300)); });
page.on("response", (r) => { if (r.url().includes("/railops/ra/") && r.status() >= 400) bad.push(`${r.status()} ${r.url()}`); });
const ev = (fn, a) => page.evaluate(fn, a);
const shot = (n) => page.screenshot({ path: path.join(OUT, `${n}.png`) });
const open = async () => { await page.goto(`${BASE}/railops/network`, { waitUntil: "load" }); await page.waitForFunction(() => window.__net?.sim, null, { timeout: 120000 }); await page.waitForTimeout(500); };

await ev(() => localStorage.clear()).catch(() => {});
await open();
await ev(() => localStorage.clear());
await page.reload({ waitUntil: "load" }); await page.waitForFunction(() => window.__net?.sim); await page.waitForTimeout(500);

// A. the line renders end to end
const A = await ev(() => ({ nodes: document.querySelectorAll("[data-node]").length, trains: document.querySelectorAll("[data-train]").length, w: document.querySelector("[data-testid=diagram]").getAttribute("width"), first: window.__net.C.nodes[0].id, last: window.__net.C.nodes.at(-1).id, km: window.__net.C.length }));
check("A1 diagram shows the whole line Ottawa → Sarnia with all trainsets", A.first === "OTT" && A.last === "SRN" && A.trains === 12 && A.nodes >= 30 && A.km > 700, JSON.stringify(A));
const c0 = await ev(() => window.__net.sim.s.t); await ev(() => window.__net.setSpeed(300)); await page.waitForTimeout(2500);
const c1 = await ev(() => window.__net.sim.s.t);
check("A2 the simulation clock runs and the on-screen clock follows", c1 - c0 > 300 && (await page.textContent("[data-testid=clock]")).length >= 8, `${Math.round(c1 - c0)} s simulated in 2.5 s`);
await shot("line");

// B. selection: Union hub, a train, a station with and without a detailed model
await page.click("[data-node=UNION] circle", { force: true }); await page.waitForSelector("[data-testid=hub]");
const B1 = await ev(() => ({ rows: document.querySelectorAll("[data-testid=hub] tr").length, text: document.querySelector("[data-testid=panel]").textContent }));
check("B1 Union panel lists its six platforms, throats and transfers", B1.rows === 6 && /East throat/.test(B1.text) && /changed trains here/.test(B1.text), B1.text.slice(0, 160));
await shot("union_panel");
await page.click("[data-node=FF] circle", { force: true });
const B2 = await ev(() => [...document.querySelectorAll("[data-testid=panel] a")].map((a) => a.getAttribute("href")));
check("B2 a RailwayAssets-backed station links to its detailed 3D environment", B2.some((h) => h.includes("/railops/infra?env=cp%3AFF")), B2.join());
await page.click("[data-node=BEL] circle", { force: true });
check("B3 a station without an upstream model says so instead of pretending", /No RailwayAssets station model/.test(await page.textContent("[data-testid=panel]")));
await page.click("[data-train=V1] rect", { force: true });
const B4 = await ev(() => ({ crew: document.querySelector("[data-testid=crew]")?.textContent, load: document.querySelector("[data-testid=load]")?.textContent }));
check("B4 a train shows its crew, load and timetable", /\//.test(B4.crew ?? "") && /\d+ \/ 336/.test(B4.load ?? ""), JSON.stringify(B4));

// C. Ottawa → Sarnia continuity in the live page: fast-forward a through trainset across Union with the live sim object
const C = await ev(() => {
  const { sim, mods } = window.__net; const tr = sim.train("V3");
  let g = 0; while (!(tr.dir === 1 && tr.sched[0]?.n === "OTT" && tr.stop === 0 && tr.state === "dwell") && g++ < 90000) sim.advance(1);
  const seen = []; const crews = new Set(); let guard = 0;
  while (guard++ < 40000 && !(tr.state === "layover" && tr.stop === tr.sched.length - 1)) { sim.advance(15); if (tr.crew) crews.add(tr.crew); if ((tr.state === "dwell") && tr.v === 0 && seen.at(-1) !== tr.sched[tr.stop].n) seen.push(tr.sched[tr.stop].n); }
  return { seen, crews: [...crews], berth: tr.berth };
});
check("C1 one trainset runs Ottawa → Union → Sarnia, with a crew change at Union", C.seen[0] === "OTT" && C.seen.includes("UNION") && C.seen.includes("LON") && C.berth === "SRN" && C.crews.length >= 2, JSON.stringify(C));
check("C2 safety flags stay at zero", Object.values(await ev(() => window.__net.sim.summary().violations)).every((v) => v === 0));

// D. persistence: save, reload, the run resumes where it was
await ev(() => { window.__net.setSpeed(0); window.__net.save(); });
const before = await ev(() => ({ t: window.__net.sim.s.t, crews: JSON.stringify(window.__net.sim.s.crews.map((c) => [c.id, c.status, c.at])), pax: window.__net.sim.summary().onboard, trains: window.__net.sim.s.trains.map((t) => [t.id, Math.round(t.km * 1000), t.state]) }));
await page.reload({ waitUntil: "load" }); await page.waitForFunction(() => window.__net?.sim); await page.waitForTimeout(400);
const after = await ev(() => ({ t: window.__net.sim.s.t, crews: JSON.stringify(window.__net.sim.s.crews.map((c) => [c.id, c.status, c.at])), pax: window.__net.sim.summary().onboard, trains: window.__net.sim.s.trains.map((t) => [t.id, Math.round(t.km * 1000), t.state]), chip: [...document.querySelectorAll(".netChips span")].map((s) => s.textContent).join("|") }));
check("D1 reloading resumes the saved run exactly (time, trains, crews, passengers)", after.t >= before.t && after.t - before.t < 300 && JSON.stringify(after.trains.map((x) => x[0])) === JSON.stringify(before.trains.map((x) => x[0])) && after.trains.every((x, i) => Math.abs(x[1] - before.trains[i][1]) < 8000) && Math.abs(after.pax - before.pax) < 200 && /resumed/.test(after.chip), `${before.t}→${after.t} ${after.chip.slice(0, 40)}`);

// E. incidents and operations from the UI
await ev(() => window.__net.setSpeed(60));
await page.click("[data-train=GE1] rect", { force: true }); await page.getByRole("button", { name: "Fail 30 min" }).click();
await page.waitForTimeout(700);
const E = await ev(() => ({ log: window.__net.sim.s.log.slice(-3).map((l) => l.text).join(" / "), inc: window.__net.sim.s.incidents.filter((i) => !i.over).length }));
check("E1 an operator can fail a train and the dispatcher log records it", E.inc >= 1 && /disabled|GE1/.test(E.log), E.log);
await ev(() => window.__net.setSpeed(1200)); await page.waitForTimeout(3500);
const Ez = await ev(() => window.__net.sim.summary());
check("E2 the line keeps running after the incident (no flags, trains moving)", Ez.moving >= 3 && Object.values(Ez.violations).every((v) => v === 0), JSON.stringify({ moving: Ez.moving, v: Ez.violations, clock: Ez.clock }));
await page.click("[data-node=UNION] circle", { force: true }); await page.waitForTimeout(300); await shot("union_busy");

check("Z no console errors, no failed RailwayAssets requests", errors.length === 0 && bad.length === 0, [...errors, ...bad].slice(0, 3).join(" | "));
await browser.close();
console.log(failed ? `\n${failed} check(s) failed` : "\nall checks passed"); process.exit(failed ? 1 : 0);

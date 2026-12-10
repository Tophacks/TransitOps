// Direct driving through the real UI: open the yard panel, plan a move with "I'll drive", take the throttle, check the speed gauge follows the
// simulation, that the controller is held at the limit/end of authority, and that the move can be handed back and finishes.
//   BASE_URL=http://localhost:3100 node e2e/verify-shunter-cab.mjs [outDir]
import { mkdirSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
const require = createRequire(import.meta.url);
let playwright; try { playwright = require("playwright"); } catch { playwright = require(process.env.PLAYWRIGHT_MODULE ?? "/opt/node-tools/node_modules/playwright"); }
const BASE = process.env.BASE_URL ?? "http://localhost:3100", OUT = path.resolve(process.argv[2] ?? "shunter-cab");
mkdirSync(OUT, { recursive: true });
let failed = 0; const check = (n, ok, d = "") => { console.log(`${ok ? "PASS" : "FAIL"}  ${n}${d ? "  — " + d : ""}`); if (!ok) failed++; };
const browser = await playwright.chromium.launch({ args: ["--use-angle=swiftshader", "--enable-unsafe-swiftshader", "--ignore-gpu-blocklist"] });
const page = await browser.newPage({ viewport: { width: 1200, height: 800 } });
const errors = []; page.on("pageerror", (e) => errors.push(String(e).slice(0, 200)));
await page.goto(BASE + "/railops", { waitUntil: "load" });
await page.waitForFunction(() => window.__railops?.view?.tracks, null, { timeout: 240000 });
const ev = (f, a) => page.evaluate(f, a);

const setup = await ev(() => {
  const { world } = window.__railops, y = world.yardRec("go.willowbrook-rmf"), sh = world.shunting, f = world.nfleet;
  const stab = y.tracks.filter((t) => t.role === "stabling"), shunter = [...sh.shunters.values()].find((s) => s.yard === y.id);
  const free = stab.filter((t) => !sh.tracks.get(t.id).cuts.length && !world._yardOccupant(t.id, null) && t.id !== shunter?.track);
  const a = f.assemble("GC-CAB", y.id, { coaches: 6 }); if (!a.ok) return { err: a.reason };
  sh.standOn("GC-CAB", free[0].id); world.scale = 1; return { shunter: shunter?.id, to: free[1].id };
});
check("setup: consist standing in the yard, shunter present", !setup.err && !!setup.shunter, JSON.stringify(setup));

await page.getByRole("button", { name: "Maintenance & yards" }).click();
await page.getByRole("searchbox", { name: "Search yards" }).fill("Willowbrook");
await page.getByRole("button", { name: "Open" }).first().click();
await page.getByLabel("Move consist").selectOption("GC-CAB");
await page.getByLabel("To track").selectOption(setup.to);
await page.getByLabel("I'll drive").check();
await page.getByRole("button", { name: "Request move" }).click();
await page.getByRole("button", { name: /^Brake$/ }).waitFor({ timeout: 20000 }).catch(() => {});
let cab = page.getByLabel(/^Cab of /);
check("cab panel appears for a move planned as driven", await cab.count() === 1);
check("starts stationary with the brake held", await cab.getByRole("button", { name: "Brake" }).getAttribute("aria-pressed") === "true");

await cab.getByRole("button", { name: "100%" }).click();
await ev(() => { window.__railops.world.scale = 8; });
const spd = []; const limit = () => ev(() => { const s = window.__railops.world.shunting; const m = s.moves[0]; return m ? s.cab(m.id) : null; });
let sawWait = false, over = 0, clampSeen = false;
for (let i = 0; i < 80; i++) {
  await page.waitForTimeout(250); const c = await limit(); if (!c) break;
  if (c.waiting) sawWait = true; spd.push(c.kmh); if (c.kmh > c.limitKmh + 0.3) over++; if (c.clamped) clampSeen = true;
  if (c.kmh > 5) break;
}
check("throttle in the UI moves the real locomotive", Math.max(...spd) > 3, `peak ${Math.max(...spd).toFixed(1)} km/h`);
const shown = await cab.locator(".gauge b").innerText(); check("gauge shows a live speed", /\d/.test(shown), shown);
await page.screenshot({ path: path.join(OUT, "cab-driving.png") });
await page.getByRole("button", { name: "Brake" }).click();
for (let i = 0; i < 60; i++) { await page.waitForTimeout(250); const c = await limit(); if (c && c.v < 0.05) break; }
const st = await limit(); check("brake stops the locomotive", !st || st.v < 0.05, st ? `${st.kmh.toFixed(2)} km/h` : "move ended");
check("never above the limit while driven", over === 0, `${over} samples`);
await page.getByRole("button", { name: "Hand back to automatic" }).click();
const driven = await ev(() => { const s = window.__railops.world.shunting; return s.moves[0] ? s.moves[0].driver : "gone"; });
check("hand-back returns control to the automatic driver", driven === null || driven === "gone", String(driven));
await ev(() => { window.__railops.world.scale = 8; });
let done = false; for (let i = 0; i < 500 && !done; i++) { await page.waitForTimeout(500); done = await ev(() => !window.__railops.world.shunting.moves.length); }
check("the move finishes and the consist is on the destination track", done && await ev((t) => window.__railops.world.shunting._trackOf("GC-CAB") === t, setup.to), done ? "" : "timed out " + JSON.stringify(await ev(() => { const s = window.__railops.world.shunting; return s.moves[0] ? { i: s.moves[0].i, wait: s.moves[0].wait?.reasons } : null; })));
check("no page errors", errors.length === 0, errors.join(" | "));
await browser.close(); console.log(failed ? `${failed} FAILED` : "ALL PASSED"); process.exit(failed ? 1 : 0);

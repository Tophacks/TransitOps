// Production-build check of the security headers and Content-Security-Policy: every page loads, nothing is blocked by the CSP, WebGL + workers + WASM still work.
// BASE_URL=http://localhost:3100 node e2e/verify-security-headers.mjs
import { createRequire } from "node:module";
const require = createRequire(import.meta.url);
let playwright; try { playwright = require("playwright"); } catch { playwright = require(process.env.PLAYWRIGHT_MODULE ?? "/opt/node-tools/node_modules/playwright"); }
const BASE = process.env.BASE_URL ?? "http://localhost:3100";
let failed = 0; const check = (n, ok, d = "") => { console.log(`${ok ? "PASS" : "FAIL"}  ${n}${d ? "  — " + d : ""}`); if (!ok) failed++; };
const browser = await playwright.chromium.launch({ args: ["--use-angle=swiftshader", "--enable-unsafe-swiftshader", "--ignore-gpu-blocklist"] });
for (const [path, ready] of [["/railops?debug=1", () => window.__railops], ["/", () => document.body.innerText.length > 50], ["/transit", () => document.body.innerText.length > 50]]) {
  const page = await browser.newPage({ viewport: { width: 1200, height: 700 } });
  const csp = [], errors = [];
  page.on("console", (m) => { const t = m.text(); if (/Content Security Policy|Refused to/i.test(t)) csp.push(t.slice(0, 200)); else if (m.type() === "error" && !/favicon|Failed to load resource|net::ERR/.test(t)) errors.push(t.slice(0, 200)); });
  page.on("pageerror", (e) => errors.push(String(e).slice(0, 200)));
  page.on("response", (r) => { if (r.status() >= 400 && r.url().startsWith(BASE) && !/favicon/.test(r.url())) errors.push(`${r.status()} ${r.url()}`); });
  const res = await page.goto(BASE + path, { waitUntil: "load" });
  const h = res.headers();
  if (path.startsWith("/railops")) {
    for (const k of ["content-security-policy", "x-content-type-options", "x-frame-options", "referrer-policy", "permissions-policy", "cross-origin-opener-policy"]) check(`${path} header ${k}`, !!h[k]);
    check("no x-powered-by", !h["x-powered-by"]);
  }
  await page.waitForFunction(ready, null, { timeout: 240000 }).catch(() => {}); await page.waitForTimeout(2500);
  check(`${path} no CSP violations`, csp.length === 0, csp.join(" | "));
  check(`${path} no page errors`, errors.length === 0, errors.slice(0, 3).join(" | "));
  if (path.startsWith("/railops")) {
    const ok = await page.evaluate(() => { const { world } = window.__railops; return world.trains.size > 0 && world.t > 0; });
    check("/railops simulation + WebGL running under CSP", ok);
    check("/railops?debug handle only with ?debug=1", await page.evaluate(() => !!window.__railops));
  }
  await page.close();
}
const p2 = await browser.newPage(); await p2.goto(BASE + "/railops"); await p2.waitForTimeout(8000);
check("debug handle absent without ?debug=1 in production", await p2.evaluate(() => !window.__railops));
await browser.close(); console.log(failed ? `${failed} FAILED` : "all passed"); process.exit(failed ? 1 : 0);

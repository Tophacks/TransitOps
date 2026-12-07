// Run against the frontend with Playwright installed (or set PLAYWRIGHT_MODULE).
import assert from "node:assert/strict";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const { chromium } = require(process.env.PLAYWRIGHT_MODULE ?? "playwright");
const base = process.argv[2] ?? "http://localhost:3000";
const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH });

try {
  const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
  const link = name => page.getByRole("link", { name, exact: true });
  const button = name => page.getByRole("button", { name, exact: true });
  // Routing and the driving desk work independently of live basemap availability.
  await page.route("https://**/*", route =>
    new URL(route.request().url()).origin === new URL(base).origin ? route.continue() : route.abort());
  await page.goto(base);
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  await link("Open driving desk").click();
  await page.getByRole("slider", { name: "Throttle" }).press("End");
  await button("Start").click();
  await page.waitForFunction(() => parseFloat(document.querySelector("dd").textContent) > 1);
  await button("Pause").click();
  const instruments = page.locator(".railInstruments dd");
  const held = await instruments.allTextContents();
  await page.waitForTimeout(300); // covers three physics ticks
  assert.deepEqual(await instruments.allTextContents(), held);
  await page.getByRole("slider", { name: "Throttle" }).press("Home");
  await page.getByRole("slider", { name: "Service brake" }).press("End");
  await button("Resume").click();
  await page.waitForFunction(() => parseFloat(document.querySelector("dd").textContent) === 0);
  await button("Reset exercise").click();
  assert.deepEqual(await instruments.allTextContents(), ["0.0 km/h", "0.0 m", "1000.0 m", "0.0 s"]);
  await link("← Environments").click();
  await link("Live GPS map").click();
  assert.equal(await button("Live GPS").getAttribute("aria-pressed"), "true");
  await page.goto(new URL("/?e2e=1&fixed=1", base).href);
  const legacy = new URL(page.url());
  assert.equal(legacy.pathname, "/grt/live");
  assert.equal(legacy.searchParams.get("fixed"), "1");
  assert.equal(legacy.searchParams.get("e2e"), "1");
  await link("Environments").click();
  await link("GRT simulation").click();
  assert.equal(await button("Simulation").getAttribute("aria-pressed"), "true");
  await button("Schematic").click();
  assert.equal(await button("Schematic").getAttribute("aria-pressed"), "true");
  await link("Environments").click();
  await link("Open driving desk").waitFor();
  console.log("Passed mobile environment navigation, GRT modes, legacy redirect and Venture controls.");
} finally {
  await browser.close();
}

import assert from "node:assert/strict";
import { test } from "node:test";
import { strToU8, unzipSync, zipSync } from "fflate";
import { FEED_LIMITS, FeedLimitError, rowGuard, zipGuard } from "../lib/grt/schedule.ts";
import { rateLimit } from "../lib/rateLimit.ts";

test("archive bombs are refused before they are inflated", () => {
  const bomb = zipSync({ "stop_times.txt": new Uint8Array(30 * 1024 * 1024) });   // 30 MB of zeros compresses ~1000:1
  assert.ok(bomb.byteLength * FEED_LIMITS.maxRatio < 30 * 1024 * 1024, "fixture must exceed the ratio");
  assert.throws(() => unzipSync(bomb, { filter: zipGuard(["stop_times.txt"], bomb.byteLength) }), FeedLimitError);
  const fine = zipSync({ "routes.txt": strToU8("route_id,route_short_name\nr,1\n") });
  assert.equal(Object.keys(unzipSync(fine, { filter: zipGuard(["routes.txt"], fine.byteLength) })).length, 1);
  assert.equal(Object.keys(unzipSync(zipSync({ "evil.txt": strToU8("x"), "routes.txt": strToU8("a") }), { filter: zipGuard(["routes.txt"], 1000) })).join(), "routes.txt");
});

test("row counts are bounded", () => {
  const g = rowGuard("routes.txt");
  for (let i = 0; i < FEED_LIMITS.rows["routes.txt"]; i++) g();
  assert.throws(g, FeedLimitError);
});

test("route handlers rate-limit per client with bounded state", async () => {
  const req = (ip) => new Request("http://x/feeds", { headers: { "x-real-ip": ip } });
  for (let i = 0; i < 3; i++) assert.equal(rateLimit(req("9.9.9.9"), "t", 3), null);
  const r = rateLimit(req("9.9.9.9"), "t", 3);
  assert.equal(r.status, 429); assert.ok(Number(r.headers.get("retry-after")) > 0);
  assert.equal(rateLimit(req("8.8.8.8"), "t", 3), null);                         // another client is unaffected
});

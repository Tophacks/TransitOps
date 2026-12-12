import test from "node:test";
import assert from "node:assert/strict";
import { Recorder, pickMime, fileName, qualityById, estimateBytes, fmtBytes, fmtDuration, QUALITY, HARD_MAX_SECONDS } from "../../lib/railops/view/capture.js";

// A fake clock: intervals are driven by hand.
function clock() {
  let t = 0, id = 0; const iv = new Map();
  return {
    now: () => t, setInterval: (f, ms) => { iv.set(++id, { f, ms, next: t + ms }); return id; }, clearInterval: (i) => iv.delete(i),
    setTimeout: () => 0, clearTimeout: () => {},
    advance(ms) { const end = t + ms; for (;;) { let best = null; for (const [i, v] of iv) if (v.next <= end && (!best || v.next < best[1].next)) best = [i, v]; if (!best) break; t = best[1].next; best[1].next += best[1].ms; best[1].f(); } t = end; },
    active: () => iv.size,
  };
}
const fakeView = (o = {}) => ({ started: [], ok: o.ok ?? true, ext: o.ext ?? "webm", bytes: 0,
  startRecording(p) { this.started.push(p); return this.ok ? { ok: true, ext: this.ext } : { ok: false, reason: "no video here" }; },
  async stopRecording() { return o.empty ? new Blob([]) : new Blob([new Uint8Array(2048)]); }, recordingBytes() { return this.bytes; } });

test("pickMime prefers vp9 WebM, falls back to MP4 (Safari), and null when nothing works", () => {
  assert.deepEqual(pickMime(() => true), { type: "video/webm;codecs=vp9", ext: "webm" });
  assert.deepEqual(pickMime((t) => t.startsWith("video/mp4")), { type: "video/mp4;codecs=avc1", ext: "mp4" });
  assert.equal(pickMime(() => false), null);
  assert.equal(pickMime(() => { throw new Error("x"); }), null);
});
test("quality presets and unknown ids", () => {
  assert.equal(qualityById("high").fps, 60); assert.equal(qualityById("nope").id, "standard");
  assert.ok(QUALITY.every((q) => q.fps > 0 && q.bitsPerSecond > 0));
  assert.equal(estimateBytes(8e6, 10), 10e6); assert.match(fmtBytes(10e6), /MB/); assert.equal(fmtDuration(75), "1:15");
});
test("file names are unique per take, safe and carry the right extension", () => {
  const d = new Date(2026, 0, 5, 7, 8, 9);
  assert.equal(fileName({ kind: "clip", scenario: "Waterloo / ION!", simClock: "07:45", ext: "mp4", date: d }), "railops-waterloo-ion-0745-20260105-070809.mp4");
  assert.equal(fileName({ date: d }), "railops-20260105-070809.webm");
  assert.ok(!/[^\w.-]/.test(fileName({ scenario: "../../etc", ext: "we/bm", date: d })));
});
test("recording: starts at the preset, reports progress, saves with the extension the browser chose", async () => {
  const c = clock(), v = fakeView({ ext: "mp4" }), ticks = []; let done;
  const r = new Recorder({ view: v, ...c });
  assert.deepEqual(r.begin({ quality: "high", maxSeconds: 0, onTick: (s) => ticks.push(s.state), onDone: (d) => (done = d) }), { ok: true });
  assert.deepEqual(v.started, [{ fps: 60, bitsPerSecond: 16e6 }]);
  v.bytes = 5000; c.advance(3000);
  assert.deepEqual([r.stats().state, Math.round(r.stats().seconds), r.stats().bytes], ["recording", 3, 5000]);
  const out = await r.stop(); assert.equal(out.ext, "mp4"); assert.equal(done.ext, "mp4"); assert.equal(done.auto, false);
  assert.equal(r.stats().state, "idle"); assert.equal(c.active(), 0, "no timer left running");
});
test("a second recording cannot start while one runs", () => {
  const c = clock(), r = new Recorder({ view: fakeView(), ...c });
  r.begin({}); assert.equal(r.begin({}).ok, false);
});
test("countdown: shows 3..1, then records; cancelling during the countdown records nothing", async () => {
  const c = clock(), v = fakeView(); const counts = [];
  const r = new Recorder({ view: v, ...c });
  r.begin({ countdown: 3, onTick: (s) => counts.push(`${s.state}${s.count}`) });
  assert.equal(r.stats().state, "countdown"); assert.equal(v.started.length, 0);
  c.advance(1000); assert.equal(r.stats().count, 2);
  c.advance(2000); assert.equal(r.stats().state, "recording"); assert.equal(v.started.length, 1);
  await r.stop();
  const v2 = fakeView(), r2 = new Recorder({ view: v2, ...c }); r2.begin({ countdown: 5 }); c.advance(2000);
  assert.equal(await r2.stop(), null); assert.equal(v2.started.length, 0); assert.equal(r2.stats().state, "idle"); assert.equal(c.active(), 0);
});
test("automatic stop at the chosen time, and never past the hard maximum", async () => {
  const c = clock(), r = new Recorder({ view: fakeView(), ...c }); let done;
  r.begin({ maxSeconds: 30, onDone: (d) => (done = d) }); c.advance(31000); await Promise.resolve(); await Promise.resolve();
  assert.ok(done && done.auto === true && done.seconds >= 30); assert.equal(r.stats().state, "idle");
  const r2 = new Recorder({ view: fakeView(), ...c }); r2.begin({ maxSeconds: 0 }); assert.equal(r2.stats().maxSeconds, HARD_MAX_SECONDS);
  const r3 = new Recorder({ view: fakeView(), ...c }); r3.begin({ maxSeconds: 99999 }); assert.equal(r3.stats().maxSeconds, HARD_MAX_SECONDS);
});
test("unsupported browser: a clear reason, no timers, state back to idle", () => {
  const c = clock(), r = new Recorder({ view: fakeView({ ok: false }), ...c }); let done;
  const res = r.begin({ onDone: (d) => (done = d) });
  assert.equal(res.ok, false); assert.equal(r.stats().state, "idle"); assert.equal(c.active(), 0); assert.match(done.error, /no video here/);
});
test("an empty clip is reported as an error and saves nothing", async () => {
  const c = clock(), r = new Recorder({ view: fakeView({ empty: true }), ...c }); let done;
  r.begin({ onDone: (d) => (done = d) }); c.advance(1000);
  assert.equal(await r.stop(), null); assert.match(done.error, /empty/);
});

// Capture helpers: recording presets, container choice, file names, size estimates, and a small controller that runs a recording
// (optional countdown, elapsed time, automatic stop) over any object with startRecording() / stopRecording(). Pure: no DOM, runs under node.
//
// Why a controller: the interface is hidden while filming, so the person must always be able to see that a clip is running and stop it
// (the recording pill in app/railops/Capture.tsx reads `stats()`); and a forgotten recording must not grow without bound (`maxSeconds`).

/** Quality presets. `bitsPerSecond` is the target video bitrate; the browser may use less. */
export const QUALITY = [
  { id: "draft", label: "Draft", fps: 24, bitsPerSecond: 4e6, note: "small file, for a quick look" },
  { id: "standard", label: "Standard", fps: 30, bitsPerSecond: 8e6, note: "good for sharing" },
  { id: "high", label: "High", fps: 60, bitsPerSecond: 16e6, note: "smooth motion; needs a fast device" },
];
export const DEFAULT_QUALITY = "standard";
/** Automatic stop choices in seconds (0 = until stopped). Always bounded by HARD_MAX_SECONDS. */
export const AUTO_STOP = [[0, "Until I stop it"], [30, "30 seconds"], [60, "1 minute"], [180, "3 minutes"], [600, "10 minutes"]];
export const HARD_MAX_SECONDS = 1800;
export const COUNTDOWN = [[0, "Off"], [3, "3 s"], [5, "5 s"]];

const CANDIDATES = [
  ["video/webm;codecs=vp9", "webm"], ["video/webm;codecs=vp8", "webm"], ["video/webm", "webm"],
  ["video/mp4;codecs=avc1", "mp4"], ["video/mp4", "mp4"],
];
/** Best supported container / codec for `isTypeSupported`, or null. Safari records MP4 only, so MP4 is the fallback. */
export function pickMime(isTypeSupported) {
  for (const [type, ext] of CANDIDATES) { try { if (isTypeSupported(type)) return { type, ext }; } catch { /* a throwing probe means unsupported */ } }
  return null;
}
export const qualityById = (id) => QUALITY.find((q) => q.id === id) ?? QUALITY.find((q) => q.id === DEFAULT_QUALITY);

/** `railops-<scenario>-<HHMM>-<yyyymmdd-hhmmss>.<ext>`: unique per take, sorts by time, safe on every file system. */
export function fileName({ kind = "clip", scenario = "", simClock = "", ext = "webm", date = new Date() } = {}) {
  const slug = String(scenario).toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 32);
  const p = (n, w = 2) => String(n).padStart(w, "0"), d = date;
  const stamp = `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`;
  const sim = String(simClock).replace(/[^0-9]/g, "").slice(0, 4);
  return ["railops", kind === "clip" ? null : kind, slug || null, sim || null, stamp].filter(Boolean).join("-") + "." + ext.replace(/[^a-z0-9]/gi, "");
}
export const estimateBytes = (bitsPerSecond, seconds) => Math.round((bitsPerSecond * seconds) / 8);
export function fmtBytes(n) { if (!(n >= 0)) return "-"; if (n < 1024) return `${n} B`; if (n < 1048576) return `${(n / 1024).toFixed(0)} KB`; return `${(n / 1048576).toFixed(n < 10485760 ? 1 : 0)} MB`; }
export function fmtDuration(s) { s = Math.max(0, Math.floor(s)); const m = Math.floor(s / 60); return `${m}:${String(s % 60).padStart(2, "0")}`; }

/**
 * Runs one recording at a time.
 *   const c = new Recorder({ view, now, setTimeout, clearTimeout, setInterval, clearInterval });
 *   c.begin({ quality, countdown, maxSeconds, onTick, onDone })  ->  { ok } | { ok: false, reason }
 *   c.stop()  ->  Promise<{ blob, seconds, bytes, ext } | null>
 *   c.stats() ->  { state: "idle" | "countdown" | "recording", count, seconds, bytes, maxSeconds }
 * `view.startRecording({ fps, bitsPerSecond })` returns { ok, ext?, reason? }; `view.stopRecording()` resolves to a Blob or null;
 * `view.recordingBytes?.()` (optional) reports bytes captured so far.
 */
export class Recorder {
  constructor({ view, now = () => Date.now(), setTimeout: st = globalThis.setTimeout, clearTimeout: ct = globalThis.clearTimeout, setInterval: si = globalThis.setInterval, clearInterval: ci = globalThis.clearInterval } = {}) {
    Object.assign(this, { view, now, st, ct, si, ci }); this.state = "idle"; this.count = 0; this.t0 = 0; this.max = 0; this.timer = null; this.opts = null; this.ext = "webm";
  }
  begin(o = {}) {
    if (this.state !== "idle") return { ok: false, reason: "already recording" };
    const q = qualityById(o.quality), max = Math.min(HARD_MAX_SECONDS, o.maxSeconds > 0 ? o.maxSeconds : HARD_MAX_SECONDS);
    this.opts = { ...o, q }; this.max = max; this.ext = "webm";
    const go = () => {
      const r = this.view.startRecording({ fps: q.fps, bitsPerSecond: q.bitsPerSecond });
      if (!r?.ok) { this._clear(); this.state = "idle"; o.onDone?.({ error: r?.reason ?? "could not start recording" }); return; }
      this.ext = r.ext ?? "webm"; this.state = "recording"; this.t0 = this.now(); this._tick();
      this.timer = this.si(() => { this._tick(); if (this.stats().seconds >= this.max) this.stop(true); }, 250);
    };
    const n = Math.max(0, Math.min(10, Math.round(o.countdown ?? 0)));
    if (!n) { go(); return this.state === "recording" ? { ok: true } : { ok: false, reason: "could not start recording" }; }
    this.state = "countdown"; this.count = n; this._tick();
    this.timer = this.si(() => { this.count--; this._tick(); if (this.count <= 0) { this._clear(); go(); } }, 1000);
    return { ok: true };
  }
  _clear() { if (this.timer != null) { this.ci(this.timer); this.timer = null; } }
  _tick() { this.opts?.onTick?.(this.stats()); }
  cancelCountdown() { if (this.state !== "countdown") return false; this._clear(); this.state = "idle"; this.count = 0; this._tick(); return true; }
  async stop(auto = false) {
    if (this.state === "countdown") { this.cancelCountdown(); return null; }
    if (this.state !== "recording") return null;
    const seconds = this.stats().seconds; this._clear(); this.state = "idle";
    let blob = null; try { blob = await this.view.stopRecording(); } catch { blob = null; }
    const out = blob && blob.size > 0 ? { blob, seconds, bytes: blob.size, ext: this.ext, auto } : null;
    this._tick(); this.opts?.onDone?.(out ? { ...out } : { error: "the clip was empty; nothing was saved" }); return out;
  }
  stats() {
    const seconds = this.state === "recording" ? Math.max(0, (this.now() - this.t0) / 1000) : 0;
    return { state: this.state, count: this.count, seconds, bytes: this.state === "recording" ? this.view.recordingBytes?.() ?? 0 : 0, maxSeconds: this.max };
  }
}

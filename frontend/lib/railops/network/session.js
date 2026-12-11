// Sessions and checkpoints. A running simulation is described by (preset, the actions taken on it, the clock). A checkpoint stores exactly
// that, never vehicle positions: restoring REBUILDS the world from the vendored data, replays the recorded actions at their recorded
// times and runs the ordinary physics up to the checkpoint clock. Every vehicle is therefore placed by the simulation itself, on track,
// under the interlocking - an invalid or unsafe placement cannot be expressed. A digest of the live trains stored with the checkpoint is
// compared after the replay; if the rebuilt state does not match, the restore is REFUSED and the running simulation is left alone.
//   journaled actions: service-plan changes, queued operations commands (and cancellations), departure holds and radio answers.
//   not journaled (so a checkpoint taken after them fails verification instead of silently differing): signal / switch / door / equipment actions.
import { NetWorld } from "./world.js";
import { buildMainLine } from "./places.js";
import { presetSetup } from "./presets.js";

export const CHECKPOINT_FORMAT = "railops-checkpoint", CHECKPOINT_VERSION = 1, MAX_CHECKPOINT_BYTES = 400 * 1024;
const ID = /^[\w.:-]{1,64}$/;

/** Record the actions that change the simulation, as they succeed. Idempotent. */
export function attachJournal(world) {
  if (world._journal) return world._journal;
  const J = (world._journal = []), rec = (e) => J.push({ t: Math.round(world.t * 10) / 10, ...e });
  const wrap = (obj, name, make) => { const o = obj?.[name]; if (typeof o !== "function") return; obj[name] = function (...a) { const r = o.apply(this, a); try { make(a, r); } catch { /* journaling never breaks an action */ } return r; }; };
  wrap(world, "applyLines", (a, r) => { if (r?.ok !== false) rec({ k: "lines", lines: JSON.parse(JSON.stringify(a[0])) }); });
  wrap(world, "scheduleCommand", (a, r) => { if (r?.ok) rec({ k: "cmd", train: a[0], cmd: a[1], args: a[2] ?? {}, when: a[3] ?? { mode: "now" } }); });
  wrap(world, "cancelCommand", (a, r) => { if (r?.ok) rec({ k: "cancel", id: a[0] }); });
  { const run = world._runCommand; if (typeof run === "function") world._runCommand = function (...a) { world._internal = (world._internal ?? 0) + 1; try { return run.apply(this, a); } finally { world._internal--; } }; }   // a queued command's own hold is replayed by the command, not as a second action
  wrap(world, "holdDeparture", (a, r) => { if (r?.ok !== false && !world._internal) rec({ k: "hold", train: a[0], on: a[1] ?? true, reason: a[2] ?? "held by control" }); });
  if (world.comms) wrap(world.comms, "answer", (a, r) => { if (r?.ok !== false) rec({ k: "answer", id: a[0], option: a[1], by: a[2] ?? "controller" }); });
  return J;
}

/** FNV-1a over what is observable about every live train: identity, stage and position to 10 cm. */
export function stateDigest(world) {
  let h = 0x811c9dc5; const feed = (s) => { for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 0x01000193) >>> 0; } };
  for (const tr of [...world.trains.values()].filter((t) => t.phase !== "gone").sort((a, b) => (a.id < b.id ? -1 : 1))) feed(`${tr.id}|${tr.stage}|${Math.round((tr.s ?? 0) * 10)};`);
  feed(`t${Math.round(world.t)}`);
  return h.toString(16).padStart(8, "0");
}

/** A freshly built world for a preset (not yet advanced; the plan is applied at t = 0 and journaled). */
export function buildWorld(data, presetId = null, { seed = 7, apply = true } = {}) {
  const setup = presetId ? presetSetup(presetId) : null; if (presetId && !setup) throw new Error(`unknown scenario ${presetId}`);
  const { RA, D, N, S, Y } = data;
  const world = new NetWorld({ RA, D, N, S, Y, seed, ...(setup?.worldOptions ?? {}) });
  world.net.line = buildMainLine(world.net, world.order, world.cps);
  world.assignShunters();
  attachJournal(world);
  if (setup?.lines && apply) world.applyLines(setup.lines);
  return { world, setup };
}

const nextTick = () => new Promise((r) => setTimeout(r, 0));
/** Advance a world to clock `t` in slices (yielding between them so a browser stays responsive), applying journal entries at their times. */
export async function advanceTo(world, t, { journal = [], slice = 300, onProgress = null, yieldFn = nextTick } = {}) {
  const todo = journal.slice().sort((a, b) => a.t - b.t), start = world.t; let i = 0, lastY = performance.now();
  world._replaying = { at: world.t };
  try {
    while (world.t < t - 1e-6) {
      while (i < todo.length && todo[i].t <= world.t + 1e-6) { applyEntry(world, todo[i++]); }
      const limit = i < todo.length ? Math.min(t, todo[i].t) : t, n = Math.max(1, Math.min(Math.round(slice / world.dt), Math.ceil((limit - world.t) / world.dt - 1e-9)));
      for (let k = 0; k < n && world.t < limit - 1e-6; k++) world.substep();
      if (onProgress && performance.now() - lastY > 40) { onProgress(Math.min(1, (world.t - start) / Math.max(1, t - start))); await yieldFn(); lastY = performance.now(); }
    }
    while (i < todo.length && todo[i].t <= t + 1e-6) applyEntry(world, todo[i++]);
  } finally { world._replaying = null; }
  return world;
}
function applyEntry(w, e) {
  switch (e.k) {
    case "lines": return w.applyLines(e.lines);
    case "cmd": return w.scheduleCommand(e.train, e.cmd, e.args, e.when);
    case "cancel": return w.cancelCommand(e.id);
    case "hold": return w.holdDeparture(e.train, e.on, e.reason);
    case "answer": return w.comms?.answer?.(e.id, e.option, e.by);
    default: return null;
  }
}

/** Take a checkpoint of a running world. `view` is presentation only. */
export function makeCheckpoint(world, { name = "", preset = null, seed = 7, view = null } = {}) {
  const j = world._journal ?? [];
  return { format: CHECKPOINT_FORMAT, version: CHECKPOINT_VERSION, name: String(name || "Checkpoint").replace(/[^\w .,'()&+-]/g, "").slice(0, 60) || "Checkpoint", savedAt: new Date().toISOString(), preset, seed, t: Math.round(world.t * 10) / 10, digest: stateDigest(world), journal: j.map((e) => JSON.parse(JSON.stringify(e))), view: view ?? null };
}

/** Validate a checkpoint document (object or JSON text). Never throws; unknown fields are dropped. */
export function validateCheckpoint(input) {
  const errors = []; let c = input;
  if (typeof input === "string") { if (input.length > MAX_CHECKPOINT_BYTES) return { ok: false, errors: ["file is too large for a checkpoint"] }; try { c = JSON.parse(input); } catch { return { ok: false, errors: ["not valid JSON"] }; } }
  if (!c || typeof c !== "object" || Array.isArray(c)) return { ok: false, errors: ["a checkpoint is a JSON object"] };
  if (c.format !== CHECKPOINT_FORMAT) errors.push(`format must be "${CHECKPOINT_FORMAT}"`);
  if (c.version !== CHECKPOINT_VERSION) errors.push(`unsupported checkpoint version ${c.version}`);
  if (c.preset != null && !(typeof c.preset === "string" && presetSetup(c.preset))) errors.push("unknown scenario");
  if (!Number.isFinite(c.t) || c.t < 0 || c.t > 7 * 86400) errors.push("clock out of range");
  if (!Number.isFinite(c.seed) || c.seed < 0 || c.seed > 1e9) errors.push("bad seed");
  if (typeof c.digest !== "string" || !/^[0-9a-f]{8}$/.test(c.digest)) errors.push("missing state digest");
  if (!Array.isArray(c.journal) || c.journal.length > 500) errors.push("action list missing or too long");
  const journal = [];
  for (const e of Array.isArray(c.journal) ? c.journal : []) {
    if (!e || !Number.isFinite(e.t) || e.t < 0 || e.t > c.t + 1e-6) { errors.push("an action has a bad time"); continue; }
    if (e.k === "lines" && Array.isArray(e.lines) && e.lines.length <= 12) journal.push({ t: e.t, k: "lines", lines: e.lines });
    else if (e.k === "cmd" && ID.test(String(e.train)) && ID.test(String(e.cmd))) journal.push({ t: e.t, k: "cmd", train: e.train, cmd: e.cmd, args: e.args && typeof e.args === "object" ? e.args : {}, when: e.when && typeof e.when === "object" ? e.when : { mode: "now" } });
    else if (e.k === "cancel" && ID.test(String(e.id))) journal.push({ t: e.t, k: "cancel", id: e.id });
    else if (e.k === "hold" && ID.test(String(e.train))) journal.push({ t: e.t, k: "hold", train: e.train, on: e.on !== false, reason: String(e.reason ?? "held by control").slice(0, 80) });
    else if (e.k === "answer" && ID.test(String(e.id)) && ID.test(String(e.option))) journal.push({ t: e.t, k: "answer", id: e.id, option: e.option, by: "controller" });
    else errors.push("an action is not understood");
  }
  if (errors.length) return { ok: false, errors };
  const name = typeof c.name === "string" ? c.name.replace(/[^\w .,'()&+-]/g, "").trim().slice(0, 60) : "";
  return { ok: true, errors: [], checkpoint: { format: CHECKPOINT_FORMAT, version: CHECKPOINT_VERSION, name: name || "Checkpoint", savedAt: typeof c.savedAt === "string" ? c.savedAt.slice(0, 40) : "", preset: c.preset ?? null, seed: c.seed, t: c.t, digest: c.digest, journal, view: c.view && typeof c.view === "object" ? { mode: String(c.view.mode ?? "free").slice(0, 12), focus: typeof c.view.focus === "string" ? c.view.focus.slice(0, 64) : null } : null } };
}

/** Rebuild a world from a checkpoint. Returns { ok, world } or { ok:false, reason } - the digest must match or nothing is returned. */
export async function restoreCheckpoint(data, input, { onProgress = null, yieldFn } = {}) {
  const v = validateCheckpoint(input); if (!v.ok) return { ok: false, reason: v.errors[0], errors: v.errors };
  const c = v.checkpoint; let world;
  try {
    ({ world } = buildWorld(data, c.preset, { seed: c.seed, apply: false })); world._journal.length = 0;     // the preset's plan and every later action come from the journal and are re-recorded as they are applied
    await advanceTo(world, c.t, { journal: c.journal, onProgress, yieldFn });
  } catch (e) { return { ok: false, reason: `could not rebuild the simulation: ${String(e?.message ?? e).slice(0, 120)}` }; }
  const d = stateDigest(world);
  if (d !== c.digest) return { ok: false, reason: "the saved state does not reproduce on this version of the simulation, so it was not restored", digest: d, expected: c.digest };
  return { ok: true, world, checkpoint: c };
}

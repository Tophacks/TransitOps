// Scenario saving / loading and the validation every externally supplied plan goes through (a file the user loads, a value restored from the browser's
// storage, a line edited in the panel). A scenario is the PLAN and the operator's intentions, not a frozen picture of the world:
//   * the service lines (stops, express / all-stop, frequencies, turnarounds, stock),
//   * commands still waiting to run (by train id, command, arguments, clock time),
//   * the camera and graphics preferences.
// Loading it applies the lines to the RUNNING world with `applyLines` (future trips replaced, nothing restarted, no stock created) and queues the commands.
// Train positions are not saved: the simulation is deterministic from its plan, and a snapshot of positions would let a file place trains anywhere.
import { STOCK, DEFAULT_LINES, parseHM } from "./lines.js";
import { STOPS, stopByKey } from "./services.js";
import { COMMANDS } from "./opscmd.js";

export const FORMAT = "railops-scenario", VERSION = 1, MAX_BYTES = 200 * 1024;
const HHMM = /^([01]?\d|2[0-3]):[0-5]\d$/, ID = /^[A-Za-z0-9_.:-]{1,48}$/, COLOR = /^#[0-9a-fA-F]{6}$/;
const num = (v, lo, hi, dflt) => { const n = Number(v); return Number.isFinite(n) ? Math.min(hi, Math.max(lo, n)) : dflt; };
const int = (v, lo, hi, dflt) => Math.round(num(v, lo, hi, dflt));

/** Validate and sanitise one line definition. Returns { ok, errors, line } — `line` contains only known fields within bounds. */
export function validateLine(raw, { known = DEFAULT_LINES } = {}) {
  const e = [], l = raw && typeof raw === "object" && !Array.isArray(raw) ? raw : null;
  if (!l) return { ok: false, errors: ["a line must be an object"], line: null };
  const base = known.find((k) => k.id === l.id) ?? null;
  if (typeof l.id !== "string" || !ID.test(l.id)) e.push("id must be 1–48 letters, digits, - _ . :");
  if (typeof l.code !== "string" || !/^[A-Z0-9]{1,4}$/.test(l.code)) e.push("code must be 1–4 capital letters or digits");
  if (typeof l.name !== "string" || !l.name.trim() || l.name.length > 80) e.push("name must be 1–80 characters");
  if (!["via", "go"].includes(l.service)) e.push("service must be via or go");
  if (!STOCK[l.stock]) e.push(`stock must be one of ${Object.keys(STOCK).join(", ")}`); else if (STOCK[l.stock].operator !== l.service) e.push("stock does not belong to that service");
  for (const k of ["origin", "dest"]) if (!stopByKey[l[k]]) e.push(`${k} is not a stop of the network`);
  if (l.origin === l.dest) e.push("origin and destination must differ");
  if (!Array.isArray(l.skip ?? []) || (l.skip ?? []).length > STOPS.length || (l.skip ?? []).some((k) => !stopByKey[k])) e.push("skip must list known stops");
  if (l.origin && (l.skip ?? []).includes?.(l.origin) || (l.skip ?? []).includes?.(l.dest)) e.push("a line cannot skip its own terminals");
  if (!["all-stop", "express"].includes(l.pattern ?? "all-stop")) e.push("pattern must be all-stop or express");
  if (!["times", "frequency"].includes(l.mode)) e.push("mode must be times or frequency");
  if (l.mode === "times") { if (!Array.isArray(l.times) || l.times.length > 48 || l.times.some((t) => !HHMM.test(String(t)))) e.push("times must be up to 48 entries as HH:MM"); }
  if (l.mode === "frequency") {
    if (!Array.isArray(l.periods) || !l.periods.length || l.periods.length > 8) e.push("frequency needs 1–8 periods");
    else for (const p of l.periods) { if (!HHMM.test(String(p?.from)) || !HHMM.test(String(p?.to))) e.push("a period needs from / to as HH:MM"); else if (parseHM(p.to) < parseHM(p.from)) e.push("a period must not end before it starts"); if (!(Number(p?.headwayMin) >= 10 && Number(p.headwayMin) <= 600)) e.push("headway must be 10–600 minutes"); }
  }
  if (e.length) return { ok: false, errors: e, line: null };
  const line = {
    id: l.id, code: l.code, name: l.name.trim(), color: COLOR.test(l.color ?? "") ? l.color : (base?.color ?? "#888888"), service: l.service, stock: l.stock, origin: l.origin, dest: l.dest,
    skip: [...new Set(l.skip ?? [])], pattern: l.pattern ?? "all-stop", mode: l.mode,
    times: l.mode === "times" ? l.times.map(String) : (l.times ?? []).filter((t) => HHMM.test(String(t))).slice(0, 48).map(String),
    returnOffsetMin: int(l.returnOffsetMin, 0, 600, base?.returnOffsetMin ?? 20),
    periods: (l.periods ?? []).slice(0, 8).filter((p) => HHMM.test(String(p?.from)) && HHMM.test(String(p?.to))).map((p) => ({ name: String(p.name ?? "").slice(0, 30), from: p.from, to: p.to, headwayMin: int(p.headwayMin, 10, 600, 60) })),
    dwellS: int(l.dwellS, 20, 900, base?.dwellS ?? 120), turnaroundMin: int(l.turnaroundMin, 5, 90, base?.turnaroundMin ?? 25),
    platformPrefs: {}, runningTrack: null, maintenanceYard: typeof l.maintenanceYard === "string" && ID.test(l.maintenanceYard) ? l.maintenanceYard : (base?.maintenanceYard ?? null),
    numberBase: int(l.numberBase, 0, 99999, base?.numberBase ?? 100), returnBase: int(l.returnBase, 0, 99999, base?.returnBase ?? 200), enabled: l.enabled !== false,
  };
  if (line.mode === "frequency" && !line.times.length) line.times = [];
  return { ok: true, errors: [], line };
}

/** Validate a whole scenario document (object or JSON text). Never throws. */
export function validateScenario(input) {
  const errors = [];
  let sc = input;
  if (typeof input === "string") { if (input.length > MAX_BYTES) return { ok: false, errors: ["file is too large for a scenario"], scenario: null }; try { sc = JSON.parse(input); } catch { return { ok: false, errors: ["not valid JSON"], scenario: null }; } }
  if (!sc || typeof sc !== "object" || Array.isArray(sc)) return { ok: false, errors: ["a scenario is a JSON object"], scenario: null };
  if (sc.format !== FORMAT) errors.push(`format must be "${FORMAT}"`);
  if (sc.version !== VERSION) errors.push(`unsupported scenario version ${sc.version}`);
  if (!Array.isArray(sc.lines) || sc.lines.length < 1 || sc.lines.length > 12) errors.push("a scenario needs 1–12 lines");
  const lines = [], seen = new Set();
  (Array.isArray(sc.lines) ? sc.lines : []).forEach((raw, i) => { const r = validateLine(raw); if (!r.ok) errors.push(`line ${i + 1}${raw?.id ? ` (${raw.id})` : ""}: ${r.errors.join("; ")}`); else if (seen.has(r.line.id)) errors.push(`duplicate line id ${r.line.id}`); else { seen.add(r.line.id); lines.push(r.line); } });
  const codes = lines.map((l) => l.code); if (new Set(codes).size !== codes.length) errors.push("line codes must be unique");
  const commands = [];
  for (const c of Array.isArray(sc.commands) ? sc.commands.slice(0, 100) : []) {
    if (!c || typeof c.train !== "string" || !ID.test(c.train) || !COMMANDS[c.cmd] || !Number.isFinite(Number(c.at))) { errors.push("a queued command is malformed"); continue; }
    const args = {}; if (typeof c.args?.cp === "string" && ID.test(c.args.cp)) args.cp = c.args.cp; if (typeof c.args?.yard === "string" && ID.test(c.args.yard)) args.yard = c.args.yard; if (typeof c.args?.lineId === "string" && ID.test(c.args.lineId)) args.lineId = c.args.lineId; if (c.args?.heavy) args.heavy = true;
    commands.push({ train: c.train, cmd: c.cmd, args, at: num(c.at, 0, 7 * 86400, 0) });
  }
  const view = { mode: ["free", "overhead", "platform", "cab"].includes(sc.view?.mode) ? sc.view.mode : "free", quality: ["auto", "high", "medium", "low", "minimal"].includes(sc.view?.quality) ? sc.view.quality : "auto", focus: typeof sc.view?.focus === "string" && ID.test(sc.view.focus) ? sc.view.focus : null };
  const name = typeof sc.name === "string" ? sc.name.replace(/[^\w .,'()&+-]/g, "").trim().slice(0, 60) : "";
  if (errors.length) return { ok: false, errors, scenario: null };
  return { ok: true, errors: [], scenario: { format: FORMAT, version: VERSION, name: name || "Untitled scenario", savedAt: typeof sc.savedAt === "string" ? sc.savedAt.slice(0, 40) : "", lines, commands, view } };
}

export function exportScenario(world, { name = "", view = null } = {}) {
  const lines = JSON.parse(JSON.stringify(world._lines ?? DEFAULT_LINES));
  const commands = (world._ops?.queue ?? []).filter((e) => e.state === "pending").map((e) => ({ train: e.train, cmd: e.cmd, args: e.args, at: Math.round(e.at) }));
  return { format: FORMAT, version: VERSION, name: name || "RailOps scenario", savedAt: new Date().toISOString(), lines, commands, view: { mode: view?.mode ?? "free", quality: view?.quality ?? "auto", focus: view?.focus ?? null } };
}

/** Apply a VALIDATED scenario to the running world. Reports what was applied and what was skipped (with reasons). */
export function applyScenario(world, scenario) {
  const v = validateScenario(scenario); if (!v.ok) return { ok: false, errors: v.errors };
  const sc = v.scenario, r = world.applyLines(sc.lines), skipped = [];
  let queued = 0;
  for (const c of sc.commands) {
    const tr = world.trains.get(c.train); if (!tr) { skipped.push(`${c.cmd} for ${c.train}: that train is not running`); continue; }
    const res = world.scheduleCommand(c.train, c.cmd, c.args, { mode: "in", minutes: Math.max(0, (c.at - world.t) / 60) });
    if (res.ok) queued++; else skipped.push(`${c.cmd} for ${tr.label}: ${res.reason}`);
  }
  return { ok: true, name: sc.name, planned: r.planned, mobilized: r.mobilized?.length ?? 0, retired: r.retired?.length ?? 0, unserved: r.unserved?.length ?? 0, queued, skipped, view: sc.view };
}

// Dispatching support: operational-failure ledger, reservations view, wait-for (deadlock) detection, meet plan and delay recovery metrics.
// Principle: the watchdog and the detectors REPORT; they never move a train, release a lock or skip a block. Every intervention-worthy event
// (a train still for 40 min without a reason, a yard that is full or blocked, a wait-for cycle, a missed departure) is written to `world.failures`.
import { analyseLines, DEFAULT_LINES, fmtHM } from "./lines.js";

export const FAIL_KINDS = new Set(["STALL", "YARD_FULL", "YARD_BLOCKED", "YARD_FAIL", "DEADLOCK"]);

export const dispatchOps = {
  _fail(e) { (this.failures ??= []).push({ t: e.t, kind: e.kind, train: e.train ?? null, detail: e.reasons?.[0] ?? e.stage ?? e.yard ?? e.why ?? e.cycle?.join(" > ") ?? "" }); },
  /** Everything the dispatcher considers a failure so far, plus missed departures; counts by kind. */
  operationalReport() {
    const f = [...(this.failures ?? [])], missed = this.missedDepartures?.() ?? [], by = {};
    for (const x of f) by[x.kind] = (by[x.kind] ?? 0) + 1; if (missed.length) by.MISSED_DEPARTURE = missed.length;
    return { total: f.length + missed.length, byKind: by, failures: f.slice(-100), missed, violations: this.violations };
  },
  /** Who is waiting for whom: train -> trains occupying / holding what its last refusal names. */
  waitFor() {
    const edges = new Map(), cover = new Map();
    for (const o of this.trains.values()) if (o.phase !== "gone") for (const e of o.coverage()) cover.set(e, o.id);
    const byHop = new Map([...this.trains.values()].filter((t) => t.hopId).map((t) => [t.hopId, t.id]));
    const byLabel = new Map(); for (const t of this.trains.values()) if (t.phase !== "gone") { byLabel.set(t.label, t.id); byLabel.set(t.id, t.id); }     // reasons name trains by their trip label
    for (const tr of this.trains.values()) {
      if (tr.phase === "gone" || !["wait_route", "line_hold"].includes(tr.stage) || !tr.lastReasons?.length) continue;
      const w = new Set();
      for (const r of tr.lastReasons) {
        let m = r.match(/section (\S+?) (?:at the switch )?is occupied/); if (m && cover.get(m[1]) && cover.get(m[1]) !== tr.id) w.add(cover.get(m[1]));
        m = r.match(/active route (R:\S+?)(?::| \()/) ?? r.match(/active route (R:[^:]+)/); if (m) { for (const [h, id] of byHop) if (h.startsWith(m[1]) && id !== tr.id) w.add(id); }
        m = r.match(/in use by (\S+)/); if (m) { const id = byLabel.get(m[1]); if (id && id !== tr.id) w.add(id); }
      }
      if (w.size) edges.set(tr.id, [...w]);
    }
    return edges;
  },
  /** Cycles in the wait-for graph (a deadlock). Reported once per distinct cycle; trains are never moved by this. */
  detectDeadlocks() {
    const g = this.waitFor(), found = [], seen = (this._cycles ??= new Set()); const state = new Map();
    const dfs = (n, path) => {
      state.set(n, 1); path.push(n);
      for (const m of g.get(n) ?? []) { if (state.get(m) === 1) { const cyc = path.slice(path.indexOf(m)); found.push(cyc); } else if (!state.get(m)) dfs(m, path); }
      path.pop(); state.set(n, 2);
    };
    for (const n of g.keys()) if (!state.get(n)) dfs(n, []);
    for (const c of found) { const key = [...c].sort().join("|"); if (seen.has(key)) continue; seen.add(key); this.emit("DEADLOCK", { cycle: c, train: c[0] }); }
    return found;
  },
  /** Live reservations: platform / loop berths wanted, stretch directions held, yard tracks in use. */
  reservations() {
    const out = [];
    for (const tr of this.trains.values()) {
      if (tr.phase === "gone") continue;
      const w = tr.want; if (w?.type === "cpberth" && w.track) out.push({ kind: w.purpose === "hold" ? "loop" : w.purpose === "yard" ? "yard track" : "platform", where: w.track, cp: w.cp, train: tr.id, label: tr.label });
      if (tr.yv?.track && tr.stage === "yard_work") out.push({ kind: "yard track", where: tr.yv.track, cp: tr.yv.yard, train: tr.id, label: tr.label });
    }
    for (const s of this.stretchList ?? []) { const use = this.stretchUse(s.id, null); if (use.size) out.push({ kind: "single-track stretch", where: s.id, dir: [...use.values()][0], trains: [...use.keys()] }); }
    return out;
  },
  /** Planned meets for the day from the timetable: opposing trains in one single-track stretch (the loop one of them holds in is the nearer passing place). */
  meetPlan(lines = this._lines ?? DEFAULT_LINES) { return analyseLines(lines, { world: this }).conflicts.filter((c) => c.kind === "meet"); },
  /** Delay picture: late trains, worst delay, how many recovered by their last stop. */
  delayReport() {
    const late = [...this.trains.values()].filter((t) => t.phase !== "gone" && (t.lateS ?? 0) > 120).map((t) => ({ train: t.id, label: t.label, lateMin: Math.round(t.lateS / 60), at: t.stopCp ?? null }));
    return { late, worstMin: late.reduce((a, b) => Math.max(a, b.lateMin), 0), avgDelayS: this.stats.arrivals ? Math.round(this.stats.delaySum / this.stats.arrivals) : 0, holdsForMeet: this.stats.holdsForMeet };
  },
};
export { fmtHM };

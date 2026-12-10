// Operational recorder: bounded, deterministic, exportable (JSON + CSV). Every stream is a ring buffer with a hard cap, so a multi-day run costs
// constant memory; `dropped` counts what fell off. Nothing here reads a clock or a random source: two runs of the same scenario and seed produce
// byte-identical exports (apart from the wall-clock performance block, which is kept separate on purpose).
export const STREAMS = ["trajectory", "movement", "service", "decision", "conflict", "authority", "fleet", "maintenance", "occupancy"];
const CAPS = { trajectory: 20000, movement: 8000, service: 8000, decision: 8000, conflict: 8000, authority: 8000, fleet: 4000, maintenance: 2000, occupancy: 8000 };

class Ring {
  constructor(cap) { this.cap = cap; this.a = []; this.dropped = 0; this.total = 0; }
  push(x) { this.total++; this.a.push(x); if (this.a.length > this.cap) { this.a.splice(0, this.a.length - this.cap); this.dropped = this.total - this.a.length; } }
}
const r1 = (x) => Math.round(x * 10) / 10;

export class Recorder {
  /**
   * @param world a World (any layer)  @param o {seed, scenario, controller, version, sampleS (trajectory period), caps}
   */
  constructor(world, o = {}) {
    this.w = world; this.meta = { scenario: o.scenario ?? "unnamed", seed: o.seed ?? world.rngSeed ?? 0, controller: o.controller ?? "reactive", controllerVersion: o.version ?? null, sampleS: o.sampleS ?? 60, startT: world.t };
    this.s = {}; for (const k of STREAMS) this.s[k] = new Ring(o.caps?.[k] ?? CAPS[k]);
    this.nextSample = world.t; this.open = new Map(); this.delays = { sum: 0, n: 0, paxSum: 0 };
    this.off = world.on((e) => this._event(e)); this._undo = []; this._hookAuthority(); this._hookStops();
  }
  close() { this.off?.(); for (const u of this._undo.reverse()) u(); }
  _hookAuthority() {           // record every movement-authority request and whether the interlocking granted it (the interlocking itself is untouched)
    const w = this.w, orig = w.requestHop, rec = this; if (!orig) return;
    w.requestHop = function (tr, goal, quiet) { const r = orig.call(this, tr, goal, quiet); rec.s.authority.push({ t: r1(this.t), quiet: !!quiet, train: tr.id, goal: goal?.type ?? null, granted: !!r?.granted, why: r?.granted ? null : String(r?.reasons?.[0] ?? r?.reason ?? "").slice(0, 80) }); return r; };
    this._undo.push(() => { w.requestHop = orig; });
  }
  _hookStops() {               // arrivals and departures at stops (service stream); wrappers only observe
    const w = this.w, rec = this, ent = w._enterLineStop, sl = w._startLeg;
    if (ent) { w._enterLineStop = function (tr, goal) { const r = ent.call(this, tr, goal); rec.stop(tr, tr.trip?.stops?.find((x) => x.cp === goal.cp), "arr"); return r; }; this._undo.push(() => { w._enterLineStop = ent; }); }
    if (sl) { w._startLeg = function (tr, retry) { const was = tr.stage, cp = tr.stopCp; const r = sl.call(this, tr, retry); if (was === "line_depart") rec.stop(tr, tr.trip?.stops?.find((x) => x.cp === cp), "dep"); return r; }; this._undo.push(() => { w._startLeg = sl; }); }
  }
  conflict(kind, d) { this.s.conflict.push({ t: r1(this.w.t), kind, ...d }); }
  decision(kind, d) { this.s.decision.push({ t: r1(this.w.t), kind, ...d }); }
  fleet(kind, d) { this.s.fleet.push({ t: r1(this.w.t), kind, ...d }); }
  _event(e) {
    const t = r1(e.t), k = e.kind;
    if (["fleet_mobilized", "fleet_retired", "fleet_stood_up", "assembled", "service_assigned", "service_completed", "lines_applied", "equipment_placed", "equipment_removed", "yard_in", "yard_out"].includes(k)) this.s.fleet.push({ t, kind: k, train: e.train ?? null, data: slim(e) });
    else if (["maintenance_booked", "maintenance_started", "maintenance_done", "removed_defective", "reinstated", "disassembly_requested", "move_planned", "move_done", "split", "raked", "uncouple", "park", "YARD_FAIL"].includes(k)) this.s.maintenance.push({ t, kind: k, train: e.train ?? null, data: slim(e) });
    else if (["arrive", "arrived", "departed_node", "entered", "left"].includes(k)) this.s.movement.push({ t, kind: k, train: e.train ?? null, cp: e.cp ?? e.node ?? null });
  }
  /** Call once per dispatcher period (the manager does). Samples trajectories at `sampleS`, occupancy at the same instant. */
  sample() {
    const w = this.w; if (w.t < this.nextSample) return; this.nextSample = w.t + this.meta.sampleS;
    const occ = {};
    for (const tr of w.trains.values()) {
      if (tr.phase === "gone") continue;
      const c = tr.carPoses(0), p = c[Math.floor(c.length / 2)];
      this.s.trajectory.push({ t: r1(w.t), train: tr.id, x: r1(p.x), y: r1(p.y), v: r1(tr.v ?? 0), stage: tr.stage ?? null, late: Math.round(tr.lateS ?? 0), pax: tr.pax ?? 0 });
      const cp = tr.stage === "line_stop" ? tr.stopCp : null; if (cp) occ[cp] = (occ[cp] ?? 0) + 1;
    }
    this.s.occupancy.push({ t: r1(w.t), moving: [...w.trains.values()].filter((t) => t.moving).length, live: w.trains.size, byCp: occ });
  }
  /** Service-level record: called when a stop is served (arrival/departure, delay, passengers). */
  stop(tr, call, kind) { const late = Math.round(tr.lateS ?? 0); this.s.service.push({ t: r1(this.w.t), kind, train: tr.id, trip: tr.trip?.id ?? null, cp: call?.cp ?? null, sched: kind === "arr" ? call?.arr ?? null : call?.dep ?? null, late, pax: tr.pax ?? 0 }); if (kind === "arr") { this.delays.n++; this.delays.sum += Math.max(0, late); this.delays.paxSum += Math.max(0, late) * (tr.pax ?? 0); } }
  summary() { const d = this.delays; return { stops: d.n, meanDelayS: d.n ? Math.round(d.sum / d.n) : 0, passengerDelayS: Math.round(d.paxSum), ...Object.fromEntries(STREAMS.map((k) => [k, { kept: this.s[k].a.length, dropped: this.s[k].dropped }])) }; }
  toJSON() { return { manifest: { ...this.meta, endT: r1(this.w.t), format: 1 }, summary: this.summary(), streams: Object.fromEntries(STREAMS.map((k) => [k, this.s[k].a])) }; }
  /** CSV of one stream (header from the union of keys of the first 50 rows; nested values are JSON-encoded). */
  toCSV(stream) {
    const rows = this.s[stream]?.a ?? []; const cols = [...new Set(rows.slice(0, 50).flatMap((r) => Object.keys(r)))];
    const q = (v) => { const s = v == null ? "" : typeof v === "object" ? JSON.stringify(v) : String(v); return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s; };
    return [cols.join(","), ...rows.map((r) => cols.map((c) => q(r[c])).join(","))].join("\n");
  }
}
function slim(e) { const o = {}; for (const [k, v] of Object.entries(e)) { if (k === "t" || k === "kind") continue; o[k] = typeof v === "object" && v !== null ? JSON.stringify(v).slice(0, 120) : v; } return o; }

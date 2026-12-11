// Operational data recorder. Bounded in-memory rings (configurable retention), deterministic, no external services.
// Every record is tagged with its provenance: "simulated" (produced by the engine), "estimated" (derived/forecast) or "external" (verified outside
// data, e.g. the RailwayAssets export). Exports are JSON (whole dataset + metadata) and CSV (one stream).
export const SCHEMA = "railops.oplog/1";
export const STREAMS = {
  trajectory: { cap: 20000, prov: "simulated", cols: ["t", "train", "place", "stage", "kmh", "late_s", "pax"] },
  events: { cap: 8000, prov: "simulated", cols: ["t", "kind", "train", "detail"] },
  authority: { cap: 4000, prov: "simulated", cols: ["t", "train", "result", "detail"] },
  decisions: { cap: 4000, prov: "simulated", cols: ["t", "id", "controller", "action", "train", "resource", "reason", "status"] },
  conflicts: { cap: 3000, prov: "estimated", cols: ["t", "id", "kind", "resource", "trains", "predicted_start", "status", "detail"] },
  occupancy: { cap: 6000, prov: "simulated", cols: ["t", "resource", "kind", "trains"] },
  fleet: { cap: 3000, prov: "simulated", cols: ["t", "service", "total", "running", "idle", "yard", "unserved"] },
  maintenance: { cap: 2000, prov: "simulated", cols: ["t", "kind", "train", "yard", "detail"] },
  service: { cap: 6000, prov: "simulated", cols: ["t", "train", "trip", "line", "sched_arr", "actual_arr", "delay_s", "pax"] },
};
const csvCell = (v) => { const s = v == null ? "" : typeof v === "object" ? JSON.stringify(v) : String(v); return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s; };

export class OpLog {
  constructor({ retention = {}, scenario = {} } = {}) {
    this.scenario = scenario; this.cfg = Object.fromEntries(Object.entries(STREAMS).map(([k, v]) => [k, retention[k] ?? v.cap]));
    this.rings = Object.fromEntries(Object.keys(STREAMS).map((k) => [k, []])); this.dropped = Object.fromEntries(Object.keys(STREAMS).map((k) => [k, 0])); this.total = { ...this.dropped };
  }
  rec(stream, row) {
    const r = this.rings[stream]; if (!r) return; this.total[stream]++;
    r.push(row); if (r.length > this.cfg[stream]) { const n = r.length - this.cfg[stream]; r.splice(0, n); this.dropped[stream] += n; }
  }
  rows(stream) { return this.rings[stream] ?? []; }
  size() { return Object.values(this.rings).reduce((a, r) => a + r.length, 0); }
  /** Whole dataset plus everything needed to reproduce it (seed, controller + version, scenario, infrastructure fingerprint). */
  exportJSON(meta = {}) {
    return { schema: SCHEMA, meta: { ...this.scenario, ...meta, retention: this.cfg, dropped: this.dropped, total: this.total },
      provenance: Object.fromEntries(Object.entries(STREAMS).map(([k, v]) => [k, v.prov])),
      streams: Object.fromEntries(Object.keys(STREAMS).map((k) => [k, this.rings[k]])) };
  }
  exportCSV(stream) {
    const def = STREAMS[stream]; if (!def) return null;
    return [def.cols.join(","), ...this.rings[stream].map((r) => def.cols.map((c) => csvCell(r[c])).join(","))].join("\n");
  }
}

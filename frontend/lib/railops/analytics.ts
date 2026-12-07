// Operational performance analytics computed from the engine's records. Pure functions of the run so far.
import type { RailOpsEngine } from "./engine.ts";

export interface Analytics {
  arrivals: number; onTimePct: number | null; meanArrivalDelayS: number | null; maxArrivalDelayS: number;
  meanDwellS: number | null; totalHoldS: number; holdCount: number;
  passengersBoarded: number; passengerDelayMin: number;
  fuelL: number; fuelPerKm: number | null; tractionMJ: number; distanceKm: number;
  blockUtilisationPct: { id: string; pct: number }[]; meanBlockUtilisationPct: number;
  delayCauses: { cause: string; count: number }[];
  perService: { serviceId: string; arrDelayS: number | null; depDelayS: number | null; fuelL: number }[];
}

export function computeAnalytics(e: RailOpsEngine): Analytics {
  const thr = Number(e.scenario.assumptions.onTimeThresholdS?.value ?? 300);
  const arr = e.stopRecords.filter((r) => r.actArr !== null && r.schedArr !== null);
  const delays = arr.map((r) => r.actArr! - r.schedArr!);
  const dwell = e.stopRecords.filter((r) => r.actArr !== null && r.actDep !== null && r.schedArr !== null).map((r) => r.actDep! - r.actArr!);
  const holds = e.holdRecords.map((h) => (h.to ?? e.t) - h.from);
  const runs = e.currentRunRecords();
  const fuelL = runs.reduce((a, r) => a + r.fuelL, 0);
  const dist = runs.reduce((a, r) => a + r.distanceM, 0) / 1000;
  const util = e.network.blocks.map((b) => ({ id: b.id, pct: e.t > 0 ? ((e.blocks.occupiedSeconds.get(b.id) ?? 0) / e.t) * 100 : 0 }));
  const causes = new Map<string, number>();
  for (const r of e.stopRecords) if (r.limiter && r.actDep !== null && r.schedDep !== null && r.actDep - r.schedDep > 60) causes.set(r.limiter, (causes.get(r.limiter) ?? 0) + 1);
  const pdel = arr.reduce((a, r) => a + Math.max(0, r.actArr! - r.schedArr!) * r.alight, 0) / 60;
  const mean = (x: number[]) => (x.length ? x.reduce((a, b) => a + b, 0) / x.length : null);
  return {
    arrivals: arr.length,
    onTimePct: arr.length ? (arr.filter((r) => r.actArr! - r.schedArr! <= thr).length / arr.length) * 100 : null,
    meanArrivalDelayS: mean(delays), maxArrivalDelayS: delays.length ? Math.max(0, ...delays) : 0,
    meanDwellS: mean(dwell), totalHoldS: holds.reduce((a, b) => a + b, 0), holdCount: holds.length,
    passengersBoarded: e.stopRecords.reduce((a, r) => a + r.board, 0), passengerDelayMin: pdel,
    fuelL, fuelPerKm: dist > 0 ? fuelL / dist : null, tractionMJ: runs.reduce((a, r) => a + r.tractionMJ, 0), distanceKm: dist,
    blockUtilisationPct: util, meanBlockUtilisationPct: util.length ? util.reduce((a, b) => a + b.pct, 0) / util.length : 0,
    delayCauses: [...causes].map(([cause, count]) => ({ cause, count })).sort((a, b) => b.count - a.count),
    perService: e.scenario.services.map((s) => {
      const recs = e.stopRecords.filter((r) => r.serviceId === s.id);
      const last = [...recs].reverse().find((r) => r.actArr !== null && r.schedArr !== null);
      const first = recs.find((r) => r.actDep !== null && r.schedDep !== null);
      return { serviceId: s.id, arrDelayS: last ? last.actArr! - last.schedArr! : null, depDelayS: first ? first.actDep! - first.schedDep! : null, fuelL: runs.find((r) => r.serviceId === s.id)?.fuelL ?? 0 };
    }),
  };
}

// Where opposing trains cross. Found from the engine's position trace: two trains running in opposite directions
// meet where the order of their positions along the line swaps. On this corridor that can only happen where there
// are two tracks (a passing siding or a station), because the engine never lets two trains into one single-track block.
import type { RailOpsEngine } from "./engine.ts";

export interface Meet {
  /** sim time (s from scenario start) and clock time "HH:MM" */
  t: number; clock: string;
  /** RailOps chainage of the crossing point (m) */
  s: number;
  blockId: string; place: string; kind: "station" | "loop" | "line";
  /** service labels (e.g. "VIA 40") and trainset ids of the two trains: a runs towards increasing chainage */
  a: string; b: string; aSet: string; bSet: string;
}

export const fmtClock = (c: number) => `${String(Math.floor(c / 3600) % 24).padStart(2, "0")}:${String(Math.floor((c % 3600) / 60)).padStart(2, "0")}`;

/** Meets in the engine's trace so far. `names` gives display names for passing-siding blocks. */
export function findMeets(e: RailOpsEngine, names: Record<string, string> = {}): Meet[] {
  const sc = e.scenario, net = e.network;
  const svc = new Map(sc.services.map((s) => [s.trainsetId, s]));
  const ids = [...e.trace.keys()].filter((id) => svc.has(id));
  const out: Meet[] = [];
  for (let i = 0; i < ids.length; i++) for (let j = i + 1; j < ids.length; j++) {
    const si = svc.get(ids[i])!, sj = svc.get(ids[j])!;
    if (si.dir === sj.dir) continue;
    const [up, dn] = si.dir > 0 ? [ids[i], ids[j]] : [ids[j], ids[i]];
    const A = e.trace.get(up)!, Bt = e.trace.get(dn)!;
    if (!A.length || !Bt.length || A[A.length - 1].t < Bt[0].t || Bt[Bt.length - 1].t < A[0].t) continue;   // never in the model together
    const B = new Map(Bt.map((p) => [p.t, p.s]));
    let prev: { t: number; d: number; sa: number; sb: number } | null = null;
    for (const p of A) {
      const sb = B.get(p.t);
      if (sb === undefined) { prev = null; continue; }
      const d = p.s - sb;
      if (prev && prev.d < 0 && d >= 0) {
        const f = prev.d / (prev.d - d), t = prev.t + f * (p.t - prev.t), s = prev.sa + f * (p.s - prev.sa);
        const b = net.blocks[net.blockIndexAt(s)];
        const kind = b.stationId ? "station" : b.kind === "loop" ? "loop" : "line";
        const place = b.stationId ? net.stations.get(b.stationId)!.name : names[b.id] ?? (kind === "loop" ? `siding ${b.id}` : `single line ${b.id}`);
        out.push({ t: Math.round(t), clock: fmtClock(sc.clockStart + t), s: Math.round(s), blockId: b.id, place, kind,
          a: svc.get(up)!.id, b: svc.get(dn)!.id, aSet: up, bSet: dn });
      }
      prev = { t: p.t, d, sa: p.s, sb };
    }
  }
  return out.sort((x, y) => x.t - y.t);
}

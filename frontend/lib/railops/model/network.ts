import { Polyline } from "../core/geo.ts";
import type { BlockDef, Dir, NetworkDef, SpeedZone, StationDef } from "../core/types.ts";

/** Runtime view of a NetworkDef: geometry lookups, speed limits (static zones + temporary restrictions). */
export class Network {
  readonly def: NetworkDef;
  readonly line: Polyline;
  readonly stations: Map<string, StationDef>;
  readonly blocks: BlockDef[];
  readonly zones: SpeedZone[];
  private tsr = new Map<string, SpeedZone>();
  /** Optional gradient profile [(chainage m, gradient m/m)] sorted by chainage. Default: flat (no data). */
  gradientProfile: [number, number][] = [];

  constructor(def: NetworkDef) {
    this.def = def;
    this.line = new Polyline(def.waypoints);
    this.stations = new Map(def.stations.map((s) => [s.id, s]));
    this.blocks = [...def.blocks].sort((a, b) => a.s0 - b.s0);
    this.zones = def.zones;
    for (let i = 1; i < this.blocks.length; i++) {
      if (Math.abs(this.blocks[i].s0 - this.blocks[i - 1].s1) > 1e-6) throw new Error(`blocks ${this.blocks[i - 1].id} and ${this.blocks[i].id} are not contiguous`);
    }
  }
  get length() { return this.line.length; }

  blockIndexAt(s: number): number {
    const b = this.blocks;
    if (s <= b[0].s0) return 0;
    if (s >= b[b.length - 1].s1) return b.length - 1;
    let lo = 0, hi = b.length - 1;
    while (lo < hi) { const m = (lo + hi + 1) >> 1; if (b[m].s0 <= s) lo = m; else hi = m - 1; }
    return lo;
  }

  /** Nose chainage at which a train of the given length stands centred on the station. */
  stopMark(stationId: string, dir: Dir, trainLengthM: number): number {
    const st = this.stations.get(stationId);
    if (!st) throw new Error(`unknown station ${stationId}`);
    return st.chainageM + dir * (trainLengthM / 2);
  }

  addTsr(z: SpeedZone) { this.tsr.set(z.id, z); }
  removeTsr(id: string) { return this.tsr.delete(id); }
  activeTsrs(): SpeedZone[] { return [...this.tsr.values()]; }

  /** Lowest speed limit over the chainage span [lo, hi] (a train is restricted while any part is in a zone). */
  limitOverSpan(lo: number, hi: number, cap: number): number {
    let v = cap;
    for (const z of this.zones) if (z.s1 > lo && z.s0 < hi && z.limitMps < v) v = z.limitMps;
    for (const z of this.tsr.values()) if (z.s1 > lo && z.s0 < hi && z.limitMps < v) v = z.limitMps;
    return v;
  }

  /** Restrictions lying ahead of the nose that are lower than `above`: [{distance to entry, limit}]. */
  restrictionsAhead(nose: number, dir: Dir, horizon: number, above: number): { d: number; limit: number; id: string }[] {
    const out: { d: number; limit: number; id: string }[] = [];
    const add = (z: SpeedZone) => {
      if (z.limitMps >= above) return;
      const entry = dir > 0 ? z.s0 : z.s1;
      const d = (entry - nose) * dir;
      if (d > 0 && d <= horizon) out.push({ d, limit: z.limitMps, id: z.id });
    };
    for (const z of this.zones) add(z);
    for (const z of this.tsr.values()) add(z);
    return out;
  }

  gradientAt(s: number): number {
    const g = this.gradientProfile;
    if (!g.length) return 0;
    let v = g[0][1];
    for (const [c, gr] of g) { if (c <= s) v = gr; else break; }
    return v;
  }
}

// Where a train's wheels are on the Brockville – Ottawa track, for the 3D view (TransitOps logic, no three.js).
//
// The engine works in one chainage along the line. The 3D view draws every upstream track edge (geometry.json). To
// keep the wheels on those rails, each track of each two-track place gets a real path through the upstream edge graph:
// from the single line, over the crossovers onto that track, and back (or to the buffer stop at a terminus). A train
// on that track follows the path's own polyline; elsewhere it follows the upstream main line.
// Which track a train takes is TransitOps's reading of the engine's platform and direction (see assignTracks).
import type { CorridorCp, CorridorGeometry } from "./scenarios/via-brockville-ottawa.ts";

type Cp = CorridorCp & { lateral: number[]; platforms?: { id: string; serves: number[] }[] };
interface Edge { kind: string; cp?: string; length: number; pts: number[] }
export type Geo = CorridorGeometry & { length_m: number; order: string[]; cps: Record<string, Cp>; main: number[]; edges: Record<string, Edge> };
export interface XY { x: number; y: number }

export const CP_STATION: Record<string, string> = { BRK: "brockville", SF: "smiths-falls", FF: "fallowfield", OTT: "ottawa" };

/** One track's path through a two-track place: points with their upstream main-line chainage (increasing). */
interface TrackPath { s: Float64Array; x: Float64Array; y: Float64Array }
export interface Place { key: string; s0: number; s1: number; tracks: Map<number, TrackPath>; served: number[] }

export interface TrainLike {
  id: string; noseS: number; tailS: number; dir: number; locoLeading: boolean;
  atStationId?: string | null; nextStationId?: string | null; platformId?: string | null; platformNext?: string | null;
}
export interface StationBlockLike { id: string; platforms: { id: string; trainId: string }[] }

export function buildCorridorPaths(geo: Geo, toLocal: (sUp: number) => number) {
  // ---------- main line: upstream chainage <-> position
  const nM = geo.main.length / 2;
  const MX = new Float64Array(nM), MY = new Float64Array(nM), CUM = new Float64Array(nM);
  for (let i = 0; i < nM; i++) { MX[i] = geo.main[2 * i]; MY[i] = geo.main[2 * i + 1]; if (i) CUM[i] = CUM[i - 1] + Math.hypot(MX[i] - MX[i - 1], MY[i] - MY[i - 1]); }
  const LUP = CUM[nM - 1];
  const segAt = (s: number) => { let lo = 0, hi = nM - 2; while (lo < hi) { const m = (lo + hi + 1) >> 1; if (CUM[m] <= s) lo = m; else hi = m - 1; } return lo; };
  const mainAt = (s: number) => {
    const i = segAt(Math.min(Math.max(s, 0), LUP)), L = CUM[i + 1] - CUM[i] || 1;
    const tx = (MX[i + 1] - MX[i]) / L, ty = (MY[i + 1] - MY[i]) / L, f = s - CUM[i];
    return { x: MX[i] + tx * f, y: MY[i] + ty * f, tx, ty };
  };
  /** Chainage and signed offset (left +) of a point, searching main segments i0..i1. */
  const project = (px: number, py: number, i0: number, i1: number) => {
    let best = Infinity, bs = 0, bl = 0;
    for (let i = i0; i <= i1; i++) {
      const L = CUM[i + 1] - CUM[i] || 1, tx = (MX[i + 1] - MX[i]) / L, ty = (MY[i + 1] - MY[i]) / L;
      const f = Math.min(Math.max((px - MX[i]) * tx + (py - MY[i]) * ty, 0), L);
      const d = Math.hypot(px - MX[i] - tx * f, py - MY[i] - ty * f);
      if (d < best) { best = d; bs = CUM[i] + f; bl = tx * (py - MY[i]) - ty * (px - MX[i]); }
    }
    return { s: bs, lat: bl };
  };

  // ---------- RailOps chainage -> upstream chainage
  const STEP = 20, nU = Math.ceil(geo.length_m / STEP) + 1;
  const LOC = new Float64Array(nU);
  for (let i = 0; i < nU; i++) LOC[i] = toLocal(Math.min(i * STEP, geo.length_m));
  const toUp = (sLoc: number) => {
    let lo = 0, hi = nU - 2; while (lo < hi) { const m = (lo + hi + 1) >> 1; if (LOC[m] <= sLoc) lo = m; else hi = m - 1; }
    const d = LOC[lo + 1] - LOC[lo]; return (lo + (d > 1e-9 ? (sLoc - LOC[lo]) / d : 0)) * STEP;
  };

  // ---------- per-track paths through the upstream edge graph
  const places = new Map<string, Place>();
  const first = geo.order[0], last = geo.order[geo.order.length - 1];
  for (const key of geo.order) {
    const cp = geo.cps[key]; if (cp.tracks < 2) continue;
    const i0 = segAt(cp.s0 - 400), i1 = Math.min(nM - 2, segAt(cp.s0 + cp.length + 400));
    const edges = Object.entries(geo.edges).filter(([n, e]) => n.startsWith(`${key}.`) && (e.kind === "track" || e.kind === "crossover") && e.pts.length >= 4);
    // nodes = edge endpoints, merged within 0.3 m
    const nodes: { x: number; y: number; s: number; lat: number }[] = [];
    const nodeAt = (x: number, y: number) => {
      for (let i = 0; i < nodes.length; i++) if (Math.hypot(nodes[i].x - x, nodes[i].y - y) < 0.3) return i;
      const p = project(x, y, i0, i1); nodes.push({ x, y, s: p.s, lat: p.lat }); return nodes.length - 1;
    };
    const links = edges.map(([name, e]) => ({ name, e, a: nodeAt(e.pts[0], e.pts[1]), b: nodeAt(e.pts[e.pts.length - 2], e.pts[e.pts.length - 1]), len: e.length || 1 }));
    const onMain = nodes.map((n, i) => ({ i, n })).filter(({ n }) => Math.abs(n.lat) < 0.6);
    const mainIn = onMain.reduce((a, b) => (b.n.s < a.n.s ? b : a), onMain[0])?.i;
    const mainOut = onMain.reduce((a, b) => (b.n.s > a.n.s ? b : a), onMain[0])?.i;
    const served = [...new Set((cp.platforms ?? []).flatMap((p) => p.serves))].sort((a, b) => a - b);
    const tracks = new Map<number, TrackPath>();
    let lo = Infinity, hi = -Infinity;
    for (let k = 1; k <= cp.tracks; k++) {
      const own = links.filter((l) => l.name.startsWith(`${key}.T${k}.`));
      if (!own.length) continue;
      const ownNodes = own.flatMap((l) => [l.a, l.b]);
      // Origin and terminus stations: a train starts or ends on its own track; elsewhere it comes from and returns to the line.
      const src = key === first ? ownNodes.reduce((a, b) => (nodes[b].s < nodes[a].s ? b : a)) : mainIn;
      const dst = key === last ? ownNodes.reduce((a, b) => (nodes[b].s > nodes[a].s ? b : a)) : mainOut;
      if (src === undefined || dst === undefined) continue;
      const route = shortest(nodes.length, links, src, dst, (l) => (l.name.startsWith(`${key}.T${k}.`) || l.e.kind === "crossover" ? 1 : 4) * l.len);
      if (!route) continue;
      // concatenate edge points in travel order, densify to about 1 m, keep chainage strictly increasing
      const xs: number[] = [], ys: number[] = [], ss: number[] = [];
      let cur = src;
      for (const l of route) {
        const p = l.e.pts, fwd = l.a === cur, n = p.length / 2;
        cur = fwd ? l.b : l.a;
        for (let j = 0; j < n - 1; j++) {
          const ja = fwd ? j : n - 1 - j, jb = fwd ? j + 1 : n - 2 - j;
          const ax = p[2 * ja], ay = p[2 * ja + 1], bx = p[2 * jb], by = p[2 * jb + 1];
          const m = Math.max(1, Math.ceil(Math.hypot(bx - ax, by - ay)));
          for (let q = 0; q <= m; q++) {
            const x = ax + ((bx - ax) * q) / m, y = ay + ((by - ay) * q) / m, s = project(x, y, i0, i1).s;
            if (ss.length && s <= ss[ss.length - 1] + 0.05) continue;
            xs.push(x); ys.push(y); ss.push(s);
          }
        }
      }
      if (ss.length < 2) continue;
      tracks.set(k, { s: Float64Array.from(ss), x: Float64Array.from(xs), y: Float64Array.from(ys) });
      lo = Math.min(lo, ss[0]); hi = Math.max(hi, ss[ss.length - 1]);
    }
    if (tracks.size) places.set(key, { key, s0: lo, s1: hi, tracks, served: served.length ? served : [...tracks.keys()] });
  }

  const onPath = (p: TrackPath, s: number): XY => {
    const n = p.s.length - 1;
    if (s <= p.s[0]) return { x: p.x[0], y: p.y[0] };
    if (s >= p.s[n]) return { x: p.x[n], y: p.y[n] };
    let lo = 0, hi = n - 1; while (lo < hi) { const m = (lo + hi + 1) >> 1; if (p.s[m] <= s) lo = m; else hi = m - 1; }
    const f = (s - p.s[lo]) / (p.s[lo + 1] - p.s[lo]);
    return { x: p.x[lo] + f * (p.x[lo + 1] - p.x[lo]), y: p.y[lo] + f * (p.y[lo + 1] - p.y[lo]) };
  };
  /** Position at upstream chainage, on the given track at any two-track place it is inside. */
  const posAt = (sUp: number, onTrack?: Map<string, number>): XY => {
    if (onTrack) for (const [key, k] of onTrack) {
      const pl = places.get(key); if (!pl || sUp < pl.s0 || sUp > pl.s1) continue;
      const tp = pl.tracks.get(k); if (!tp || sUp < tp.s[0] - 0.5 || sUp > tp.s[tp.s.length - 1] + 0.5) continue;
      return onPath(tp, sUp);
    }
    const m = mainAt(sUp); return { x: m.x, y: m.y };
  };

  /** Update which track a train is on at each nearby two-track place, from its platform (stations) or direction (loops). */
  const assignTracks = (onTrack: Map<string, number>, tr: TrainLike, stationBlocks: Map<string, StationBlockLike>) => {
    const midUp = toUp((tr.noseS + tr.tailS) / 2);
    for (const [key, pl] of places) {
      if (midUp < pl.s0 - 2500 || midUp > pl.s1 + 2500) { onTrack.delete(key); continue; }
      const stId = CP_STATION[key];
      let plat: string | null = null;
      if (stId) {
        plat = stationBlocks.get(key)?.platforms.find((p) => p.trainId === tr.id)?.id ?? null;
        if (!plat && tr.atStationId === stId) plat = tr.platformId ?? null;
        if (!plat && tr.nextStationId === stId) plat = tr.platformNext ?? null;
      }
      const inside = midUp > pl.s0 - 50 && midUp < pl.s1 + 50;
      let k: number | undefined;
      if (plat) k = pl.served[Number(plat) - 1];
      else if (!stId) k = pl.served.length > 1 && tr.dir < 0 ? pl.served[1] : pl.served[0];
      // never jump tracks while inside the place (the engine only changes a route before the train gets there)
      if (k && (!inside || !onTrack.has(key))) onTrack.set(key, k);
      else if (!onTrack.has(key)) onTrack.set(key, pl.served[0]);
    }
  };

  /** Bogie centres of a vehicle whose centre is `centre` m behind the leading end, bogie pivots `tc` m apart. */
  const bogies = (tr: TrainLike, onTrack: Map<string, number>, centre: number, tc: number) => {
    const face = tr.locoLeading ? tr.dir : -tr.dir;
    const chFront = tr.locoLeading ? tr.noseS : tr.tailS;
    const s2 = chFront + face * centre;
    return { a: posAt(toUp(s2 + tc / 2), onTrack), b: posAt(toUp(s2 - tc / 2), onTrack), flip: face < 0 };
  };

  /** Upstream chainage span where every pair of neighbouring platform tracks is at least `gap` m apart (clearance
   *  points: a train standing inside it is clear of a train on the next track). Null if the tracks never separate. */
  const clearanceSpan = (key: string, gap = 3.6): [number, number] | null => {
    const pl = places.get(key); if (!pl || pl.served.length < 2) return null;
    let a = -Infinity, b = Infinity;
    for (let i = 0; i + 1 < pl.served.length; i++) {
      const t1 = pl.tracks.get(pl.served[i]), t2 = pl.tracks.get(pl.served[i + 1]); if (!t1 || !t2) return null;
      let lo = Infinity, hi = -Infinity;
      for (let s = Math.ceil(pl.s0); s <= pl.s1; s += 1) {
        const p = onPath(t1, s), q = onPath(t2, s);
        if (Math.hypot(p.x - q.x, p.y - q.y) >= gap) { lo = Math.min(lo, s); hi = Math.max(hi, s); }
      }
      if (lo > hi) return null;
      a = Math.max(a, lo); b = Math.min(b, hi);
    }
    return a < b ? [a, b] : null;
  };

  return { places, mainAt, toUp, posAt, assignTracks, bogies, clearanceSpan, LUP };
}

/** Dijkstra over the small edge graph of one place; returns the links in travel order. */
function shortest<L extends { a: number; b: number }>(n: number, links: L[], src: number, dst: number, cost: (l: L) => number): L[] | null {
  const dist = new Array<number>(n).fill(Infinity), via = new Array<L | null>(n).fill(null), done = new Array<boolean>(n).fill(false);
  dist[src] = 0;
  for (;;) {
    let u = -1; for (let i = 0; i < n; i++) if (!done[i] && dist[i] < Infinity && (u < 0 || dist[i] < dist[u])) u = i;
    if (u < 0) return null;
    if (u === dst) break;
    done[u] = true;
    for (const l of links) {
      if (l.a !== u && l.b !== u) continue;
      const v = l.a === u ? l.b : l.a, d = dist[u] + cost(l);
      if (d < dist[v]) { dist[v] = d; via[v] = l; }
    }
  }
  const out: L[] = []; let v = dst;
  while (v !== src) { const l = via[v]!; out.unshift(l); v = l.a === v ? l.b : l.a; }
  return out;
}

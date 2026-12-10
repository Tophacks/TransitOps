// Pure track geometry for the streamer (no three.js: runs under node for tests and benchmarks).
//   * every edge is turned into a chord polyline per level of detail by adaptive subdivision (chord error <= tol), cached per (edge, lod);
//     the polyline depends only on the edge and the lod - never on the tile - so neighbouring tiles that build the same edge share the
//     same sample points and the geometry is continuous across tile seams;
//   * a polyline becomes track *segments* (centre, chord yaw, length). Ballast, rails and sleepers are all placed from these.
import { TILE } from "../region/spatial.js";

/** lod 0 = skeleton (whole network, always resident), 1 = medium (ballast + rails), 2 = full (adds sleepers). */
export const LOD_SPEC = [
  { maxStep: 60, tol: 0.12, pad: 0.6 },    // skeleton: chord error 12 cm, segments overlap by 0.6 m so the joints of a curve stay closed
  { maxStep: 24, tol: 0.05, pad: 0.4 },
  { maxStep: 8, tol: 0.012, pad: 0.25 },
];
export const TIE_SPACING = 0.62;
export const BALLAST_HALF = 2.15, RAIL_OFFSET = 0.7175;

const hypot = Math.hypot;

/** Chord polyline of an edge: Float64Array [x0, y0, x1, y1, ...] with strictly increasing arc position; ends are the true edge ends. */
export function sampleEdge(E, lod) {
  const { maxStep, tol } = LOD_SPEC[lod], L = E.length, out = [];
  const at = (u) => E.geom.at(Math.min(L, Math.max(0, u)));
  const n0 = Math.max(1, Math.ceil(L / maxStep));
  const emit = (u, p) => out.push(p.x, p.y);
  let a = at(0); emit(0, a);
  const split = (u0, p0, u1, p1, depth) => {
    // the arc must stay within `tol` of the chord at 1/4, 1/2 and 3/4 (a mid-point test alone passes an S-curve, which crosses its chord there)
    let off = 0; const dx = p1.x - p0.x, dy = p1.y - p0.y, cl = hypot(dx, dy) || 1e-9;
    for (const f of [0.25, 0.5, 0.75]) { const q = at(u0 + (u1 - u0) * f); off = Math.max(off, Math.abs((q.x - p0.x) * dy - (q.y - p0.y) * dx) / cl); }
    if (depth < 7 && u1 - u0 > 0.5 && off > tol) { const um = (u0 + u1) / 2, pm = at(um); split(u0, p0, um, pm, depth + 1); split(um, pm, u1, p1, depth + 1); return; }
    emit(u1, p1);
  };
  for (let i = 0; i < n0; i++) { const u0 = (i / n0) * L, u1 = ((i + 1) / n0) * L, p1 = at(u1); split(u0, i === 0 ? a : at(u0), u1, p1, 0); }
  return Float64Array.from(out);
}

/** Segments of a polyline: Float64Array [cx, cy, yaw, len, ...]. The yaw is the chord direction (plan heading, x east / y north). */
export function segmentsOf(poly) {
  const n = poly.length / 2 - 1, out = [];
  for (let i = 0; i < n; i++) {
    const x0 = poly[2 * i], y0 = poly[2 * i + 1], x1 = poly[2 * i + 2], y1 = poly[2 * i + 3], len = hypot(x1 - x0, y1 - y0);
    if (len < 0.05) continue;                                          // a degenerate chord has no direction
    out.push((x0 + x1) / 2, (y0 + y1) / 2, Math.atan2(y1 - y0, x1 - x0), len);
  }
  return Float64Array.from(out);
}

/** Sleepers along a polyline at `spacing` from the edge start (a grid that belongs to the edge, so tiles agree): [x, y, yaw, ...]. */
export function tiesOf(poly, spacing = TIE_SPACING) {
  const out = []; let acc = 0, next = 0;                              // acc: arc position of the current chord start, next: of the next tie
  for (let i = 0; i + 3 < poly.length; i += 2) {
    const x0 = poly[i], y0 = poly[i + 1], x1 = poly[i + 2], y1 = poly[i + 3], d = hypot(x1 - x0, y1 - y0); if (d < 1e-9) continue;
    const yaw = Math.atan2(y1 - y0, x1 - x0);
    while (next < acc + d) { const f = (next - acc) / d; out.push(x0 + (x1 - x0) * f, y0 + (y1 - y0) * f, yaw); next += spacing; }
    acc += d;
  }
  return Float64Array.from(out);
}

/**
 * Render-only connectors. A graph node is where the simulation hands a train from one edge to the next; if the geometries of the edges
 * that meet there do not end at the same point (the Brockville link of the export is ~250 m away from the Brockville tracks at both of its
 * ends) the rails would end in the open. A connector segment is drawn between the stray ends so the track reads as continuous. It changes
 * no edge, length, route or position used by the simulation, and it is reported (`stats.bridges`) so the data gap stays visible.
 * Returns [{ node, a: {x, y}, b: {x, y}, gap }] for every node whose edge ends disagree by more than `min` and at most `max` metres.
 */
export function nodeBridges(net, { min = 0.5, max = 600 } = {}) {
  const at = new Map();
  for (const E of Object.values(net.edges)) {
    const a = E.geom.at(0), b = E.geom.at(E.length);
    for (const [n, p] of [[E.start_node, a], [E.end_node, b]]) { if (n == null) continue; (at.get(n) ?? at.set(n, []).get(n)).push({ x: p.x, y: p.y }); }
  }
  const out = [];
  for (const [node, ps] of at) {
    if (ps.length < 2) continue;
    const a = ps[0];
    for (let i = 1; i < ps.length; i++) { const gap = hypot(ps[i].x - a.x, ps[i].y - a.y); if (gap > min && gap <= max && !out.some((o) => o.node === node && hypot(o.b.x - ps[i].x, o.b.y - ps[i].y) < min)) out.push({ node, a, b: ps[i], gap }); }
  }
  return out;
}
export function bridgeSegments(bridges) {
  const out = [];
  for (const { a, b } of bridges) out.push((a.x + b.x) / 2, (a.y + b.y) / 2, Math.atan2(b.y - a.y, b.x - a.x), hypot(b.x - a.x, b.y - a.y));
  return Float64Array.from(out);
}

/** Per-edge, per-lod cache of polylines + segments. One instance per streamer. */
export class EdgeCache {
  constructor(net) { this.net = net; this.poly = new Map(); this.seg = new Map(); this.ties = new Map(); this.stats = { sampled: 0, ms: 0 }; }
  _k(id, lod) { return `${id}|${lod}`; }
  polyline(id, lod) {
    const k = this._k(id, lod); let p = this.poly.get(k);
    if (!p) { const t0 = performance.now(); p = sampleEdge(this.net.edges[id], lod); this.poly.set(k, p); this.stats.sampled++; this.stats.ms += performance.now() - t0; }
    return p;
  }
  segments(id, lod) { const k = this._k(id, lod); let s = this.seg.get(k); if (!s) { s = segmentsOf(this.polyline(id, lod)); this.seg.set(k, s); } return s; }
  sleepers(id) { let t = this.ties.get(id); if (!t) { t = tiesOf(this.polyline(id, 2)); this.ties.set(id, t); } return t; }
}

/** Runs of the tile and its eight neighbours: the index registers an edge only in tiles that hold one of its 20 m samples, so an edge that
 *  clips a tile corner between two samples is found through the neighbours (the tile's overlap margin then draws the clipped part). */
export function runsAround(index, ix, iy) {
  const out = [];
  for (let dx = -1; dx <= 1; dx++) for (let dy = -1; dy <= 1; dy++) out.push(...index.runs(ix + dx, iy + dy));
  return out;
}

/** Segments that touch the square tile (ix, iy) grown by `margin`: the overlap that keeps tile seams closed while a neighbour is still at another lod. */
export function tileSegments(cache, runsOfTile, ix, iy, lod, margin = 12) {
  const x0 = ix * TILE - margin, x1 = (ix + 1) * TILE + margin, y0 = iy * TILE - margin, y1 = (iy + 1) * TILE + margin, out = [], seenEdge = new Set();
  const reach = BALLAST_HALF + 1;
  for (const r of runsOfTile) {
    if (seenEdge.has(r.edge)) continue; seenEdge.add(r.edge);             // an edge may leave and re-enter a tile; its polyline is scanned once
    const s = cache.segments(r.edge, lod);
    for (let i = 0; i < s.length; i += 4) {
      const cx = s[i], cy = s[i + 1], hl = s[i + 3] / 2 + reach;
      if (cx + hl < x0 || cx - hl > x1 || cy + hl < y0 || cy - hl > y1) continue;
      out.push(cx, cy, s[i + 2], s[i + 3]);
    }
  }
  return Float64Array.from(out);
}
export function tileSleepers(cache, runsOfTile, ix, iy) {
  const x0 = ix * TILE, x1 = (ix + 1) * TILE, y0 = iy * TILE, y1 = (iy + 1) * TILE, out = [], seenEdge = new Set();
  for (const r of runsOfTile) {
    if (seenEdge.has(r.edge)) continue; seenEdge.add(r.edge);
    const t = cache.sleepers(r.edge);
    for (let i = 0; i < t.length; i += 3) { const x = t[i], y = t[i + 1]; if (x >= x0 && x < x1 && y >= y0 && y < y1) out.push(x, y, t[i + 2]); }
  }
  return Float64Array.from(out);
}

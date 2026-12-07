// Geodesy helpers for RailOps. The corridor alignment is a lat/lon polyline with cumulative chainage.
// TEMPORARY ABSTRACTION (UR-03): RailwayAssets alignments are metric and un-georeferenced (x east, y north),
// so RailOps carries its own polyline-by-chainage. Replace when upstream provides a geodetic alignment.

const R = 6371008.8; // mean Earth radius [m]
const rad = (d: number) => (d * Math.PI) / 180;
const deg = (r: number) => (r * 180) / Math.PI;

export interface LatLon { lat: number; lon: number }

export function haversine(a: LatLon, b: LatLon): number {
  const dLat = rad(b.lat - a.lat), dLon = rad(b.lon - a.lon);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(dLon / 2) ** 2;
  return 2 * R * Math.asin(Math.min(1, Math.sqrt(h)));
}

/** Initial bearing a -> b, degrees clockwise from north. */
export function bearing(a: LatLon, b: LatLon): number {
  const y = Math.sin(rad(b.lon - a.lon)) * Math.cos(rad(b.lat));
  const x = Math.cos(rad(a.lat)) * Math.sin(rad(b.lat)) - Math.sin(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.cos(rad(b.lon - a.lon));
  return (deg(Math.atan2(y, x)) + 360) % 360;
}

export class Polyline {
  readonly points: LatLon[];
  readonly chainage: number[];
  readonly length: number;
  constructor(points: LatLon[]) {
    if (points.length < 2) throw new Error("polyline needs at least two points");
    this.points = points;
    this.chainage = [0];
    for (let i = 1; i < points.length; i++) this.chainage.push(this.chainage[i - 1] + haversine(points[i - 1], points[i]));
    this.length = this.chainage[this.chainage.length - 1];
  }
  /** Index of the last vertex with chainage <= s (clamped so that i+1 exists). */
  private seg(s: number): number {
    let lo = 0, hi = this.chainage.length - 2;
    while (lo < hi) { const m = (lo + hi + 1) >> 1; if (this.chainage[m] <= s) lo = m; else hi = m - 1; }
    return lo;
  }
  /** Position and bearing at chainage s (clamped to the polyline). */
  at(s: number): LatLon & { bearing: number } {
    const c = Math.min(Math.max(s, 0), this.length);
    const i = this.seg(c);
    const a = this.points[i], b = this.points[i + 1];
    const span = this.chainage[i + 1] - this.chainage[i];
    const f = span > 0 ? (c - this.chainage[i]) / span : 0;
    return { lat: a.lat + (b.lat - a.lat) * f, lon: a.lon + (b.lon - a.lon) * f, bearing: bearing(a, b) };
  }
  /** Points of the sub-path [s0, s1] (for drawing blocks and trains as lines). */
  slice(s0: number, s1: number): LatLon[] {
    const lo = Math.max(0, Math.min(s0, s1)), hi = Math.min(this.length, Math.max(s0, s1));
    const out: LatLon[] = [this.at(lo)];
    for (let i = 0; i < this.points.length; i++) if (this.chainage[i] > lo && this.chainage[i] < hi) out.push(this.points[i]);
    out.push(this.at(hi));
    return out;
  }
}

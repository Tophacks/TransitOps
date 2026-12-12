// The shared positioning contract: ONE mapping between the simulation's metric plane, distance along the line (s) and WGS84 lon/lat,
// used by the geographic map, picking and the 3D scene. Pure functions, no rendering, runs under node.
//
//   plane (x, y)  east / north metres from the corridor datum (Smiths Falls station point, `frame.plane_origin_lonlat`). three.js uses
//                 (x - ox, h, -(y - oy)) around a floating origin (view/stream.js Frame); the map never moves a train, it only re-expresses
//                 a position the simulation already holds.
//   s             metres along the Ottawa - Sarnia line polyline (network/mapdata.js lineGeometry).
//   lon/lat       WGS84.
//
// ACCURACY. Ottawa - Brockville runs on the NRWN-fitted alignment, so plane <-> lon/lat is the exact inverse of the projection the alignment was
// built with: RailwayAssets' corridor.georef.LocalPlane (GRS80 metres per degree at the datum, below). East of Brockville the repository has NO
// mapped track geometry (geo-export/1.1.0 marks those segments usable_as_track_geometry=false). The sim line there is a chainage axis, and the
// map positions along it by linear interpolation between sourced / estimated STATION coordinates. That interpolation is a SCHEMATIC CONNECTOR: it is
// drawn dashed and labelled, never presented or measured as railway track, and `isTrack(s)` is false on it. Station and train markers are still
// placed (their along-line distance is the simulation's), but not claimed to sit on a rail.
//
// An earlier version of this file used 111 320 / 110 574 m per degree, which is not the plane the simulation uses (latitude is 0.5 % short, about
// 200 m near Ottawa). It now uses LocalPlane's own constants, so the sim plane, the NRWN geo-export and this map agree (tests/railops/geo.test.mjs).
const R = Math.PI / 180, A = 6378137.0, F = 1 / 298.257222101, E2 = F * (2 - F);
const cache = new Map();
/** LocalPlane constants about origin o = [lon0, lat0] (identical to corridor/georef.py LocalPlane). */
function plane(o) {
  const k = `${o[0]},${o[1]}`; let c = cache.get(k); if (c) return c;
  const s = Math.sin(o[1] * R), w = Math.sqrt(1 - E2 * s * s);
  c = { mLat: (A * (1 - E2)) / w ** 3 * R, mLon: (A / w) * Math.cos(o[1] * R) * R, c0: Math.cos(o[1] * R) }; cache.set(k, c); return c;
}
/** Forward: lon/lat -> plane metres about `o` (exactly LocalPlane.fwd). */
export const lonlatToPlane = (lon, lat, o) => { const c = plane(o); return { x: (lon - o[0]) * (Math.cos(lat * R) / c.c0) * c.mLon, y: (lat - o[1]) * c.mLat }; };
/** Inverse of lonlatToPlane (exactly LocalPlane.inv). */
export const planeToLonlat = (x, y, o) => { const c = plane(o), lat = o[1] + y / c.mLat; return [o[0] + (x / c.mLon) * c.c0 / Math.cos(lat * R), lat]; };

/** Metric distance (m) between two lon/lat points (local plane at their mean latitude; sub-metre at corridor scale). */
export const lonlatDist = (a, b) => { const o = [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2], p = lonlatToPlane(a[0], a[1], o), q = lonlatToPlane(b[0], b[1], o); return Math.hypot(p.x - q.x, p.y - q.y); };

export const ACCURACY = {
  fitted: "Fitted alignment (NRWN, 10 m source accuracy) - a real mapped centreline",
  schematic: "Schematic connector between station coordinates - NOT railway track (no mapped geometry for this stretch)",
  sourced: "Sourced station coordinate (position only)",
  estimated: "Estimated station coordinate (position only, indicative)",
};

/**
 * Build the line's geographic mapping.
 * @param g       lineGeometry(world)            { pts, cum, total }
 * @param places  [{ id, kind, x, y, s }]        places already projected on the line (s)
 * @param N       the network export             stations[] with lonlat_sourced / x_status, frame.plane_origin_lonlat
 */
export function buildGeoLine(g, places, N) {
  const o = N.frame.plane_origin_lonlat, st = new Map(N.stations.map((s) => [s.id, s]));
  const sOfBrk = places.find((p) => p.id === "KGS.brockville")?.s ?? Infinity;
  const anchors = [];                                              // { s, lonlat, acc }
  // 1) fitted alignment: sample the line itself up to Brockville and invert the projection
  for (let i = 0; i < g.pts.length; i++) { if (g.cum[i] >= sOfBrk - 1) break; anchors.push({ s: g.cum[i], lonlat: planeToLonlat(g.pts[i].x, g.pts[i].y, o), acc: "fitted" }); }
  // 2) export stations east of Brockville, by chainage
  const stationAnchors = [];
  for (const p of places) {
    if (!["station", "hub"].includes(p.kind)) continue;
    const e = st.get(p.id.split(".").pop()); if (!e?.lonlat_sourced || p.s < sOfBrk - 1) continue;
    stationAnchors.push({ s: p.s, lonlat: e.lonlat_sourced, acc: "schematic", pos: e.x_status === "sourced" ? "sourced" : "estimated", id: p.id });
  }
  stationAnchors.sort((a, b) => a.s - b.s); anchors.push(...stationAnchors);
  if (anchors.at(-1).s < g.total) { const last = stationAnchors.at(-1); anchors.push({ s: g.total, lonlat: last.lonlat, acc: last.acc }); }     // Sarnia's last platform
  for (let i = 1; i < anchors.length; i++) if (!(anchors[i].s >= anchors[i - 1].s)) throw new Error(`geo anchors out of order at ${anchors[i].id ?? i}`);
  const at = (s) => {
    if (s <= anchors[0].s) return { lonlat: anchors[0].lonlat, acc: anchors[0].acc };
    let lo = 0, hi = anchors.length - 1; while (hi - lo > 1) { const m = (lo + hi) >> 1; (anchors[m].s <= s ? (lo = m) : (hi = m)); }
    const a = anchors[lo], b = anchors[hi], f = Math.min(1, Math.max(0, (s - a.s) / (b.s - a.s || 1)));
    const q = lonlatToPlane(b.lonlat[0], b.lonlat[1], a.lonlat);          // interpolate in the metric plane about a (a chord is straight in metres, not in degrees)
  return { lonlat: planeToLonlat(q.x * f, q.y * f, a.lonlat), acc: a.acc === "fitted" && b.acc === "fitted" ? "fitted" : "schematic", pos: a.pos === "estimated" || b.pos === "estimated" ? "estimated" : (b.pos ?? a.pos) };
  };
  return {
    anchors, origin: o,
    /** lon/lat of the line at distance s. */
    lonlatAt: (s) => at(s).lonlat,
    /** class of the line at s: "fitted" (mapped NRWN centreline) or "schematic" (a connector between station coordinates, NOT track). */
    accuracyAt: (s) => at(s).acc,
    /** Last distance on the mapped (fitted / export link) alignment; beyond it the line is a schematic connector. */
    fittedEndS: Math.max(...anchors.filter((a) => a.acc === "fitted").map((a) => a.s)),
    /** Position of a simulation object: where the simulation holds a plane position on the fitted alignment (px, py) the result is its exact
     *  inverse-projection (so the map, the plane and the 3D scene agree, even for a platform beyond the polyline's first point);
     *  otherwise (schematic stretch) it is lonlatAt(s). */
    lonlatOf(q) { return q.px != null && q.py != null && q.s <= this.fittedEndS + 1 ? planeToLonlat(q.px, q.py, o) : at(q.s).lonlat; },
    /** true only where lonlatAt(s) lies on a mapped railway centreline. */
    isTrack: (s) => at(s).acc === "fitted",
    /** how the nearby station coordinate was obtained ("sourced" | "estimated"); undefined on the fitted alignment. */
    positionStatusAt: (s) => at(s).pos,
    /** Inverse: nearest s on the mapped line to a lon/lat, with the off-line distance (m). */
    sAt(lon, lat) {
      let best = { s: 0, d: Infinity }; 
      for (let i = 0; i < anchors.length - 1; i++) {
        const a = anchors[i], b = anchors[i + 1], pb = lonlatToPlane(b.lonlat[0], b.lonlat[1], a.lonlat), w = lonlatToPlane(lon, lat, a.lonlat), vx = pb.x, vy = pb.y, wx = w.x, wy = w.y;
        const L2 = vx * vx + vy * vy, f = L2 ? Math.min(1, Math.max(0, (wx * vx + wy * vy) / L2)) : 0, d = Math.hypot(wx - vx * f, wy - vy * f);
        if (d < best.d) best = { s: a.s + (b.s - a.s) * f, d };
      }
      return best;
    },
    /** The whole mapped line as lon/lat (kept for fitting bounds), thinned to at most `max` points. NOT all of it is track: see paths(). */
    path(max = 2000) { const k = Math.max(1, Math.ceil(anchors.length / max)); return anchors.filter((_, i) => i % k === 0 || i === anchors.length - 1).map((a) => a.lonlat); },
    /** The line split by class: [{ cls: "fitted" | "schematic", coords }]. Draw "fitted" as track and "schematic" dashed with its label. */
    paths(max = 2000) {
      const out = []; let cur = null;
      for (let i = 0; i < anchors.length - 1; i++) {
        const cls = anchors[i].acc === "fitted" && anchors[i + 1].acc === "fitted" ? "fitted" : "schematic";
        if (!cur || cur.cls !== cls) { cur = { cls, coords: [anchors[i].lonlat] }; out.push(cur); }
        cur.coords.push(anchors[i + 1].lonlat);
      }
      for (const p of out) if (p.coords.length > max) { const k = Math.ceil(p.coords.length / max); p.coords = p.coords.filter((_, i) => i % k === 0 || i === p.coords.length - 1); }
      return out;
    },
  };
}

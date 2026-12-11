// The shared positioning contract: ONE mapping between the simulation's metric plane, distance along the line (s) and WGS84 lon/lat,
// used by the geographic map, picking and the 3D scene. Pure functions, no rendering, runs under node.
//
//   plane (x, y)  east / north metres from the corridor datum (Smiths Falls station point, `frame.plane_origin_lonlat`). three.js uses
//                 (x - ox, h, -(y - oy)) around a floating origin (view/stream.js Frame); the map never moves a train, it only re-expresses
//                 a position the simulation already holds.
//   s             metres along the Ottawa - Sarnia line polyline (network/mapdata.js lineGeometry).
//   lon/lat       WGS84.
//
// ACCURACY. Ottawa - Brockville runs on the NRWN-fitted alignment, so plane <-> lon/lat is the exact inverse of the equirectangular
// projection RailOps built it with (`planeToLonlat`). East of Brockville the export's axis is a schematic straight line ("Not real
// geometry: use lon/lat for display"), so there position is DERIVED from chainage: linear between the export's station coordinates,
// which are sourced (or estimated, per station). Every span carries an accuracy label and the map says so.
export const KM_LON = 111320, KM_LAT = 110574;
const R = Math.PI / 180;
/** Forward: lon/lat -> plane metres about `o` = [lon, lat]. (Identical to the projection network/build.js uses for the Brockville link.) */
export const lonlatToPlane = (lon, lat, o) => ({ x: (lon - o[0]) * KM_LON * Math.cos(o[1] * R), y: (lat - o[1]) * KM_LAT });
/** Inverse of lonlatToPlane. */
export const planeToLonlat = (x, y, o) => [o[0] + x / (KM_LON * Math.cos(o[1] * R)), o[1] + y / KM_LAT];

/** Metric distance (m) between two lon/lat points (local equirectangular; fine at corridor scale). */
export const lonlatDist = (a, b) => { const m = Math.cos(((a[1] + b[1]) / 2) * R); return Math.hypot((a[0] - b[0]) * KM_LON * m, (a[1] - b[1]) * KM_LAT); };

export const ACCURACY = {
  fitted: "Fitted alignment (NRWN) - positions within a few hundred metres",
  sourced: "Straight chord between sourced station coordinates - not the surveyed alignment",
  estimated: "Straight chord between estimated station coordinates - indicative only",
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
    stationAnchors.push({ s: p.s, lonlat: e.lonlat_sourced, acc: e.x_status === "sourced" ? "sourced" : "estimated", id: p.id });
  }
  stationAnchors.sort((a, b) => a.s - b.s); anchors.push(...stationAnchors);
  if (anchors.at(-1).s < g.total) { const last = stationAnchors.at(-1); anchors.push({ s: g.total, lonlat: last.lonlat, acc: last.acc }); }     // Sarnia's last platform
  for (let i = 1; i < anchors.length; i++) if (!(anchors[i].s >= anchors[i - 1].s)) throw new Error(`geo anchors out of order at ${anchors[i].id ?? i}`);
  const at = (s) => {
    if (s <= anchors[0].s) return { lonlat: anchors[0].lonlat, acc: anchors[0].acc };
    let lo = 0, hi = anchors.length - 1; while (hi - lo > 1) { const m = (lo + hi) >> 1; (anchors[m].s <= s ? (lo = m) : (hi = m)); }
    const a = anchors[lo], b = anchors[hi], f = Math.min(1, Math.max(0, (s - a.s) / (b.s - a.s || 1)));
    return { lonlat: [a.lonlat[0] + (b.lonlat[0] - a.lonlat[0]) * f, a.lonlat[1] + (b.lonlat[1] - a.lonlat[1]) * f], acc: a.acc === "fitted" && b.acc !== "fitted" ? "sourced" : a.acc === "estimated" || b.acc === "estimated" ? "estimated" : b.acc };
  };
  return {
    anchors, origin: o,
    /** lon/lat of the line at distance s. */
    lonlatAt: (s) => at(s).lonlat,
    /** accuracy class ("fitted" | "sourced" | "estimated") of the line at s. */
    accuracyAt: (s) => at(s).acc,
    /** Inverse: nearest s on the mapped line to a lon/lat, with the off-line distance (m). */
    sAt(lon, lat) {
      let best = { s: 0, d: Infinity }; const m = Math.cos(lat * R), kx = KM_LON * m;
      for (let i = 0; i < anchors.length - 1; i++) {
        const a = anchors[i], b = anchors[i + 1], vx = (b.lonlat[0] - a.lonlat[0]) * kx, vy = (b.lonlat[1] - a.lonlat[1]) * KM_LAT, wx = (lon - a.lonlat[0]) * kx, wy = (lat - a.lonlat[1]) * KM_LAT;
        const L2 = vx * vx + vy * vy, f = L2 ? Math.min(1, Math.max(0, (wx * vx + wy * vy) / L2)) : 0, d = Math.hypot(wx - vx * f, wy - vy * f);
        if (d < best.d) best = { s: a.s + (b.s - a.s) * f, d };
      }
      return best;
    },
    /** The line as lon/lat coordinates (for drawing), thinned to at most `max` points. */
    path(max = 2000) { const k = Math.max(1, Math.ceil(anchors.length / max)); return anchors.filter((_, i) => i % k === 0 || i === anchors.length - 1).map((a) => a.lonlat); },
  };
}

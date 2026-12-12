// ONE railway graph for Ottawa - Brockville - Toronto Union - Sarnia.
//   * Ottawa - Brockville: exactly the graph RailOps already ran (buildRegionNetwork: fitted alignment, per-CP tracks, Ottawa approach).
//   * Brockville - Union - Sarnia: every edge, switch and signal of RailwayAssets' `railwayassets.rail-network/1.0.0` export, with the
//     geometry the export describes (a chainage-true straight axis with `spacing` m between tracks; the 1.96 km Brockville link is the
//     NRWN-fitted polyline). Nothing is invented here: ids, lengths, switch wiring, signals and speed limits come from the export.
// RailOps adds only what a simulation needs on top of that data and labels it: positions of graph nodes are derived from the edges that
// carry coordinates, speed caps come from the export's fitted section caps (ESTIMATED, not limits), and yard attachments live in yards.js.
import { buildRegionNetwork } from "../region/build.js";
import { KMH } from "../sim/geo.js";

export const NET_FILE = "railnet/data/export/network.json";
/** The same export rebuilt by RailwayAssets' own generator with the sourced Kitchener-line corrections (data/railnet-overlay/corrections.json,
 *  scripts/railops-railnet-overlay.py). Served beside the pinned files, which stay byte-identical to RailwayAssets. */
export const NET_OVERLAY_FILE = "../overlay/railnet/network.json";
export const SPEEDS_FILE = "railnet/data/section_speeds.json";
export const SCHEMA = "railwayassets.rail-network/1.1.0";
/** Accepted exports. 1.1.0 (phase 5.2) adds traversable yard graphs (kind "yard", ids YARD.*), splits BND.usrc-west-oakville around the yard leads
 *  and lists variants; everything 1.0.0 carried is unchanged, so 1.0.0 still loads. */
export const SCHEMAS = ["railwayassets.rail-network/1.0.0", SCHEMA];

/** Polyline geometry with the interface RailwayAssets' Track and the sim's PathTrack expect: at(u) -> {x, y, heading, curvature}. */
export class Poly {
  constructor(pts, length) {
    this.pts = pts; this.length = length; this.cum = [0];
    for (let i = 1; i < pts.length; i++) this.cum.push(this.cum[i - 1] + Math.hypot(pts[i].x - pts[i - 1].x, pts[i].y - pts[i - 1].y));
    this.total = this.cum[this.cum.length - 1] || 1e-9;
    this.h = []; for (let i = 1; i < pts.length; i++) this.h.push(Math.atan2(pts[i].y - pts[i - 1].y, pts[i].x - pts[i - 1].x));
    this.straight = pts.length === 2;
  }
  _seg(t) { let lo = 0, hi = this.cum.length - 2; while (lo < hi) { const m = (lo + hi + 1) >> 1; if (this.cum[m] <= t) lo = m; else hi = m - 1; } return lo; }
  at(u) {
    const t = Math.min(Math.max(u / this.length, 0), 1) * this.total, i = this._seg(t), a = this.pts[i], b = this.pts[i + 1], f = (t - this.cum[i]) / ((this.cum[i + 1] - this.cum[i]) || 1);
    let k = 0;
    if (!this.straight) { const j = Math.min(i + 1, this.h.length - 1), d = this.h[j] - this.h[i], dh = Math.atan2(Math.sin(d), Math.cos(d)); k = dh / (((this.cum[j + 1] - this.cum[i]) / 2) || 1); }
    return { x: a.x + (b.x - a.x) * f, y: a.y + (b.y - a.y) * f, heading: this.h[i], curvature: k };
  }
}

// the export's lon/lat -> the simulation plane, with the SAME projection RailwayAssets built the plane with (geo/contract.js; was a rounded 111320/110574 m per degree)
import { lonlatToPlane } from "../geo/contract.js";

export function indexExport(N) {
  const win = Object.fromEntries(N.windows.map((w) => [w.id, w]));
  const st = Object.fromEntries(N.stations.map((s) => [s.id, s]));
  const stByWindow = Object.fromEntries(N.stations.filter((s) => s.window).map((s) => [s.window, s]));
  return { win, st, stByWindow, edges: Object.fromEntries(N.edges.map((e) => [e.id, e])) };
}

/** Section cap (km/h, ESTIMATED) at line chainage x from the export's fitted ranges; null when x is outside every range. */
export function capAt(S, x) { for (const r of S.ranges) if (x >= r.x0 && x <= r.x1) return r.cap_kmh; return null; }

export function buildNetNetwork(RA, D, N, S) {
  if (!SCHEMAS.includes(N.schema)) throw new Error(`unsupported network export ${N.schema} (expected ${SCHEMAS.join(" or ")})`);
  const net = buildRegionNetwork(RA, D), regionSpeed = net.speedOf;
  const F = N.frame, ch = Math.cos(F.heading), sh = Math.sin(F.heading), sp = F.spacing;
  const P = (x, k) => ({ x: F.x0 + x * ch - (k - 1) * sp * sh, y: F.y0 + x * sh + (k - 1) * sp * ch });
  const pos = {};                                     // node -> plane position, from the edges that carry (x, track)
  // An edge whose chainage span disagrees with its own length (the split BND.usrc-west-oakville.* edges of rail-network/1.1.0 keep x0/x1 of the unsplit 2 km
  // boundary; upstream H-054) is positioned from its length, never from x0/x1, so a train never covers more plane distance than the edge is long.
  const spanOk = (e) => e.x0 != null && e.track != null && Math.abs((e.x1 - e.x0) - e.length_m) < 2;
  for (const e of N.edges) if (spanOk(e) && e.kind !== "link") { pos[e.start] ??= P(e.x0, e.track); pos[e.end] ??= P(e.x1, e.track); }
  // edges without a track number (boundary stubs, the Silver turnout): continue from the end that already has a position, along the axis
  // with a small lateral drift for diverging turnouts (schematic: display and 3D placement only)
  for (let pass = 0; pass < 4; pass++) for (const e of N.edges) {
    if (e.kind === "link" || e.kind === "existing" || (pos[e.start] && pos[e.end])) continue;
    const L = e.length_m, drift = e.kind === "turnout" ? 0.1 * L : 0;
    if (pos[e.start]) { const a = pos[e.start]; pos[e.end] = { x: a.x + L * ch - drift * sh, y: a.y + L * sh + drift * ch }; }
    else if (pos[e.end]) { const b = pos[e.end]; pos[e.start] = { x: b.x - L * ch + drift * sh, y: b.y - L * sh - drift * ch }; }
  }
  net.N = N; net.nodePos = pos; net.exportEdges = new Set(); net.frame = F;
  const existing = new Set(N.edges.filter((e) => e.kind === "existing").map((e) => e.id));
  for (const id of existing) if (!net.edges[id]) throw new Error(`export edge ${id} (existing corridor) is not in the Ottawa - Brockville graph`);
  const o = F.plane_origin_lonlat;
  // Orientation: RegionWorld's line layer treats edge direction +1 as "towards Ottawa" (the order index grows that way). The export orients
  // its new edges by increasing line chainage x (away from Ottawa), so every non-link export edge is stored flipped (start <-> end, geometry
  // reversed, switch references and signals mirrored). The 1.96 km link already runs Brockville -> Ottawa side and is kept as exported.
  const flipped = new Set();
  for (const e of N.edges) {
    if (existing.has(e.id)) continue;
    const flip = e.kind !== "link";
    let pts;
    if (e.kind === "link") pts = e.geometry.map(([lo, la]) => lonlatToPlane(lo, la, o));
    else if (e.kind === "yard" && e.geometry?.length > 1) pts = e.geometry.map(([lo, la]) => lonlatToPlane(lo, la, o));   // 1.1.0 yard ladders: schematic lon/lat
    else if (spanOk(e)) pts = [P(e.x0, e.track), P(e.x1, e.track)];
    else { const a = pos[e.start], b = pos[e.end]; if (!a || !b) throw new Error(`no position for edge ${e.id}`); pts = [a, b]; }
    if (flip) { pts = [...pts].reverse(); flipped.add(e.id); }
    net.edges[e.id] = { id: e.id, cp: e.window ?? null, kind: e.kind, track: e.window && e.track != null ? `${e.window}.T${e.track}` : null, trackNo: e.track, trackS: null, start_node: flip ? e.end : e.start, end_node: flip ? e.start : e.end, length: e.length_m,
      geom: new Poly(pts, e.length_m), x0: e.x0, x1: e.x1, section: e.section ?? null, line: e.line, exported: true, flipped: flip, limits: e.speed_limits_ms };
    net.exportEdges.add(e.id);
  }
  const ref = ([id, w]) => [id, flipped.has(id) ? (w === "start" ? "end" : "start") : w];
  for (const s of N.switches) {
    if (net.switches[s.node]) continue;
    net.switches[s.node] = { node: s.node, toe: ref(s.toe), normal: ref(s.normal), reverse: ref(s.reverse), position: "normal", turnout: s.turnout, crossover: null, blocked: null, exported: true };
  }
  net.flipped = flipped;
  // ---- speed policy: existing corridor unchanged; new lines use the export's fitted section caps on main tracks, its limits elsewhere
  const winById = Object.fromEntries(N.windows.map((w) => [w.id, w]));
  const mainsOf = (w) => Math.max(1, Math.min(w.mains_lo ?? w.tracks, w.mains_hi ?? w.tracks));
  net.speedOf = (id) => {
    const e = net.edges[id];
    if (!e.exported) return regionSpeed(id);
    const xm = e.x0 == null ? null : (e.x0 + e.x1) / 2, cap = xm == null ? null : capAt(S, xm), lim = e.limits?.[0]?.[1];
    if (e.kind === "link") return (lim ?? 6.694);
    if (e.kind === "boundary") return 80 * KMH;
    if (e.kind === "block" || e.kind === "window-main") {
      const isMain = e.kind === "block" || e.trackNo <= mainsOf(winById[e.cp]);
      const c = cap == null ? 100 : cap;
      return Math.min(isMain ? c * KMH : 40 * KMH, lim ?? Infinity);
    }
    return lim ?? 13.4;                               // window loops (30 mph), crossovers, turnouts: the export's own limit
  };
  net.reindex(); net.nodeCount = Object.keys(net.edges).length;
  return net;
}

/** BFS over (edge, direction) states respecting switch topology: edge ids reachable from `startEdge` travelling `dir`. */
export function reachable(net, startEdge, dir = 1) {
  const seen = new Set(), stack = [[startEdge, dir]];
  while (stack.length) {
    const [e, d] = stack.pop(), k = `${e}|${d}`;
    if (seen.has(k)) continue; seen.add(k);
    for (const o of net.nextEndsAny([e, d > 0 ? "end" : "start"])) stack.push([o[0], o[1] === "start" ? 1 : -1]);
  }
  return new Set([...seen].map((k) => k.split("|")[0]));
}

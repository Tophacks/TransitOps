// Ottawa track network built from RailwayAssets' per-track data (corridor/data/transitops/OTT.routes.json): edges, switches,
// per-track and crossover geometry. Path finding and required switch positions are line-for-line ports of
// geometry/network.py (find_paths, required_positions); geometry is evaluated with RailwayAssets' own Track (viewer/js/track.js).
// TransitOps adds one thing the data does not have: the approach (OTT.APP), a straight-ish continuation of track 8 to the west that
// stands for the main line towards Fallowfield, so that trains can arrive, depart and shunt. It is a simulation assumption.

export const START = "start", END = "end";
export const APPROACH_LENGTH = 900;                 // m of main line modelled west of the ladder (assumption)
export const APP_PIECE = 100;

export class Network {
  /** `approach: false` builds any other control point (Fallowfield, Smiths Falls, Brockville ...) from its routes file: no Ottawa-only approach arc. */
  constructor(ott, RA, { approach = true } = {}) {
    this.ott = ott;
    const { Track } = RA.modules.track;
    this.Track = Track;
    this.tracks = {};                                 // "OTT.T3" -> Track
    for (const [id, t] of Object.entries(ott.tracks)) this.tracks[id] = new Track(t);
    this.edges = {};
    for (const [id, e] of Object.entries(ott.edges)) {
      const g = e.kind === "crossover" || (e.elements && !e.track) ? new Track({ name: id, length: e.length, closed: false, elements: e.elements })
        : { at: (u) => this.tracks[e.track].at(e.track_s[0] + u), length: e.length };
      this.edges[id] = { id, kind: e.kind, track: e.track ?? null, trackS: e.track_s ?? null, start_node: e.start_node, end_node: e.end_node, length: e.length, geom: g };
    }
    this.approach = null; this.appPieces = [];
    if (approach) {
      // approach: arc continuing track 8 backwards from the window start (same curvature as T8's first element), cut into 100 m
      // pieces (OTT.APP.0 west ... OTT.APP.8 at the ladder) so that trains can hold at piece boundaries (assumed block sections)
      const t8 = this.tracks["OTT.T8"], p0 = t8.at(0), k = t8.elements[0].k0, L = APPROACH_LENGTH;
      const h0 = p0.heading - k * L;
      const x0 = p0.x - (Math.sin(p0.heading) - Math.sin(h0)) / k, y0 = p0.y + (Math.cos(p0.heading) - Math.cos(h0)) / k;
      const app = new Track({ name: "OTT.APP", length: L, closed: false, elements: [{ kind: "arc", s0: 0, length: L, k0: k, k1: k, x0, y0, h0 }] });
      this.approach = app; this.appPieces = [];
      for (let i = 0; i < L / APP_PIECE; i++) {
        const id = `OTT.APP.${i}`, last = i === L / APP_PIECE - 1;
        this.edges[id] = { id, kind: "approach", track: null, trackS: null, start_node: `OTT.APP.n${i}`, end_node: last ? "OTT.W8" : `OTT.APP.n${i + 1}`,
          length: APP_PIECE, geom: { at: (u) => app.at(i * APP_PIECE + u), length: APP_PIECE } };
        this.appPieces.push(id);
      }
    }
    this.switches = {};
    for (const s of ott.switches) this.switches[s.id] = { node: s.id, toe: s.toe, normal: s.normal, reverse: s.reverse, position: "normal", turnout: s.turnout, crossover: s.crossover, blocked: null };
  }
  endNode(ref) { const e = this.edges[ref[0]]; return ref[1] === START ? e.start_node : e.end_node; }
  /** Adjacency index node -> [[edge, "start"|"end"], ...]; built on first use. Call reindex() after adding or re-wiring edges. */
  reindex() { this._endIdx = null; }
  endsAt(node) {
    if (!this._endIdx) {
      const ix = (this._endIdx = new Map());
      for (const e of Object.values(this.edges)) {
        let a = ix.get(e.start_node); if (!a) ix.set(e.start_node, (a = [])); a.push([e.id, START]);
        let b = ix.get(e.end_node); if (!b) ix.set(e.end_node, (b = [])); b.push([e.id, END]);
      }
    }
    return (this._endIdx.get(node) ?? []).map((r) => [r[0], r[1]]);
  }
  _sameRef(a, b) { return a[0] === b[0] && a[1] === b[1]; }
  nextEnds(entering) {                               // geometry/network.py next_ends (no crossings at Ottawa)
    const node = this.endNode(entering), sw = this.switches[node];
    if (sw) {
      if (this._sameRef(entering, sw.toe)) return [sw[sw.position]];
      for (const name of ["normal", "reverse"]) if (this._sameRef(entering, sw[name])) return [sw.toe];
      throw new Error(`${entering} is not attached to switch ${node}`);
    }
    return this.endsAt(node).filter((r) => !this._sameRef(r, entering));
  }
  /** All simple edge paths from start=[edge,dir], obeying node topology and ignoring the set switch positions. */
  findPaths(start, goalEdge = null, maxEdges = 12) {
    const out = [];
    const walk = (cur, path) => {
      const arrive = [cur[0], cur[1] > 0 ? END : START];
      const node = this.endNode(arrive), sw = this.switches[node];
      let options;
      if (sw) options = this._sameRef(arrive, sw.toe) ? [sw.normal, sw.reverse] : ([sw.normal, sw.reverse].some((r) => this._sameRef(arrive, r)) ? [sw.toe] : []);
      else options = this.endsAt(node).filter((r) => !this._sameRef(r, arrive));
      const terminal = !options.length || path.length >= maxEdges;
      if (terminal && goalEdge === null) out.push(path);
      for (const o of options) {
        const nxt = [o[0], o[1] === START ? 1 : -1];
        if (path.some((p) => p[0] === nxt[0])) continue;
        if (goalEdge !== null && nxt[0] === goalEdge) { out.push([...path, nxt]); continue; }
        walk(nxt, [...path, nxt]);
      }
    };
    walk(start, [start]);
    return out;
  }
  /** Switch positions a path needs without run-through (geometry/network.py required_positions). Throws if a switch is needed both ways. */
  requiredPositions(path) {
    const need = {};
    for (let i = 0; i + 1 < path.length; i++) {
      const [eid, d] = path[i], [nid, nd] = path[i + 1];
      const arrive = [eid, d > 0 ? END : START], node = this.endNode(arrive), sw = this.switches[node];
      if (!sw) continue;
      const leave = [nid, nd > 0 ? START : END];
      let pos;
      if (this._sameRef(arrive, sw.toe)) pos = this._sameRef(leave, sw.normal) ? "normal" : "reverse";
      else pos = this._sameRef(arrive, sw.normal) ? "normal" : "reverse";
      if ((need[node] ?? pos) !== pos) throw new Error(`path needs switch ${node} in both positions`);
      need[node] = pos;
    }
    return need;
  }
  /** Shortest path (by length) from start to goalEdge arriving with the given direction, or null. */
  shortestPath(start, goalEdge, goalDir) {
    const ps = this.findPaths(start, goalEdge, 40).filter((p) => p[p.length - 1][1] === goalDir);
    let best = null, bl = Infinity;
    for (const p of ps) { const l = p.reduce((a, [e]) => a + this.edges[e].length, 0); if (l < bl) { best = p; bl = l; } }
    return best;
  }
}

/** A train's path as one chainage line: path.at(s) = {x,y,heading,curvature}; same interface as RailwayAssets' Track. */
export class PathTrack {
  constructor(net, steps) {
    this.net = net; this.steps = steps.map(([e, d]) => [e, d]);
    this.offsets = [0];
    for (const [e] of this.steps) this.offsets.push(this.offsets[this.offsets.length - 1] + net.edges[e].length);
    this.length = this.offsets[this.offsets.length - 1];
    this.closed = false;
  }
  index(s) {
    const o = this.offsets; let lo = 0, hi = this.steps.length - 1;
    while (lo < hi) { const m = (lo + hi + 1) >> 1; if (o[m] <= s) lo = m; else hi = m - 1; }
    return lo;
  }
  at(s) {
    const n = this.steps.length;
    if (s <= 0 || s >= this.length) {                // extend as a tangent beyond the ends
      const edge = s <= 0 ? 0 : n - 1, [e, d] = this.steps[edge], E = this.net.edges[e];
      const u = s <= 0 ? (d > 0 ? 0 : E.length) : (d > 0 ? E.length : 0), p = E.geom.at(u);
      const h = d > 0 ? p.heading : p.heading + Math.PI, off = s <= 0 ? s : s - this.length;
      return { x: p.x + off * Math.cos(h), y: p.y + off * Math.sin(h), heading: h, curvature: 0 };
    }
    const i = this.index(s), [e, d] = this.steps[i], E = this.net.edges[e], loc = s - this.offsets[i];
    if (d > 0) return E.geom.at(loc);
    const p = E.geom.at(E.length - loc);
    return { x: p.x, y: p.y, heading: p.heading + Math.PI, curvature: -p.curvature };
  }
  /** Edge ids touched by a train whose front is at s and which is L long (signalling.system.edges_covered). */
  covered(s, L) {
    const lo = Math.max(0, s - L), hi = Math.min(this.length, s), out = new Set();
    for (let i = 0; i < this.steps.length; i++) if (this.offsets[i] < hi && this.offsets[i + 1] > lo) out.add(this.steps[i][0]);
    return out;
  }
  /** Track chainage at path chainage s on a platform/yard track edge: {track, s, dir} or null on crossovers/approach. */
  trackAt(s) {
    const i = this.index(Math.min(Math.max(s, 0), this.length - 1e-9)), [e, d] = this.steps[i], E = this.net.edges[e];
    if (!E.track) return null;
    const loc = Math.min(Math.max(s - this.offsets[i], 0), E.length);
    return { track: E.track, s: d > 0 ? E.trackS[0] + loc : E.trackS[1] - loc, dir: d };
  }
}

// endsAt() scanned every edge (fine for Ottawa's ~60 edges); the region graph has ~200, so index the node -> ends map once.
const _endsAt = Network.prototype.endsAt;
Network.prototype.endsAt = function (node) {
  if (!this._nodeIdx) {
    const m = new Map(); const add = (n, r) => { (m.get(n) ?? m.set(n, []).get(n)).push(r); };
    for (const e of Object.values(this.edges)) { add(e.start_node, [e.id, START]); add(e.end_node, [e.id, END]); }
    this._nodeIdx = m;
  }
  return this._nodeIdx.get(node)?.map((r) => [...r]) ?? [];
};

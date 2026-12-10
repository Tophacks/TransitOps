// Spatial index over the track graph: edges are sampled coarsely and bucketed into square tiles. It serves scene streaming (which
// pieces of which edges lie in a tile), picking (nearest edge to a ground point) and the train-to-camera distance classes.
// Pure data, no rendering: runs under node for tests and benchmarks.
export const TILE = 1000;
const key = (ix, iy) => `${ix},${iy}`;
export const tileOf = (x, y) => [Math.floor(x / TILE), Math.floor(y / TILE)];

export class SpatialIndex {
  constructor(net, { step = 20 } = {}) {
    this.net = net; this.step = step; this.tiles = new Map(); this.samples = 0;
    for (const e of Object.values(net.edges)) this._addEdge(e);
  }
  _addEdge(e) {
    const n = Math.max(2, Math.ceil(e.length / this.step) + 1);
    let run = null;
    for (let i = 0; i < n; i++) {
      const u = (i / (n - 1)) * e.length, p = e.geom.at(u), [ix, iy] = tileOf(p.x, p.y), k = key(ix, iy);
      this.samples++;
      if (!run || run.k !== k) {
        if (run) run.u1 = u;                                   // runs overlap by one sample so ribbons are gap-free across tiles
        run = { edge: e.id, k, u0: i === 0 ? 0 : u - (e.length / (n - 1)), u1: u, ix, iy, x0: p.x, y0: p.y };
        (this.tiles.get(k) ?? this.tiles.set(k, []).get(k)).push(run);
      } else run.u1 = u;
    }
  }
  runs(ix, iy) { return this.tiles.get(key(ix, iy)) ?? []; }
  /** Tiles (as [ix, iy]) that contain track and lie within r metres (Chebyshev, by tile) of a point. */
  tilesNear(x, y, r) {
    const [cx, cy] = tileOf(x, y), n = Math.ceil(r / TILE), out = [];
    for (let dx = -n; dx <= n; dx++) for (let dy = -n; dy <= n; dy++) if (this.tiles.has(key(cx + dx, cy + dy))) out.push([cx + dx, cy + dy]);
    return out;
  }
  /** Nearest sampled point of any edge within maxD of (x, y): { edge, x, y, d, u } or null. */
  nearest(x, y, maxD = 6) {
    const [cx, cy] = tileOf(x, y), n = Math.ceil(maxD / TILE) || 1;
    let best = null;
    for (let dx = -n; dx <= n; dx++) for (let dy = -n; dy <= n; dy++) for (const r of this.runs(cx + dx, cy + dy)) {
      const E = this.net.edges[r.edge], L = r.u1 - r.u0, m = Math.max(2, Math.ceil(L / 4) + 1);
      for (let i = 0; i < m; i++) {
        const u = Math.min(E.length, Math.max(0, r.u0 + (i / (m - 1)) * L)), p = E.geom.at(u), d = Math.hypot(p.x - x, p.y - y);
        if (d < maxD && (!best || d < best.d)) best = { edge: r.edge, x: p.x, y: p.y, d, u };
      }
    }
    return best;
  }
  get tileCount() { return this.tiles.size; }
}

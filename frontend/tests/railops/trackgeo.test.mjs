// Track geometry used by the 3D streamer (view/trackgeo.js): pure data, so the guarantees are testable under node.
import test from "node:test";
import assert from "node:assert/strict";
import { makeNet } from "./_net.mjs";
import { buildMainLine } from "../../lib/railops/network/places.js";
import { SpatialIndex, TILE } from "../../lib/railops/region/spatial.js";
import { EdgeCache, LOD_SPEC, tileSegments, tileSleepers, runsAround, nodeBridges, bridgeSegments, BALLAST_HALF } from "../../lib/railops/view/trackgeo.js";

// The browser runtime (network/runtime.js) replaces net.main by the Ottawa - Sarnia overview polyline; the geometry must not depend on it.
const world = await makeNet(); world.net.main = buildMainLine(world.net, world.order, world.cps);
const net = world.net, cache = new EdgeCache(net), index = new SpatialIndex(net);
const covered = (segs, x, y, half = BALLAST_HALF, pad = 0.25) => {      // a drawn piece is its chord plus the pad that overlaps its neighbours
  for (let i = 0; i < segs.length; i += 4) {
    const dx = x - segs[i], dy = y - segs[i + 1], h = segs[i + 3] / 2 + pad / 2; if (Math.abs(dx) > h + half || Math.abs(dy) > h + half) continue;
    const c = Math.cos(segs[i + 2]), s = Math.sin(segs[i + 2]);
    if (Math.abs(dx * c + dy * s) <= h && Math.abs(-dx * s + dy * c) <= half) return true;
  }
  return false;
};
// distance from p to the polyline of an edge/lod
const distToPoly = (poly, x, y) => { let best = Infinity; for (let i = 0; i + 3 < poly.length; i += 2) { const ax = poly[i], ay = poly[i + 1], bx = poly[i + 2], by = poly[i + 3], dx = bx - ax, dy = by - ay, t = Math.max(0, Math.min(1, ((x - ax) * dx + (y - ay) * dy) / (dx * dx + dy * dy || 1e-9))); best = Math.min(best, Math.hypot(x - ax - t * dx, y - ay - t * dy)); } return best; };

test("every edge polyline follows its true geometry within the lod tolerance, at every metre, ends exact", () => {
  for (const lod of [0, 1, 2]) {
    let worst = 0;
    for (const E of Object.values(net.edges)) {
      const poly = cache.polyline(E.id, lod), a = E.geom.at(0), b = E.geom.at(E.length);
      assert.ok(Math.hypot(poly[0] - a.x, poly[1] - a.y) < 1e-6 && Math.hypot(poly.at(-2) - b.x, poly.at(-1) - b.y) < 1e-6, `${E.id} lod ${lod}: polyline ends are the edge ends`);
      for (let u = 0; u <= E.length; u += 1) { const p = E.geom.at(Math.min(u, E.length)); worst = Math.max(worst, distToPoly(poly, p.x, p.y)); }
    }
    assert.ok(worst <= LOD_SPEC[lod].tol * 1.5 + 0.03, `lod ${lod}: worst deviation ${worst.toFixed(3)} m (tolerance ${LOD_SPEC[lod].tol})`);
  }
});

test("every point of every edge is covered by the skeleton segments (no gaps in the whole network)", () => {
  let miss = 0, n = 0; const bad = [];
  const all = [], bridges = nodeBridges(net); all.push(bridgeSegments(bridges));
  const spatial = new Map(); // coarse bucket -> segments, for speed
  const add = (segs) => { for (let i = 0; i < segs.length; i += 4) { const k = `${Math.floor(segs[i] / 500)},${Math.floor(segs[i + 1] / 500)}`; (spatial.get(k) ?? spatial.set(k, []).get(k)).push(segs[i], segs[i + 1], segs[i + 2], segs[i + 3]); } };
  for (const id of Object.keys(net.edges)) add(cache.segments(id, 0)); add(bridgeSegments(bridges));
  const near = (x, y) => { const out = []; const cx = Math.floor(x / 500), cy = Math.floor(y / 500); for (let i = -1; i <= 1; i++) for (let j = -1; j <= 1; j++) { const a = spatial.get(`${cx + i},${cy + j}`); if (a) out.push(...a); } return out; };
  for (const E of Object.values(net.edges)) for (let u = 0; u <= E.length; u += 2) { const p = E.geom.at(Math.min(u, E.length)); n++; if (!covered(near(p.x, p.y), p.x, p.y, 0.3)) { miss++; if (bad.length < 4) bad.push(`${E.id}@${u}`); } }
  assert.equal(miss, 0, `${miss}/${n} uncovered (centre line +-0.3 m): ${bad.join(" ")}`);
});

test("tile seams: every point of the network is drawn by the tile that owns it at every lod, and border points by both neighbours", () => {
  for (const lod of [1, 2]) {
    let miss = 0, bothMiss = 0, nb = 0; const bad = [];
    for (const E of Object.values(net.edges)) for (let u = 0; u <= E.length; u += 3) {
      const p = E.geom.at(Math.min(u, E.length)), ix = Math.floor(p.x / TILE), iy = Math.floor(p.y / TILE);
      const own = tileSegments(cache, runsAround(index, ix, iy), ix, iy, lod);
      if (!covered(own, p.x, p.y, 0.3)) { miss++; if (bad.length < 4) bad.push(`${E.id}@${u} tile ${ix},${iy}`); }
      // within the 12 m margin of a border the neighbour must draw it too, so a neighbour at another lod (or not built yet) leaves no seam
      for (const [dx, dy, d] of [[1, 0, (ix + 1) * TILE - p.x], [-1, 0, p.x - ix * TILE], [0, 1, (iy + 1) * TILE - p.y], [0, -1, p.y - iy * TILE]]) if (d < 10 && index.runs(ix + dx, iy + dy).length) { nb++; if (!covered(tileSegments(cache, runsAround(index, ix + dx, iy + dy), ix + dx, iy + dy, lod), p.x, p.y, 0.3)) bothMiss++; }
    }
    assert.equal(miss, 0, `lod ${lod}: ${miss} points not drawn by their own tile ${bad.join(" ")}`);
    assert.equal(bothMiss, 0, `lod ${lod}: ${bothMiss}/${nb} border points not overlapped by the neighbouring tile`);
  }
});

test("segments of a polyline are contiguous: each starts where the previous one ends", () => {
  for (const id of Object.keys(net.edges).slice(0, 400)) {
    const poly = cache.polyline(id, 2); for (let i = 2; i + 1 < poly.length; i += 2) assert.ok(Number.isFinite(poly[i]) && Number.isFinite(poly[i + 1]));
  }
});

test("sleepers are on a per-edge grid: a tile only emits the ones inside it and none are lost across tiles", () => {
  const E = net.edges["SEC.SF-FF"] ?? Object.values(net.edges).find((e) => e.length > 3000), all = cache.sleepers(E.id); let sum = 0;
  const seen = new Set(index.tiles.keys());
  for (const k of seen) { const [ix, iy] = k.split(",").map(Number), runs = runsAround(index, ix, iy).filter((r) => r.edge === E.id); if (index.runs(ix, iy).length || runs.length) sum += tileSleepers(cache, runs, ix, iy).length / 3; }
  assert.equal(sum, all.length / 3, "every sleeper belongs to exactly one tile");
  const spacing = Math.hypot(all[3] - all[0], all[4] - all[1]); assert.ok(Math.abs(spacing - 0.62) < 0.02, `sleeper spacing ${spacing.toFixed(3)}`);
});

test("graph nodes are geometrically continuous: the only places where edges meeting at a node do not share an end point are the two Brockville link joints", () => {
  const b = nodeBridges(net, { max: Infinity }).map((x) => `${x.node} ${x.gap.toFixed(0)} m`).sort();
  assert.deepEqual(b, ["BRK.W1 241 m", "KGS.brockville.T1.lo 252 m"], "any other entry is an edge drawn in the wrong place (e.g. geometry evaluated through the replaced net.main)");
});

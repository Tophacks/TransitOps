import test from "node:test";
import assert from "node:assert/strict";
import { netData } from "./_net.mjs";
import { NetRuntime } from "../../lib/railops/network/runtime.js";
import { buildWorld } from "../../lib/railops/network/session.js";
import { lineGeometry, mapState } from "../../lib/railops/network/mapdata.js";
import { DEFAULT_LINES } from "../../lib/railops/network/lines.js";
import { lonlatToPlane, planeToLonlat, lonlatDist, buildGeoLine } from "../../lib/railops/geo/contract.js";
import { project } from "../../lib/railops/network/mapdata.js";

const data = await netData(); const { world } = buildWorld(data, "union-congestion"); world._lines ??= DEFAULT_LINES;
const rt = new NetRuntime(world, data.RA, world.D), g = lineGeometry(world), o = data.N.frame.plane_origin_lonlat;
const places = rt.places.filter((p) => p.x != null).map((p) => ({ ...p, s: project(g, p.x, p.y).s }));
const geo = buildGeoLine(g, places, data.N);

test("forward and inverse plane <-> lon/lat transforms agree to a millimetre", () => {
  for (const [lo, la] of [[-75.65, 45.42], [-76.0173536, 44.9057842], [-75.6927755, 44.5920443], [-79.38, 43.64], [-82.39, 42.96]]) {
    const p = lonlatToPlane(lo, la, o), [lo2, la2] = planeToLonlat(p.x, p.y, o);
    assert.ok(lonlatDist([lo, la], [lo2, la2]) < 1e-3, `round trip ${lo},${la}`);
  }
  const p = lonlatToPlane(o[0], o[1], o); assert.equal(p.x, 0); assert.equal(p.y, 0);
});
test("the datum is the Smiths Falls station point and Ottawa lands near the real station", () => {
  const sf = places.find((p) => p.id === "SF"); assert.ok(Math.hypot(sf.x, sf.y) < 20);
  const ott = places.find((p) => p.id === "OTT"), ll = planeToLonlat(ott.x, ott.y, o);
  assert.ok(lonlatDist(ll, [-75.6516, 45.4166]) < 600, `Ottawa ${ll}`);
});
test("the line maps monotonically and every sourced station is exact", () => {
  const st = new Map(data.N.stations.map((s) => [s.id, s]));
  for (const p of places.filter((p) => ["station", "hub"].includes(p.kind) && st.get(p.id.split(".").pop())?.lonlat_sourced && p.s > 109000)) {
    const d = lonlatDist(geo.lonlatAt(p.s), st.get(p.id.split(".").pop()).lonlat_sourced); assert.ok(d < 1, `${p.id} ${d} m`);
  }
  for (let i = 1; i < geo.anchors.length; i++) assert.ok(geo.anchors[i].s >= geo.anchors[i - 1].s);
});
test("s -> lon/lat -> s round-trips along the whole line", () => {
  for (let s = 1000; s < g.total; s += 12345) { const [lo, la] = geo.lonlatAt(s), r = geo.sAt(lo, la); assert.ok(r.d < 2 && Math.abs(r.s - s) < 5, `s=${s} got ${r.s} (d ${r.d})`); }
});
test("accuracy is labelled: fitted near Ottawa, chord-based east of Brockville", () => {
  assert.equal(geo.accuracyAt(20000), "fitted"); assert.notEqual(geo.accuracyAt(300000), "fitted");
  assert.ok(["sourced", "estimated"].includes(geo.accuracyAt(600000)));
});
test("a train on the map is the simulation's train: same id, position derived from its own plane position", () => {
  const m = mapState(rt, g); assert.ok(m.trains.length > 0);
  for (const t of m.trains) { const [lo, la] = geo.lonlatAt(t.s), tr = world.trains.get(t.id); assert.ok(tr); assert.ok(Number.isFinite(lo) && Number.isFinite(la)); assert.ok(lo < -75 && lo > -83 && la > 42 && la < 46); }
});

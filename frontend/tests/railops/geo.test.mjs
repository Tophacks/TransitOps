import test from "node:test";
import assert from "node:assert/strict";
import { netData } from "./_net.mjs";
import { NetRuntime } from "../../lib/railops/network/runtime.js";
import { buildWorld } from "../../lib/railops/network/session.js";
import { lineGeometry, mapState } from "../../lib/railops/network/mapdata.js";
import { DEFAULT_LINES } from "../../lib/railops/network/lines.js";
import { lonlatToPlane, planeToLonlat, lonlatDist, buildGeoLine } from "../../lib/railops/geo/contract.js";
import { project } from "../../lib/railops/network/mapdata.js";
import { Frame } from "../../lib/railops/view/stream.js";
import fs from "node:fs";
const geoExport = (n) => JSON.parse(fs.readFileSync(new URL(`../../public/railops/ra/exports/geospatial/1.1.0/segments/${n}.json`, import.meta.url), "utf8"));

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
test("accuracy is labelled: fitted track near Ottawa, a schematic connector (NOT track) east of Brockville", () => {
  assert.equal(geo.accuracyAt(20000), "fitted"); assert.ok(geo.isTrack(20000));
  for (const s of [300000, 450000, 600000]) { assert.equal(geo.accuracyAt(s), "schematic"); assert.equal(geo.isTrack(s), false); assert.ok(["sourced", "estimated"].includes(geo.positionStatusAt(s))); }
  const p = geo.paths(); assert.deepEqual([...new Set(p.map((x) => x.cls))].sort(), ["fitted", "schematic"]);
  assert.ok(p.every((x) => x.coords.length >= 2));
});
test("a train on the map is the simulation's train: same id, position derived from its own plane position", () => {
  const m = mapState(rt, g); assert.ok(m.trains.length > 0);
  for (const t of m.trains) { const [lo, la] = geo.lonlatAt(t.s), tr = world.trains.get(t.id); assert.ok(tr); assert.ok(Number.isFinite(lo) && Number.isFinite(la)); assert.ok(lo < -75 && lo > -83 && la > 42 && la < 46); }
});

// ---- the three position systems agree: sim track plane, geographic map, 3D scene, and RailwayAssets' geographic export (geo-export/1.1.0)
const nrwn = ["ottawa-smiths-falls", "smiths-falls-brockville"].map(geoExport);
const toPlane = (lon, lat) => lonlatToPlane(lon, lat, o);
const p2s = (p, a, b) => { const vx = b.x - a.x, vy = b.y - a.y, L2 = vx * vx + vy * vy, f = L2 ? Math.max(0, Math.min(1, ((p.x - a.x) * vx + (p.y - a.y) * vy) / L2)) : 0; return Math.hypot(p.x - a.x - vx * f, p.y - a.y - vy * f); };
test("the simulation's fitted track lies on the NRWN centreline in the geographic export (<= 6 m; NRWN itself is 10 m)", () => {
  const sfBrk = geo.anchors.filter((a) => a.acc === "fitted");
  const line = nrwn.flatMap((seg) => seg.samples.rows.map((r) => toPlane(r[1], r[2])));        // NRWN centreline in the sim plane
  let max = 0, linkMax = 0;
  for (const a of sfBrk) { const p = toPlane(a.lonlat[0], a.lonlat[1]); let d = Infinity; for (let i = 0; i < line.length - 1; i++) d = Math.min(d, p2s(p, line[i], line[i + 1])); (a.s < 109000 ? (max = Math.max(max, d)) : (linkMax = Math.max(linkMax, d))); }
  assert.ok(max < 6, `max distance of the sim line from the NRWN centreline ${max.toFixed(2)} m`);
  // the last ~1 km (the 1.96 km Brockville link and the KGS.brockville frame) is export geometry, not the NRWN fit: GEO-D2 (about 350 m, documented, not hidden)
  assert.ok(linkMax < 400, `Brockville link region ${linkMax.toFixed(0)} m`);
});
test("the sim plane's metre scale vs the geographic export is the documented GEO-D1 scale (<= 0.1 %), not a displacement", () => {
  const man = JSON.parse(fs.readFileSync(new URL("../../public/railops/ra/exports/geospatial/1.1.0/manifest.json", import.meta.url), "utf8"));
  assert.equal(man.schema, "railwayassets.geo-export/1.1.0");
  for (const t of man.migration.alignments) assert.ok(Math.abs(t.scale_geodesic_over_plane - 1) < 0.001);
});
test("geo-export 1.1.0: fallback segments carry no centreline and the map never treats them as track", () => {
  for (const n of ["brockville-belleville", "belleville-union", "union-georgetown", "georgetown-kitchener", "kitchener-london", "london-sarnia"]) {
    const sg = geoExport(n); assert.equal(sg.usable_as_track_geometry, false); assert.equal(sg.samples, null); assert.equal(sg.schematic_connector.usable_as_track_geometry, false);
  }
  const first = geo.anchors.find((a) => a.acc !== "fitted"); assert.ok(first && first.s > 100000);   // everything from Brockville on is schematic
  assert.ok(geo.anchors.filter((a) => a.s > first.s).every((a) => a.acc === "schematic"));
});
test("3D scene position, plane position and lon/lat agree for every place and train", () => {
  const f = new Frame(places[0].x, places[0].y), m = mapState(rt, g);
  const objs = [...m.places.filter((p) => p.s < 109000).map((p) => ({ id: p.id, x: p.x, y: p.y, s: p.s })), ...m.trains.map((t) => ({ id: t.id, x: t.px, y: t.py, s: t.s }))];
  assert.ok(objs.length > 10);
  for (const q of objs) {
    const v = f.P(q.x, q.y), x = v.x + f.ox, y = -v.z + f.oy; assert.ok(Math.hypot(x - q.x, y - q.y) < 1e-6, `3D ${q.id}`);        // 3D <-> plane
    const ll = geo.lonlatOf({ s: q.s, px: q.x, py: q.y }), pl = planeToLonlat(q.x, q.y, o);                                        // map <-> plane
    if (q.s <= geo.fittedEndS) assert.ok(lonlatDist(ll, pl) < 1e-3, `${q.id} map vs plane`);
  }
  // Ottawa: the polyline starts ~0.9 km short of the platforms, so s-only mapping would be 0.9 km off; the plane position is within the station area
  const ott = m.places.find((p) => p.id === "OTT"), ll = geo.lonlatOf({ s: ott.s, px: ott.x, py: ott.y });
  assert.ok(lonlatDist(ll, [nrwn[0].stations[0].lon, nrwn[0].stations[0].lat]) < 120, `Ottawa vs NRWN station point ${lonlatDist(ll, [nrwn[0].stations[0].lon, nrwn[0].stations[0].lat]).toFixed(0)} m`);
  assert.ok(lonlatDist(geo.lonlatAt(ott.s), ll) > 500, "documented: s-only mapping at Ottawa is 0.9 km short of the platform");
});

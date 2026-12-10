// Phase 3: permanent station environments. Every export station is a registry record with platforms, boarding faces, building, access, lighting;
// the records live in the world data (not in the view) so stations exist whether or not meshes are loaded.
import test from "node:test";
import assert from "node:assert/strict";
import { makeNet, netData } from "./_net.mjs";
import { StationEnvLayer } from "../../lib/railops/view/stationview.js";

test("every station of the export is a permanent registry record with platforms matching the export", async () => {
  const { N } = await netData(), w = await makeNet({ trips: [] }), E = w.D.stationEnv;
  assert.equal(Object.keys(E.stations).length, N.stations.length);
  for (const s of N.stations) {
    const r = E.stations[s.id]; assert.ok(r, s.id); assert.equal(r.name, s.name); assert.ok(r.operator.length >= 1);
    if (r.visual === "glb") { assert.equal(r.platforms.length, s.platforms.length); continue; }
    assert.equal(r.platforms.length, s.platforms.length, `${s.id} platforms`);
    assert.ok(r.building && r.building.len > 0 && r.lighting && r.road && r.canopyHeight > 3, `${s.id} provisions`);
    for (const p of r.platforms) { assert.ok(p.length > 100 && p.width >= 0.9 && p.heightM > 0, `${s.id}.${p.id}`); assert.ok(p.boarding.length >= 1); for (const t of p.tracks) assert.ok(w.net.edges[w.cps[r.cp].doc.tracks[t]?.edges?.[0]?.edge], `${t} exists in the graph`); }
  }
  assert.ok(E.report.procedural >= 20 && E.report.glb === 3);
});

test("platform decks never overlap a track of their own station window (lateral clearance)", async () => {
  const w = await makeNet({ trips: [] });
  for (const r of Object.values(w.D.stationEnv.stations)) {
    if (r.visual !== "procedural") continue;
    for (const p of r.platforms) for (let k = 1; k <= r.tracks; k++) { const lat = (k - 1) * r.trackSpacing; assert.ok(lat < p.lat0 - 1.0 || lat > p.lat1 + 1.0, `${r.id}.${p.id} overlaps track ${k}`); }
    assert.ok(r.building.lat + r.building.dep / 2 < Math.min(...r.platforms.map((p) => p.lat0)) - 3, `${r.id} building clear of platforms`);
  }
});

test("stations are listed as places at their own position and every GO/VIA stop of the timetable has an environment", async () => {
  const { STOPS } = await import("../../lib/railops/network/services.js"), w = await makeNet({ trips: [] }), E = w.D.stationEnv;
  for (const s of STOPS) assert.ok(E.stations[s.key], `${s.key} has an environment`);
  const kg = w.D.stationEnv.stations.kingston, pl = w.placesFn().find((p) => p.id === "KGS.kingston");
  assert.ok(Math.hypot(pl.x - kg.x, pl.y - kg.y) < 1, "place at the station");
  for (const id of ["oshawa", "guildwood", "union", "malton", "brampton", "georgetown", "kitchener"]) assert.ok(E.stations[id].operator.includes("go"), id);
});

test("visual levels are distance rules only; the registry is independent of any layer", async () => {
  const w = await makeNet({ trips: [] }), layer = new StationEnvLayer({ add() {}, remove() {} }, { anchor: () => () => {} }, w);
  assert.equal(layer.levelFor(100), 2); assert.equal(layer.levelFor(1000), 1); assert.equal(layer.levelFor(5000), 0); assert.equal(layer.loaded().length, 0);
  assert.equal(Object.keys(w.D.stationEnv.stations).length, 25);
  w.D.stationEnv.stations.kingston.status === "permanent" || assert.fail("permanent");
});

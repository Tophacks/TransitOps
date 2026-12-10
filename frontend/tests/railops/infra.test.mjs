// Infrastructure loader: registry classification, LOD resolution, placement conventions, nav frames, turnout poses, platform faces and
// door alignment, checked against the vendored RailwayAssets data (nothing mocked).
import test from "node:test";
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { BASE, getRA, nodeIO } from "./_ra.mjs";
import { AssetRegistry, TIER, tally } from "../../lib/railops/infra/registry.js";
import { stationPlacement, localMatrix, navFrame, navItems, turnoutPose, turnoutAssetId, turnoutFit, turnoutExtent, faceStrip, alignConsistToFace } from "../../lib/railops/infra/frames.js";
import { CORRIDOR_CPS, GTA_STATION_IDS, YARD_IDS, GO_CONSISTS, VIA_CONSISTS, loadCorridorCP, loadGtaStation, stationFeatureInventory, throatRoutes } from "../../lib/railops/infra/catalog.js";
import { Network } from "../../lib/railops/sim/network.js";

const reg = await AssetRegistry.load(nodeIO);
const RA = await getRA();
const read = async (rel) => JSON.parse(await nodeIO.readText(rel));

test("registry: 130 upstream assets; tiers keep approval and review separate; every vendored file exists", () => {
  assert.equal(reg.manifest.assets.length, 130);
  assert.equal(reg.pin.commit, "b258e3cb2c3bebe11ed8450785aa632bfbc25c71");
  assert.equal(reg.tier("via-rail.siemens-scv42").tier, TIER.APPROVED);
  assert.equal(reg.tier("signal.generic-mast-3").tier, TIER.APPROVED);
  assert.equal(reg.tier("track.turnout-up-no15-136-141lb-lh").tier, TIER.APPROVED);
  assert.equal(reg.tier("gta.brampton").tier, TIER.APPROVED);
  assert.equal(reg.tier("via-rail.fallowfield-station-generic").tier, TIER.PROVISIONAL);
  assert.equal(reg.tier("via-rail.ottawa-station-generic-rev2").tier, TIER.PROVISIONAL);       // rev2 is what the corridor places; v1 is the approved one
  assert.equal(reg.tier("via-rail.ottawa-station-generic").tier, TIER.APPROVED);
  assert.equal(reg.tier("gta.toronto-union.schematic").tier, TIER.SCHEMATIC);
  assert.equal(reg.tier("terminal.generic-union-style").tier, TIER.GENERATED);
  assert.equal(reg.tier("gta.milton").tier, TIER.UNAVAILABLE);                                  // registered upstream, not vendored
  assert.match(reg.tier("gta.milton").label, /not vendored/);
  assert.equal(reg.tier("via-rail.siemens-scv42").engineering.split(":")[0], "PROVISIONAL");    // approval never upgrades engineering status
  assert.equal(reg.tier("via-rail.siemens-scv42").empirical, "NOT VALIDATED");
  for (const p of reg.vendored) assert.ok(existsSync(BASE + p), p);
});

test("registry: LOD resolution uses what is shipped and says when it degraded", () => {
  assert.deepEqual(reg.availability("via-rail.fallowfield-station-generic").lods, [0, 1, 2]);
  assert.deepEqual(reg.availability("gta.oshawa").lods, [1, 2]);                                // LOD0 deliberately not vendored
  assert.equal(reg.glb("gta.oshawa", { lod: 0 }).lod, 1);
  assert.equal(reg.glb("gta.oshawa", { lod: 0 }).degraded, true);
  assert.equal(reg.glb("via-rail.fallowfield-station-generic", { lod: 0 }).degraded, false);
  assert.equal(reg.lodForDistance("via-rail.fallowfield-station-generic", 100).lod, 0);
  assert.equal(reg.lodForDistance("via-rail.fallowfield-station-generic", 900).lod, 1);
  assert.equal(reg.lodForDistance("via-rail.fallowfield-station-generic", 5000).lod, 2);
  assert.equal(reg.lodForDistance("gta.oshawa", 50).lod, 1);                                    // nearest shipped
  assert.equal(reg.glb("equipment.departure-board").lod, null);                                 // single-file asset
  assert.equal(reg.glb("gta.milton"), null);
  assert.ok(reg.glb("go-transit.bilevel-coach", { lod: 1, variant: "doors" }).path.includes(".doors.lod1"));
  assert.equal(reg.glb("go-transit.bilevel-cab-car", { lod: 1, variant: "doors" }), null);      // upstream OI-I4: no doors variant
});

test("registry: every priority asset is shipped and every environment recipe resolves to files", () => {
  const need = [...Object.values(CORRIDOR_CPS).map((c) => c.station), ...GTA_STATION_IDS, ...YARD_IDS, "gta.toronto-union.schematic", "terminal.generic-union-style",
    "go-transit.mp40ph-3c", "go-transit.bilevel-coach", "go-transit.bilevel-cab-car", "signal.generic-mast-3", "signal.generic-dwarf-2", "track.turnout-up-no8-136lb-lh",
    "track.turnout-up-no15-136-141lb-lh", "track.turnout-up-no20-136-141lb-lh", "platform.generic-side", "track.standard-ballasted", "equipment.departure-board", "person.staff"].filter(Boolean);
  for (const id of need) { assert.ok(reg.availability(id).vendored, `${id} not vendored`); assert.notEqual(reg.tier(id).tier, TIER.UNAVAILABLE, id); }
  const t = tally(reg);
  assert.equal(t.station.unavailable > 0, true);       // the other ~50 GTA stations are registered but not shipped: reported as unavailable, never faked
});

test("placement: corridor station matrices come straight from the routes files; best_fit is additive and only ever tighter", async () => {
  for (const cp of ["OTT", "FF", "SF"]) {
    const { routes, placement } = await loadCorridorCP(nodeIO, cp), bf = stationPlacement(routes, { bestFit: true });
    assert.equal(placement.mode, "declared"); assert.equal(bf.mode, "best_fit");
    assert.deepEqual(placement.matrix, routes.station.gltf_matrix);                              // byte-identical numbers, not recomputed
    assert.ok(bf.residual.used <= placement.residual.used + 1e-9, `${cp} best_fit must not be worse`);
    assert.equal(placement.asset, CORRIDOR_CPS[cp].station);
    const m = localMatrix(placement.matrix, { ox: 100, oy: 200 });
    assert.equal(m[12], placement.matrix[12] - 100); assert.equal(m[14], placement.matrix[14] + 200); assert.equal(m[0], placement.matrix[0]);
  }
  const { routes } = await loadCorridorCP(nodeIO, "BRK");
  assert.equal(stationPlacement(routes), null);                                                  // Brockville: no station model exists upstream
  const ott = (await loadCorridorCP(nodeIO, "OTT")).placement, sf = (await loadCorridorCP(nodeIO, "SF")).placement, ff = (await loadCorridorCP(nodeIO, "FF")).placement;
  assert.ok(ott.residual.declared > 1.5 && ott.residual.declared < 1.7);                         // upstream: 1.6 m west end
  assert.ok(ott.residual.bestFit < 0.8); assert.ok(sf.residual.bestFit < 0.35); assert.ok(ff.residual.declared < 0.005);
});

test("nav frames: the cp_window frame reproduces the station GLB origin and the existing Ottawa rigid placement", async () => {
  for (const cp of ["FF", "SF", "OTT"]) {
    const { nav, routes, placement } = await loadCorridorCP(nodeIO, cp), f = navFrame(nav, {});
    const sm = nav.station_model, [wx, wy] = f.toWorld(sm.x, sm.y);
    // the model origin implied by the nav graph matches the routes file's model origin (declared placement) to centimetres
    const d = Math.hypot(wx - placement.originWorld[0], wy - placement.originWorld[1]);
    assert.ok(d < 0.05, `${cp}: nav station_model vs routes model_origin_world ${d.toFixed(3)} m`);
  }
  // Ottawa: identical to RailOps' Geo.navToWorld (rigid about the platform centre)
  const { Geo } = await import("../../lib/railops/sim/geo.js");
  const net = new Network(RA.data.ott, RA), geo = new Geo(net, RA.data.ott, RA.data.nav), f = navFrame(RA.data.nav, {});
  for (const [u, v] of [[848.78, 0], [700, 13.5], [1000, -22], [610, 40]]) {
    const a = geo.navToWorld(u, v), b = f.toWorld(u, v);
    assert.ok(Math.hypot(a[0] - b[0], a[1] - b[1]) < 0.01, `Ottawa (${u},${v}) differs from Geo.navToWorld by ${Math.hypot(a[0] - b[0], a[1] - b[1])}`);
  }
});

test("nav frames: GTA station networks are station-local and carry stairs, elevators, tunnels, boards and signs", async () => {
  const s = await loadGtaStation(nodeIO, "gta.ajax", { origin: [1000, 2000], heading: Math.PI / 2 });
  assert.equal(s.nav.frame.kind, "model");
  const inv = stationFeatureInventory(s.spec, s.nav);
  assert.ok(inv.pedestrianTunnels >= 1 && inv.elevators >= 1 && inv.stairs >= 1 && inv.departureBoards >= 1 && inv.shelters.spacing_m > 0);
  const [x, y] = s.frame.toWorld(10, 0);                                                         // heading +90 deg: +u runs north
  assert.ok(Math.abs(x - 1000) < 1e-9 && Math.abs(y - 2010) < 1e-9);
  assert.equal(s.items.devices.length, s.nav.devices.length);
  assert.ok(s.items.platforms.every((p) => p.corners.length === 4));
});

test("every corridor control point builds a connected network without the Ottawa-only approach", async () => {
  for (const cp of Object.keys(CORRIDOR_CPS)) {
    const { routes } = await loadCorridorCP(nodeIO, cp), net = new Network(routes, RA, { approach: false });
    assert.equal(net.appPieces.length, 0);
    assert.ok(Object.keys(net.edges).length >= 2 && Object.keys(net.tracks).length >= 2, cp);
    for (const sw of Object.values(net.switches)) for (const ref of [sw.toe, sw.normal, sw.reverse]) assert.ok(net.edges[ref[0]], `${cp} ${sw.node} references a missing edge`);
  }
  const ott = new Network(RA.data.ott, RA);                                                      // default behaviour unchanged
  assert.equal(ott.appPieces.length, 9);
});

test("turnouts: poses derive from upstream sockets; the model is used only where it lies on the network's own diverging leg", async () => {
  const align = await read("assets/track/turnout_alignments.json"), { Track } = RA.modules.track, stat = {};
  for (const cp of ["FF", "SF", "BRK", "L0", "L1", "L2", "OTT"]) {
    const { routes } = await loadCorridorCP(nodeIO, cp), net = new Network(routes, RA, { approach: false });
    const r = (stat[cp] = { n: 0, ok: 0, worst: 0, worstOk: 0 });
    for (const sw of Object.values(net.switches)) {
      const f = turnoutFit(net, sw, Track, align);
      assert.equal(f.pose.asset, turnoutAssetId(sw.turnout)); assert.ok(reg.availability(f.pose.asset).vendored, f.pose.asset);
      assert.ok(Number.isFinite(f.worst));
      r.n++; r.worst = Math.max(r.worst, f.worst); if (f.conforms) { r.ok++; r.worstOk = Math.max(r.worstOk, f.worst); }
    }
  }
  // Fallowfield, Brockville and the loops (straight windows): the delivered model coincides with the network (mm level)
  console.log("# turnout GLB conformance:", JSON.stringify(stat));
  for (const cp of ["FF", "BRK", "L0", "L1", "L2"]) { assert.equal(stat[cp].ok, stat[cp].n, `${cp}: ${JSON.stringify(stat[cp])}`); assert.ok(stat[cp].worst < 0.01, `${cp} worst ${stat[cp].worst}`); }
  // Smiths Falls is on a curve: the model's through leg is straight, so none of its four turnouts can lie on the network (reported, procedural fallback)
  assert.equal(stat.SF.ok, 0); assert.ok(stat.SF.worst > 0.5);
  // Ottawa: the ladder crossovers between wider track spacings are NOT the standard turnout; those switches must be reported non-conforming
  assert.ok(stat.OTT.ok >= 1 && stat.OTT.ok < stat.OTT.n, JSON.stringify(stat.OTT));
  assert.ok(stat.OTT.worstOk <= 0.03);
  assert.deepEqual(turnoutExtent("up.no8-136lb"), [-4, 40]);
});

test("platform faces and door alignment: Venture and GO sets line their doors up with every face at FF, SF, BRK and OTT", async () => {
  const TP = RA.modules.train_position, { Track } = RA.modules.track;
  const venture = await read("viewer/data/via-rail.venture-standard-6.positioning.json");
  const go = await read("viewer/data/go-transit.mp40-10-bilevel.positioning.json");
  let n = 0;
  for (const cp of ["FF", "SF", "BRK", "OTT"]) {
    const { routes } = await loadCorridorCP(nodeIO, cp);
    for (const face of routes.faces) {
      const track = new Track(routes.tracks[face.track_id]);
      for (const [name, pos] of [["venture", venture], ["go", go]]) {
        const a = alignConsistToFace(TP, track, pos, face);
        const sideDoors = a.doors.filter((d) => d.track_side === face.side);
        if (name === "venture") {
          assert.ok(sideDoors.length > 0 && sideDoors.every((d) => d.status === "at_platform"), `${cp} ${face.id} venture: ${sideDoors.map((d) => d.status)}`);
          assert.ok(sideDoors.every((d) => d.lateral_gap > -0.05), `${cp} ${face.id} gap`);
          assert.equal(a.doorsMissing.length, 0);
        } else {
          assert.ok(a.summary.fits || face.s1 - face.s0 < pos.length, `${cp} ${face.id} go fit flag`);
          assert.deepEqual(a.doorsMissing.map((d) => d.label), ["cab-car"], "the cab car's missing doors (upstream OI-I4) are reported, never silently absent");
        }
        n++;
      }
      const strip = faceStrip(track, face);
      assert.ok(strip.inner.length > 2 && strip.height === face.height_above_rail);
    }
  }
  assert.ok(n >= 24);
});

test("GO and VIA consist data are shipped and consistent with the registry", async () => {
  for (const c of [...GO_CONSISTS, ...VIA_CONSISTS]) {
    const entry = reg.consists().find((x) => x.id === c); assert.ok(entry, c);
    for (const v of entry.vehicles) assert.ok(reg.has(v), v);
    assert.ok(reg.vendored.has(entry.positioning), entry.positioning);
  }
  const go = await read("viewer/data/go-transit.mp40-10-bilevel.positioning.json");
  const missing = go.vehicles.filter((v) => /^MISSING/.test(v.doors_status ?? ""));
  assert.equal(missing.length, 1);                                                                // exactly the cab car, per upstream OI-I4
  assert.equal(missing[0].spec, "go-transit.bilevel-cab-car");
});

test("station feature inventory: the Ottawa and Fallowfield networks expose boards, displays, signs, staff posts and speakers", async () => {
  const ff = await loadCorridorCP(nodeIO, "FF"), inv = stationFeatureInventory(null, ff.nav);
  assert.ok(inv.stationBuilding && inv.departureBoards >= 1 && inv.platformDisplays >= 4 && inv.wayfindingSigns >= 3 && inv.staffPosts >= 1 && inv.paSpeakers >= 8);
  const items = navItems(ff.nav, navFrame(ff.nav, {}), { ox: ff.routes.station.cp_origin[0], oy: ff.routes.station.cp_origin[1] });
  assert.ok(items.devices.every((d) => Number.isFinite(d.x) && Number.isFinite(d.y)));
});

test("Union-style terminal throat: switch ends derived from topology agree with the file's declared hands and every GLB turnout fits", async () => {
  const d = "assets/stations/terminal.generic-union-style/", th = await read(d + "throat.n6.json"), ly = await read(d + "layout.n6.json"), align = await read("assets/track/turnout_alignments.json");
  const r = throatRoutes(th, ly), net = new Network(r, RA, { approach: false }), { Track } = RA.modules.track;
  assert.equal(Object.keys(net.switches).length, 6);
  for (const sw of Object.values(net.switches)) {
    const f = turnoutFit(net, sw, Track, align), hand = r.switches.find((x) => x.id === sw.node).hand;
    assert.equal(f.pose.mirror, hand === "right", `${sw.node}: derived mirror vs declared hand ${hand}`);
    assert.ok(f.conforms, `${sw.node}: ${f.reason}`);
  }
  // every route's switch positions name only switches that exist
  for (const rt of r.routes) for (const k of Object.keys(rt.switch_positions)) assert.ok(net.switches[k], k);
});

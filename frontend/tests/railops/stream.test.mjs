// Track continuity and streaming between Ottawa and Fallowfield, headless (three.js scene graph only, no WebGL).
// Regressions for the visible track gap: (1) the network runtime replaced `net.main`, which every corridor section, block window and
// the Ottawa approach evaluated lazily, so those edges were drawn tens of km away; (2) mm-level steps at edge joints; (3) streaming
// must keep track resident and visible under and ahead of a followed train, and keep simplified track out to the far plane.
import test from "node:test";
import assert from "node:assert/strict";
import * as THREE from "three";
import { getRA, nodeIO } from "./_ra.mjs";
import { getNetRuntime } from "../../lib/railops/network/runtime.js";
import { closeJoints, JOINT_TOL } from "../../lib/railops/region/build.js";
import { SpatialIndex, TILE, LOD, LOD_RANGE, planTiles, tileDistance } from "../../lib/railops/region/spatial.js";
import { Frame, TrackStreamer, MUST_RANGE } from "../../lib/railops/view/stream.js";
import { lookAheadPoints } from "../../lib/railops/view/regionview.js";
import { PathTrack } from "../../lib/railops/sim/network.js";

const runtime = () => getNetRuntime(nodeIO);                  // exactly what the page uses (singleton), including the Ottawa - Sarnia axis
const CORRIDOR = /^(SEC\.|B\d\d\.T1$|OTT\.APP\.)/;           // edges whose geometry is the fitted alignment
const FF_OTT = ["SEC.FF-B29", "B29.T1", "SEC.B29-B30", "B30.T1", "SEC.B30-B31", "B31.T1", "SEC.B31-B32", "B32.T1", "SEC.B32-OTT", ...Array.from({ length: 9 }, (_, i) => `OTT.APP.${i}`)];

test("the network runtime keeps every corridor edge on the fitted alignment (no relocation between Ottawa and Fallowfield)", async () => {
  const rt = await runtime(), net = rt.world.net, RA = await getRA(), D = rt.world.D;
  assert.ok(net.line && net.line !== net.main, "the Ottawa - Sarnia axis is kept beside the alignment, not instead of it");
  assert.equal(net.main, net.alignment, "net.main is still the corridor alignment");
  const truth = new RA.modules.track.Track({ name: "truth", length: D.alignment.quality.length_m, closed: false, elements: D.alignmentElements });
  let worst = 0;
  for (const e of Object.values(net.edges)) {
    if (!CORRIDOR.test(e.id) || e.exported || e.second) continue;         // the intentional second main is offset on purpose
    for (const u of [0, e.length / 2, e.length]) { const p = e.geom.at(u), q = truth.at(e.chain0 + u); worst = Math.max(worst, Math.hypot(p.x - q.x, p.y - q.y)); }
  }
  assert.ok(worst <= JOINT_TOL, `corridor edges within ${JOINT_TOL * 1000} mm of the alignment (worst ${(worst * 1000).toFixed(2)} mm)`);
  // replacing net.main again must not move anything
  const before = FF_OTT.map((id) => net.edges[id].geom.at(net.edges[id].length / 2)), saved = net.main;
  net.main = net.line;
  try { FF_OTT.forEach((id, i) => { const p = net.edges[id].geom.at(net.edges[id].length / 2); assert.ok(Math.hypot(p.x - before[i].x, p.y - before[i].y) < 1e-9, `${id} did not move`); }); }
  finally { net.main = saved; }
});

test("every joint of the Ottawa - Brockville graph (second main included) closes to < 1 mm; corrections are bounded and reported", async () => {
  const net = (await runtime()).world.net, ends = new Map();
  for (const e of Object.values(net.edges)) {
    if (e.exported) continue;
    for (const [n, u] of [[e.start_node, 0], [e.end_node, e.length]]) { const p = e.geom.at(u); (ends.get(n) ?? ends.set(n, []).get(n)).push({ id: e.id, ...p }); }
  }
  const open = [];
  for (const [n, l] of ends) { let m = 0; for (const a of l) for (const b of l) m = Math.max(m, Math.hypot(a.x - b.x, a.y - b.y)); if (m >= 0.001) open.push(`${n} ${(m * 1000).toFixed(2)} mm`); }
  assert.deepEqual(open, [], "open joints");
  // the Ottawa entrance (approach meets the station throat, 8.7 mm with the export's centimetre-rounded section length): the
  // chainage-exact length removes most of it and the remaining ~1.3 mm is closed on the approach side
  const c = net.corrections, joints = c.filter((x) => x.kind === "joint");
  assert.ok(joints.some((x) => x.edge === "OTT.APP.8" && x.node === "OTT.W8" && x.mm < 5), "Ottawa entrance closed on the approach side");
  assert.ok(c.some((x) => x.kind === "length" && x.edge === "SEC.B32-OTT"), "SEC.B32-OTT uses its chainage-exact length");
  assert.ok(joints.every((x) => x.mm <= JOINT_TOL * 1000), "no correction above tolerance");
  assert.ok(c.filter((x) => x.kind === "length").every((x) => Math.abs(x.usedM - x.exportM) <= 0.011), "section lengths moved by at most the export's rounding");
  assert.ok(!net.gaps.some((g) => /^joint/.test(g)), "no joint left open on the corridor");
});

test("intentional second main: follows each window's own side, merges onto the Ottawa approach, gentle curves only", async () => {
  const w = (await runtime()).world, net = w.net, S = w.D.second, m = net.edges["B32.MERGE"], app = net.edges["SEC.B32-OTT"];
  const a = m.geom.at(m.length), b = app.geom.at(0); assert.ok(Math.hypot(a.x - b.x, a.y - b.y) < 0.001, "merge ends on the single approach (was 60 m off)");
  const t2 = net.edges["B32.T2"], c = t2.geom.at(t2.length), d = m.geom.at(0); assert.ok(Math.hypot(c.x - d.x, c.y - d.y) < 0.001, "B32.T2 runs straight into the merge");
  assert.deepEqual(S.sideChanges.map((x) => x.edge), ["SEC.B28-FF.2"], "one change of side, between Loop 2 (+4.5 m) and Fallowfield (-9.52 m)");
  assert.match(S.sideChanges[0].crossing, /schematic/, "the crossing of track 1 is labelled as an estimated upgrade");
  let kmax = 0; for (const id of S.sections) { const e = net.edges[id]; for (let u = 0; u <= e.length; u += 2) kmax = Math.max(kmax, Math.abs(e.geom.at(u).curvature ?? 0)); }
  assert.ok(1 / kmax > 500, `minimum radius ${(1 / kmax).toFixed(0)} m on the second main`);
});

test("closeJoints closes small steps and refuses to hide real gaps", () => {
  const seg = (x0, x1) => ({ at: (u) => ({ x: x0 + u, y: 0, heading: 0, curvature: 0 }), length: x1 - x0 });
  const mk = (dx) => ({ gaps: [], corrections: [], edges: {
    T: { id: "T", kind: "track", start_node: "a", end_node: "b", length: 100, geom: seg(0, 100) },
    S: { id: "S", kind: "section", start_node: "b", end_node: "c", length: 1000, geom: seg(100 + dx, 1100 + dx) } } });
  const small = mk(0.009); closeJoints(small);
  assert.ok(Math.abs(small.edges.S.geom.at(0).x - 100) < 1e-9, "start pulled onto the track end");
  assert.ok(Math.abs(small.edges.S.geom.at(1000).x - 1100.009) < 1e-9, "far end untouched");
  const big = mk(0.5); closeJoints(big);
  assert.equal(big.edges.S.geom.at(0).x, 100.5, "a 50 cm step is not papered over"); assert.ok(big.gaps.some((g) => /joint b/.test(g)));
});

test("tile planning: camera and look-ahead focus, simplified far track, hysteresis", async () => {
  const net = (await runtime()).world.net, idx = new SpatialIndex(net), p = net.edges["B29.T1"].geom.at(30), far = net.edges["OTT.APP.4"].geom.at(0);
  const only = planTiles(idx, [{ x: p.x, y: p.y }]), both = planTiles(idx, [{ x: p.x, y: p.y }, { x: far.x, y: far.y }]);
  const [fx, fy] = [Math.floor(far.x / TILE), Math.floor(far.y / TILE)], k = `${fx},${fy}`;
  assert.ok(idx.runs(fx, fy).length, "the far tile carries track");
  assert.ok(tileDistance(fx, fy, p.x, p.y) > LOD_RANGE.FAR && !only.has(k), "a tile beyond every range from the target alone is not wanted");
  assert.equal(both.get(k)?.lod, LOD.FULL, "the same tile is wanted at full detail when it is a focus (camera / look-ahead)");
  const lods = new Set([...only.values()].map((w) => w.lod));
  assert.ok(lods.has(LOD.FAR) && lods.has(LOD.NEAR) && lods.has(LOD.FULL), "three levels in use: far track is simplified, not dropped");
  for (const w of only.values()) assert.ok(w.d < LOD_RANGE.FAR, "nothing wanted beyond the far range");
  // hysteresis: a FULL tile slightly beyond the FULL range keeps FULL instead of being rebuilt
  const edge = [...only.values()].find((w) => w.lod === LOD.NEAR && w.d < LOD_RANGE.FULL + 200);
  if (edge) assert.equal(planTiles(idx, [{ x: p.x, y: p.y }], { current: (kk) => (kk === edge.k ? LOD.FULL : 0) }).get(edge.k).lod, LOD.FULL);
});

test("following a train from Ottawa to Fallowfield: track is never missing under or ahead of it, every frame", async () => {
  const rt = await runtime(), world = rt.world, net = world.net, idx = new SpatialIndex(net), scene = new THREE.Scene();
  // a route leaving the Ottawa station throat westbound, through the approach and every block window, to the Fallowfield loop
  const throat = Object.values(net.edges).find((e) => e.cp === "OTT" && e.kind !== "approach" && e.start_node === net.edges["OTT.APP.8"].end_node);
  const steps = net.route([throat.id, -1], "SEC.B28-FF", -1); assert.ok(steps && steps.length > 15, "Ottawa -> Fallowfield is routable");
  const path = new PathTrack(net, steps), start = path.at(0);
  const F = new Frame(start.x, start.y), streamer = new TrackStreamer(scene, F, world, idx);
  const train = { path, s: 0, v: 0, phase: "run" }, VIS = 1500, fps = 60;
  let frames = 0, holes = 0, under = 0, late = 0, worstPending = 0; const firstSeen = new Map();
  const visible = (x, y) => { const t = streamer.tiles.get(`${Math.floor(x / TILE)},${Math.floor(y / TILE)}`); return !!t && t.group.visible && t.group.parent === scene; };
  for (const scale of [1, 8, 30]) {                                   // real time, the fast-forward a user would pick, and well past it
    train.s = 0; streamer.dispose(); scene.add(streamer.overview);    // cold start at Ottawa each time
    streamer.tiles.clear();
    while (train.s < path.length - 1) {
      train.v = Math.min(44, 4 + train.s * 0.02);                     // accelerate out of Ottawa to 160 km/h
      train.s = Math.min(path.length - 1, train.s + (train.v * scale) / fps);
      const mid = path.at(Math.max(0, train.s - 100)), cam = { x: mid.x + 70, y: mid.y - 70 };
      if (Math.hypot(mid.x - F.ox, mid.y - F.oy) > 2500) F.rebase(mid.x, mid.y);
      const r = streamer.update(mid.x, mid.y, { cam, ahead: lookAheadPoints(train, scale) }); frames++; worstPending = Math.max(worstPending, r.pending);
      // every route point within VIS of the target, and every metre under the 200 m consist, sits on a resident, visible tile
      for (let s = Math.max(0, train.s - 200); s <= Math.min(path.length, train.s + VIS); s += 25) {
        const p = path.at(s), ok = visible(p.x, p.y);
        if (s <= train.s) { if (!ok) under++; } else if (Math.hypot(p.x - mid.x, p.y - mid.y) < VIS && !ok) holes++;
      }
      // preload: note when each tile first became resident; the train must not reach a tile it was not given time to prepare
      for (const k of streamer.tiles.keys()) if (!firstSeen.has(k)) firstSeen.set(k, train.s);
      const h = path.at(train.s), hk = `${Math.floor(h.x / TILE)},${Math.floor(h.y / TILE)}`;
      if (firstSeen.get(hk) > train.s - 300 && train.s > 1500) late++;
    }
    firstSeen.clear();
  }
  assert.ok(frames > 1000, `${frames} frames`);
  assert.equal(under, 0, "track missing under the train");
  assert.equal(holes, 0, "track missing within 1.5 km of the view target");
  assert.equal(late, 0, "a tile appeared less than 300 m before the train reached it");
  assert.ok(streamer.stats.built > 0 && MUST_RANGE >= 1000, `built ${streamer.stats.built}, forced ${streamer.stats.forced}, worst pending ${worstPending}`);
  streamer.dispose();
});

test("zoomed out over the line: track near the camera stays even when the target is far away", async () => {
  const net = (await runtime()).world.net, idx = new SpatialIndex(net), scene = new THREE.Scene();
  const a = net.edges["B30.T1"].geom.at(0), b = net.edges["SEC.B31-B32"].geom.at(1000);   // ~3.5 - 5 km apart along the line
  const F = new Frame(a.x, a.y), streamer = new TrackStreamer(scene, F, { net }, idx);
  for (let i = 0; i < 40; i++) streamer.update(b.x, b.y, { cam: { x: a.x, y: a.y } });
  const t = streamer.tiles.get(`${Math.floor(a.x / TILE)},${Math.floor(a.y / TILE)}`);
  assert.ok(t && t.group.visible && t.lod === LOD.FULL, "the tile under the camera is resident at full detail");
  streamer.dispose();
});

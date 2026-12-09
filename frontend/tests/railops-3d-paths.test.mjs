// 3D placement on Brockville - Ottawa: every bogie stays on a drawn rail, and two trains never overlap in the view.
import test from "node:test";
import assert from "node:assert/strict";
import { RailOpsEngine } from "../lib/railops/engine.ts";
import { buildCorridorDispatchScenario, buildCorridorNetwork } from "../lib/railops/scenarios/via-brockville-ottawa.ts";
import { buildCorridorPaths } from "../lib/railops/corridorPaths.ts";
import { loadCorridorData } from "./helpers/corridor.mjs";
import { bundle } from "./helpers/engine.mjs";

const data = loadCorridorData(), geo = data.geometry;
const P = buildCorridorPaths(geo, buildCorridorNetwork(data).toLocal);
const segs = [];
for (const e of Object.values(geo.edges)) for (let i = 0; i + 3 < e.pts.length; i += 2) segs.push(e.pts.slice(i, i + 4));
const offRail = (p) => {
  let b = Infinity;
  for (const [ax, ay, bx, by] of segs) {
    if (p.x < Math.min(ax, bx) - 5 || p.x > Math.max(ax, bx) + 5 || p.y < Math.min(ay, by) - 5 || p.y > Math.max(ay, by) + 5) continue;
    const L = Math.hypot(bx - ax, by - ay) || 1, tx = (bx - ax) / L, ty = (by - ay) / L, f = Math.min(Math.max((p.x - ax) * tx + (p.y - ay) * ty, 0), L);
    b = Math.min(b, Math.hypot(p.x - ax - tx * f, p.y - ay - ty * f));
  }
  return b;
};
const segDist = (p1, p2, q1, q2) => {   // distance between two 2D segments (no intersection test needed at these spacings)
  const pt = (p, a, b) => { const L2 = (b.x - a.x) ** 2 + (b.y - a.y) ** 2 || 1, f = Math.min(Math.max(((p.x - a.x) * (b.x - a.x) + (p.y - a.y) * (b.y - a.y)) / L2, 0), 1); return Math.hypot(p.x - a.x - f * (b.x - a.x), p.y - a.y - f * (b.y - a.y)); };
  return Math.min(pt(p1, q1, q2), pt(p2, q1, q2), pt(q1, p1, p2), pt(q2, p1, p2));
};
const veh = bundle.consist.vehicles.map((v) => {
  const sk = Object.fromEntries(bundle.metadata[v.spec].sockets.map((k) => [k.id, k.position]));
  return { centre: v.centre, tc: sk.bogie_A_pivot[0] - sk.bogie_B_pivot[0] };
});

test("3D paths: each two-track place has a continuous path per track, on the rails", () => {
  for (const [key, pl] of P.places) for (const [k, tp] of pl.tracks) {
    let prev = null;
    for (let s = tp.s[0]; s <= tp.s[tp.s.length - 1]; s += 1) {
      const p = P.posAt(s, new Map([[key, k]]));
      assert.ok(offRail(p) < 0.05, `${key} T${k} off the rails at ${s.toFixed(0)}`);
      if (prev) assert.ok(Math.hypot(p.x - prev.x, p.y - prev.y) < 2.5, `${key} T${k} jumps at ${s.toFixed(0)}`);
      prev = p;
    }
  }
});

test("3D placement: busy dispatch day keeps wheels on rails and trains apart", () => {
  const e = new RailOpsEngine(buildCorridorDispatchScenario(data), bundle, {});
  const send = [["brockville", "ottawa"], ["brockville", "ottawa"], ["ottawa", "brockville"], ["brockville", "ottawa"], ["ottawa", "brockville"], ["ottawa", "brockville"]];
  for (const [from, to] of send) e.command({ type: "dispatch", from, to });
  const tracks = new Map();
  let worstRail = 0, closest = Infinity, where = "";
  for (let t = 10; t <= 4 * 3600; t += 10) {
    e.advanceTo(t);
    const snap = e.snapshot();
    const stBlocks = new Map(snap.blocks.filter((b) => b.kind === "station").map((b) => [b.id, b]));
    const bodies = [];
    for (const tr of snap.trains) {
      if (!tracks.has(tr.id)) tracks.set(tr.id, new Map());
      const on = tracks.get(tr.id);
      P.assignTracks(on, tr, stBlocks);
      for (const v of veh) {
        const { a, b } = P.bogies(tr, on, v.centre, v.tc);
        const off = Math.max(offRail(a), offRail(b));
        if (off > worstRail) { worstRail = off; if (off > 0.05 && !where.startsWith("rail")) where = `rail ${tr.id} ${tr.state} nose ${tr.noseS.toFixed(0)} up ${P.toUp(tr.noseS).toFixed(0)} t=${t} ${JSON.stringify([...on])}`; }
        bodies.push({ id: tr.id, a, b });
      }
    }
    for (let i = 0; i < bodies.length; i++) for (let j = i + 1; j < bodies.length; j++) {
      if (bodies[i].id === bodies[j].id) continue;
      const d = segDist(bodies[i].a, bodies[i].b, bodies[j].a, bodies[j].b);
      if (d < closest) { closest = d; where = `${bodies[i].id}/${bodies[j].id} at t=${t}`; }
    }
  }
  assert.ok(worstRail < 0.05, `a bogie is ${worstRail.toFixed(2)} m off the rails: ${where}`);
  assert.ok(closest > 3, `two trains overlap in 3D: ${closest.toFixed(2)} m apart (${where})`);
});

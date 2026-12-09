// SPDX-License-Identifier: CC-BY-NC-SA-4.0
// Copyright (c) 2026 Tophacks - see NOTICE (attribution required; commercial use needs a licence)
// Train position system: port of geometry/train_position.py (docs/TRAIN_POSITION.md); cross-checked in
// tests/geometry/test_train_position.py. pos = viewer/data/<consist>.positioning.json; track = Track (track.js);
// sFront = chainage of vehicle 0's outer coupler face (= TrainL1JS.position); orientation +1 as the physics.
import { lateralOffset } from "./platform.js";

const effRev = (v, o) => Boolean(v.reversed) !== (o < 0);
const wrap = (a) => ((((a + Math.PI) % (2 * Math.PI)) + 2 * Math.PI) % (2 * Math.PI)) - Math.PI;
export const vehicleCentre = (v, sFront, o = 1) => sFront + o * v.centre_offset;
export const trainExtent = (pos, sFront, o = 1) => (o > 0 ? [sFront - pos.length, sFront] : [sFront, sFront + pos.length]);

export function placeTrain(track, pos, sFront, orientation = 1) {
  const vehicles = pos.vehicles.map((v) => {
    const sc = vehicleCentre(v, sFront, orientation), tc = v.truck_centres;
    const pf = track.at(sc + tc / 2), pr = track.at(sc - tc / 2), rev = effRev(v, orientation);
    const yaw = wrap(Math.atan2(pf.y - pr.y, pf.x - pr.x) + (rev ? Math.PI : 0));
    const no1 = sc + (rev ? -v.length / 2 : v.length / 2);
    return { index: v.index, label: v.label, spec: v.spec, s_centre: sc, reversed_on_track: rev,
             x: (pf.x + pr.x) / 2, y: (pf.y + pr.y) / 2, yaw, bogie_pivots: [[pf.x, pf.y], [pr.x, pr.y]],
             bogie_chainages: [sc + tc / 2, sc - tc / 2], no1_end_chainage: no1, no2_end_chainage: 2 * sc - no1 };
  });
  return { s_front: sFront, orientation, extent: trainExtent(pos, sFront, orientation), vehicles };
}

function doorGeometry(track, v, leaf, sc, rev) {
  const tc = v.truck_centres, pf = track.at(sc + tc / 2), pr = track.at(sc - tc / 2);
  const cx = (pf.x + pr.x) / 2, cy = (pf.y + pr.y) / 2;
  const yaw = Math.atan2(pf.y - pr.y, pf.x - pr.x) + (rev ? Math.PI : 0), c = Math.cos(yaw), s = Math.sin(yaw), y = leaf.y_surface;
  const proj = (x) => lateralOffset(track, [cx + c * x - s * y, cy + s * x + c * y], sc + (rev ? -x : x));
  const ends = leaf.x_range.map((x) => proj(x)[1]).sort((a, b) => a - b);
  const [dMid, sMid] = proj((leaf.x_range[0] + leaf.x_range[1]) / 2);
  return { sMid, ends, dMid };
}

/** Every door leaf: chainage, track side, face it opens onto, status at_platform | partly_at_platform | no_platform. */
export function doorPositions(track, pos, sFront, faces = [], orientation = 1) {
  const out = [];
  for (const v of pos.vehicles) {
    if (!v.doors) continue;
    const sc = vehicleCentre(v, sFront, orientation), rev = effRev(v, orientation);
    for (const lf of v.doors.leaves) {
      const { sMid, ends: [a, b], dMid } = doorGeometry(track, v, lf, sc, rev);
      const side = dMid > 0 ? "L" : "R";
      let best = null, cover = 0;
      for (const f of faces) {
        if (f.side !== side) continue;
        const ov = Math.min(b, f.s1) - Math.max(a, f.s0);
        if (ov > cover) { best = f; cover = ov; }
      }
      const r = { vehicle: v.index, label: v.label, leaf: lf.node, vehicle_side: lf.side, track_side: side, s_mid: sMid,
                  s_range: [a, b], face: null, status: "no_platform", lateral_gap: null, step_height: null };
      if (best) Object.assign(r, { face: best.id, status: best.s0 <= a && b <= best.s1 ? "at_platform" : "partly_at_platform",
                                   lateral_gap: best.edge_offset - Math.abs(dMid),
                                   step_height: v.doors.sill_height_above_rail - best.height_above_rail });
      out.push(r);
    }
  }
  return out;
}

export function platformSummary(track, pos, sFront, face, orientation = 1) {
  const [lo, hi] = trainExtent(pos, sFront, orientation);
  const side = doorPositions(track, pos, sFront, [face], orientation).filter((d) => d.track_side === face.side);
  const n = (st) => side.filter((d) => d.status === st).length;
  return { face: face.id, extent: [lo, hi], fits: face.s0 <= lo && hi <= face.s1,
           overhang_low: Math.max(0, face.s0 - lo), overhang_high: Math.max(0, hi - face.s1),
           doors_on_platform_side: side.length, doors_at_platform: n("at_platform"), doors_partly: n("partly_at_platform"),
           doors_off_platform: n("no_platform") };
}

export function sFrontForLeadingEnd(pos, sLead, travel = 1, orientation = 1) {
  const [lo, hi] = trainExtent(pos, 0, orientation);
  return sLead - (travel > 0 ? hi : lo);
}
export function sFrontCentredOn(pos, face, orientation = 1) {
  const [lo, hi] = trainExtent(pos, 0, orientation);
  return (face.s0 + face.s1) / 2 - (lo + hi) / 2;
}
export function sFrontForDoor(track, pos, vehicle, leaf, sTarget, orientation = 1, iters = 8) {
  const v = pos.vehicles[vehicle], lf = v.doors.leaves.find((x) => x.node === leaf), rev = effRev(v, orientation);
  const xm = (lf.x_range[0] + lf.x_range[1]) / 2;
  let sFront = sTarget - orientation * v.centre_offset - (rev ? -xm : xm);
  for (let i = 0; i < iters; i++) {
    const { sMid } = doorGeometry(track, v, lf, vehicleCentre(v, sFront, orientation), rev);
    if (Math.abs(sMid - sTarget) < 1e-10) break;
    sFront += sTarget - sMid;
  }
  return sFront;
}
export function facesOnRoute(route, layout) {
  const off = route.platform_track_chainage_offset, t = layout.tracks.find((x) => x.id === route.to_track);
  return layout.faces.filter((f) => f.track === t.number).map((f) => ({ ...f, s0: f.s0 + off, s1: f.s1 + off }));
}

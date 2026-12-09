// SPDX-License-Identifier: CC-BY-NC-SA-4.0
// Copyright (c) 2026 Tophacks - see NOTICE (attribution required; commercial use needs a licence)
// Vehicle-door-to-platform positioning (docs/TRANSITOPS_INTERFACE.md section 2). Port of
// generators/infrastructure/terminal_layout.door_at_platform; cross-checked in tests/infrastructure/test_terminal.py.
// track: a Track (viewer/js/track.js); face: an entry of layout.faces; leaf: an entry of metadata.doors.leaves.

/** Signed lateral offset (+ left of increasing chainage) of point p and its foot chainage (Newton iteration). */
export function lateralOffset(track, p, sGuess, iters = 30) {
  let s = Math.min(Math.max(sGuess, 0), track.length);
  for (let i = 0; i < iters; i++) {
    const tp = track.at(s), tx = Math.cos(tp.heading), ty = Math.sin(tp.heading);
    const dx = p[0] - tp.x, dy = p[1] - tp.y, f = dx * tx + dy * ty;
    const denom = 1 - tp.curvature * (-dx * ty + dy * tx);
    const sNew = Math.min(Math.max(s + (Math.abs(denom) > 1e-9 ? f / denom : f), 0), track.length);
    if (Math.abs(sNew - s) < 1e-10) { s = sNew; break; }
    s = sNew;
  }
  const tp = track.at(s);
  return [-(p[0] - tp.x) * Math.sin(tp.heading) + (p[1] - tp.y) * Math.cos(tp.heading), s];
}

/** reversed=false: vehicle +X (No. 1 end) towards increasing chainage. sCentre = body centre between bogie pivots. */
export function doorAtPlatform(track, face, sCentre, reversed, tc, leaf, sillHeight) {
  const pf = track.at(sCentre + tc / 2), pr = track.at(sCentre - tc / 2);
  const cx = (pf.x + pr.x) / 2, cy = (pf.y + pr.y) / 2;
  const yaw = Math.atan2(pf.y - pr.y, pf.x - pr.x) + (reversed ? Math.PI : 0);
  const c = Math.cos(yaw), s = Math.sin(yaw), yd = leaf.rest_translation_blender[1];
  const world = (x) => [cx + c * x - s * yd, cy + s * x + c * yd];
  const guess = (x) => sCentre + (reversed ? -x : x);
  const ends = leaf.x_range.map((x) => lateralOffset(track, world(x), guess(x))[1]).sort((a, b) => a - b);
  const xm = 0.5 * (leaf.x_range[0] + leaf.x_range[1]);
  const [dMid, sMid] = lateralOffset(track, world(xm), guess(xm));
  const trackSide = dMid > 0 ? "L" : "R";
  return { leaf: leaf.node, s_mid: sMid, s_range: ends, track_side: trackSide,
           faces_platform: trackSide === face.side,
           within_platform: face.s0 <= ends[0] && ends[1] <= face.s1,
           lateral_gap: face.edge_offset - Math.abs(dMid),
           step_height: sillHeight - face.height_above_rail };
}

// SPDX-License-Identifier: CC-BY-NC-SA-4.0
// Copyright (c) 2026 Tophacks - see NOTICE (attribution required; commercial use needs a licence)
// Port of railwayassets.geometry.alignment (horizontal geometry) and geometry.kinematics.vehicle_pose.
// Elements come from viewer/data/tracks.json (scripts/export_tracks.py); cross-checked against Python in
// tests/viewer/test_track_crosscheck.py. World frame: x east, y north, heading CCW from +x.

// 6-point Gauss-Legendre (numpy.polynomial.legendre.leggauss(6))
const GL_X = [-0.932469514203152, -0.6612093864662645, -0.2386191860831969, 0.2386191860831969, 0.6612093864662645, 0.932469514203152];
const GL_W = [0.17132449237917, 0.3607615730481386, 0.46791393457269104, 0.46791393457269104, 0.3607615730481386, 0.17132449237917];

function heading(e, u) { return e.h0 + e.k0 * u + (e.k1 - e.k0) * u * u / (2 * e.length); }
function curvature(e, u) { return e.k0 + (e.k1 - e.k0) * u / e.length; }
function position(e, u) {
  if (u === 0) return [e.x0, e.y0];
  if (e.k0 === 0 && e.k1 === 0) return [e.x0 + u * Math.cos(e.h0), e.y0 + u * Math.sin(e.h0)];
  if (e.k0 === e.k1) {
    const k = e.k0;
    return [e.x0 + (Math.sin(e.h0 + k * u) - Math.sin(e.h0)) / k, e.y0 - (Math.cos(e.h0 + k * u) - Math.cos(e.h0)) / k];
  }
  const n = Math.max(1, Math.ceil(u / 10));
  let x = e.x0, y = e.y0;
  for (let i = 0; i < n; i++) {
    const a = (u * i) / n, b = (u * (i + 1)) / n;
    for (let j = 0; j < 6; j++) {
      const t = 0.5 * (b - a) * GL_X[j] + 0.5 * (a + b), w = 0.5 * (b - a) * GL_W[j], th = heading(e, t);
      x += w * Math.cos(th); y += w * Math.sin(th);
    }
  }
  return [x, y];
}

export class Track {
  constructor(def) {
    Object.assign(this, { name: def.name, length: def.length, closed: def.closed, elements: def.elements });
    const last = this.elements[this.elements.length - 1];
    this._end = { p: position(last, last.length), h: heading(last, last.length) };
  }
  /** {x, y, heading, curvature} at chainage s; closed tracks wrap, open tracks extend as tangents. */
  at(s) {
    if (this.closed) s = ((s % this.length) + this.length) % this.length;
    const els = this.elements;
    if (s <= 0) { const e = els[0]; return { x: e.x0 + s * Math.cos(e.h0), y: e.y0 + s * Math.sin(e.h0), heading: e.h0, curvature: 0 }; }
    if (s > this.length) {
      const d = s - this.length, { p, h } = this._end;
      return { x: p[0] + d * Math.cos(h), y: p[1] + d * Math.sin(h), heading: h, curvature: 0 };
    }
    let lo = 0, hi = els.length - 1;                       // last element with s0 <= s
    while (lo < hi) { const m = (lo + hi + 1) >> 1; if (els[m].s0 <= s) lo = m; else hi = m - 1; }
    const e = els[lo], u = s - e.s0, [x, y] = position(e, u);
    return { x, y, heading: heading(e, u), curvature: curvature(e, u) };
  }
}

const wrap = (a) => ((((a + Math.PI) % (2 * Math.PI)) + 2 * Math.PI) % (2 * Math.PI)) - Math.PI;

/** Body on the chord between bogie pivots tc apart in chainage (same as vehicle_pose). */
export function vehiclePose(track, sCentre, tc) {
  const pf = track.at(sCentre + tc / 2), pr = track.at(sCentre - tc / 2);
  const yaw = Math.atan2(pf.y - pr.y, pf.x - pr.x);
  return { x: (pf.x + pr.x) / 2, y: (pf.y + pr.y) / 2, yaw,
           bogieYaw: [wrap(pf.heading - yaw), wrap(pr.heading - yaw)] };
}

/** Sample chainages for drawing: coarse on straights, fine on curves. */
export function drawStations(track, curveStep = 2, straightStep = 50) {
  const out = [];
  for (const e of track.elements) {
    const step = e.k0 === 0 && e.k1 === 0 ? straightStep : curveStep;
    const n = Math.max(1, Math.ceil(e.length / step));
    for (let i = 0; i < n; i++) out.push(e.s0 + (e.length * i) / n);
  }
  out.push(track.length);
  return out;
}

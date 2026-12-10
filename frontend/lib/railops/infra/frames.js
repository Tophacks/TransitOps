// Coordinate conventions of RailwayAssets, as pure functions (no three.js).
//
//   world        x east, y north (m), local tangent plane of corridor_demo/data/geometry.json; top of rail z = 0; heading CCW from +x
//   glTF         (x, z, -y) of the above; three.js scenes here are built relative to a scene origin so float32 stays precise
//   CP frame     u along `cp_heading` from `cp_origin`, v to its left          (docs/TRANSITOPS_INTERFACE.md 8.2)
//   station GLB  Blender +X along the tracks, +Y left, +Z up; placed by `station.gltf_matrix` (or `station.best_fit.gltf_matrix`)
//   nav frame    `cp_window` (u = CP window chainage, v left; world from `frame.ref_samples`) or `model` (station-local, GTA stations)
//   turnout GLB  point of switch at the origin, +X the straight route, left-hand: the diverging leg curves to +Y (left); right hand = mirror in Y
//
// Nothing here modifies upstream data.

const wrapPi = (a) => ((((a + Math.PI) % (2 * Math.PI)) + 2 * Math.PI) % (2 * Math.PI)) - Math.PI;

// ------------------------------------------------------------------ station placement
/**
 * Placement of a corridor station GLB from <CP>.routes.json `station`.
 * `declared` is the upstream default (tracks exact, deck straight); `best_fit` is the additive minimax placement on curved track.
 * Faces and door logic are identical with either (upstream guarantee), only the deck-to-track residual differs.
 */
export function stationPlacement(routes, { bestFit = false } = {}) {
  const st = routes.station;
  if (!st) return null;
  const bf = st.best_fit && bestFit ? st.best_fit : null;
  const m = (bf ?? st).gltf_matrix;
  return {
    asset: st.asset, glbPattern: st.glb, matrix: m.slice(), mode: bf ? "best_fit" : "declared", mirror: !!st.mirror, status: st.status,
    originWorld: (bf ?? st).model_origin_world, yaw: (bf ?? st).model_yaw,
    residual: { declared: maxAbsFit(st.fit), bestFit: st.best_fit?.max_abs_misfit ?? null, used: bf ? st.best_fit.max_abs_misfit : maxAbsFit(st.fit) },
  };
}
function maxAbsFit(fit) { return fit?.tracks ? Math.max(...Object.values(fit.tracks).map((t) => t.max_abs)) : null; }

/** gltf_matrix (world, column-major) -> matrix relative to the scene origin `F = {ox, oy}`: translation x - ox, z + oy (glTF z = -y). */
export function localMatrix(m, F) { const o = m.slice(); o[12] -= F.ox; o[14] += F.oy; return o; }

/** CP frame (u, v) -> world and back. For curved windows u=0 is the tangent at the platform centre (upstream 8.2). */
export function cpFrame(routes) {
  const [ox, oy] = routes.station?.cp_origin ?? routes.window.origin, h = routes.station?.cp_heading ?? routes.window.heading, c = Math.cos(h), s = Math.sin(h);
  return {
    origin: [ox, oy], heading: h,
    toWorld: (u, v) => [ox + u * c - v * s, oy + u * s + v * c],
    fromWorld: (x, y) => { const dx = x - ox, dy = y - oy; return [dx * c + dy * s, -dx * s + dy * c]; },
  };
}

// ------------------------------------------------------------------ passenger-navigation frames
/**
 * Frame of a station navigation graph (passengers/data/stations/*.nav.json).
 *  - `cp_window`: coordinates are the CP window (u along the tracks, v left). `curved: true` evaluates the true centre line from
 *    `ref_samples`; the default is rigid about the pivot (the station model's x), which is what the straight station GLB and its
 *    surroundings GLB need (RailOps' Ottawa scene does the same).
 *  - `model`: station-local (GTA stations); `place = {origin:[x,y], heading}` puts it in the world, default identity.
 */
export function navFrame(nav, { curved = false, place = { origin: [0, 0], heading: 0 } } = {}) {
  const f = nav.frame;
  if (f.kind === "cp_window") {
    const S = f.ref_samples, at = (u) => {
      let i = 0; while (i < S.length - 2 && S[i + 1][0] < u) i++;
      const a = S[i], b = S[i + 1], t = b[0] === a[0] ? 0 : (u - a[0]) / (b[0] - a[0]);
      return { x: a[1] + (b[1] - a[1]) * t, y: a[2] + (b[2] - a[2]) * t, h: a[3] + wrapPi(b[3] - a[3]) * t };
    };
    const pivot = nav.station_model?.x ?? (S[0][0] + S[S.length - 1][0]) / 2, P = at(pivot);
    const toWorld = curved
      ? (u, v) => { const p = at(u); return [p.x - v * Math.sin(p.h), p.y + v * Math.cos(p.h)]; }
      : (u, v) => { const du = u - pivot; return [P.x + du * Math.cos(P.h) - v * Math.sin(P.h), P.y + du * Math.sin(P.h) + v * Math.cos(P.h)]; };
    return { kind: "cp_window", pivot, heading: P.h, origin: [P.x, P.y], toWorld, ref: at };
  }
  const [ox, oy] = place.origin, h = place.heading, c = Math.cos(h), s = Math.sin(h);
  return { kind: "model", pivot: 0, heading: h, origin: [ox, oy], toWorld: (u, v) => [ox + u * c - v * s, oy + u * s + v * c] };
}

/** World positions (scene-relative) of the nav graph's nodes and devices, with ids, for contextual selection and equipment rigs. */
export function navItems(nav, frame, F = { ox: 0, oy: 0 }) {
  const P = (o) => { const [x, y] = frame.toWorld(o.x, o.y); return { x: x - F.ox, y: y - F.oy, z: o.z ?? 0 }; };
  const centre = (d) => (d.x !== undefined ? d : d.zone ? { x: d.zone.shape === "circle" ? d.zone.x : (d.zone.x0 + d.zone.x1) / 2, y: d.zone.shape === "circle" ? d.zone.y : (d.zone.y0 + d.zone.y1) / 2, z: 0 } : { x: 0, y: 0 });
  return {
    nodes: nav.nodes.map((n) => ({ id: n.id, kind: n.kind, status: n.status, ...P(n) })),
    devices: nav.devices.map((d) => ({ id: d.id, kind: d.kind, status: d.status, staffed: d.staffed, tracks: d.tracks, zone: d.zone ?? null, ...P(centre(d)) })),
    platforms: nav.platforms.map((p) => ({ id: p.id, kind: p.kind, z: p.z, faces: p.faces, corners: [[p.x0, p.y_lo], [p.x1, p.y_lo], [p.x1, p.y_hi], [p.x0, p.y_hi]].map(([u, v]) => { const [x, y] = frame.toWorld(u, v); return [x - F.ox, y - F.oy]; }) })),
    accessFeatures: (nav.access_features ?? []).map((a) => ({ ...a, ...P({ x: a.x, y: a.y ?? 0, z: 0 }) })),
  };
}

// ------------------------------------------------------------------ turnouts
/**
 * Upstream turnout asset id for a network switch (`up.no15-136-141lb` -> `track.turnout-up-no15-136-141lb-lh`).
 * Left hand is the delivered hand; right hand is the mirror (metadata name "right hand = mirror in Y").
 */
export const turnoutAssetId = (turnout) => `track.turnout-${turnout.replace(/^up\./, "up-")}-lh`;

/**
 * Pose of the turnout model for a switch of the network: the point of switch is the toe end of the toe edge, +X faces into the
 * points, and the model is mirrored when the reverse leg diverges to the right. Same geometry the Ottawa blade rig already uses.
 * `net.edges[id].geom.at(s) -> {x, y, heading}`.
 */
export function turnoutPose(net, sw) {
  const [eid, end] = sw.toe, E = net.edges[eid], s = end === "end" ? E.length : 0, p = E.geom.at(s);
  const yaw = end === "end" ? p.heading : p.heading + Math.PI;
  const [rid, rend] = sw.reverse, RE = net.edges[rid], rp = RE.geom.at(rend === "start" ? Math.min(12, RE.length) : Math.max(0, RE.length - 12));
  const dx = rp.x - p.x, dy = rp.y - p.y, lat = -Math.sin(yaw) * dx + Math.cos(yaw) * dy;
  return { x: p.x, y: p.y, yaw, mirror: lat < 0, side: lat >= 0 ? 1 : -1, asset: turnoutAssetId(sw.turnout) };
}

/**
 * Does the delivered turnout model lie on the network's own track at this switch? Compares the model's left-hand diverging centre
 * line (turnout_alignments.json, P.S. at the origin facing +x) with the network's reverse edge, in the switch's frame, from
 * 4 m to `reach` m past the points. Where the corridor builder bent a crossover differently from the standard turnout the model
 * would stand beside the track, so the loader must not use it there (it falls back to procedural trackwork and reports why).
 */
export function turnoutFit(net, sw, Track, alignments, { reach = 24, tolerance = 0.03 } = {}) {
  const pose = turnoutPose(net, sw), a = alignments.turnouts[sw.turnout];
  if (!a) return { pose, conforms: false, worst: null, reason: `no upstream alignment for ${sw.turnout}` };
  const div = new Track(a.left.diverging), [rid, rend] = sw.reverse, RE = net.edges[rid];
  let worst = 0;
  for (let along = 4; along <= Math.min(reach, RE.length - 1); along += 2) {
    const p = RE.geom.at(rend === "start" ? along : RE.length - along), q = inPoseFrame(pose, p.x, p.y);
    worst = Math.max(worst, Math.abs((pose.mirror ? -q.lateral : q.lateral) - div.at(q.along).y));
  }
  return { pose, worst, conforms: worst <= tolerance, reason: worst <= tolerance ? null : `network diverging leg is ${(worst * 100).toFixed(0)} cm from the ${sw.turnout} model within ${reach} m of the points` };
}

/** Footprint of a turnout model along its facing axis, from the upstream metadata bbox (x from -4 m behind the points to 40-52 m). */
export const TURNOUT_EXTENT = { no8: [-4, 40], no15: [-4, 52], no20: [-4, 68] };
export function turnoutExtent(turnout) { const m = /no(\d+)/.exec(turnout)?.[1]; return TURNOUT_EXTENT[`no${m}`] ?? [-4, 52]; }

/** Along-facing coordinate and lateral offset of a world point in a pose's frame (x ahead of the points, y to the left of facing). */
export function inPoseFrame(pose, x, y) {
  const dx = x - pose.x, dy = y - pose.y, c = Math.cos(pose.yaw), s = Math.sin(pose.yaw);
  return { along: dx * c + dy * s, lateral: -dx * s + dy * c };
}

// ------------------------------------------------------------------ platform faces
/**
 * Corners (world) of a platform face's coping strip along its track, from the CP's per-track geometry:
 * the strip lies between lateral `edge_offset` and `edge_offset + width` on the face's side (+L / -R of increasing track chainage).
 */
export function faceStrip(track, face, { step = 2, width = face.edge_strip_width ?? 0.6 } = {}) {
  const sgn = face.side === "L" ? 1 : -1, a = [], b = [];
  const n = Math.max(2, Math.ceil((face.s1 - face.s0) / step) + 1);
  for (let i = 0; i < n; i++) {
    const s = face.s0 + (i / (n - 1)) * (face.s1 - face.s0), p = track.at(s), nx = -Math.sin(p.heading), ny = Math.cos(p.heading);
    a.push([p.x + nx * sgn * face.edge_offset, p.y + ny * sgn * face.edge_offset]);
    b.push([p.x + nx * sgn * (face.edge_offset + width), p.y + ny * sgn * (face.edge_offset + width)]);
  }
  return { inner: a, outer: b, height: face.height_above_rail };
}

// ------------------------------------------------------------------ vehicle door alignment
/**
 * Stop a consist so its door leaves line up with a platform face, using RailwayAssets' own train_position module.
 * `TP` = the loaded `train_position` module; `track` a Track; `pos` a positioning JSON; `face` an entry of routes.faces
 * (track chainage). Returns the front chainage, the platform summary and every door leaf's status. Cars whose doors are MISSING
 * upstream (BiLevel cab car) are reported, not silently treated as door-less.
 */
export function alignConsistToFace(TP, track, pos, face, { orientation = 1, sFront } = {}) {
  const s = sFront ?? TP.sFrontCentredOn(pos, face, orientation);
  const doors = TP.doorPositions(track, pos, s, [face], orientation);
  return {
    sFront: s, orientation, summary: TP.platformSummary(track, pos, s, face, orientation), doors,
    doorsMissing: pos.vehicles.filter((v) => /^MISSING/.test(v.doors_status ?? "")).map((v) => ({ index: v.index, label: v.label, why: v.doors_status })),
  };
}

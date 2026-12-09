// SPDX-License-Identifier: CC-BY-NC-SA-4.0
// Copyright (c) 2026 Tophacks - see NOTICE (attribution required; commercial use needs a licence)
// Door animation contract v1.0.0 / v1.1.0 (assets/vehicles/<id>/metadata.json -> "doors"). Pure functions, no three.js.
// v1.1.0 (BiLevel) adds optional leaf.panels: a doorway node that does not move, with panel child nodes that do
// (panel translations are local to the doorway node). animatedNodes() lists the nodes to drive for either version.
// Usage: node.position.fromArray(doorTranslation(meta.doors, leaf, p)) for each leaf of meta.doors.leaves,
// with the vehicle loaded from the doors variant GLB (meta.doors.glb). p = open fraction 0..1.

/** glTF translation of a door leaf node for open fraction p (0 closed .. 1 open). */
export function doorTranslation(doors, leaf, p) {
  const f = doors.plug_phase_fraction;
  const q = Math.min(Math.max(p, 0), 1);
  const a = Math.min(q / f, 1), b = Math.max(0, (q - f) / (1 - f));
  return leaf.rest_translation_gltf.map((r, i) =>
    r + leaf.plug_delta_gltf[i] * a + (leaf.open_delta_gltf[i] - leaf.plug_delta_gltf[i]) * b);
}

/** Open fraction after dt seconds moving toward target (1 open, 0 closed) at the nominal times. */
export function stepDoor(doors, p, target, dt) {
  const rate = target > p ? 1 / doors.nominal_open_time_s : -1 / doors.nominal_close_time_s;
  const q = p + rate * dt;
  return target > p ? Math.min(q, target) : Math.max(q, target);
}

/** Nodes to animate: each leaf itself (v1.0.0) or, where a leaf has panels (v1.1.0), its panels. */
export function animatedNodes(doors) {
  return doors.leaves.flatMap((leaf) => (leaf.panels && leaf.panels.length ? leaf.panels : [leaf]));
}

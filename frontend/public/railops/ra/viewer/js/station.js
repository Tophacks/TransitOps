// SPDX-License-Identifier: CC-BY-NC-SA-4.0
// Copyright (c) 2026 Tophacks - see NOTICE (attribution required; commercial use needs a licence)
// Terminal display helpers for the viewer: the throat routes of a terminal as viewer tracks, where to stop at a
// platform, and which doors to highlight when the train is stopped (docs/TRAIN_POSITION.md). Pure functions, no
// three.js; cross-checked against geometry/train_position.py in tests/viewer/test_js_station.py.
// layout = assets/stations/<terminal>/layout.n<N>.json, throat = throat.n<N>.json (route chainage, world frame).
import { doorPositions, facesOnRoute, sFrontCentredOn } from "./train_position.js";

/** Each throat route as a track definition for Track (track.js), with its platform faces in route chainage. */
export function stationTracks(layout, throat) {
  const out = {};
  for (const r of throat.routes) {
    out[`${layout.id}.${r.id}`] = { name: `Terminal: ${r.name}`, length: r.length, closed: false, elements: r.elements,
                                    route: r.id, to_track: r.to_track, faces: facesOnRoute(r, layout) };
  }
  return out;
}

/** s_front that centres the train on the longest face of the track (ties: the first). null without faces. */
export function stopAtPlatform(pos, faces, orientation = 1) {
  if (!faces || !faces.length) return null;
  const f = faces.reduce((a, b) => (b.s1 - b.s0 > a.s1 - a.s0 ? b : a));
  return sFrontCentredOn(pos, f, orientation);
}

/** Door positions plus a highlight: "board" (at_platform) or "partial" (partly_at_platform) when stopped, else null.
 *  Stopped: |speed| <= stopSpeed [m/s]. Which side actually opens is an operating decision (TransitOps). */
export function doorStates(track, pos, sFront, faces, speed, orientation = 1, stopSpeed = 0.05) {
  const stopped = Math.abs(speed) <= stopSpeed;
  const doors = doorPositions(track, pos, sFront, faces, orientation).map((d) => ({
    ...d, highlight: !stopped ? null : d.status === "at_platform" ? "board" : d.status === "partly_at_platform" ? "partial" : null }));
  const count = (h) => doors.filter((d) => d.highlight === h).length;
  return { stopped, doors, board: count("board"), partial: count("partial"),
           faces: [...new Set(doors.filter((d) => d.highlight).map((d) => d.face))] };
}

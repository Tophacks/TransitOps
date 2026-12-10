// Control points (windows) of the connected network, in the form the line layer of RegionWorld consumes: ordered along the line (the index
// grows towards Ottawa, as in RegionWorld), each with its tracks (edge pieces with track chainage), platform faces and passing capability.
// Built only from the export (new lines) and from the existing corridor data D (Ottawa - Brockville).
import { indexExport } from "./build.js";

/** The CP order: Sarnia ... Union ... Brockville (export windows, west to east), then BRK ... OTT from the existing corridor. */
export function buildOrder(N, D) {
  const ex = N.windows.map((w) => w.id).reverse();           // export lists Brockville -> Sarnia; the line layer indexes towards Ottawa
  return [...ex, ...D.geometry.order];
}

/** Synthesize the CP "doc" (tracks / faces / edges) of one export window: the shape corridor/data/transitops/<CP>.routes.json has. */
export function windowDoc(N, ix, w) {
  const tracks = {}, edges = {};
  const es = N.edges.filter((e) => e.window === w.id && (e.kind === "window-main" || e.kind === "window-loop"));
  const byTrack = {};
  for (const e of es) (byTrack[e.track] ??= []).push(e);
  for (const [k, list] of Object.entries(byTrack)) {
    // edges are stored flipped (+1 = towards Ottawa = decreasing export x), so track chainage s grows as x falls: s = X1 - x
    list.sort((a, b) => b.x0 - a.x0);
    const X1 = list[0].x1, id = `${w.id}.T${k}`;
    tracks[id] = { id, number: +k, edges: list.map((e) => ({ edge: e.id, s0: X1 - e.x1, s1: X1 - e.x0 })), length: X1 - list[list.length - 1].x0, X1 };
    for (const e of list) edges[e.id] = { track: id, track_s: [X1 - e.x1, X1 - e.x0], length: e.length_m };
  }
  const faces = [], st = ix.stByWindow[w.id];
  for (const p of st?.platforms ?? []) for (const k of p.serves) {
    const t = tracks[`${w.id}.T${k}`]; if (!t) continue;
    faces.push({ id: `${p.id}.T${k}`, platform: p.id, kind: p.kind, track: k, track_id: t.id, s0: t.X1 - p.x1, s1: t.X1 - p.x0, edge: p.edges?.[k] ?? null });
  }
  return { id: w.id, tracks, edges, faces };
}

/** Per-CP records for the line layer (`world.cps`). */
export function buildCps(N, D, order) {
  const ix = indexExport(N), out = {}, nameOf = (w) => ix.stByWindow[w.id]?.name ?? w.name;
  order.forEach((id, idx) => {
    const w = ix.win[id];
    if (!w) return;                                       // existing corridor CPs are added by the caller (region _cp)
    const doc = windowDoc(N, ix, w), tids = Object.keys(doc.tracks);
    const mains = Math.max(1, Math.min(w.mains_lo ?? w.tracks, w.mains_hi ?? w.tracks));
    const platformTracks = [...new Set(doc.faces.map((f) => f.track_id))];
    out[id] = { id, name: nameOf(w), kind: w.kind, idx, window: w, doc, tracks: tids, main: `${id}.T1`, mains, platformTracks, station: ix.stByWindow[w.id] ?? null,
      decision: true, passing: w.tracks > 1, x0: w.x0, x1: w.x1, line: w.line, s0: w.x0, length: w.x1 - w.x0, origin: null, heading: N.frame.heading };
  });
  return out;
}

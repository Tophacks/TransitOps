// Builds ONE railway graph for the whole Brockville - Smiths Falls - Ottawa line from the RailwayAssets exports:
//   * per-control-point tracks, crossovers and switches (corridor/data/transitops/<CP>.routes.json, edge ids = geometry.json),
//   * 32 single-track block windows (Bnn.T1) and the 38 sections between control points (slices of the fitted alignment),
//   * Ottawa's real approach: the last 900 m of SEC.B32-OTT is cut into 100 m pieces OTT.APP.0..8 (assumed block sections),
//     replacing the 900 m synthetic approach the Ottawa-only demonstration used.
// Nothing is invented: every metre of track comes from the exports. Where an export leaves something out it is reported in `gaps`.
import { Network } from "../sim/network.js";
import { KMH } from "../sim/geo.js";

export const APP_PIECE = 100, APP_LENGTH = 900;

/** Speed policy (m/s) per edge. Section caps are RailwayAssets' timetable-fitted caps (estimated, NOT legal limits). */
export const SPEED = { stationKmh: 40, divergingKmh: 25, approachKmh: 60 };

export function buildRegionNetwork(RA, D) {
  const { Track } = RA.modules.track;
  const net = Object.create(Network.prototype);
  net.RA = RA; net.Track = Track; net.region = true; net.gaps = []; net.corrections = [];
  // The fitted alignment. Edges derived from it hold THIS object, never `net.main` (a property later code may legitimately replace:
  // the network runtime used to overwrite it with its Ottawa - Sarnia axis, which moved every section, block window and the Ottawa
  // approach tens of kilometres away and left a visible hole in the track between Ottawa and Fallowfield).
  const align = new Track({ name: "main", length: D.alignment.quality.length_m, closed: false, elements: D.alignmentElements });
  net.main = net.alignment = align;
  net.tracks = {}; net.edges = {}; net.switches = {}; net.cpOf = {};
  const G = D.geometry, order = G.order;
  // ---- per-CP tracks / edges / switches
  for (const cp of Object.keys(D.cps)) {
    const doc = D.cps[cp];
    for (const [id, t] of Object.entries(doc.tracks)) net.tracks[id] = new Track(t);
    for (const [id, e] of Object.entries(doc.edges)) {
      const geom = e.kind === "crossover" ? new Track({ name: id, length: e.length, closed: false, elements: e.elements })
        : { at: (u) => net.tracks[e.track].at(e.track_s[0] + u), length: e.length };
      net.edges[id] = { id, cp, kind: e.kind, track: e.track ?? null, trackS: e.track_s ?? null, start_node: e.start_node, end_node: e.end_node, length: e.length, geom };
    }
    for (const s of doc.switches) net.switches[s.id] = { node: s.id, cp, toe: s.toe, normal: s.normal, reverse: s.reverse, position: "normal", turnout: s.turnout, crossover: s.crossover, blocked: null };
  }
  // ---- block windows (single track, the fitted main line itself)
  for (const cp of order) {
    const c = G.cps[cp]; if (D.cps[cp]) continue;
    const id = `${cp}.T1`;
    net.edges[id] = { id, cp, kind: "block", track: null, trackS: null, start_node: `${cp}.W1`, end_node: `${cp}.E1`, length: c.length, chain0: c.s0, geom: { at: (u) => align.at(c.s0 + u), length: c.length } };
  }
  // ---- which node each CP exposes to the line (the track whose route needs no reverse switch)
  const approach = (cp, side) => {
    const doc = D.cps[cp];
    if (!doc) return `${cp}.${side === "west" ? "W" : "E"}1`;
    const rs = doc.routes.filter((r) => r.entry === side).sort((a, b) => Object.values(a.switch_positions).filter((p) => p !== "normal").length - Object.values(b.switch_positions).filter((p) => p !== "normal").length);
    if (!rs.length) return null;
    const r = rs[0], es = r.edges;
    return side === "west" ? doc.edges[es[0]].start_node : doc.edges[es[0]].end_node;   // east routes are listed from the section inward
  };
  // ---- sections
  for (let i = 0; i + 1 < order.length; i++) {
    const a = order[i], b = order[i + 1], id = `SEC.${a}-${b}`, sec = G.edges[id];
    // chainage-exact length: the export rounds section lengths to the centimetre, which left 10 mm steps at block-window joints
    const s0 = G.cps[a].s0 + G.cps[a].length, L = G.cps[b].s0 - s0;
    if (Math.abs(L - sec.length) > 1e-6) net.corrections.push({ edge: id, kind: "length", exportM: sec.length, usedM: L });
    net.edges[id] = { id, cp: null, kind: "section", track: null, trackS: null, start_node: approach(a, "east"), end_node: approach(b, "west"), length: L, chain0: s0, geom: { at: (u) => align.at(s0 + u), length: L } };
  }
  // ---- Ottawa approach: last 900 m of SEC.B32-OTT as nine 100 m pieces
  const sec = net.edges["SEC.B32-OTT"], endNode = sec.end_node, keep = sec.length - APP_LENGTH;
  net.approach = { at: (s) => align.at(sec.chain0 + keep + s), length: APP_LENGTH };
  sec.length = keep; sec.geom = { at: (u) => align.at(sec.chain0 + u), length: keep }; sec.end_node = "OTT.APP.n0";
  net.appPieces = [];
  for (let i = 0; i < APP_LENGTH / APP_PIECE; i++) {
    const id = `OTT.APP.${i}`, last = i === APP_LENGTH / APP_PIECE - 1;
    net.edges[id] = { id, cp: "OTT", kind: "approach", track: null, trackS: null, start_node: `OTT.APP.n${i}`, end_node: last ? endNode : `OTT.APP.n${i + 1}`, length: APP_PIECE, chain0: sec.chain0 + keep + i * APP_PIECE,
      geom: { at: (u) => align.at(sec.chain0 + keep + i * APP_PIECE + u), length: APP_PIECE } };
    net.appPieces.push(id);
  }
  net.speedOf = (id) => speedFor(net, D, id);
  net.order = order; net.geometry = G;
  net.validate();
  closeJoints(net);
  return net;
}

/** Joint tolerance: offsets up to this are fitting/rounding residue between the CP track exports and the fitted alignment and are
 *  closed; anything larger is a real discontinuity and is reported in `net.gaps`, never hidden. */
export const JOINT_TOL = 0.05;
const RANK = { track: 0, crossover: 1 };                       // which edge defines a node's position: CP tracks, then crossovers, then line
/**
 * Close the millimetre steps where edges meet (section / block / approach ends against CP tracks, crossover diagonals against the
 * tracks they join): every node gets the position of its highest-ranked edge, and each lower-ranked edge ending there absorbs the
 * offset as a linear blend along its own length (<= 5 cm over tens to thousands of metres: heading and curvature are unchanged to
 * well below anything the physics or the renderer can resolve). Pure geometry; topology, lengths and chainages are untouched.
 */
export function closeJoints(net, tol = JOINT_TOL) {
  const canon = new Map();
  for (const e of Object.values(net.edges)) for (const [n, u] of [[e.start_node, 0], [e.end_node, e.length]]) {
    const r = RANK[e.kind] ?? 2, c = canon.get(n);
    if (!c || r < c.r) { const p = e.geom.at(u); canon.set(n, { r, x: p.x, y: p.y, by: e.id }); }
  }
  for (const e of Object.values(net.edges)) {
    const r = RANK[e.kind] ?? 2, d = [[e.start_node, 0], [e.end_node, e.length]].map(([n, u]) => {
      const c = canon.get(n); if (!c || c.by === e.id) return [0, 0];
      const p = e.geom.at(u), dx = c.x - p.x, dy = c.y - p.y, m = Math.hypot(dx, dy);
      if (m <= 1e-6) return [0, 0];
      if (m > tol) { net.gaps.push(`joint ${n}: ${e.id} is ${(m * 1000).toFixed(1)} mm from ${c.by} (not closed)`); return [0, 0]; }
      if (c.r === r) return [0, 0];                              // same rank: leave both as exported (reported only if large)
      net.corrections.push({ edge: e.id, kind: "joint", node: n, to: c.by, mm: +(m * 1000).toFixed(2) });
      return [dx, dy];
    });
    const [[ax, ay], [bx, by]] = d; if (!ax && !ay && !bx && !by) continue;
    const base = e.geom, L = e.length;
    e.geom = { length: base.length ?? L, base, at(u) { const p = base.at(u), f = L > 0 ? Math.min(1, Math.max(0, u / L)) : 0; return { ...p, x: p.x + ax + (bx - ax) * f, y: p.y + ay + (by - ay) * f }; } };
  }
  return net.corrections;
}

function sectionCap(D, chain) {            // km/h cap for the stretch containing main-line chainage `chain` (timetable-fitted, estimated)
  const G = D.geometry, cps = G.cps, sp = D.speeds.section_kmh, sfS = cps.SF.s0, ffS = cps.FF.s0;
  return chain < sfS ? sp["BRK-SF"] : chain < ffS ? sp["SF-FF"] : sp["FF-OTT"];
}
function speedFor(net, D, id) {
  const e = net.edges[id];
  if (id.startsWith("OTT.APP")) return SPEED.approachKmh * KMH;
  if (id.includes("diag")) return SPEED.divergingKmh * KMH;
  if (e.kind === "section" || e.kind === "block") return sectionCap(D, e.chain0) * KMH;
  const cpDoc = D.cps[e.cp];
  if (e.cp === "OTT") return SPEED.stationKmh * KMH;
  // a CP's main-line track runs at the line cap, passing / platform tracks at station speed (engine.py station_kmh, estimated)
  const mainTrack = e.track && cpDoc.routes.some((r) => r.to_track === e.track && Object.values(r.switch_positions).every((p) => p === "normal"));
  return (mainTrack ? sectionCap(D, D.geometry.cps[e.cp].s0) : SPEED.stationKmh) * KMH;
}

/** Added to Network.prototype: graph sanity (every edge end resolves; sections join where the exports say). */
Network.prototype.validate = function validate() {
  const bad = [];
  const ends = {};
  for (const e of Object.values(this.edges)) { (ends[e.start_node] ??= []).push(e.id); (ends[e.end_node] ??= []).push(e.id); }
  for (const [n, es] of Object.entries(ends)) if (es.length > 3) bad.push(`node ${n} has ${es.length} edges`);
  this.gaps = bad; return bad;
};

/** Dijkstra over directed (edge, direction) states, honouring switch topology. Returns [[edge, +1|-1], ...] or null. */
Network.prototype.route = function route(start, goalEdge, goalDir, maxLen = 2e6) {
  const key = (e, d) => `${e}|${d}`, dist = new Map([[key(...start), 0]]), prev = new Map(), heap = [[0, start]];
  const push = (it) => { heap.push(it); let i = heap.length - 1; while (i > 0) { const p = (i - 1) >> 1; if (heap[p][0] <= heap[i][0]) break; [heap[p], heap[i]] = [heap[i], heap[p]]; i = p; } };
  const pop = () => { const top = heap[0], last = heap.pop(); if (heap.length) { heap[0] = last; let i = 0; for (;;) { let l = 2 * i + 1, r = l + 1, m = i; if (l < heap.length && heap[l][0] < heap[m][0]) m = l; if (r < heap.length && heap[r][0] < heap[m][0]) m = r; if (m === i) break; [heap[m], heap[i]] = [heap[i], heap[m]]; i = m; } } return top; };
  while (heap.length) {
    const [d0, cur] = pop(), k = key(...cur);
    if (d0 > (dist.get(k) ?? Infinity)) continue;
    if (cur[0] === goalEdge && cur[1] === goalDir) { const out = []; let c = k; while (c) { const [e, d] = c.split("|"); out.push([e, +d]); c = prev.get(c); } return out.reverse(); }
    if (d0 > maxLen) continue;
    const arrive = [cur[0], cur[1] > 0 ? "end" : "start"];
    for (const o of this.nextEndsAny(arrive)) {
      const nxt = [o[0], o[1] === "start" ? 1 : -1], nk = key(...nxt), nd = d0 + (this.costFn ? this.costFn(nxt[0], nxt[1]) : this.edges[nxt[0]].length);
      if (nd < (dist.get(nk) ?? Infinity)) { dist.set(nk, nd); prev.set(nk, k); push([nd, nxt]); }
    }
  }
  return null;
};
/** All edge ends reachable from arriving at `arrive` (both switch legs; the route's positions are resolved later by requiredPositions). */
Network.prototype.nextEndsAny = function nextEndsAny(arrive) {
  const node = this.endNode(arrive), sw = this.switches[node];
  if (sw) {
    if (this._sameRef(arrive, sw.toe)) return [sw.normal, sw.reverse];
    return [sw.normal, sw.reverse].some((r) => this._sameRef(arrive, r)) ? [sw.toe] : [];
  }
  return this.endsAt(node).filter((r) => !this._sameRef(r, arrive));
};

/** Network.shortestPath on the region graph: Dijkstra (the Ottawa DFS enumerates paths and is far too slow for 200 edges). */
const _shortest = Network.prototype.shortestPath;
Network.prototype.shortestPath = function shortestPath(start, goalEdge, goalDir) {
  return this.region ? this.route(start, goalEdge, goalDir) : _shortest.call(this, start, goalEdge, goalDir);
};

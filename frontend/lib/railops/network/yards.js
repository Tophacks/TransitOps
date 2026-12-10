// Physical yards and maintenance facilities, appended to the ONE railway graph of the unified network.
//
// Authority: RailwayAssets' yard specifications (specifications/stations/yards/*.json) fix everything about a facility that is known: track
// roles and counts (inspection / fuelling / wash / maintenance / stabling, "outward from the lead"), track spacing, turnout number, lead
// radius, turnout pitch, unit length, units per track, track length. The export's `yards[]` only RECORDS where each yard attaches (all
// "record only": the export has no yard track). This module therefore builds the yard TRACK PLAN from the specs (a ladder, as the specs
// describe it) and joins it to the graph at the dead-end track tail named in SITES. Nothing here is surveyed: the spec says its track plan
// is a generic ladder with ASSUMED counts and lengths, and the attachment points are schematic (see `basis`). Every facility carries that
// provenance through `status` so the UI and docs can distinguish it from the sourced corridor.
//
// What is built per site:   spine (non-revenue lead from the dead end, with one turnout per yard)  ->  yard lead (approach curve)  ->
//   ladder (one turnout per track, outermost first)  ->  yard tracks (dead-end sidings with a role). Every track is a normal graph edge, every
//   turnout a normal switch in `net.switches`: the interlocking, route reservation and movement authority treat them like the corridor's own.
import { Poly } from "./build.js";
import { KMH } from "../sim/geo.js";

/** Where each facility attaches. `from` = a dead-end track tail of the export graph; `cp` = the control point the facility belongs to. */
export const SITES = [
  { id: "west", from: "BND.usrc-west-oakville.end", cp: "UNI.union", dir: "west", side: 1, yards: [
    { id: "go.bathurst-north-yard", gap: 0, status: "ESTIMATED", basis: "Bathurst North Yard lies just west of Union on the USRC (name only in the export): first turnout beyond the west boundary stub" },
    { id: "via.toronto-maintenance-centre", gap: 6000, status: "SOURCED location / ASSUMED layout", basis: "south half of the former Mimico Yard on the Oakville Sub (Wikipedia, in the export as the west boundary target); spine length ESTIMATED" },
    { id: "go.willowbrook-rmf", gap: 3000, status: "SOURCED location / ASSUMED layout", basis: "Willowbrook, Etobicoke, on the Lakeshore West line beyond Mimico; spine length ESTIMATED" } ] },
  { id: "don", from: "UNI.union.T6.lo", cp: "UNI.union", dir: "east", side: -1, yards: [
    { id: "go.don-yard", gap: 0, status: "ESTIMATED", basis: "Don Yard is east of Union (name only): attached to the east end of the Union ladder" } ] },
  { id: "whitby", from: "KGS.oshawa.T3.hi", cp: "KGS.oshawa", dir: "west", side: -1, yards: [
    { id: "go.whitby-layover-yard", gap: 0, status: "ESTIMATED", basis: "Whitby layover: the export attaches it to the nearest modelled interlocking (ESTIMATED); here to the west tail of the Oshawa third track" },
    { id: "go.whitby-rmf", gap: 1800, status: "ESTIMATED", basis: "Whitby RMF (Lakeshore East): as the layover yard, 1.8 km beyond it" } ] },
  { id: "georgetown", from: "SAR.georgetown.T2.hi", cp: "SAR.georgetown", dir: "west", side: 1, yards: [
    { id: "go.heritage-road-layover", gap: 0, status: "ESTIMATED", basis: "Heritage Road: between Brampton and Georgetown in the export (ESTIMATED); first turnout off the Georgetown siding tail" },
    { id: "go.georgetown-layover", gap: 1500, status: "ESTIMATED", basis: "Georgetown layover: export attaches it to the Georgetown window" } ] },
  { id: "kitchener-east", from: "SAR.kitchener.T2.lo", cp: "SAR.kitchener", dir: "east", side: 1, yards: [
    { id: "go.kitchener-park-street-layover", gap: 0, status: "ESTIMATED", basis: "Park Street, Kitchener: attached to the east tail of the Kitchener siding" } ] },
  { id: "kitchener-west", from: "SAR.kitchener.T2.hi", cp: "SAR.kitchener", dir: "west", side: -1, yards: [
    { id: "go.kitchener-shirley-layover", gap: 0, status: "ESTIMATED", basis: "Shirley Avenue, Kitchener: attached to the west tail of the Kitchener siding" } ] },
];

const short = (id) => id.replace(/^(go|via|up)\./, "");
const rot = (h, a) => h + a;
export const LEAD_MIN_M = 420;
const SPINE_KMH = 40, LEAD_KMH = 25, YARD_KMH = 15;

/** Straight polyline from p along heading h for L metres. */
const line = (p, h, L) => [p, { x: p.x + L * Math.cos(h), y: p.y + L * Math.sin(h) }];
/** Quarter circle (radius R) turning `side` * 90 deg from heading h, starting at p. */
function arcPts(p, h, side, R, a = Math.PI / 2, n = 10) {
  const pts = [p]; let x = p.x, y = p.y, hh = h; const ds = (R * a) / n;
  for (let i = 0; i < n; i++) { const mid = hh + (side * a) / n / 2; x += ds * Math.cos(mid); y += ds * Math.sin(mid); hh += (side * a) / n; pts.push({ x, y }); }
  return { pts, h: hh };
}
export const POINT_SECTION_M = 30;
/** Split a polyline at distance d from its start into two polylines sharing the cut point. */
function splitPts(pts, d) {
  let acc = 0; for (let i = 1; i < pts.length; i++) {
    const seg = Math.hypot(pts[i].x - pts[i - 1].x, pts[i].y - pts[i - 1].y);
    if (acc + seg >= d) { const f = (d - acc) / seg, c = { x: pts[i - 1].x + (pts[i].x - pts[i - 1].x) * f, y: pts[i - 1].y + (pts[i].y - pts[i - 1].y) * f }; return [[...pts.slice(0, i), c], [c, ...pts.slice(i)]]; }
    acc += seg;
  }
  return [pts, [pts.at(-1), pts.at(-1)]];
}
const polyLen = (pts) => { let s = 0; for (let i = 1; i < pts.length; i++) s += Math.hypot(pts[i].x - pts[i - 1].x, pts[i].y - pts[i - 1].y); return s; };

function addEdge(net, id, a, b, pts, meta, kmh) {
  const length = polyLen(pts);
  net.edges[id] = { id, cp: null, kind: "yard", track: null, trackNo: null, trackS: null, start_node: a, end_node: b, length, geom: new Poly(pts, length), x0: null, x1: null, section: null, line: "yard",
    exported: true, flipped: false, limits: [[0, kmh * KMH]], ...meta };
  return net.edges[id];
}
function addSwitch(net, node, toe, normal, reverse, turnout) {
  net.switches[node] = { node, toe, normal, reverse, position: "normal", turnout, crossover: null, blocked: null, exported: true, yard: true };
}

/** Find the heading of the dead end `node` (direction in which the existing track leaves its end) and its position. */
function tail(net, node) {
  net._nodeIdx = null;                                                      // endsAt() caches node -> ends; edges were added since
  const hit = net.endsAt(node); if (hit.length !== 1) return null;
  const [eid, which] = hit[0], E = net.edges[eid], p = which === "end" ? E.geom.at(E.length) : E.geom.at(0), q = which === "end" ? E.geom.at(Math.max(0, E.length - 5)) : E.geom.at(5);
  return { x: p.x, y: p.y, heading: Math.atan2(p.y - q.y, p.x - q.x), edge: eid, which };
}

/** One yard ladder from `throat` (position p0, heading h0). Returns the facility record. */
function ladder(net, spec, throat, p0, h0, side) {
  const L = spec.layout, g = (k) => L[k]?.value, id = spec.id, tag = `YD.${short(id)}`;
  const groups = g("groups"), spacing = g("track_spacing") ?? 7.35, pitch = g("turnout_pitch") ?? 45, x1 = g("x_first_turnout") ?? 40, R = g("lead_radius") ?? 150, frog = g("frog_number") ?? 8;
  const upt = g("units_per_track") ?? 1, unitL = g("unit_length") ?? 155, gap = g("unit_gap") ?? 5;
  const trackLen = g("track_length") ?? upt * unitL + (upt + 1) * gap;
  const roles = []; for (const [r, n] of groups) for (let i = 0; i < n; i++) roles.push(r);
  const n = roles.length;
  const a = arcPts(p0, h0, side, R), hy = a.h, appPts = [...a.pts, ...line(a.pts.at(-1), hy, Math.max(x1, LEAD_MIN_M - polyLen(a.pts))).slice(1)];   // the lead holds a whole train clear of the ladder (shunting)
  addEdge(net, `${tag}.LEAD`, throat, `${tag}.N0`, appPts, { yard: id, role: "lead" }, LEAD_KMH);
  net.nodePos[`${tag}.N0`] = appPts.at(-1);
  // track i: 0 is the axis (continuation of the lead); odd i lie south (right), even i north (left); lateral rank ceil(i/2) ("outward from the lead").
  // Turnouts run outermost first so no track crosses another.
  const lateral = (i) => (i === 0 ? 0 : (i % 2 ? -1 : 1) * Math.ceil(i / 2) * spacing);
  const order = []; for (let i = n - 1; i >= 1; i--) order.push(i);
  const nrm = (h) => ({ x: -Math.sin(h), y: Math.cos(h) });
  let pos = appPts.at(-1); const m = order.length, ln = nrm(hy), tracks = [];
  const addTrack = (i, from, fromPos, offsetLat) => {
    const trans = Math.max(45, Math.abs(offsetLat) * 2 * frog / 1.5), pts = [fromPos];
    const at = (u, f) => ({ x: fromPos.x + trans * u * Math.cos(hy) + ln.x * offsetLat * f, y: fromPos.y + trans * u * Math.sin(hy) + ln.y * offsetLat * f });
    if (offsetLat) pts.push(at(0.25, 0.07), at(0.5, 0.5), at(0.75, 0.93));
    const base = offsetLat ? at(1, 1) : fromPos; if (offsetLat) pts.push(base);
    const tl = trackLen + (offsetLat ? 0 : POINT_SECTION_M), end = { x: base.x + tl * Math.cos(hy), y: base.y + tl * Math.sin(hy) }; pts.push(end);   // body = transition remainder + the spec track length
    // two detection sections per track: a short one at the turnout (so a stored set never blocks the points) and the storage body
    const [headPts, bodyPts] = splitPts(pts, POINT_SECTION_M), head = `${tag}.T${i}`, body = `${tag}.T${i}.b`;
    addEdge(net, head, from, `${tag}.P${i}`, headPts, { yard: id, role: roles[i], trackIdx: i, section: null, point: true }, YARD_KMH); net.nodePos[`${tag}.P${i}`] = headPts.at(-1);
    addEdge(net, body, `${tag}.P${i}`, `${tag}.E${i}`, bodyPts, { yard: id, role: roles[i], trackIdx: i }, YARD_KMH); net.nodePos[`${tag}.E${i}`] = end;
    tracks.push({ id: body, head, idx: i, role: roles[i], lateral: offsetLat, end: `${tag}.E${i}` });
  };
  for (let k = 0; k < m; k++) {
    const node = `${tag}.N${k}`, i = order[k], nodePos = pos;
    const toe = [k === 0 ? `${tag}.LEAD` : `${tag}.S${k - 1}`, "end"];
    addTrack(i, node, nodePos, lateral(i));
    if (k < m - 1) {
      const next = { x: pos.x + pitch * Math.cos(hy), y: pos.y + pitch * Math.sin(hy) };
      addEdge(net, `${tag}.S${k}`, node, `${tag}.N${k + 1}`, [pos, next], { yard: id, role: "lead" }, YARD_KMH); net.nodePos[`${tag}.N${k + 1}`] = next; pos = next;
      addSwitch(net, node, toe, [`${tag}.S${k}`, "start"], [`${tag}.T${i}`, "start"], `frog ${frog}`);
    } else { addTrack(0, node, pos, 0); addSwitch(net, node, toe, [`${tag}.T0`, "start"], [`${tag}.T${i}`, "start"], `frog ${frog}`); }
  }
  if (!m) addTrack(0, `${tag}.N0`, pos, 0);
  tracks.sort((x, y) => x.idx - y.idx);
  for (const t of tracks) { const E = net.edges[t.id]; t.length = E.length; t.cap = t.role === "stabling" ? upt : 1; t.slots = Math.max(1, Math.floor((E.length - 10) / (unitL + gap))); }
  return { id, name: spec.name.replace(/ - .*$/, ""), operator: spec.operators?.[0] ?? "", kind: spec.yard_kind, throat, lead: `${tag}.LEAD`, tracks, roles: [...new Set(roles)], functions: (spec.functions ?? []).map((f) => f.id), unitLength: unitL, unitsPerTrack: upt, turntable: spec.features?.turntable ?? null, layoutNote: spec.status_note ?? "" };
}

/** Append every site's spine, yard leads and ladders to `net` (call after buildNetNetwork, before the world is built). */
export function addYards(net, Y) {
  const out = {}, report = { sites: [], skipped: [] }, siteCp = {};
  for (const site of SITES) {
    const t = tail(net, site.from);
    if (!t) { report.skipped.push({ site: site.id, why: `no dead-end track tail at ${site.from}` }); continue; }
    siteCp[site.id] = site.cp;
    let cur = { node: site.from, inRef: [t.edge, t.which], pos: { x: t.x, y: t.y }, h: t.heading };
    site.yards.forEach((y, k) => {
      const spec = Y[y.id]; if (!spec) { report.skipped.push({ site: site.id, yard: y.id, why: "no spec" }); return; }
      if (k > 0) {                                                              // spine on from the previous throat (which becomes a turnout)
        const prev = out[site.yards[k - 1].id], throat = `YD.${site.id}.J${k}`, q = { x: cur.pos.x + y.gap * Math.cos(cur.h), y: cur.pos.y + y.gap * Math.sin(cur.h) }, sp = `YD.${site.id}.SP${k}`;
        addEdge(net, sp, cur.node, throat, [cur.pos, q], { yard: null, role: "spine", site: site.id }, SPINE_KMH); net.nodePos[throat] = q;
        addSwitch(net, cur.node, cur.inRef, [sp, "start"], [prev.lead, "start"], "frog 8");
        cur = { node: throat, inRef: [sp, "end"], pos: q, h: cur.h };
      }
      const rec = ladder(net, spec, cur.node, cur.pos, cur.h, site.side);
      Object.assign(rec, { site: site.id, cp: site.cp, attach: site.from, status: y.status, basis: y.basis, spineGapM: y.gap });
      out[y.id] = rec;
    });
    report.sites.push({ site: site.id, from: site.from, yards: site.yards.filter((y) => out[y.id]).map((y) => y.id) });
  }
  net.reindex(); net._nodeIdx = null;
  return { yards: out, report, siteCp };
}

// Places of the unified network (stations, passing places, yards, boundaries) and the always-visible overview line. Built from the
// same graph the simulation runs on; nothing here is a separate model.
import { Poly } from "./build.js";

/** The Ottawa - Sarnia main line as one polyline (route through the graph from the Ottawa approach to the last Sarnia platform). */
export function buildMainLine(net, order, cps) {
  const first = net.appPieces[0] ?? net.appPieces.at(-1);
  const goalCp = cps[order[0]], goalTrack = goalCp.main, goalEdge = goalCp.doc.tracks[goalTrack].edges.at(-1).edge;
  const start = [net.appPieces[net.appPieces.length - 1], -1];
  const path = net.route(start, goalEdge, -1) ?? net.route([net.appPieces[0], -1], goalEdge, -1);
  if (!path) return null;
  const pts = []; let len = 0;
  for (const [eid, d] of path) {
    const E = net.edges[eid], n = Math.max(2, Math.ceil(E.length / 60) + 1);
    for (let i = 0; i < n; i++) { const u = (d > 0 ? i : n - 1 - i) / (n - 1) * E.length, p = E.geom.at(u); pts.push({ x: p.x, y: p.y }); }
    len += E.length;
  }
  return new Poly(pts, len);
}

export function listNetPlaces(world) {
  const out = [], net = world.net;
  const mid = (cp) => {
    const info = world.cps[cp]; if (!info.doc) return null;
    const tk = info.doc.tracks[info.main ?? Object.keys(info.doc.tracks)[0]]; if (!tk) return null;
    const pc = tk.edges[Math.floor(tk.edges.length / 2)], E = net.edges[pc.edge]; if (!E?.geom) return null;
    const p = E.geom.at(E.length / 2); return { x: p.x, y: p.y, heading: p.heading };
  };
  world.order.forEach((id, i) => {
    const info = world.cps[id];
    if (id === "OTT") {
      const [sx, sy] = world.geo.navToWorld(1000, 22), [yx, yy] = world.geo.navToWorld(1130, 6.7), h = world.geo.heading;
      out.push({ id: "OTT", name: "Ottawa Station", kind: "station", cp: "OTT", x: sx, y: sy, heading: h, chain: i, corridor: "ottawa-sarnia", status: "active" });
      out.push({ id: "OTT.YARD", name: "Ottawa Yard", kind: "yard", cp: "OTT", x: yx, y: yy, heading: h, chain: i, corridor: "ottawa-sarnia", status: "active" });
      return;
    }
    if (!info.passing) return;
    let p = mid(id); if (!p) return;
    const env = world.D.stationEnv?.stations?.[world.D.stationEnv?.byCp?.[id]];
    if (env?.visual === "procedural") p = { x: env.x, y: env.y, heading: env.heading };               // the station's own position, not the middle of its control window
    const st = world.stations[id];
    out.push({ id, name: (st?.name ?? info.name).replace(" (model boundary)", ""), kind: st ? (id === "UNI.union" ? "hub" : "station") : id === "BRK" ? "boundary" : "loop", cp: id, ...p, chain: i, corridor: "ottawa-sarnia", status: "active" });
  });
  for (const y of Object.values(world.D.yardGraph?.yards ?? {})) {                    // physical yards: positioned at the throat of their lead
    const p = net.nodePos[`YD.${y.id.replace(/^(go|via|up)\./, "")}.N0`] ?? net.nodePos[y.throat] ?? { x: 0, y: 0 }, E = net.edges[y.lead], h = E.geom.at(E.length).heading;
    out.push({ id: `YARD.${y.id}`, name: y.name, kind: "yard", cp: y.cp, x: p.x, y: p.y, heading: h, chain: world.cps[y.cp].idx, corridor: "ottawa-sarnia", status: "connected", operator: y.operator, facility: y.kind, tracks: y.tracks.length, basis: y.basis, layout: y.status, yard: y.id });
  }
  return out.sort((a, b) => a.chain - b.chain);
}

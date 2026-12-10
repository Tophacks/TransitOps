// Abstract line topology for the traffic manager: the decision control points (passing places, stations, terminals) as nodes in line order and the
// links between consecutive nodes (single-track stretch or double track). Built once from the world; pure data, no side effects.
// The interlocking stays the safety authority: nothing here moves a train or sets a route, it only decides what to ASK for and when.
export function buildTopology(world) {
  const order = world.order, cps = world.cps, nodes = [], idxOf = new Map();
  for (const id of order) { const c = cps[id]; if (!c.passing || !c.doc) continue; idxOf.set(id, nodes.length); nodes.push({ id, i: nodes.length, order: c.idx, name: c.name, slots: Math.max(1, c.tracks?.length ?? 1), platforms: c.platformTracks?.length ?? 0, pos: nodePos(world, c) }); }
  const links = [];
  for (let k = 0; k + 1 < nodes.length; k++) {
    const a = nodes[k], b = nodes[k + 1], st = world.stretchList?.find((s) => s.a === a.id && s.b === b.id) ?? null;
    const len = Math.max(200, Math.hypot(b.pos.x - a.pos.x, b.pos.y - a.pos.y)), edges = st ? st.edges : [];
    let vmax = 38; if (st) { const v = edges.map((e) => world.net.speedOf?.(e)).filter(Boolean); if (v.length) vmax = Math.min(...v); }       // m/s (speedOf already returns m/s for region nets; fallback ~137 km/h)
    const between = world.order.slice(a.order + 1, b.order).filter((id) => world.cps[id]?.doc && !world.cps[id].passing);
    links.push({ k, between, id: `${a.id}>${b.id}`, a: a.id, b: b.id, ai: k, bi: k + 1, single: !!st, stretch: st?.id ?? null, len, vmax: Math.min(Math.max(vmax, 15), 45) });
  }
  return { nodes, links, idxOf, node: (id) => nodes[idxOf.get(id)] ?? null };
}
function nodePos(world, c) {
  try {
    const tid = c.main && c.doc.tracks[c.main] ? c.main : Object.keys(c.doc.tracks)[0], pieces = c.doc.tracks[tid].edges, e = world.net.edges[pieces[Math.floor(pieces.length / 2)].edge];
    const p = e.geom.at(e.length / 2); return { x: p.x, y: p.y };
  } catch { return { x: 0, y: 0 }; }
}

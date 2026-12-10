// INTENTIONAL SIMULATION UPGRADE (not the real railway): a second main track from Smiths Falls to the Ottawa station throat, so Ottawa - Fallowfield -
// Smiths Falls runs as double track. The real corridor between Ottawa and Smiths Falls is single track with passing sidings (the model's
// sourced configuration, kept for Smiths Falls - Brockville). The second main is built from the existing graph: parallel section pieces and
// block pieces between the 2-track windows (SF, L1, L2, FF), joined to the windows' free second-track ends, with detection sections
// (one edge each), block signals copied from the first track, and a trailing connection back to the single approach at Ottawa.
// Every edge and switch is flagged `upgrade: "intentional"` so UI and docs can tell it from confirmed infrastructure.

export const UPGRADE = { from: "SF", to: "OTT" };

/** A copy of a base geometry shifted sideways by `off` metres (positive = left of the direction of the base edge). */
class Offset {
  constructor(base, off, length) { this.base = base; this.off = off; this.length = length; }
  at(u) { const b = this.base.at(Math.min(Math.max(u, 0), this.base.length ?? this.length)); return { x: b.x - Math.sin(b.heading) * this.off, y: b.y + Math.cos(b.heading) * this.off, heading: b.heading, curvature: b.curvature ?? 0 }; }
}

export function addSecondMain(net, order) {
  const i0 = order.indexOf(UPGRADE.from), i1 = order.indexOf(UPGRADE.to), made = { sections: [], blocks: [], switches: [] };
  if (i0 < 0 || i1 < 0) return made;
  // lateral offset of a window's second track relative to the first, from the Fallowfield window (signed, so the new track sits where the windows' second tracks are)
  const t1 = net.edges["FF.T1.a.b.b.a"], t2 = net.edges["FF.T2.a.b.b.a"], p1 = t1.geom.at(100), p2 = t2.geom.at(100);
  const off = Math.hypot(p2.x - p1.x, p2.y - p1.y) * Math.sign(-(p2.x - p1.x) * Math.sin(p1.heading) + (p2.y - p1.y) * Math.cos(p1.heading) || 1);
  const twin = (E, id, start, end, extra = {}) => { net.edges[id] = { ...E, id, start_node: start, end_node: end, geom: new Offset(E.geom, off, E.length), upgrade: "intentional", trackNo: 2, second: true, ...extra }; made.sections.push(id); return net.edges[id]; };
  const isWin = (cp) => ["SF", "L1", "L2", "FF"].includes(cp);
  for (let k = i0; k < i1; k++) {
    const a = order[k], b = order[k + 1], sec = net.edges[`SEC.${a}-${b}`]; if (!sec || b === "OTT") continue;     // the last section (B32 - OTT) stays single: the approach to the station throat
    twin(sec, `SEC.${a}-${b}.2`, `${a}.E2`, `${b}.W2`);
    if (!isWin(b)) { twin(net.edges[`${b}.T1`], `${b}.T2`, `${b}.W2`, `${b}.E2`, { kind: "block" }); made.blocks.push(`${b}.T2`); }
    sec.doubled = true; if (!isWin(a)) net.edges[`${a}.T1`].doubled = true;
  }
  // join back to the single Ottawa approach: node B32.E1 becomes a turnout (toe -> approach, normal = first main, reverse = second main)
  const t = net.edges["B32.T1"], g = t.geom;
  net.edges["B32.MERGE"] = { ...t, id: "B32.MERGE", kind: "crossover", start_node: "B32.E2", end_node: "B32.E1", length: 60, upgrade: "intentional", second: true, trackNo: 2,
    geom: { length: 60, at: (u) => { const p = g.at(Math.min(u, 60)), f = u / 60, h = p.heading; return { x: p.x - Math.sin(h) * off * (1 - f), y: p.y + Math.cos(h) * off * (1 - f), heading: h, curvature: 0 }; } } };
  const prev = t.end_node;
  net.switches[prev] = { node: prev, toe: ["SEC.B32-OTT", "start"], normal: ["B32.T1", "end"], reverse: ["B32.MERGE", "end"], position: "normal", turnout: "frog 10 (upgrade)", crossover: null, blocked: null, upgrade: "intentional" };
  made.switches.push(prev); made.sections.push("B32.MERGE");
  net._nodeIdx = null; net.reindex();
  return made;
}

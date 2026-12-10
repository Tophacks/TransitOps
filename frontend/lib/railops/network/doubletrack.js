// INTENTIONAL SIMULATION UPGRADE (not the real railway): a second main track from Smiths Falls to the Ottawa station throat, so Ottawa - Fallowfield -
// Smiths Falls runs as double track. The real corridor between Ottawa and Smiths Falls is single track with passing sidings (the model's
// sourced configuration, kept for Smiths Falls - Brockville). The second main is built from the existing graph: parallel section pieces and
// block pieces between the 2-track windows (SF, L1, L2, FF), joined to the windows' free second-track ends, with detection sections
// (one edge each), block signals copied from the first track, and a trailing connection back to the single approach at Ottawa.
// Every edge and switch is flagged `upgrade: "intentional"` so UI and docs can tell it from confirmed infrastructure.

export const UPGRADE = { from: "SF", to: "OTT" };

/** Lateral offset profile: constant, or a smooth (quintic smootherstep) change from o0 to o1 between u = a and u = b. Returns [o, o', o'']. */
export function sideProfile(o0, o1, a = 0, b = 1) {
  if (o0 === o1 || b <= a) return () => [o0, 0, 0];   // (a blend over [0, L] with |D| of a few mm is still a smootherstep: harmless)
  const D = o1 - o0, W = b - a;
  return (u) => { if (u <= a) return [o0, 0, 0]; if (u >= b) return [o1, 0, 0]; const t = (u - a) / W;
    return [o0 + D * t * t * t * (t * (6 * t - 15) + 10), (D / W) * 30 * t * t * (t - 1) * (t - 1), (D / (W * W)) * 60 * t * (2 * t * t - 3 * t + 1)]; };
}
/** A base geometry, from base position u0 on, shifted sideways by profile(u) metres (positive = left of the direction of travel along the base).
 *  Heading and curvature include the lateral profile, so a change of side is a real, gentle S-curve for the physics and the renderer. */
export class Offset {
  constructor(base, off, length, u0 = 0) { this.base = base; this.prof = typeof off === "function" ? off : sideProfile(off, off); this.length = length; this.u0 = u0; }
  at(u) {
    const b = this.base.at(Math.min(Math.max(this.u0 + u, Math.min(0, this.u0)), this.base.length ?? Infinity)), [o, d1, d2] = this.prof(Math.min(Math.max(u, 0), this.length));
    const k = b.curvature ?? 0, h = b.heading + Math.atan2(d1, 1 - k * o);
    return { ...b, x: b.x - Math.sin(b.heading) * o, y: b.y + Math.cos(b.heading) * o, heading: h, curvature: (k + d2) / Math.max(0.2, 1 - k * o) };
  }
}
/** Signed lateral offset (m, + = left of the direction away from Ottawa... i.e. of the first track's heading) of a window's second-track end from its first-track end. */
function sideAt(net, node1, node2) {
  const end = (n) => { for (const e of Object.values(net.edges)) { if (e.second || e.exported) continue; if (e.start_node === n) return e.geom.at(0); if (e.end_node === n) return e.geom.at(e.length); } return null; };
  const p1 = end(node1), p2 = end(node2); if (!p1 || !p2) return null;
  return -(p2.x - p1.x) * Math.sin(p1.heading) + (p2.y - p1.y) * Math.cos(p1.heading);
}
/** Length of the trailing merge into the single Ottawa approach (m): S-curve, minimum radius ~ 730 m for a 9.5 m offset. */
export const MERGE_LENGTH = 200;
/** Length over which the second main changes side where adjacent windows put their second track on opposite sides (m). */
export const SIDE_CHANGE_LENGTH = 1000;

export function addSecondMain(net, order) {
  const i0 = order.indexOf(UPGRADE.from), i1 = order.indexOf(UPGRADE.to), made = { sections: [], blocks: [], switches: [] };
  if (i0 < 0 || i1 < 0) return made;
  // lateral position of each window's second track relative to its first, measured where the second main joins it (they differ: +4.5 m at
  // Smiths Falls, Loop 1 and Loop 2, -9.52 m at Fallowfield). Using one window's offset everywhere left 14 m steps at the other windows.
  const isWin = (cp) => ["SF", "L1", "L2", "FF"].includes(cp);
  const sideE = (cp) => sideAt(net, `${cp}.E1`, `${cp}.E2`), sideW = (cp) => sideAt(net, `${cp}.W1`, `${cp}.W2`);
  let carry = sideE(order[i0]) ?? 4.5;
  const twin = (E, id, start, end, geom, length, extra = {}) => { net.edges[id] = { ...E, id, start_node: start, end_node: end, length, geom, upgrade: "intentional", trackNo: 2, second: true, ...extra }; made.sections.push(id); return net.edges[id]; };
  const last = order[i1 - 1];                                                       // B32: the window where the second main merges into the single approach
  for (let k = i0; k < i1; k++) {
    const a = order[k], b = order[k + 1], sec = net.edges[`SEC.${a}-${b}`]; if (!sec || b === "OTT") continue;     // the last section (B32 - OTT) stays single: the approach to the station throat
    const o0 = isWin(a) ? (sideE(a) ?? carry) : carry, o1 = isWin(b) ? (sideW(b) ?? o0) : o0;
    let L = sec.length, prof = Math.abs(o1 - o0) < 0.05 ? sideProfile(o0, o1, 0, L) : null;          // same side (mm residue blended over the section)
    if (!prof) {                                                                 // second tracks on opposite sides: change side mid-section (crosses track 1)
      const m = L / 2, w = Math.min(SIDE_CHANGE_LENGTH, L * 0.8); prof = sideProfile(o0, o1, m - w / 2, m + w / 2);
      made.sideChanges = [...(made.sideChanges ?? []), { edge: `SEC.${a}-${b}.2`, from: o0, to: o1, length: w, crossing: "grade-separated (schematic flyover, intentional upgrade, geometry estimated)" }];
    }
    if (b === last) L -= MERGE_LENGTH;                                               // make room: B32.T2 + the merge end exactly at the approach
    twin(sec, `SEC.${a}-${b}.2`, `${a}.E2`, `${b}.W2`, new Offset(sec.geom, prof, L), L, Math.abs(o1 - o0) >= 0.05 ? { sideChange: made.sideChanges.at(-1) } : {});
    carry = o1;
    if (!isWin(b)) {
      const T = net.edges[`${b}.T1`], u0 = b === last ? -MERGE_LENGTH : 0;          // B32.T2 sits just west of the window so the merge can end on B32.E1
      const g = u0 ? new Offset({ at: (u) => (u >= 0 ? T.geom.at(u) : sec.geom.at(sec.length + u)), length: T.length }, carry, T.length, u0) : new Offset(T.geom, carry, T.length);
      twin(T, `${b}.T2`, `${b}.W2`, `${b}.E2`, g, T.length, { kind: "block" }); made.blocks.push(`${b}.T2`);
    }
    sec.doubled = true; if (!isWin(a)) net.edges[`${a}.T1`].doubled = true;
  }
  // join back to the single Ottawa approach: node B32.E1 becomes a turnout (toe -> approach, normal = first main, reverse = second main)
  const t = net.edges[`${last}.T1`], secIn = net.edges[`SEC.${order[i1 - 2]}-${last}`], ML = MERGE_LENGTH, mOff = carry;
  const along = (u) => (u >= 0 ? t.geom.at(u) : secIn.geom.at(secIn.length + u));  // first-track geometry over the merge span (ends at B32.E1)
  net.edges[`${last}.MERGE`] = { ...t, id: `${last}.MERGE`, kind: "crossover", start_node: `${last}.E2`, end_node: t.end_node, length: ML, upgrade: "intentional", second: true, trackNo: 2,
    geom: new Offset({ at: along, length: t.length }, sideProfile(mOff, 0, 0, ML), ML, t.length - ML) };
  const prev = t.end_node;
  net.switches[prev] = { node: prev, toe: [`SEC.${last}-OTT`, "start"], normal: [`${last}.T1`, "end"], reverse: [`${last}.MERGE`, "end"], position: "normal", turnout: "frog 10 (upgrade)", crossover: null, blocked: null, upgrade: "intentional" };
  made.switches.push(prev); made.sections.push(`${last}.MERGE`);
  net._nodeIdx = null; net.reindex();
  return made;
}

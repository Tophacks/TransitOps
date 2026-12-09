// Route interlocking and signal aspects: a port of RailwayAssets' signalling/{interlocking,system,aspects}.py (rules R1-R7).
// RailwayAssets has no browser implementation of its interlocking, so this is a line-for-line port of ~250 lines of Python;
// tests/railops/interlocking.test.mjs checks it against the Python original (path sets, required positions, route
// grants/reasons and aspects on the same Ottawa network). TransitOps-only additions are marked "TransitOps:".

export const Aspect = { STOP: 0, RESTRICTING: 1, APPROACH: 2, ADVANCE_APPROACH: 3, CLEAR: 4 };
export const ASPECT_NAME = ["STOP", "RESTRICTING", "APPROACH", "ADVANCE_APPROACH", "CLEAR"];

/** signalling/aspects.py cascade() */
export function cascade(next, diverging = false) {
  let a;
  if (next === null || next === undefined || next === Aspect.STOP) a = Aspect.APPROACH;
  else if (next === Aspect.RESTRICTING || next === Aspect.APPROACH) a = Aspect.ADVANCE_APPROACH;
  else a = Aspect.CLEAR;
  return diverging ? Math.min(a, Aspect.RESTRICTING) : a;
}

const eq = (a, b) => a[0] === b[0] && a[1] === b[1];

export class Interlocking {
  constructor(net) { this.net = net; this.routes = {}; this.active = {}; }

  defineRoute(id, path, entrySignal, exitSignal = null, speedLimit = null) {
    const positions = this.net.requiredPositions(path);
    const edges = new Set(path.map(([e]) => e));
    let diverging = false;
    for (const node of Object.keys(positions)) {
      const sw = this.net.switches[node];
      for (let i = 0; i + 1 < path.length; i++) {
        const [eid, d] = path[i];
        const arrive = [eid, d > 0 ? "end" : "start"];
        if (this.net.endNode(arrive) === node && eq(arrive, sw.toe) && positions[node] === "reverse") diverging = true;
      }
    }
    const r = { id, path: path.map((p) => [...p]), entrySignal, exitSignal, speedLimit, positions, edges, crossings: new Set(), diverging };
    this.routes[id] = r;
    return r;
  }

  conflicts(a, b) {
    const ra = this.routes[a], rb = this.routes[b], out = [];
    for (const node of [...Object.keys(ra.positions)].filter((n) => n in rb.positions).sort())
      if (ra.positions[node] !== rb.positions[node]) out.push(`switch ${node}: ${a} needs ${ra.positions[node]}, ${b} needs ${rb.positions[node]}`);
    const da = Object.fromEntries(ra.path), db = Object.fromEntries(rb.path);
    for (const e of [...ra.edges].filter((x) => rb.edges.has(x)).sort()) out.push(`section ${e}: shared (${da[e] !== db[e] ? "opposing" : "same"} direction)`);
    return out;
  }

  lockedSwitches() { const o = {}; for (const r of Object.values(this.active)) Object.assign(o, r.positions); return o; }

  /** TransitOps: switches with `blocked` (maintenance tag) and `extra.heldSignals` (signals held at danger) refuse the route with a reason. */
  request(routeId, occupied = new Set(), extra = {}) {
    const r = this.routes[routeId];
    if (routeId in this.active) return { granted: true, reasons: ["already set"] };
    const reasons = [];
    for (const rid of Object.keys(this.active)) for (const c of this.conflicts(routeId, rid)) reasons.push(`conflicts with active route ${rid}: ${c}`);
    for (const e of [...r.edges].sort()) if (occupied.has(e)) reasons.push(`section ${e} is occupied`);
    for (const node of Object.keys(r.positions)) {                                   // TransitOps
      const sw = this.net.switches[node];
      if (sw.blocked) reasons.push(`switch ${node} is out of service (${sw.blocked})`);
    }
    if (extra.heldSignals && extra.heldSignals.has(r.entrySignal)) reasons.push(`signal ${r.entrySignal} is held at danger`);   // TransitOps
    if (reasons.length) return { granted: false, reasons };
    for (const [node, pos] of Object.entries(r.positions)) this.net.switches[node].position = pos;
    this.active[routeId] = r;
    return { granted: true, reasons: [] };
  }

  release(routeId, occupied = new Set()) {
    const r = this.routes[routeId], busy = [...r.edges].filter((e) => occupied.has(e)).sort();
    if (busy.length) return { granted: false, reasons: busy.map((e) => `section ${e} is occupied`) };
    delete this.active[routeId];
    return { granted: true, reasons: [] };
  }

  canMoveSwitch(node, position, occupied = new Set()) {
    const sw = this.net.switches[node], reasons = [], locked = this.lockedSwitches();
    if (node in locked && locked[node] !== position) {
      const owner = Object.entries(this.active).find(([, rt]) => node in rt.positions)[0];
      reasons.push(`switch ${node} is locked ${locked[node]} by route ${owner}`);
    }
    for (const ref of [sw.toe, sw.normal, sw.reverse]) if (occupied.has(ref[0])) reasons.push(`section ${ref[0]} at the switch is occupied`);
    if (sw.blocked) reasons.push(`switch ${node} is out of service (${sw.blocked})`);   // TransitOps
    return { granted: !reasons.length, reasons };
  }

  moveSwitch(node, position, occupied = new Set()) {
    const res = this.canMoveSwitch(node, position, occupied);
    if (res.granted) this.net.switches[node].position = position;
    return res;
  }
}

/** signalling/system.py SignalSystem: signal = {id, edge, direction, s, protects, controlled, nextSignal}. */
export class SignalSystem {
  constructor(il, signals = []) { this.il = il; this.signals = Object.fromEntries(signals.map((s) => [s.id, s])); }
  routeOf(signalId) { return Object.values(this.il.active).find((r) => r.entrySignal === signalId) ?? null; }
  aspect(signalId, occupied = new Set(), seen = new Set()) {
    const sig = this.signals[signalId];
    if (seen.has(signalId)) return Aspect.STOP;
    const next = new Set(seen); next.add(signalId);
    let diverging = false, nxt = sig.nextSignal ?? null;
    if (sig.controlled !== false) {
      const r = this.routeOf(signalId);
      if (!r || [...r.edges].some((e) => occupied.has(e))) return Aspect.STOP;       // R1, R4
      diverging = r.diverging; nxt = r.exitSignal;
    }
    if ((sig.protects || []).some((e) => occupied.has(e))) return Aspect.STOP;       // R1
    const nasp = nxt ? this.aspect(nxt, occupied, next) : null;                      // R7
    const a = cascade(nasp, diverging);
    if (diverging) { const route = this.routeOf(signalId); if (route && (route.speedLimit === null || route.speedLimit === undefined)) return Aspect.STOP; }
    return a;
  }
}

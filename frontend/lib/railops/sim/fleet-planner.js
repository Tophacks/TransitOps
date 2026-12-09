// Rule-based rotation planner for the fleet scenario. It decides what a trainset does next at the nodes that are NOT modelled in 3D
// (layover, yard visit, servicing, next working) and advises the World for the modelled node. Deterministic; no randomness.
// It never creates or deletes anything: it only assigns existing trainsets to workings through Fleet's own commands.
import { STATES } from "./fleet-scenario.js";

export class RotationPlanner {
  constructor(fleet, { modelledPolicy = "alternate" } = {}) { this.f = fleet; this.modelledPolicy = modelledPolicy; this.decisions = 0; }

  /** The leg of the pattern that starts at `node`, starting the search from the set's own position in its pattern. */
  nextLeg(ts, node) {
    const pat = this.f.scenario.patterns[ts.pattern] ?? this.f.scenario.patterns.B, n = pat.length;
    for (let k = 0; k < n; k++) { const i = (ts.legIndex + k) % n, [a, b] = pat[i].split(">"); if (a === node) return { index: i, from: a, to: b }; }
    return null;
  }
  corridorBetween(a, b) { return Object.entries(this.f.corridors).find(([, c]) => (c.a === a && c.b === b) || (c.a === b && c.b === a))?.[0] ?? null; }
  /** Assign the set's next working from its current node. */
  assignNext(ts, { autoPrepare = true } = {}) {
    const node = ts.loc.kind === "node" ? ts.loc.node : ts.loc.network, leg = this.nextLeg(ts, node); if (!leg) return this.reposition(ts, node, autoPrepare);
    const corridor = this.corridorBetween(leg.from, leg.to); if (!corridor) return { ok: false, reason: `no corridor ${leg.from}-${leg.to}` };
    const r = this.f.assignService(ts.id, { corridor, from: leg.from, to: leg.to, autoPrepare });
    if (r.ok) { ts.legIndex = (leg.index + 1) % (this.f.scenario.patterns[ts.pattern] ?? this.f.scenario.patterns.B).length; this.decisions++; }
    return r;
  }
  /** The set is somewhere its pattern never starts a leg: deadhead (empty) one corridor towards the nearest node the pattern does use. */
  reposition(ts, node, autoPrepare) {
    const pat = this.f.scenario.patterns[ts.pattern] ?? this.f.scenario.patterns.B, starts = new Set(pat.map((l) => l.split(">")[0]));
    const q = [[node]], seen = new Set([node]);
    while (q.length) {
      const path = q.shift(), cur = path[path.length - 1];
      if (cur !== node && starts.has(cur)) { const corridor = this.corridorBetween(node, path[1]); const r = this.f.assignService(ts.id, { corridor, from: node, to: path[1], passengers: false, autoPrepare }); if (r.ok) this.decisions++; return r; }
      for (const c of Object.values(this.f.corridors)) { const nx = c.a === cur ? c.b : c.b === cur ? c.a : null; if (nx && !seen.has(nx)) { seen.add(nx); q.push([...path, nx]); } }
    }
    return { ok: false, reason: `no route from ${node} to a node the pattern uses` };
  }
  /** Called by Fleet.advance every tick. Abstract nodes only. */
  plan(t) {
    const f = this.f, T = f.scenario.timing;
    for (const ts of f.list()) {
      if (ts.loc.kind !== "node" || f.nodes[ts.loc.node].modelled) continue;
      if (ts.state === STATES.AWAITING_DEPARTURE && ts.assignment) { f.depart(ts.id); continue; }
      if (ts.assignment || ts.state !== STATES.AWAITING_REASSIGNMENT) continue;
      // arrival handling: servicing first, then a yard visit on every third arrival, otherwise a layover at the station
      const why = f.needsService(ts);
      if (why && f.nodes[ts.loc.node].workshop) { f.startMaintenance(ts.id, { kind: "servicing", work: `due: ${why}` }); continue; }
      if (ts.holdUntil == null) {
        const yard = f.nodes[ts.loc.node].yard && ts.counters.services % 3 === 0;
        ts.holdUntil = t + (yard ? T.yardDwellS : T.layoverS);
        if (yard && ts.loc.place !== "yard") f.moveWithinNode(ts.id, "yard");
      }
      if (t < ts.holdUntil) continue;
      ts.holdUntil = null;
      if (ts.loc.place === "yard") f.moveWithinNode(ts.id, "station");
      this.assignNext(ts);
    }
  }
  /** Advice for the World when a set arrives at a modelled node's platform: turn round for the next working, or go to the yard. */
  arrivalPlan(ts) {
    const node = ts.loc.network ?? ts.loc.node, leg = this.nextLeg(ts, node), alight = this.f.occupancy(ts);
    const turn = !!leg && (this.modelledPolicy === "always" || (this.modelledPolicy === "alternate" && ts.counters.services % 2 === 0));
    const load = this.f.scenario.loads?.default ?? 60;
    return turn ? { kind: "turnaround", alight, board: load, dwell: 200 } : { kind: "terminate", alight, board: 0, dwell: 140, prepare: 360 };
  }
}

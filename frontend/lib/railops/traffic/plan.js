// Rolling-horizon plan simulator.
// A deterministic discrete-event model of every train's remaining route over the abstract topology (topology.js). It is used to
//   (1) PREDICT conflicts: an opposed train holding a single-track link a train wants, a node with no free track on arrival, a follower
//       held behind a leader;
//   (2) CHOOSE the order in which contested links are used, by EXHAUSTIVE enumeration of the precedence choice of every contested pair
//       (a binary variable each; <= MAX_PAIRS pairs, otherwise the best of a bounded set is kept), minimising the total weighted delay
//       sum_i w_i * sum_stops (arrival - free-running arrival).
// The model enforces node capacity (a train enters a link only if a track is free at the far node when it arrives, and a waiting train keeps
// its slot), so a plan that completes is free of capacity deadlock by construction; one that stalls is penalised and never chosen.
// No safety logic lives here: the world's interlocking independently decides whether any request is granted.
export const MIN_GAIN = 300;                 // weighted seconds a precedence must save to be enforced
export const HEADWAY_S = 120, CLEAR_S = 45, STALL_PENALTY = 1e7, MAX_PAIRS = 9;

/**
 * trains: [{ id, prio, weight, t0, route:[{ node, stop, dwell, dep }], vmax, runScale }]
 *   route[0] is where the train is (standing) or the node it is about to reach (in transit, `transit: true`), ready at t0.
 * prec: Map(linkId -> [[firstTrainId, secondTrainId]]): `first` must enter the link before `second` may.
 * opts.free: ignore all conflicts (gives each train's free-running times, the delay baseline).
 */
export function simulate(topo, trains, prec = new Map(), opts = {}) {
  const now = opts.now ?? 0, free = !!opts.free;
  const busy = new Map(), occ = new Map(), conflicts = [];
  const B = (l) => busy.get(l) ?? busy.set(l, []).get(l), O = (n) => occ.get(n) ?? occ.set(n, []).get(n);
  const S = trains.map((tr) => ({ tr, k: 0, t: Math.max(now, tr.t0), out: [], done: false, started: new Set(), wait: 0 }));
  const byId = new Map(S.map((s) => [s.tr.id, s]));
  for (const s of S) { const r0 = s.tr.route[0]; O(r0.node).push({ id: s.tr.id, from: r0.transit ? s.t : -Infinity, to: Infinity }); s.out.push({ node: r0.node, arr: s.t, dep: null }); }
  let stalled = 0;
  for (let guard = 0; guard < 20000; guard++) {
    const live = S.filter((s) => !s.done); if (!live.length) break;
    live.sort((a, b) => a.t - b.t || b.tr.prio - a.tr.prio || (a.tr.id < b.tr.id ? -1 : 1));
    let progressed = false;
    for (const s of live) {
      const { tr } = s, r = tr.route, cur = r[s.k];
      if (s.k === r.length - 1) { leave(O(cur.node), tr.id, s.t); s.out.at(-1).dep = null; s.done = true; progressed = true; break; }
      const nxt = r[s.k + 1], dir = nxt.node > cur.node ? 1 : -1, link = topo.links[Math.min(cur.node, nxt.node)], run = link.len / Math.min(tr.vmax ?? 38, link.vmax) * (tr.runScale ?? 1) + (nxt.extra ?? 0);
      let start = Math.max(s.t, cur.dep ?? 0, tr.holdUntil ?? 0), blocked = false, why = null;
      if (!free) {
        if (link.single) for (const b of B(link.id)) {
          if (b.id === tr.id) continue;
          if (b.dir !== dir) { if (start < b.to + CLEAR_S && start + run + CLEAR_S > b.from) { start = b.to + CLEAR_S; why = b.id; } }
          else if (Math.abs(start - b.from) < HEADWAY_S || start + run < b.to + HEADWAY_S) { start = Math.max(start, b.from + HEADWAY_S, b.to + HEADWAY_S - run); why ??= b.id; }      // same direction: no passing inside a single-track link
        }
        for (const [a, b] of prec.get(link.id) ?? []) if (b === tr.id) { const sa = byId.get(a); if (sa && !sa.done && !sa.started.has(link.id)) { blocked = true; why = a; } }
        if (!blocked) {
          const arrive = start + run, cap = topo.nodes[nxt.node].slots, here = O(nxt.node).filter((o) => o.id !== tr.id && o.from <= arrive + 1 && o.to > arrive - 1);
          if (here.length >= cap) { const open = here.filter((o) => o.to === Infinity); if (open.length >= cap) { blocked = true; why = open[0].id; } else { start = Math.max(start, Math.min(...here.map((o) => o.to)) - run + 1); why ??= here[0].id; } }
        }
      }
      if (blocked) continue;
      if (why && start > s.t + 1) conflicts.push({ link: link.id, a: tr.id, b: why, t: s.t, wait: Math.round(start - s.t) });
      const arrive = start + run;
      leave(O(cur.node), tr.id, start); s.out.at(-1).dep = start; s.wait += Math.max(0, start - s.t);
      B(link.id).push({ id: tr.id, dir, from: start, to: arrive }); s.started.add(link.id);
      O(nxt.node).push({ id: tr.id, from: arrive, to: Infinity });
      s.out.push({ node: nxt.node, arr: arrive, dep: null, stop: !!nxt.stop });
      s.k++; s.t = arrive + (nxt.stop ? (nxt.dwell ?? 120) : 0);
      progressed = true; break;
    }
    if (!progressed) { stalled = S.filter((s) => !s.done).length; break; }
  }
  return { stalled, conflicts, plans: new Map(S.map((s) => [s.tr.id, s.out])), wait: new Map(S.map((s) => [s.tr.id, s.wait])), trains };
}
function leave(list, id, t) { for (const o of list) if (o.id === id && o.to === Infinity) { o.to = t; return; } }

/** Weighted delay against the free-running baseline (every stop counts: late arrival at a stop is passenger delay). */
export function cost(trains, sim, base) {
  let c = 0;
  for (const tr of trains) { const a = sim.plans.get(tr.id), f = base.plans.get(tr.id); for (let i = 0; i < f.length; i++) { const x = a[i]?.arr; c += tr.weight * (x === undefined ? 3600 : Math.max(0, x - f[i].arr)); } }
  return c + sim.stalled * STALL_PENALTY;
}

/**
 * Pick the precedence of every contested pair. Deterministic. Returns the chosen plan with the predicted conflicts (before resolution),
 * the cost before/after and how much search it took.
 */
export function optimise(topo, trains, opts = {}) {
  const base = simulate(topo, trains, new Map(), { ...opts, free: true }), reactive = simulate(topo, trains, new Map(), opts);
  const seen = new Set(), pairs = [];
  for (const c of reactive.conflicts) { const key = `${c.link}|${[c.a, c.b].sort().join("|")}`; if (!seen.has(key)) { seen.add(key); pairs.push({ link: c.link, a: c.a, b: c.b }); } }
  const use = pairs.slice(0, opts.maxPairs ?? MAX_PAIRS), n = use.length;
  let best = { cost: cost(trains, reactive, base), prec: new Map(), sim: reactive }, tried = 1;
  for (let mask = 0; mask < 1 << n; mask++) {                // mask 0 = the waiting train of each conflict goes first (the reactive outcome is the empty precedence set, already the incumbent)
    const prec = new Map();
    use.forEach((p, i) => { const pr = mask >> i & 1 ? [p.b, p.a] : [p.a, p.b]; (prec.get(p.link) ?? prec.set(p.link, []).get(p.link)).push(pr); });
    const sim = simulate(trains.length ? topo : topo, trains, prec, opts), c = cost(trains, sim, base); tried++;
    if (c < best.cost - 1e-6) best = { cost: c, prec, sim };
  }
  // keep only the precedences that earn their place: a rule whose removal costs less than MIN_GAIN is noise (the plan is rebuilt every period and
  // every enforced rule can hold a train), so the controller deviates from first-come-first-served only for a clear predicted gain
  if (best.prec.size) {
    const build = (items) => { const m = new Map(); for (const [l, pr] of items) (m.get(l) ?? m.set(l, []).get(l)).push(pr); return m; };
    let items = [...best.prec].flatMap(([l, ps]) => ps.map((pr) => [l, pr])), cur = best.cost, sim = best.sim;
    for (const it of items.slice()) {
      const trial = items.filter((x) => x !== it), sm = simulate(topo, trains, build(trial), opts), c = cost(trains, sm, base); tried++;
      if (c - cur < (opts.minGain ?? MIN_GAIN)) { items = trial; cur = c; sim = sm; }
    }
    best = { cost: cur, prec: build(items), sim };
  }
  return { ...best, base, predicted: reactive.conflicts, reactiveCost: cost(trains, reactive, base), tried, pairs: use.length, truncated: pairs.length - use.length };
}

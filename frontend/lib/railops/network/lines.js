// Line management and service frequencies. A LINE is data (origin, destination, stops, express / all-stop, colour, frequency by period or explicit
// departure times, rolling stock, platform preferences, turnaround, maintenance facility); `planLine` turns it into trips; `assignTrips` gives trips to
// the sets that physically exist (NEVER creating stock); `analyseLines` computes what a plan needs and what it would miss; `lineOps.applyLines`
// swaps the future trips of a running world for the new plan without restarting anything.
// Seats and loads are ASSUMED planning values, not VIA / Metrolinx figures.
import { DAY_START } from "../region/services.js";
import { makeTrip, STOPS, stopByKey, RUN_S } from "./services.js";

export const STOCK = {
  venture: { name: "VIA Venture (loco + 4 coaches + cab car)", operator: "via", seats: 4 * 72, basis: "ASSUMED 72 seats per coach" },
  "go-bilevel": { name: "GO bilevel (MP40 + 9 coaches/cab car)", operator: "go", seats: 9 * 162, basis: "ASSUMED 162 seats per bilevel car" },
};
const hm = (h, m = 0) => h * 3600 + m * 60 - DAY_START;
export const parseHM = (s) => { const [h, m = 0] = String(s).split(":").map(Number); return hm(h, m); };
export const fmtHM = (t) => { const s = ((Math.round(t) + DAY_START) % 86400 + 86400) % 86400; return `${String(Math.floor(s / 3600)).padStart(2, "0")}:${String(Math.floor((s % 3600) / 60)).padStart(2, "0")}`; };

/** The lines of the default scenario (they describe services.js viaScenario / goScenario: the same stops, times and stock). */
export const DEFAULT_LINES = [
  { id: "via-ott-uni", code: "V1", name: "Ottawa – Toronto", color: "#1f6fb2", service: "via", stock: "venture", origin: "ottawa", dest: "union", skip: ["fallowfield", "smiths-falls", "kingston", "belleville", "cobourg", "oshawa", "guildwood"].slice(0, 0), pattern: "all-stop",
    mode: "times", times: ["06:00", "11:30", "16:30"], returnOffsetMin: 20, periods: [{ name: "all day", from: "06:00", to: "17:00", headwayMin: 330 }], dwellS: 180, turnaroundMin: 25, platformPrefs: {}, runningTrack: null, maintenanceYard: "via.toronto-maintenance-centre", numberBase: 101, returnBase: 200, enabled: true },
  { id: "via-uni-sar", code: "V2", name: "Toronto – Sarnia", color: "#c0392b", service: "via", stock: "venture", origin: "union", dest: "sarnia", skip: [], pattern: "all-stop",
    mode: "times", times: ["07:30", "14:00"], returnOffsetMin: 15, periods: [{ name: "all day", from: "07:30", to: "14:00", headwayMin: 390 }], dwellS: 180, turnaroundMin: 25, platformPrefs: {}, runningTrack: null, maintenanceYard: "via.toronto-maintenance-centre", numberBase: 80, returnBase: 280, enabled: true },
  { id: "go-lakeshore-east", code: "G1", name: "GO Lakeshore East (Union – Oshawa)", color: "#2e8b57", service: "go", stock: "go-bilevel", origin: "union", dest: "oshawa", skip: [], pattern: "all-stop",
    mode: "times", times: ["06:05", "08:05", "10:05", "12:05", "14:05", "16:05", "18:05"], returnOffsetMin: 45, periods: [{ name: "all day", from: "06:05", to: "18:05", headwayMin: 120 }], dwellS: 90, turnaroundMin: 25, platformPrefs: {}, runningTrack: null, maintenanceYard: "go.whitby-rmf", numberBase: 2100, returnBase: 2200, enabled: true },
  { id: "go-kitchener", code: "G2", name: "GO Kitchener (Union – Kitchener)", color: "#6a9f3a", service: "go", stock: "go-bilevel", origin: "union", dest: "kitchener", skip: ["guelph"], pattern: "all-stop",
    mode: "times", times: ["06:15", "16:45"], returnOffsetMin: 120, periods: [{ name: "all day", from: "06:15", to: "16:45", headwayMin: 630 }], dwellS: 90, turnaroundMin: 25, platformPrefs: {}, runningTrack: null, maintenanceYard: "go.georgetown-layover", numberBase: 2300, returnBase: 2400, enabled: true },
];

/** Stops of a line in travel order from its origin (stops skipped by an express pattern left out). */
export function lineStops(line, { reverse = false } = {}) {
  const a = stopByKey[line.origin].i, b = stopByKey[line.dest].i, step = a < b ? 1 : -1, out = [];
  for (let i = a; i !== b + step; i += step) { const s = STOPS[i]; if (i === a || i === b || (!(line.skip ?? []).includes(s.key) && !(s.goOnly && line.service !== "go"))) out.push(s); }
  return reverse ? out.reverse() : out;
}
/** Outbound departure times (seconds after DAY_START) of a line: explicit times, or generated from the frequency periods. */
export function outboundTimes(line) {
  if (line.mode !== "frequency") return (line.times ?? []).map(parseHM).sort((a, b) => a - b);
  const out = [];
  for (const p of line.periods ?? []) { const h = Math.max(1, +p.headwayMin) * 60, to = parseHM(p.to); for (let t = parseHM(p.from); t <= to + 1; t += h) out.push(t); }
  return [...new Set(out)].sort((a, b) => a - b);
}
/** Trips of one line for `days` days starting at day `day0` (0 = the world's first day). Ids are line-code based: V1-101, V1-200 ... */
export function planLine(line, { days = 1, day0 = 0 } = {}) {
  if (!line.enabled) return [];
  const out = [], times = outboundTimes(line), skip = STOPS.map((s) => s.key).filter((k) => !lineStops(line).some((s) => s.key === k));
  for (let k = day0; k < day0 + days; k++) {
    const sh = k * 86400;
    times.forEach((t, i) => {
      const a = makeTrip(`${line.code}.${line.numberBase + i}${k ? `.${k}` : ""}`, line.origin, line.dest, t + sh, { skip, dwell: line.dwellS, service: line.service });
      const b = makeTrip(`${line.code}.${line.returnBase + i}${k ? `.${k}` : ""}`, line.dest, line.origin, t + (line.returnOffsetMin ?? 20) * 60 + sh, { skip, dwell: line.dwellS, service: line.service });
      for (const x of [a, b]) { x.lineId = line.id; x.stock = line.stock; }
      out.push(a, b);
    });
  }
  return out;
}
export const planAll = (lines, o) => lines.flatMap((l) => planLine(l, o)).sort((a, b) => a.dep - b.dep);
/** Which line a trip belongs to: its lineId, else the enabled/disabled line with the same service and end points (either direction). */
export function lineOfTrip(trip, lines) {
  if (trip.kind === "yard" || trip.kind === "positioning") return null;
  if (trip.lineId) return lines.find((l) => l.id === trip.lineId) ?? null;
  const svc = trip.service ?? "via";
  return lines.find((l) => l.service === svc && ((stopByKey[l.origin].cp === trip.origin && stopByKey[l.dest].cp === trip.dest) || (stopByKey[l.dest].cp === trip.origin && stopByKey[l.origin].cp === trip.dest))) ?? null;
}

/**
 * Greedy assignment of trips to sets. `sets` = [{ id, service, at, free, trips }] (physical sets: never added here). A trip goes to the set of its own
 * service standing at its origin that is free earliest (free <= dep - turnaround). Returns { assigned: [[set, trip]], unserved: [{ trip, reason }] }.
 * With `create` = (trip) => set, a missing set is created (analysis only: how many sets would the plan need).
 */
export function assignTrips(trips, sets, { turn = 25 * 60, create = null } = {}) {
  const assigned = [], unserved = [];
  for (const trip of [...trips].sort((a, b) => a.dep - b.dep)) {
    const svc = trip.service ?? "via";
    let best = null;
    for (const s of sets) if ((s.service ?? "via") === svc && s.at === trip.origin && s.free <= trip.dep - turn && !(s.blocks ?? []).some(([a, b]) => trip.dep < b && trip.arr > a) && (!best || s.free < best.free)) best = s;
    if (!best && create) { best = create(trip); if (best) sets.push(best); }
    if (!best) { const here = sets.filter((s) => (s.service ?? "via") === svc && s.at === trip.origin).length; unserved.push({ trip, reason: here ? `no ${svc.toUpperCase()} set at ${trip.origin} is free by ${fmtHM(trip.dep - turn)}` : `no ${svc.toUpperCase()} set is stabled at ${trip.origin}` }); continue; }
    best.trips.push(trip); best.at = trip.dest; best.free = trip.arr; assigned.push([best, trip]);
  }
  return { assigned, unserved };
}

const legMin = (a, b) => { const i = stopByKey[a].i, j = stopByKey[b].i, lo = Math.min(i, j), hi = Math.max(i, j); let s = 0; for (let k = lo; k < hi; k++) s += RUN_S[`${STOPS[k].key}>${STOPS[k + 1].key}`]; return s / 60; };
const OVERLAP_S = 5 * 60;

/** Analysis of a set of lines. `ctx`: { world?, fleetSets?: { via, go } (physical sets available), now? }. Pure: it never touches the world. */
export function analyseLines(lines, ctx = {}) {
  const w = ctx.world, out = { lines: [], services: {}, conflicts: [], warnings: [] };
  const trips = planAll(lines, { days: 1 }), perSvc = {};
  for (const svc of ["via", "go"]) {
    const t = trips.filter((x) => (x.service ?? "via") === svc), n = [];
    assignTrips(t, n, { create: (trip) => ({ id: `${svc}${n.length + 1}`, service: svc, at: trip.origin, free: -Infinity, trips: [] }) });
    const cap = ctx.fleetSets?.[svc];
    // capped case: sets start where they are needed first (a set has no fixed home): allow the first use anywhere
    let missed = [], used = n.length;
    if (cap != null) {
      const sets = []; const r = assignTrips(t, sets, { create: (trip) => (sets.length < cap ? { id: `${svc}${sets.length + 1}`, service: svc, at: trip.origin, free: -Infinity, trips: [] } : null) });
      missed = r.unserved; used = sets.length; perSvc[svc] = { sets, unserved: r.unserved };
    } else perSvc[svc] = { sets: n, unserved: [] };
    const inService = perSvc[svc].sets.reduce((a, s) => a + s.trips.reduce((b, x) => b + (x.arr - x.dep), 0), 0), total = Math.max(1, perSvc[svc].sets.length) * 86400;
    out.services[svc] = { trips: t.length, setsNeeded: n.length, setsAvailable: cap ?? null, setsUsed: used, missed: missed.map((m) => ({ trip: m.trip.id, line: m.trip.lineId, dep: fmtHM(m.trip.dep), reason: m.reason })), utilization: +(inService / total).toFixed(3), fleetShort: cap != null && n.length > cap };
  }
  for (const line of lines) {
    const st = lineStops(line), seats = STOCK[line.stock]?.seats ?? 0, times = line.enabled ? outboundTimes(line) : [], runMin = legMin(line.origin, line.dest) + (st.length - 2) * line.dwellS / 60, turn = Math.max(line.turnaroundMin ?? 25, 1);
    const round = 2 * runMin + 2 * turn, hw = times.length > 1 ? Math.min(...times.slice(1).map((t, i) => (t - times[i]) / 60)) : null;
    const peakPerHour = hw ? 60 / hw : times.length ? 1 : 0;
    out.lines.push({ id: line.id, code: line.code, name: line.name, color: line.color, service: line.service, enabled: !!line.enabled, stops: st.map((s) => s.name), trips: times.length * 2, firstDep: times.length ? fmtHM(times[0]) : null, lastDep: times.length ? fmtHM(times.at(-1)) : null,
      runMin: Math.round(runMin), roundTripMin: Math.round(round), minHeadwayMin: hw ? Math.round(hw) : null, minFleetPeak: hw ? Math.ceil(round / hw) : times.length ? 1 : 0, seatsPerTrain: seats, peakSeatsPerHourEachWay: Math.round(peakPerHour * seats),
      peakDemandPerTrain: st.slice(0, -1).reduce((a, s) => a + (s.goOnly ? 0 : 40), 0), basis: STOCK[line.stock]?.basis });
    if (line.turnaroundMin != null && line.turnaroundMin < 10) out.warnings.push({ line: line.id, text: `turnaround ${line.turnaroundMin} min is below the 10 min minimum` });
  }
  // platform conflicts: the dwell intervals of trips of all lines at one control point against its platform tracks
  const dwell = new Map();
  for (const trip of trips) for (const s of trip.stops) { const a = s.arr ?? s.dep, d = s.dep ?? s.arr; if (a == null) continue; (dwell.get(s.cp) ?? dwell.set(s.cp, []).get(s.cp)).push({ trip: trip.id, a: a - 60, d: d + OVERLAP_S }); }
  for (const [cp, list] of dwell) {
    const tracks = w?.cps?.[cp]?.platformTracks?.length ?? 2; list.sort((x, y) => x.a - y.a);
    for (let i = 0; i < list.length; i++) { const act = list.filter((o) => o.a < list[i].d && o.d > list[i].a); if (act.length > tracks) { out.conflicts.push({ kind: "platform", cp, at: fmtHM(list[i].a), trips: act.map((o) => o.trip), tracks }); break; } }
  }
  // single-track meets (estimated from the timetable): opposing trips inside one stretch between passing places at the same time
  if (w?.stretchList?.length) {
    const idxOf = (cp) => w.cps[cp]?.idx, span = (trip) => { const pts = trip.stops.map((s) => ({ i: idxOf(s.cp), t: s.arr ?? s.dep, t2: s.dep ?? s.arr })).filter((p) => p.i != null && p.t != null); return pts; };
    const timeAt = (pts, i) => { for (let k = 0; k + 1 < pts.length; k++) { const a = pts[k], b = pts[k + 1], lo = Math.min(a.i, b.i), hi = Math.max(a.i, b.i); if (i >= lo && i <= hi && a.i !== b.i) return a.t2 + (b.t - a.t2) * ((i - a.i) / (b.i - a.i)); } return null; };
    const spans = trips.map((t) => ({ t, pts: span(t) }));
    for (const st of w.stretchList) {
      const ia = w.cps[st.a].idx, ib = w.cps[st.b].idx, occ = [];
      for (const { t, pts } of spans) { const t1 = timeAt(pts, ia), t2 = timeAt(pts, ib); if (t1 == null || t2 == null) continue; occ.push({ trip: t.id, dir: Math.sign(ib - ia) * Math.sign(t2 - t1 || 1) * (t2 > t1 ? 1 : -1) || (t2 > t1 ? 1 : -1), a: Math.min(t1, t2), b: Math.max(t1, t2), up: t2 > t1 }); }
      for (let i = 0; i < occ.length; i++) for (let j = i + 1; j < occ.length; j++) if (occ[i].up !== occ[j].up && occ[i].a < occ[j].b && occ[j].a < occ[i].b) out.conflicts.push({ kind: "meet", stretch: st.id, at: fmtHM(Math.max(occ[i].a, occ[j].a)), trips: [occ[i].trip, occ[j].trip], note: "opposing trains in one single-track stretch: one must hold at a passing place" });
    }
  }
  return out;
}

export const lineOps = {
  /** The service plan in force (lines) and the departures it could not give a set to. */
  linePlan() { return { lines: this._lines ?? null, unserved: this.unserved ?? [] }; },
  /**
   * Replace the FUTURE trips of the given lines with the plan's trips. Trips already started, trips of other workings (through, maintenance,
   * positioning) are kept; new trips go only to sets that exist and fit (location, turnaround, no overlap); the rest are listed in `unserved`
   * and counted as missed departures. Same trains, same clock: nothing is restarted.
   */
  applyLines(lines, { lead = 1200, days = 1, day0 = null, mobilize = true } = {}) {
    const prev = this._lines ?? DEFAULT_LINES, changed = lines.filter((l) => JSON.stringify(l) !== JSON.stringify(prev.find((p) => p.id === l.id)));
    this._lines = lines.map((l) => ({ ...l })); this.unserved ??= [];
    const keepFrom = this.t + lead, d0 = day0 ?? Math.floor((this.t + DAY_START) / 86400), sets = this.ros.sets, state = [];
    const trainOf = new Map([...this.trains.values()].filter((t) => t.set).map((t) => [t.set, t]));
    const dropIt = (t) => !!lineOfTrip(t, changed) && t.dep >= keepFrom && t.state !== "running";
    for (const set of sets) {
      const tr = trainOf.get(set), idx = tr ? tr.tripIdx ?? 0 : -1, cur = set.trips[idx];
      const unstarted = !!tr && !!cur && cur.state === "assigned" && ["line_idle", "stabled"].includes(tr.stage) && dropIt(cur);            // standing at its origin waiting for a departure that is being replaced
      const cut = unstarted ? idx : idx + 1, frozen = set.trips.slice(0, cut), rest = set.trips.slice(cut), keep = rest.filter((t) => !dropIt(t)), drop = rest.filter((t) => !keep.includes(t));
      for (const t of drop) t.state = "cancelled";
      const last = frozen.at(-1), here = unstarted ? cur.origin : (last?.dest ?? set.at), all = [...frozen, ...keep];
      state.push({ set, tr, frozen, keep, unstarted, id: set.id, service: set.service ?? "via", at: all.length && !keep.length ? here : (keep.length ? (last?.dest ?? here) : here), free: last?.arr ?? -Infinity, trips: [], blocks: keep.map((t) => [t.dep - 25 * 60, t.arr + 25 * 60]) });
    }
    const fresh = planAll(changed, { days, day0: d0 }).filter((t) => t.dep >= keepFrom);
    let { unserved } = assignTrips(fresh, state);
    for (const s of state) {
      const merged = [...s.frozen, ...[...s.keep, ...s.trips].sort((a, b) => a.dep - b.dep)], tr = s.tr;
      s.set.trips = merged; s.set.at = merged.at(-1)?.dest ?? s.set.at; s.set.free = merged.at(-1)?.arr ?? s.set.free;
      if (!tr) continue;
      if (s.unstarted) { const nx = merged[s.frozen.length]; if (nx) { tr.tripIdx = s.frozen.length; this._beginTrip(tr, nx); tr.plan = this._planFor(nx, "service"); tr.waitUntil = Math.max(this.t, nx.dep - 300); tr.want = null; tr.goal = null; } else { tr.stage = "line_idle"; tr.waitUntil = Infinity; } }
      else if (tr.stage === "line_idle" && tr.waitUntil === Infinity && merged[tr.tripIdx + 1]) { const nx = merged[++tr.tripIdx]; this._beginTrip(tr, nx); tr.plan = this._planFor(nx, "service"); tr.waitUntil = nx.dep - 300; tr.want = null; tr.goal = null; }
    }
    // frequency up: departures the working sets cannot take are given to real stock from connected yards (mobilizeOps); frequency down: sets with
    // no revenue work left finish what they are doing and go to storage. Neither creates, deletes or moves stock without a train movement.
    let mobilized = [], retired = [];
    if (mobilize && this.mobilize) { const m = this.mobilize(unserved); mobilized = m.mobilized; unserved = m.unserved; }
    if (mobilize && this.retireSurplus) retired = this.retireSurplus();
    this.unserved = [...this.unserved.filter((u) => u.trip.dep < keepFrom && !changed.some((c) => c.id === u.trip.lineId)), ...unserved];
    this.trips = this.ros.sets.flatMap((s) => s.trips); this.emit("lines_applied", { lines: changed.length, trips: fresh.length, unserved: unserved.length, mobilized: mobilized.length, retired: retired.length });
    return { ok: true, changed: changed.map((c) => c.id), planned: fresh.length, mobilized: mobilized.map((m) => ({ set: m.set, source: m.source, yard: m.yard, consist: m.consist, trips: m.trips })), retired,
      unserved: unserved.map((u) => ({ trip: u.trip.id, line: u.trip.lineId, dep: fmtHM(u.trip.dep), reason: u.reason })) };
  },
  /** Give an unserved departure to a specific train's set, if it fits there (location, turnaround, no overlap). */
  assignService(trainId, tripId) {
    const tr = this.trains.get(trainId), u = (this.unserved ?? []).find((x) => x.trip.id === tripId);
    if (!tr?.set) return { ok: false, reason: "no such train" }; if (!u) return { ok: false, reason: "that departure is not waiting for a set" };
    const set = tr.set, trip = u.trip, mine = set.trips.slice((tr.tripIdx ?? 0) + 1).filter((t) => t.dep >= trip.dep - 3600 * 12);
    const before = set.trips.filter((t) => t.arr <= trip.dep).at(-1) ?? set.trips[tr.tripIdx ?? 0];
    const st = { id: set.id, service: set.service ?? "via", at: before?.dest ?? set.at, free: before?.arr ?? -Infinity, trips: [], blocks: mine.map((t) => [t.dep - 25 * 60, t.arr + 25 * 60]) };
    if ((trip.service ?? "via") !== st.service) return { ok: false, reason: `${tr.label} is ${st.service.toUpperCase()} stock` };
    const r = assignTrips([trip], [st]); if (!r.assigned.length) return { ok: false, reason: r.unserved[0].reason };
    set.trips.push(trip); set.trips.sort((a, b) => a.dep - b.dep); this.unserved = this.unserved.filter((x) => x !== u);
    if (tr.stage === "line_idle" && tr.waitUntil === Infinity && set.trips[tr.tripIdx + 1]) { const nx = set.trips[++tr.tripIdx]; this._beginTrip(tr, nx); tr.plan = this._planFor(nx, "service"); tr.waitUntil = nx.dep - 300; tr.want = null; tr.goal = null; }
    this.emit("service_assigned", { train: tr.id, trip: trip.id });
    return { ok: true };
  },
  /** Missed departures so far: planned trips that never got a set, whose departure time has passed. */
  missedDepartures() { return (this.unserved ?? []).filter((u) => u.trip.dep <= this.t).map((u) => ({ trip: u.trip.id, line: u.trip.lineId, dep: fmtHM(u.trip.dep), reason: u.reason })); },
};

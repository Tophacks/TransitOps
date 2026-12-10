// Service board: turns VIA's published timetable (RailwayAssets corridor/data/timetables/*.json, sourced from VIA's GTFS) into
// trips with absolute simulation times, and assigns trips to physical train sets so ONE set carries several assignments in a row
// (e.g. 41 Ottawa -> Brockville, then 50 Brockville -> Ottawa). Passenger counts are NOT in the feed: they are ASSUMED here.
export const DAY_START = 4 * 3600;                // the timetables' time_origin (04:00): world t = 0

export const clock = (txt) => { const [h, m, s = 0] = txt.split(":").map(Number); return h * 3600 + m * 60 + s; };
export const fmtClock = (t) => { const s = Math.floor(t + DAY_START), h = Math.floor(s / 3600) % 24, m = Math.floor((s % 3600) / 60); return `${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}`; };

/** Assumed boarding / alighting per stop (VIA publishes none). Deterministic in the train id so repeated runs agree. */
export const ASSUMED_LOAD = { OTT: { board: 62, alight: 70 }, FF: { board: 22, alight: 24 }, SF: { board: 28, alight: 30 }, BRK: { board: 55, alight: 60 } };

export function tripsFrom(doc, dayOffset = 0) {
  return doc.trains.map((tr) => {
    const stops = tr.stops.map((s, i) => {
      const ld = ASSUMED_LOAD[s.cp] ?? { board: 20, alight: 20 };
      const first = i === 0, last = i === tr.stops.length - 1;
      return { cp: s.cp, arr: s.arr ? clock(s.arr) - DAY_START + dayOffset : null, dep: s.dep ? clock(s.dep) - DAY_START + dayOffset : null,
        board: last ? 0 : ld.board, alight: first ? 0 : ld.alight, call: i > 0 && i < tr.stops.length - 1 };
    });
    // a stop is a call when the schedule gives both an arrival and a departure (intermediate stops); termini are stops too
    const origin = stops[0].cp, dest = stops[stops.length - 1].cp;
    return { id: tr.id, direction: tr.direction, origin, dest, dep: stops[0].dep, arr: stops[stops.length - 1].arr, stops };
  }).sort((a, b) => a.dep - b.dep);
}

/**
 * Greedy roster: each trip takes the set that is idle at its origin the longest (and has had `turn` seconds since arriving);
 * if none exists a new set is created standing at that origin from the start of the day. Returns { sets: [{id, home, trips:[...]}] }.
 */
export function roster(trips, { turn = 25 * 60 } = {}) {
  const sets = [], kids = new Map();
  for (const t of trips) if (t.after) (kids.get(t.after) ?? kids.set(t.after, []).get(t.after)).push(t);
  const give = (set, trip) => { set.trips.push(trip); set.at = trip.dest; set.free = trip.arr; for (const k of kids.get(trip.id) ?? []) give(set, k); };      // trips chained with `after` stay with the set that worked their parent (maintenance moves, through workings)
  for (const trip of trips) {
    if (trip.after) continue;
    let best = null;
    const svc = trip.service ?? "via";
    for (const s of sets) if ((s.service ?? "via") === svc && s.at === trip.origin && s.free <= trip.dep - turn && (!best || s.free < best.free)) best = s;     // a set only works trips of its own stock
    if (!best) { const n = sets.filter((s) => (s.service ?? "via") === svc).length + 1; best = { id: `${svc === "go" ? "G" : "S"}${n}`, service: svc === "via" ? undefined : svc, home: trip.origin, at: trip.origin, free: -Infinity, trips: [] }; sets.push(best); }
    give(best, trip);
  }
  return { sets };
}

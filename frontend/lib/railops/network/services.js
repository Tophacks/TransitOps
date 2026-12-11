// Service patterns and timetable generation for the connected network. A SCENARIO, not VIA's or Metrolinx's timetable:
//   * stop order and the scheduled stop-to-stop times of the VIA reference runs come from the export (`reference_trains`) and from
//     RailwayAssets docs/RAILNET.md section 9 (VIA 52, 2026 bulletin, Kingston Sub; VIA 85, 2007 timetable, Toronto - Sarnia);
//   * departure times, number of trains, loads and which trains run where are ASSUMED and configurable (`scenario`).
// Not every VIA train runs Ottawa - Sarnia: the through service is a hypothetical scenario trip and can be switched off.
import { DAY_START, clock } from "../region/services.js";

/** Line of stops from Ottawa to Sarnia. cp = id of the control point in the unified network. */
export const STOPS = [
  { key: "ottawa", cp: "OTT", name: "Ottawa" },
  { key: "fallowfield", cp: "FF", name: "Fallowfield" },
  { key: "smiths-falls", cp: "SF", name: "Smiths Falls" },
  { key: "brockville", cp: "KGS.brockville", name: "Brockville" },
  { key: "kingston", cp: "KGS.kingston", name: "Kingston" },
  { key: "belleville", cp: "KGS.belleville", name: "Belleville" },
  { key: "cobourg", cp: "KGS.cobourg", name: "Cobourg" },
  { key: "oshawa", cp: "KGS.oshawa", name: "Oshawa" },
  { key: "guildwood", cp: "KGS.guildwood", name: "Guildwood" },
  { key: "union", cp: "UNI.union", name: "Toronto Union" },
  { key: "malton", cp: "SAR.malton", name: "Malton", goOnly: true },
  { key: "brampton", cp: "SAR.brampton", name: "Brampton" },
  { key: "georgetown", cp: "SAR.georgetown", name: "Georgetown" },
  { key: "guelph", cp: "SAR.guelph", name: "Guelph" },
  { key: "kitchener", cp: "SAR.kitchener", name: "Kitchener" },
  { key: "stratford", cp: "SAR.stratford", name: "Stratford" },
  { key: "st-marys", cp: "SAR.st-marys", name: "St. Marys" },
  { key: "london", cp: "SAR.london", name: "London" },
  { key: "strathroy", cp: "SAR.strathroy", name: "Strathroy" },
  { key: "sarnia", cp: "SAR.sarnia", name: "Sarnia" },
];
export const stopByKey = Object.fromEntries(STOPS.map((s, i) => [s.key, { ...s, i }]));
export const stopByCp = Object.fromEntries(STOPS.map((s, i) => [s.cp, { ...s, i }]));

/** Scheduled seconds from each stop to the next one towards Sarnia (arrival to arrival minus the dwell is added separately). */
export const RUN_S = {
  "ottawa>fallowfield": 17 * 60, "fallowfield>smiths-falls": 34 * 60, "smiths-falls>brockville": 35 * 60,        // VIA 52 2026 (reverse of 12:00-13:32)
  "brockville>kingston": 3120, "kingston>belleville": 2220, "belleville>cobourg": 1980, "cobourg>oshawa": 1860, "oshawa>guildwood": 1020, "guildwood>union": 1080,   // docs/RAILNET.md s9
  "union>malton": 1500, "malton>brampton": 900, "brampton>georgetown": 660, "georgetown>guelph": 1500, "guelph>kitchener": 1440, "kitchener>stratford": 1860,
  "stratford>st-marys": 1140, "st-marys>london": 2220, "london>strathroy": 1140, "strathroy>sarnia": 2160,                                   // VIA 85, 2007
};
export const DWELL_S = 3 * 60;                         // assumed dwell at a call (VIA 52: 2-5 min)
const PAX = { board: 40, alight: 40 };                 // assumed per call; stations may override

/** All stops of a pattern between two keys, in the order of travel. */
export function patternStops(fromKey, toKey, skip = [], goStops = false) {
  const a = stopByKey[fromKey].i, b = stopByKey[toKey].i, step = a < b ? 1 : -1, out = [];
  for (let i = a; i !== b + step; i += step) if (i === a || i === b || (!skip.includes(STOPS[i].key) && !(STOPS[i].goOnly && !goStops))) out.push(STOPS[i]);
  return out;
}
const legRun = (x, y) => { const a = stopByKey[x.key].i, b = stopByKey[y.key].i, lo = Math.min(a, b), hi = Math.max(a, b); let s = 0; for (let i = lo; i < hi; i++) s += RUN_S[`${STOPS[i].key}>${STOPS[i + 1].key}`]; return s; };

/** One trip: departs `from` at clock time `dep` (seconds after DAY_START) and calls at every stop of the pattern. */
export function makeTrip(id, from, to, dep, { skip = [], loads = {}, dwell = DWELL_S, service = "via", after = null } = {}) {
  const st = patternStops(from, to, skip, service === "go"), stops = []; let t = dep;
  st.forEach((s, i) => {
    if (i > 0) t += legRun(st[i - 1], s);
    const last = i === st.length - 1, ld = loads[s.key] ?? PAX;
    stops.push({ cp: s.cp, key: s.key, arr: i === 0 ? null : t, dep: last ? null : t + (i === 0 ? 0 : dwell), board: last ? 0 : ld.board, alight: i === 0 ? 0 : ld.alight, call: i > 0 && !last });
    if (i > 0 && !last) t += dwell;
  });
  return { id, direction: stopByKey[from].i < stopByKey[to].i ? "west" : "east", origin: stops[0].cp, dest: stops[stops.length - 1].cp, dep, arr: stops[stops.length - 1].arr, stops, service, ...(after ? { after } : {}) };
}
const hm = (h, m = 0) => h * 3600 + m * 60 - DAY_START;

/** The default scenario: a configurable day of VIA services (Ottawa - Toronto, Toronto - Sarnia, one hypothetical through trip each way). */
export function viaScenario({ through = false, density = "service", days = 1, tmc = false } = {}) {   // density: "service" (assumed daily pattern) | "dense" (stress: 6 + 4 daily pairs)
  const out = [];
  for (let k = 0; k < days; k++) out.push(...viaDay({ through, density, k }), ...(tmc ? tmcDay(k) : []));
  return out.sort((a, b) => a.dep - b.dep);
}
function viaDay({ through, density, k }) {
  const trips = []; let n = 100; const sh = k * 86400, id = (x) => (k ? `${x}.${k}` : `${x}`);
  const dense = density === "dense";
  const ot = dense ? [[5, 0], [7, 30], [10, 0], [12, 30], [15, 0], [17, 30]] : [[6, 0], [11, 30], [16, 30]];                       // Ottawa - Toronto departures (assumed)
  ot.forEach(([h, m], i) => { trips.push(makeTrip(id(++n), "ottawa", "union", hm(h, m) + sh, {})); trips.push(makeTrip(id(200 + i), "union", "ottawa", hm(h, m + 20) + sh, {})); });
  const us = dense ? [[6, 30], [11, 0], [16, 0], [19, 30]] : [[7, 30], [14, 0]];                                         // Toronto - Sarnia departures (assumed)
  us.forEach(([h, m], i) => { trips.push(makeTrip(id(80 + i), "union", "sarnia", hm(h, m) + sh, {})); trips.push(makeTrip(id(280 + i), "sarnia", "union", (!dense && i === 0 ? hm(8, 40) : hm(h, m + 15)) + sh, {})); });   // VIA 84 leaves Sarnia 08:40 (real); other departures are assumed
  if (through) { trips.push(makeTrip(id(901), "ottawa", "sarnia", hm(6, 0) + sh, {})); trips.push(makeTrip(id(902), "sarnia", "ottawa", hm(21, 15) + sh, {})); }
  return trips;
}

/** GO Transit services (ASSUMED hourly / peak pattern, GO MP40 + bilevel stock): Lakeshore East (Union - Guildwood - Oshawa) and Kitchener line (Union - Malton - Brampton - Georgetown - Kitchener). */
export function goScenario({ days = 1, lakeshore = [6, 8, 10, 12, 14, 16, 18], kitchener = [[6, 15], [16, 45]] } = {}) {
  const out = [];
  for (let k = 0; k < days; k++) {
    const sh = k * 86400, id = (x) => (k ? `${x}.${k}` : `${x}`);
    lakeshore.forEach((h, i) => { out.push(makeTrip(id(2100 + i), "union", "oshawa", hm(h, 5) + sh, { service: "go", dwell: 90, skip: [] })); out.push(makeTrip(id(2200 + i), "oshawa", "union", hm(h, 50) + sh, { service: "go", dwell: 90 })); });
    kitchener.forEach(([h, m], i) => { out.push(makeTrip(id(2300 + i), "union", "kitchener", hm(h, m) + sh, { service: "go", dwell: 90, skip: ["guelph"] })); out.push(makeTrip(id(2400 + i), "kitchener", "union", hm(h + 2, m) + sh, { service: "go", dwell: 90, skip: ["guelph"] })); });
  }
  return out.sort((a, b) => a.dep - b.dep);
}

/** A yard visit (non-revenue): the set that worked trip `after` runs from `cp` into `yard`, is serviced there (fuel, wash, inspection, stabling), is prepared and
 *  returns to a platform of `cp` by `back` ( = clock seconds after DAY_START). One physical set / consist throughout (roster `after` chaining). */
export function yardTrip(id, after, { yard, cp = "UNI.union", dep, back, heavy = false, work = null, service = "via", startYard = false, store = false }) {
  const key = (STOPS.find((s) => s.cp === cp) ?? { key: cp }).key;
  const stops = [{ cp, key, arr: null, dep, board: 0, alight: 0, call: false }, { cp, key, arr: back, dep: null, board: 0, alight: 0, call: false }];
  return { id, kind: "yard", yard, after, direction: "west", origin: cp, dest: cp, dep, arr: back, stops, service, heavy, ...(work ? { work } : {}), ...(startYard ? { startYard } : {}), ...(store ? { store } : {}) };
}
/** GO yard assignment of the scenario (ASSUMED): where a GO set begins and ends the day, by the control point of its first / last trip. */
export const GO_YARDS = { "UNI.union": ["go.don-yard", "go.bathurst-north-yard"], "KGS.oshawa": ["go.whitby-layover-yard", "go.whitby-rmf"], "SAR.kitchener": ["go.kitchener-shirley-layover", "go.kitchener-park-street-layover"], "SAR.georgetown": ["go.georgetown-layover", "go.heritage-road-layover"] };
/** Give every GO set a morning release from a yard stabling track and an evening return to one (non-revenue positioning moves, same physical set). */
export function withYardCycle(trips, { roster, byCp = GO_YARDS, lead = 2400, store = true } = {}) {
  const rs = roster(trips).sets.filter((s) => s.service === "go"), out = [...trips], used = {}, by = new Map(out.map((t) => [t.id, t]));
  for (const set of rs) {
    const first = set.trips[0], last = set.trips.at(-1), ys = byCp[first.origin]; if (!ys) continue;
    const yard = ys[(used[first.origin] = (used[first.origin] ?? -1) + 1) % ys.length];
    const rel = yardTrip(`Y${first.id}`, null, { yard, cp: first.origin, dep: first.dep - lead, back: first.dep - 900, service: "go", startYard: true });
    by.set(first.id, { ...first, after: rel.id }); out.push(rel);
    const home = byCp[last.dest]; if (store && home) { const y = home[0]; out.push(yardTrip(`Z${last.id}`, last.id, { yard: y, cp: last.dest, dep: last.arr + 1200, back: last.arr + 3600, service: "go", store: true })); }
  }
  return out.map((t) => by.get(t.id) ?? t).sort((a, b) => a.dep - b.dep);
}
/** The maintenance demonstration: the set that worked Ottawa - Union 101 goes to the VIA Toronto Maintenance Centre, is serviced and returns to Union, then works Union - Sarnia 84. */
export function tmcTrip(id, after, depT, serviceS) { return { ...yardTrip(id, after, { yard: "via.toronto-maintenance-centre", dep: depT, back: depT + serviceS }), service: "via" }; }
function tmcDay(k) {
  const sh = k * 86400, id = (x) => (k ? `${x}.${k}` : `${x}`);
  return [tmcTrip(id("TMC1"), id(101), hm(11, 50) + sh, 3 * 3600 + 900), makeTrip(id(84), "union", "sarnia", hm(16, 30) + sh, { after: id("TMC1") })];
}

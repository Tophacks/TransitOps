// Passenger-facing service labels. The interface speaks the way a rider reads a station board: "KI — Kitchener", "VIA 50 — Ottawa",
// "Positioning to Union". Internal identifiers (sim train id, trip id, roster set, consist, trainset) are never dropped: they stay on the
// object (`ids`) and are shown only as secondary / advanced detail.
//
// PROVENANCE. Every brand carries a `verified` note saying what was and was not confirmed against an official source:
//   * GO line codes KI (Kitchener) / LE (Lakeshore East) and the label format are the product's service-label convention (GO's own timetable
//     route codes); colours are the ones published on GO signage as recorded by the public GO route-colour tables.
//   * VIA corridor numbers: published trains 41/43/45 run Ottawa -> Toronto and 40/42/44/46/48/50/52/54 run Toronto -> Ottawa (VIA Rail
//     bulletins and press notices; the exact set changes with each schedule). The *times* of this simulation's trips are assumed, so
//     VIA 84 (Sarnia 08:40 -> Union 13:54, real, 1/day) is real; only the other Sarnia trips get `hypothetical: true`; GO KI/LE and the Toronto-Ottawa corridor are real services.
// Nothing here changes behaviour: it only names things.
import { STOPS, stopByCp, stopByKey, patternStops } from "./services.js";

export const BRANDS = {
  KI: { code: "KI", name: "Kitchener", operator: "go", color: "#00853f", verified: "Confirmed by the project owner: GO uses KI for Kitchener and KI Express for the express pattern" },
  LE: { code: "LE", name: "Lakeshore East", operator: "go", color: "#ee3124", verified: "GO route code LE; colour from GO signage tables (not re-checked against gotransit.com in this build)" },
  VIA: { code: "VIA", name: "VIA Rail", operator: "via", color: "#ffd100", verified: "Toronto–Ottawa corridor is a real VIA service (~50 weekly departures, trains 40-54, 41/43/45 return); exact simulated departure minutes are scenario values" },
};
const GO_BY_LINE = { "go-kitchener": "KI", "go-lakeshore-east": "LE" };

/** Station names as a rider reads them (the sim's own stop names are internal map labels). */
export const PUBLIC_NAME = { union: "Union Station", ottawa: "Ottawa", guildwood: "Guildwood", oshawa: "Oshawa", malton: "Malton", brampton: "Brampton", georgetown: "Georgetown", guelph: "Guelph", kitchener: "Kitchener", "smiths-falls": "Smiths Falls", "st-marys": "St. Marys" };
export const PUBLIC_YARD = { "via.toronto-maintenance-centre": "TMC", "go.whitby-rmf": "Whitby", "go.willowbrook": "Willowbrook", "go.willowbrook-rmf": "Willowbrook", "go.whitby-layover-yard": "Whitby layover", "go.georgetown-layover": "Georgetown layover", "go.heritage-road-layover": "Heritage Road", "go.kitchener-park-street-layover": "Kitchener Park Street", "go.kitchener-shirley-layover": "Kitchener Shirley", "go.don-yard": "Don Yard", "go.bathurst-north-yard": "Bathurst North" };
export const stopName = (key) => PUBLIC_NAME[key] ?? stopByKey[key]?.name ?? key;
export const cpName = (cp) => (stopByCp[cp] ? stopName(stopByCp[cp].key) : String(cp ?? "").replace(/^[A-Z]+\./, "").replace(/-/g, " "));
export const yardName = (yardId) => PUBLIC_YARD[yardId] ?? String(yardId ?? "").replace(/^(via|go)\./, "").replace(/-/g, " ").replace(/\b\w/g, (c) => c.toUpperCase());

/** Published VIA trains the scenario may use verbatim: number -> { to, dep: "HH:MM" Toronto/Ottawa local }. Empty on purpose: no timetable has been verified for this build. */
export const PUBLISHED_VIA = {};

// VIA corridor numbers as the scenario assigns them, in departure order of the day. Toronto -> Ottawa uses the 4x/5x series, Ottawa -> Toronto the odd 4x series.
const VIA_NUMBERS = { "union>ottawa": [48, 50, 52], "ottawa>union": [41, 43, 45], "union>sarnia": [85, 87], "sarnia>union": [84], "ottawa>sarnia": [901], "sarnia>ottawa": [902] };

/** Passenger service pattern of a revenue trip: "express" if it skips stops that an all-stop train of the same service would call at. */
export function patternOf(trip) {
  const keys = (trip.stops ?? []).map((s) => s.key), a = keys[0], b = keys.at(-1);
  if (!a || !b || !stopByKey[a] || !stopByKey[b]) return { express: false, skipped: [], calls: keys.length };
  const all = patternStops(a, b, [], trip.service === "go").map((s) => s.key), skipped = all.filter((k) => !keys.includes(k));
  return { express: skipped.length > 0, skipped, calls: keys.length };
}

/** Which scheduled departure of its direction a trip is (0-based), from the order of departure times of `trips` with the same endpoints. */
function ordinal(trip, trips) {
  const same = (trips ?? []).filter((t) => !t.kind && t.service === trip.service && t.origin === trip.origin && t.dest === trip.dest);
  const byDay = same.filter((t) => Math.floor(t.dep / 86400) === Math.floor(trip.dep / 86400)).sort((x, y) => x.dep - y.dep);
  const i = byDay.findIndex((t) => t.id === trip.id);
  return i < 0 ? 0 : i;
}

/**
 * The passenger label of one trip.
 *   revenue:      { primary: "KI — Kitchener Express", code: "KI", number: null, destination: "Kitchener", pattern: "express", hypothetical, color, revenue: true }
 *   non-revenue:  { primary: "Positioning to Union", revenue: false, kind: "positioning" ... }
 * `ctx`: { trips: every trip of the plan (to number VIA trains in departure order), lines: line definitions, train: the live Train (for non-revenue phrasing) }
 */
export function serviceLabel(trip, ctx = {}) {
  if (!trip) return { primary: "No service assigned", secondary: "", revenue: false, kind: "none", ids: {} };
  const ids = { trip: trip.id, lineId: trip.lineId ?? null };
  const dest = cpName(trip.dest), orig = cpName(trip.origin);
  if (trip.kind === "yard") {
    const y = yardName(trip.yard), tmc = /maintenance-centre|rmf|shops/.test(trip.yard ?? "") || trip.heavy;
    const text = trip.startYard ? `Staging for ${nextRevenue(ctx.train, ctx) ?? cpName(trip.origin)}` : trip.store ? `Returning to ${y}` : tmc ? `Maintenance — ${y}` : `Servicing — ${y}`;
    return { primary: text, secondary: `${trip.heavy ? "heavy maintenance" : "fuel, wash and inspection"} · back by ${fmtClock(trip.arr)}`, revenue: false, kind: "yard", destination: y, hypothetical: false, ids };
  }
  if (trip.kind === "positioning") {
    const next = nextRevenue(ctx.train, ctx);
    return { primary: next ? `Positioning to ${dest} for ${next}` : `Positioning to ${dest}`, secondary: `from ${orig} · no passengers`, revenue: false, kind: "positioning", destination: dest, hypothetical: false, ids };
  }
  const pat = patternOf(trip), go = trip.service === "go";
  if (go) {
    const line = GO_BY_LINE[trip.lineId] ?? goCodeOf(trip), brand = BRANDS[line];
    const to = dest, base = pat.express ? `${line} — ${to} Express` : `${line} — ${to}`;
    return { primary: base, secondary: `${brand?.name ?? line} line · ${pat.express ? `express, skips ${pat.skipped.map(stopName).join(", ")}` : "all stops"}`, code: line, number: null, destination: to, pattern: pat.express ? "express" : "all-stop",
      revenue: true, kind: "revenue", operator: "go", color: brand?.color ?? "#2e8b57", hypothetical: false, hypotheticalWhy: "", ids };
  }
  const viaDest = dest === "Union Station" ? "Toronto" : dest, key = `${trip.stops[0].key}>${trip.stops.at(-1).key}`, nums = VIA_NUMBERS[key], k = ordinal(trip, ctx.trips);
  const number = nums ? (key === "sarnia>union" && k >= nums.length ? null : nums[Math.min(k, nums.length - 1)]) : null, pub = !!(PUBLISHED_VIA[number] || !key.includes("sarnia") || key === "sarnia>union" && number === 84);
  return { primary: number != null ? `VIA ${number} — ${viaDest}` : `VIA — ${viaDest}`, secondary: `${orig === "Union Station" ? "Toronto" : orig} to ${viaDest} · ${pat.express ? `express, skips ${pat.skipped.map(stopName).join(", ")}` : "all stops"}`, code: "VIA", number, destination: viaDest,
    pattern: pat.express ? "express" : "all-stop", revenue: true, kind: "revenue", operator: "via", color: BRANDS.VIA.color, hypothetical: !pub,
    hypotheticalWhy: pub ? "" : key === "sarnia>union" ? "Extra scenario departure: VIA runs one train a day out of Sarnia (No. 84, 08:40)." : "Scenario departure: Toronto–Sarnia times are assumed (not supplied); only VIA 84 from Sarnia is confirmed.", ids };
}
function goCodeOf(trip) {
  const ks = (trip.stops ?? []).map((s) => s.key);
  return ks.includes("kitchener") || ks.includes("georgetown") || ks.includes("brampton") ? "KI" : "LE";
}
function nextRevenue(train, ctx) {
  const set = train?.set; if (!set) return null;
  const next = (set.trips ?? []).slice((train.tripIdx ?? 0) + 1).find((t) => !t.kind);
  return next ? serviceLabel(next, { ...ctx, train: null }).primary : null;
}
export const fmtClock = (t) => { const s = ((Math.round(t) + 4 * 3600) % 86400 + 86400) % 86400; return `${String(Math.floor(s / 3600)).padStart(2, "0")}:${String(Math.floor((s % 3600) / 60)).padStart(2, "0")}`; };

/** Phrases for what a train is doing right now, in operator language. `stage` strings are the simulation's. */
export const STAGE_TEXT = {
  approach: "Approaching", wait_assign: "Holding for a platform", wait_route: "Waiting for a route", moving: "Under way", at_stop: "Stopped at platform", wait_depart: "Ready to depart",
  turning: "Changing ends", stabled: "Stabled", gone: "Left the network", line_idle: "Waiting for next working", line_stop: "Stopped at station", line_hold: "Held", line_depart: "Departing",
  line_run: "Under way", yard_work: "In the yard", shunting: "Shunting",
};
export const stageText = (stage) => STAGE_TEXT[stage] ?? String(stage ?? "").replace(/_/g, " ");

/** A rider-style stopping pattern of a live train: where it is, the next stop and every remaining call with scheduled and estimated times. */
export function stopsAhead(train, { t = 0 } = {}) {
  const trip = train?.trip; if (!trip?.stops?.length) return { next: null, remaining: [], lateMin: 0 };
  const late = train.lateS ?? 0, from = Math.max(0, (train.stopIdx ?? 0) + (train.stage === "at_stop" || train.stage === "line_stop" ? 0 : 1));
  const rows = trip.stops.map((s, i) => ({ i, key: s.key, cp: s.cp, name: cpName(s.cp), call: !!s.call || i === trip.stops.length - 1, sched: s.arr ?? s.dep, eta: (s.arr ?? s.dep) != null ? (s.arr ?? s.dep) + late : null, schedClock: (s.arr ?? s.dep) != null ? fmtClock(s.arr ?? s.dep) : "—", etaClock: (s.arr ?? s.dep) != null ? fmtClock((s.arr ?? s.dep) + late) : "—", terminus: i === trip.stops.length - 1 }));
  const remaining = rows.filter((r) => r.i >= from && (r.call || r.terminus));
  return { next: remaining[0] ?? null, remaining, lateMin: Math.round(late / 60), passed: rows.filter((r) => r.i < from && r.call).length, t };
}

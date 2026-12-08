// Toronto Union - Guelph Central - Kitchener corridor: EXPERIMENTAL, ILLUSTRATIVE scenario data.
//
// IMPORTANT - what this is and is not:
//  * Station coordinates and the alignment polyline are APPROXIMATE (hand-placed public-map coordinates, straight
//    segments between waypoints). They are not surveyed track geometry.
//  * The track layout (double track to Georgetown, single track with passing loops at Acton and Breslau,
//    block lengths, platform counts/lengths) is ASSUMED for the purpose of exercising block reservation and
//    meet/pass logic. It is NOT the real CN/Metrolinx/VIA infrastructure.
//  * Line speeds, dwell times, turnaround, boarding rate, passenger demand, seats and the timetable are ASSUMED.
//    The timetable is DERIVED from free-run times of the pinned upstream physics plus an assumed pad.
//  * Nothing here represents actual VIA Rail operations, timetables, train numbers or ridership.
import type {
  Assumed, BlockDef, NetworkDef, Scenario, ScenarioEvent, ServiceDef, SpeedZone, StationDef, StopTime, WaypointDef,
} from "../core/types.ts";
import { Polyline } from "../core/geo.ts";

export const KMH = 1 / 3.6;

/** APPROXIMATE_GEO waypoints (lat, lon). Names with * are alignment waypoints only (no service in this scenario). */
const WAYPOINTS: WaypointDef[] = [
  { id: "union", name: "Toronto Union", lat: 43.6453, lon: -79.3806 },
  { id: "bloor", name: "Bloor*", lat: 43.6559, lon: -79.4527 },
  { id: "weston", name: "Weston*", lat: 43.7004, lon: -79.5184 },
  { id: "malton", name: "Malton*", lat: 43.7120, lon: -79.6330 },
  { id: "bramalea", name: "Bramalea*", lat: 43.7131, lon: -79.7245 },
  { id: "brampton", name: "Brampton*", lat: 43.6838, lon: -79.7596 },
  { id: "georgetown", name: "Georgetown*", lat: 43.6504, lon: -79.9216 },
  { id: "acton", name: "Acton*", lat: 43.6353, lon: -80.0383 },
  { id: "guelph", name: "Guelph Central", lat: 43.5413, lon: -80.2480 },
  { id: "breslau", name: "Breslau*", lat: 43.4729, lon: -80.4122 },
  { id: "kitchener", name: "Kitchener", lat: 43.4538, lon: -80.4925 },
];

const STATION_HALF_M = 150;       // station block is 300 m long, centred on the platform area
const PLATFORM_LENGTH_M = 250;    // ASSUMED (consist is 151.3 m)

interface Seg { id: string; from: number; to: number; tracks: 1 | 2; kind: BlockDef["kind"]; section: string | null; target: number; stationId?: string }

function split(seg: Seg): BlockDef[] {
  const len = seg.to - seg.from;
  const n = Math.max(1, Math.round(len / seg.target));
  const out: BlockDef[] = [];
  for (let i = 0; i < n; i++) {
    out.push({
      id: n === 1 ? seg.id : `${seg.id}-${String(i + 1).padStart(2, "0")}`,
      s0: seg.from + (len * i) / n, s1: seg.from + (len * (i + 1)) / n,
      tracks: seg.tracks, kind: seg.kind, sectionId: seg.section, stationId: seg.stationId,
    });
  }
  return out;
}

export function buildNetwork(): NetworkDef {
  const line = new Polyline(WAYPOINTS);
  const idx = (id: string) => WAYPOINTS.findIndex((w) => w.id === id);
  const at = (id: string) => line.chainage[idx(id)];
  const L = line.length;

  const unionC = STATION_HALF_M;
  const guelphC = at("guelph");
  const kitC = L - STATION_HALF_M;
  const georgetownS = at("georgetown");
  const actonC = at("acton");
  const breslauC = at("breslau");
  const LOOP_HALF = 800;

  const segs: Seg[] = [
    { id: "UNION", from: 0, to: unionC + STATION_HALF_M, tracks: 2, kind: "station", section: null, target: 1e9, stationId: "union" },
    { id: "D", from: unionC + STATION_HALF_M, to: georgetownS, tracks: 2, kind: "plain", section: null, target: 2500 },
    { id: "S1", from: georgetownS, to: actonC - LOOP_HALF, tracks: 1, kind: "plain", section: "SEC-1", target: 2500 },
    { id: "ACT-LP", from: actonC - LOOP_HALF, to: actonC + LOOP_HALF, tracks: 2, kind: "loop", section: null, target: 1e9 },
    { id: "S2", from: actonC + LOOP_HALF, to: guelphC - STATION_HALF_M, tracks: 1, kind: "plain", section: "SEC-2", target: 2500 },
    { id: "GUELPH", from: guelphC - STATION_HALF_M, to: guelphC + STATION_HALF_M, tracks: 2, kind: "station", section: null, target: 1e9, stationId: "guelph" },
    { id: "S3", from: guelphC + STATION_HALF_M, to: breslauC - LOOP_HALF, tracks: 1, kind: "plain", section: "SEC-3", target: 2500 },
    { id: "BRS-LP", from: breslauC - LOOP_HALF, to: breslauC + LOOP_HALF, tracks: 2, kind: "loop", section: null, target: 1e9 },
    { id: "S4", from: breslauC + LOOP_HALF, to: kitC - STATION_HALF_M, tracks: 1, kind: "plain", section: "SEC-4", target: 2500 },
    { id: "KITCHENER", from: kitC - STATION_HALF_M, to: L, tracks: 2, kind: "station", section: null, target: 1e9, stationId: "kitchener" },
  ];
  const blocks = segs.flatMap(split);

  const mk = (id: string, name: string, code: string, c: number, terminal: boolean, nPlat: number, out: number, inn: number): StationDef => {
    const p = line.at(c);
    return {
      id, name, code, chainageM: c, lat: p.lat, lon: p.lon, terminal,
      platforms: Array.from({ length: nPlat }, (_, i) => ({ id: String(i + 1), name: `Platform ${i + 1}`, lengthM: PLATFORM_LENGTH_M })),
      demandPerHour: { out, in: inn },
    };
  };
  const stations: StationDef[] = [
    mk("union", "Toronto Union", "TOR", unionC, true, 6, 300, 0),     // 6 platform tracks (assumed; the real station has more)
    mk("guelph", "Guelph Central", "GUE", guelphC, false, 2, 60, 70),
    mk("kitchener", "Kitchener", "KIT", kitC, true, 2, 0, 280),
  ];

  const zones: SpeedZone[] = [
    { id: "Z-UNION", s0: 0, s1: 4000, limitMps: 40 * KMH, label: "Terminal approach (assumed)", provenance: "ASSUMED" },
    { id: "Z-URBAN", s0: 4000, s1: 20000, limitMps: 80 * KMH, label: "Urban section (assumed)", provenance: "ASSUMED" },
    { id: "Z-DOUBLE", s0: 20000, s1: georgetownS, limitMps: 100 * KMH, label: "Double track (assumed)", provenance: "ASSUMED" },
    { id: "Z-SINGLE-A", s0: georgetownS, s1: guelphC - 1500, limitMps: 90 * KMH, label: "Single track (assumed)", provenance: "ASSUMED" },
    { id: "Z-GUELPH", s0: guelphC - 1500, s1: guelphC + 1500, limitMps: 40 * KMH, label: "Station approach (assumed)", provenance: "ASSUMED" },
    { id: "Z-SINGLE-B", s0: guelphC + 1500, s1: kitC - 1500, limitMps: 90 * KMH, label: "Single track (assumed)", provenance: "ASSUMED" },
    { id: "Z-KIT", s0: kitC - 1500, s1: L, limitMps: 40 * KMH, label: "Terminal approach (assumed)", provenance: "ASSUMED" },
  ];

  return { id: "via-toronto-kitchener", name: "Toronto - Kitchener (illustrative)", waypoints: WAYPOINTS, stations, blocks, zones };
}

const A = (value: number | string, provenance: Assumed<number | string>["provenance"], note: string): Assumed<number | string> => ({ value, provenance, note });

export const ASSUMPTIONS: Record<string, Assumed<number | string>> = {
  minDwellS: A(120, "ASSUMED", "Minimum station dwell"),
  fixedDwellS: A(30, "ASSUMED", "Door cycle time added to boarding time"),
  paxFlowPerSecond: A(3, "ASSUMED", "Passengers per second through all doors (boarding + alighting)"),
  boardingWindowS: A(600, "ASSUMED", "Boarding opens this long before an origin departure"),
  minTurnaroundS: A(900, "ASSUMED", "Minimum terminal turnaround between arrival and the next departure"),
  seatsPerPassengerCar: A(60, "ASSUMED", "Seats per passenger car (upstream specs carry no capacity)"),
  passengerCars: A(5, "ASSUMED", "Four coaches plus the cab car carry passengers; the locomotive does not"),
  lineSpeeds: A("40 / 80 / 100 / 90 km/h by zone", "ASSUMED", "Not VIA, CN or Metrolinx line-speed data"),
  trackLayout: A("double to Georgetown; single + loops at Acton and Breslau", "ASSUMED", "Illustrative layout for block-reservation logic, not real infrastructure"),
  geometry: A("hand-placed waypoints, straight segments", "APPROXIMATE_GEO", "Not surveyed; no curves, grades or elevation"),
  demand: A("Toronto 300/h out; Guelph 60 out, 70 in; Kitchener 280 in (pax/h)", "ASSUMED", "Fluid deterministic demand, not ridership data"),
  timetable: A("free-run time on pinned upstream physics + padding", "DERIVED", "See tools/railops/plan-timetable.mjs and tests/railops-timetable.test.mjs"),
  onTimeThresholdS: A(300, "ASSUMED", "Arrival within this many seconds of schedule counts as on time (analytics only)"),
  railCondition: A("dry", "ASSUMED", "Upstream adhesion factor 1.0"),
};

// Scheduled minutes after scenario start. Filled from planner output (see tests/railops-timetable.test.mjs).
export const PLAN = {
  // running times between stops [min], free-run measured on the pinned upstream physics, then padded
  toGuelphMin: 62, guelphToKitchenerMin: 20,
  dwellGuelphMin: 3,
};

const m = (min: number) => Math.round(min * 60);
/** RO-2 leaves Kitchener this many minutes after RO-1 leaves Toronto, so the two meet in the Acton passing loop (planned meet). */
const RO2_OFFSET_MIN = 6;

interface Plats { origin?: string; via?: string; dest?: string }
function stops(origin: string, via: string, dest: string, dep0: number, dirOut: boolean, pl: Plats = {}): StopTime[] {
  const a = dirOut ? PLAN.toGuelphMin : PLAN.guelphToKitchenerMin;
  const b = dirOut ? PLAN.guelphToKitchenerMin : PLAN.toGuelphMin;
  const t1 = dep0 + a;
  const t2 = t1 + PLAN.dwellGuelphMin + b;
  return [
    { stationId: origin, arr: null, dep: m(dep0), platformId: pl.origin ?? "1" },
    { stationId: via, arr: m(t1), dep: m(t1 + PLAN.dwellGuelphMin), platformId: pl.via ?? (dirOut ? "1" : "2") },
    { stationId: dest, arr: m(t2), dep: null, platformId: pl.dest ?? "1" },
  ];
}

function svc(id: string, label: string, set: string, out: boolean, dep0: number, priority = 5, pl: Plats = {}): ServiceDef {
  return { id, label, trainsetId: set, dir: out ? 1 : -1, priority, stops: out ? stops("union", "guelph", "kitchener", dep0, true, pl) : stops("kitchener", "guelph", "union", dep0, false, pl) };
}

const TRAINSETS = [
  { id: "SET-A", name: "Set A", consistId: "via-rail.venture-standard-6", seatsPerPassengerCar: 60, passengerCars: 5 },
  { id: "SET-B", name: "Set B", consistId: "via-rail.venture-standard-6", seatsPerPassengerCar: 60, passengerCars: 5 },
];
const SET_C = { id: "SET-C", name: "Set C", consistId: "via-rail.venture-standard-6", seatsPerPassengerCar: 60, passengerCars: 5 };

export function buildScenario(id: ScenarioId): Scenario {
  const network = buildNetwork();
  const base = {
    operatorId: "via", network, clockStart: 6.5 * 3600, assumptions: ASSUMPTIONS,
  };
  const s2 = network.blocks.find((b) => b.id.startsWith("S2"))!;
  const s2end = network.blocks.filter((b) => b.id.startsWith("S2")).at(-1)!;
  if (id === "single-train") {
    return {
      ...base, id, title: "Single train: Toronto to Kitchener",
      description: "One six-vehicle consist, Toronto Union to Kitchener via Guelph. Phase 3/4 baseline: physics-driven braking, stops and dwell.",
      trainsets: [TRAINSETS[0]], services: [svc("RO-1", "RO-1 Toronto → Kitchener", "SET-A", true, 30)], events: [], durationS: 3 * 3600,
    };
  }
  // Set A reaches Kitchener after RO-1, turns round, and leaves as RO-4; RO-3 leaves Toronto RO2_OFFSET_MIN earlier so the second pair also meets at Acton.
  const RO4_DEP = 30 + PLAN.toGuelphMin + PLAN.guelphToKitchenerMin + PLAN.dwellGuelphMin + 30;
  const services = [
    svc("RO-1", "RO-1 Toronto → Kitchener", "SET-A", true, 30),
    svc("RO-2", "RO-2 Kitchener → Toronto", "SET-B", false, 30 + RO2_OFFSET_MIN),
    svc("RO-3", "RO-3 Toronto → Kitchener", "SET-B", true, RO4_DEP - RO2_OFFSET_MIN),
    svc("RO-4", "RO-4 Kitchener → Toronto", "SET-A", false, RO4_DEP),
  ];
  if (id === "union-terminal") {
    // ILLUSTRATIVE morning peak at Union: two inbound sets arrive 6 min apart and both are planned for platform 1, which
    // is occupied until RO-13 leaves. The dispatcher can re-assign a platform until the route is set (PLATFORM_ROUTE_LOCK_M).
    const union: ServiceDef[] = [
      svc("RO-11", "RO-11 Toronto → Kitchener", "SET-A", true, 78, 5, { origin: "2" }),
      svc("RO-10", "RO-10 Kitchener → Toronto", "SET-B", false, 0, 5, { origin: "1", dest: "1" }),
      svc("RO-13", "RO-13 Toronto → Kitchener", "SET-B", true, 125, 5, { origin: "1" }),
      svc("RO-12", "RO-12 Kitchener → Toronto", "SET-C", false, 6, 5, { origin: "2", dest: "1" }),
      svc("RO-14", "RO-14 Toronto → Kitchener", "SET-C", true, 140, 5, { origin: "1" }),
    ];
    return {
      ...base, id, title: "Union Station: back-to-back arrivals and platform changes",
      description: "Two inbound sets reach Toronto Union six minutes apart, planned for the same platform. Watch platform assignment, doors during dwell and departures through the throat, and re-assign platforms as dispatcher before the route is set. Platform layout and times are assumed, not VIA's.",
      trainsets: [...TRAINSETS, SET_C], services: union, events: [], durationS: 4.5 * 3600, startAtS: 66 * 60,
      // No platform service vehicles: VIA Corridor trains carry no checked baggage (no baggage cars), and how Venture
      // catering is restocked at Union is not documented. See docs/railops/SIMULATION_ASSUMPTIONS.md.
    };
  }
  if (id === "two-train-meet") {
    return { ...base, id, title: "Two trains: meet and pass", description: "Opposing services share the single-track sections and meet at a passing loop. Dispatch, block reservations, platform assignment and turnaround.", trainsets: TRAINSETS, services, events: [], durationS: 5 * 3600 };
  }
  const events: ScenarioEvent[] = [
    { at: m(40), kind: "tsr", id: "TSR-DEMO", s0: s2.s0, s1: s2end.s1, limitMps: 40 * KMH, until: m(110), label: "track defect (illustrative)" },
    { at: m(20), kind: "delay", serviceId: "RO-2", seconds: m(6), label: "crew late (illustrative)" },
    { at: m(55), kind: "failure", serviceId: "RO-1", holdSeconds: m(5), label: "traction fault (illustrative)" },
  ];
  return { ...base, id, title: "Disrupted day: restriction, late crew, failure", description: "The two-train scenario plus a speed restriction on the single-track section, a late departure and a brief train failure: watch delay propagate through meets and turnarounds.", trainsets: TRAINSETS, services, events, durationS: 5 * 3600 };
}

export type ScenarioId = "single-train" | "two-train-meet" | "disrupted" | "union-terminal";
export const SCENARIOS: { id: ScenarioId; title: string; blurb: string }[] = [
  { id: "single-train", title: "Single train", blurb: "One consist, Toronto → Kitchener" },
  { id: "two-train-meet", title: "Two-train meet", blurb: "Opposing trains, passing loop, turnaround" },
  { id: "disrupted", title: "Disrupted day", blurb: "Speed restriction, late crew, failure" },
  { id: "union-terminal", title: "Union Station", blurb: "Back-to-back arrivals, platform changes, doors" },
];

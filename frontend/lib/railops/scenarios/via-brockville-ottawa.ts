// Brockville - Smiths Falls - Fallowfield - Ottawa corridor, built from RailwayAssets corridor data.
//
// Data (corridor channel import, frontend/vendor/railwayassets/corridor, pinned separately because it lives on the
// UNMERGED upstream branch claude/corridor-ottawa; see docs/railops/UPSTREAM_DEPENDENCIES.md):
//  * geometry.json - centre-line fitted to NRCan NRWN Ontario v2.0 (Open Government Licence - Canada), ESTIMATED,
//    source accuracy about 10 m, no elevation (runs flat), no speed restrictions in the source. Control-point
//    layouts (stations, passing sidings, block signals) are ASSUMED or founder-provided upstream, as each cp's status says.
//  * timetables/via_<date>.json - VIA Rail's PUBLISHED schedule for that day from VIA's GTFS feed (OGL - Canada).
//    These are scheduled times, not actual running; some Brockville pass times are estimated upstream.
//  * section_speeds.json - per-stretch caps fitted upstream so one simulated Venture set matches the shortest
//    scheduled time. ESTIMATED; they include schedule padding and are NOT speed limits.
// TransitOps owns everything else here: the mapping to RailOps blocks and stations, platform choice, demand and
// seats (ASSUMED), and dispatching. Nothing here represents actual VIA operations; the timetable is VIA's published
// plan, simulated with assumed infrastructure details.
import { buildCorridorPaths, type Geo } from "../corridorPaths.ts";
import type { Assumed, BlockDef, NetworkDef, Scenario, ServiceDef, SpeedZone, StationDef, StopTime, TrainsetDef, WaypointDef } from "../core/types.ts";
import { Polyline } from "../core/geo.ts";
import { ASSUMPTIONS as BASE_ASSUMPTIONS } from "./via-toronto-kitchener.ts";

const KMH = 1 / 3.6;
export const R_EARTH = 6371008.8;

export interface CorridorCp {
  name: string; kind: string; s0: number; length: number; tracks: number; status?: string;
  platforms?: { id: string; serves: number[]; u0?: number; u1?: number }[]; building_chainage?: number; yard_tracks?: number[];
}
export interface CorridorGeometry {
  schema: string; origin_lonlat: [number, number]; length_m: number; order: string[];
  cps: Record<string, CorridorCp>; main: number[]; status: Record<string, string>; quality: Record<string, unknown>; sources: string[];
}
export interface CorridorTimetable {
  schema: string; status: string; source: string; description: string; attribution: string; service_date: string; time_origin: string;
  notes: string[];
  trains: { id: string; direction: "up" | "down"; stops: { cp: string; arr?: string; dep?: string; estimated?: boolean }[] }[];
}
export interface SectionSpeeds { status: string; method: string; section_kmh: Record<string, number> }
export interface CorridorData {
  geometry: CorridorGeometry; speeds: SectionSpeeds;
  timetables: Record<CorridorDay, CorridorTimetable>;
  lock: { upstream: { commit: string; commit_date: string } };
}

export type CorridorDay = "2026-12-09" | "2026-12-12" | "2026-12-13";
export const CORRIDOR_DAYS: { day: CorridorDay; label: string }[] = [
  { day: "2026-12-09", label: "Wednesday 9 Dec 2026" },
  { day: "2026-12-12", label: "Saturday 12 Dec 2026" },
  { day: "2026-12-13", label: "Sunday 13 Dec 2026" },
];

const STATIONS: Record<string, { id: string; name: string; code: string; terminal: boolean; demand: { out: number; in: number } }> = {
  BRK: { id: "brockville", name: "Brockville", code: "BRK", terminal: true, demand: { out: 40, in: 0 } },
  SF: { id: "smiths-falls", name: "Smiths Falls", code: "SF", terminal: false, demand: { out: 15, in: 15 } },
  FF: { id: "fallowfield", name: "Fallowfield", code: "FF", terminal: false, demand: { out: 30, in: 40 } },
  OTT: { id: "ottawa", name: "Ottawa", code: "OTT", terminal: true, demand: { out: 0, in: 120 } },
};
const STATION_CP = Object.fromEntries(Object.entries(STATIONS).map(([cp, s]) => [s.id, cp]));
export const CORRIDOR_STATION_IDS = Object.values(STATIONS).map((s) => s.id);

/** Platform tracks used for passenger stops at each station (yard tracks at Ottawa are not platforms). */
function platformTracks(cp: CorridorCp): number {
  if (cp.platforms?.length) {
    const served = new Set(cp.platforms.flatMap((p) => p.serves));
    return served.size;
  }
  return cp.tracks;
}

/** Local tangent plane (x east, y north, m) about origin_lonlat -> lat/lon (equirectangular; < 1 m error over this extent). */
export function toLatLon(g: CorridorGeometry, x: number, y: number) {
  const [lon0, lat0] = g.origin_lonlat;
  const lat = lat0 + (y / R_EARTH) * (180 / Math.PI);
  const lon = lon0 + (x / (R_EARTH * Math.cos((lat0 * Math.PI) / 180))) * (180 / Math.PI);
  return { lat, lon };
}

export function buildCorridorNetwork(data: CorridorData): { network: NetworkDef; toLocal: (sUp: number) => number } {
  const g = data.geometry;
  // Waypoints: the upstream main line, every 4th vertex (about 80 m apart) plus the last.
  const n = g.main.length / 2;
  const idx: number[] = [];
  for (let i = 0; i < n; i += 4) idx.push(i);
  if (idx[idx.length - 1] !== n - 1) idx.push(n - 1);
  const cumXY: number[] = [0];
  for (let k = 1; k < idx.length; k++) {
    const a = idx[k - 1], b = idx[k];
    let d = 0;
    for (let i = a; i < b; i++) d += Math.hypot(g.main[2 * i + 2] - g.main[2 * i], g.main[2 * i + 3] - g.main[2 * i + 1]);
    cumXY.push(cumXY[k - 1] + d);
  }
  const waypoints: WaypointDef[] = idx.map((i, k) => ({ id: `w${k}`, name: `*`, ...toLatLon(g, g.main[2 * i], g.main[2 * i + 1]) }));
  const line = new Polyline(waypoints);
  // Upstream chainage -> RailOps chainage (the decimated polyline is a few metres shorter on curves).
  const scaleUp = cumXY[cumXY.length - 1] / g.length_m;
  const toLocal = (sUp: number) => {
    const s = Math.min(Math.max(sUp * scaleUp, 0), cumXY[cumXY.length - 1]);
    let lo = 0, hi = cumXY.length - 2;
    while (lo < hi) { const m = (lo + hi + 1) >> 1; if (cumXY[m] <= s) lo = m; else hi = m - 1; }
    const f = (s - cumXY[lo]) / Math.max(1e-9, cumXY[lo + 1] - cumXY[lo]);
    return line.chainage[lo] + f * (line.chainage[lo + 1] - line.chainage[lo]);
  };
  const L = line.length;
  const paths = buildCorridorPaths(g as unknown as Geo, toLocal);

  // Blocks. Two-track control points (stations, passing sidings) become station/loop blocks; the single line between
  // them is split at the upstream block-signal control points, and all its blocks share one section id, so only one
  // direction may use the stretch between two passing places at a time (upstream's single-line direction lock).
  const cps = g.order.map((id) => ({ id, ...g.cps[id] }));
  const passing = cps.filter((c) => c.tracks >= 2);
  const blocks: BlockDef[] = [];
  let cursor = 0;
  for (let p = 0; p < passing.length; p++) {
    const c = passing[p];
    const st = STATIONS[c.id];
    // The two-track block runs between the clearance points (where the tracks are far enough apart for two trains
    // side by side), not the switches: a train held at its end is clear of a train passing on the other track.
    // The switches and the throat belong to the single line on each side (TransitOps signalling, ASSUMED).
    const span = paths.clearanceSpan(c.id);
    const a = p === 0 ? 0 : toLocal(span ? span[0] : c.s0);
    const b = p === passing.length - 1 ? L : toLocal(span ? span[1] : c.s0 + c.length);
    if (a > cursor + 1e-6) {
      // single line from cursor to a, split at block signals
      const prev = passing[p - 1];
      const section = `SEC-${prev.id}-${c.id}`;
      const signals = cps.filter((k) => k.kind === "block" && toLocal(k.s0 + k.length / 2) > cursor && toLocal(k.s0 + k.length / 2) < a)
        .map((k) => toLocal(k.s0 + k.length / 2));
      const cuts = [cursor, ...signals, a];
      for (let i = 0; i < cuts.length - 1; i++)
        blocks.push({ id: `${prev.id}-${c.id}-${String(i + 1).padStart(2, "0")}`, s0: cuts[i], s1: cuts[i + 1], tracks: 1, kind: "plain", sectionId: section });
    }
    blocks.push(st
      ? { id: c.id, s0: a, s1: b, tracks: 2, kind: "station", sectionId: null, stationId: st.id }
      : { id: c.id, s0: a, s1: b, tracks: 2, kind: "loop", sectionId: null });
    cursor = b;
  }

  const stations: StationDef[] = passing.filter((c) => STATIONS[c.id]).map((c) => {
    const st = STATIONS[c.id];
    // Stopping point: the middle of the upstream platforms (u0..u1 along the control point); without platform
    // extents, the building (Ottawa's building_chainage) or the cp middle.
    const ext = (c.platforms ?? []).filter((q) => q.u0 !== undefined && q.u1 !== undefined);
    const centreUp = ext.length
      ? c.s0 + (Math.min(...ext.map((q) => q.u0!)) + Math.max(...ext.map((q) => q.u1!))) / 2
      : c.building_chainage ?? c.s0 + c.length / 2;
    const centre = toLocal(centreUp);
    const p = line.at(centre);
    const nPlat = platformTracks(c);
    return {
      id: st.id, name: st.name, code: st.code, chainageM: centre, lat: p.lat, lon: p.lon, terminal: st.terminal,
      platforms: Array.from({ length: nPlat }, (_, i) => ({ id: String(i + 1), name: `Track ${i + 1}`, lengthM: 160 })),
      demandPerHour: st.demand,
    };
  });

  // Speed caps per stretch, fitted upstream to VIA's scheduled times (ESTIMATED, not limits). Stretch boundaries are
  // the station centres.
  const sc = (cp: string) => stations.find((s) => s.id === STATIONS[cp].id)!.chainageM;
  const z = (id: string, a: number, b: number, kmh: number): SpeedZone =>
    ({ id: `Z-${id}`, s0: a, s1: b, limitMps: kmh * KMH, label: `${id} timetable-fitted cap ${kmh.toFixed(1)} km/h (estimated upstream, not a speed limit)`, provenance: "UPSTREAM" });
  const v = data.speeds.section_kmh;
  const zones: SpeedZone[] = [
    z("BRK-SF", 0, sc("SF"), v["BRK-SF"]),
    z("SF-FF", sc("SF"), sc("FF"), v["SF-FF"]),
    z("FF-OTT", sc("FF"), L, v["FF-OTT"]),
  ];

  return {
    network: { id: "via-brockville-ottawa", name: "Brockville - Smiths Falls - Ottawa (RailwayAssets corridor data)", waypoints, stations, blocks, zones },
    toLocal,
  };
}

const A = (value: number | string, provenance: Assumed<number | string>["provenance"], note: string): Assumed<number | string> => ({ value, provenance, note });

function hms(t: string): number {
  const [h, m, s] = t.split(":").map(Number);
  return h * 3600 + m * 60 + (s || 0);
}

export function buildCorridorScenario(data: CorridorData, day: CorridorDay): Scenario {
  const { network } = buildCorridorNetwork(data);
  const tt = data.timetables[day];
  const origin = hms(tt.time_origin);
  const t = (clock: string) => hms(clock) - origin;
  const BOARDING_WINDOW_S = 600;

  const trainsets: TrainsetDef[] = [];
  const services: ServiceDef[] = [];
  let last = 0;
  for (const tr of tt.trains) {
    const dir = tr.direction === "up" ? 1 : -1;           // up = Brockville -> Ottawa = increasing chainage
    const stops: StopTime[] = tr.stops.map((s, i) => ({
      stationId: STATIONS[s.cp].id,
      arr: i === 0 ? null : t(s.arr ?? s.dep!),
      dep: i === tr.stops.length - 1 ? null : t(s.dep ?? s.arr!),
    }));
    const first = stops[0].dep!;
    last = Math.max(last, stops[stops.length - 1].arr ?? 0);
    const setId = `VIA-${tr.id}`;
    // Each VIA trip is its own trainset: it enters the model at its first stop shortly before departure and leaves at
    // its last (upstream models the trips the same way; which set works which trip is not in the feed).
    trainsets.push({ id: setId, name: `Train ${tr.id}`, consistId: "via-rail.venture-standard-6", seatsPerPassengerCar: 60, passengerCars: 5,
      enterAtS: Math.max(0, first - BOARDING_WINDOW_S), leavesAtEnd: true });
    const from = STATIONS[tr.stops[0].cp].name, to = STATIONS[tr.stops[tr.stops.length - 1].cp].name;
    services.push({ id: `VIA ${tr.id}`, label: `VIA ${tr.id} ${from} → ${to}`, trainsetId: setId, dir, priority: 5, stops });
  }

  const label = CORRIDOR_DAYS.find((d) => d.day === day)!.label;
  const commit = data.lock.upstream.commit.slice(0, 7);
  return {
    id: `corridor-${day}`, title: `Brockville – Ottawa: VIA timetable, ${label}`,
    description: `${tt.trains.length} VIA trains from VIA's published schedule for ${label}, run on the RailwayAssets Brockville – Smiths Falls – Ottawa corridor (single line with passing sidings at Smiths Falls, Dwyer Hill, Fallowfield and an unconfirmed one at Richmond). Scheduled times are VIA's; how the trains run, meet and wait is simulated.`,
    operatorId: "via", network, clockStart: origin, durationS: last + 1800,
    trainsets, services, events: [],
    notice: `VIA Rail Brockville – Ottawa: VIA's published timetable for ${label} (GTFS, Open Government Licence – Canada) on RailwayAssets corridor data @ ${commit} (unmerged branch): estimated NRWN geometry, assumed sidings, blocks and platforms, timetable-fitted speeds, assumed demand. Not VIA Rail operations.`,
    dirLabels: { out: "Towards Ottawa", in: "Towards Brockville" },
    assumptions: {
      ...BASE_ASSUMPTIONS,
      lineSpeeds: A(`BRK–SF ${data.speeds.section_kmh["BRK-SF"]}, SF–FF ${data.speeds.section_kmh["SF-FF"]}, FF–OTT ${data.speeds.section_kmh["FF-OTT"]} km/h`, "UPSTREAM", "RailwayAssets caps fitted to VIA's scheduled times (estimated, include padding); not speed limits"),
      trackLayout: A("single line; 2 tracks at Smiths Falls, Dwyer Hill, Fallowfield, Richmond (unconfirmed), 3 at Brockville, 5 platform tracks at Ottawa", "UPSTREAM", "RailwayAssets control points: NRWN classes plus founder input; spacing, lengths and crossovers ASSUMED upstream"),
      geometry: A("NRWN Ontario v2.0 centre-line, fitted", "UPSTREAM", "Estimated, source accuracy about 10 m, no elevation (flat)"),
      demand: A("Brockville 40/h, Smiths Falls 15/h, Fallowfield 30–40/h, Ottawa 120/h in", "ASSUMED", "Not ridership data; VIA publishes none per train"),
      timetable: A(`VIA GTFS, ${label}`, "UPSTREAM", "VIA's published schedule converted upstream; times are planned, not actual running; some Brockville pass times estimated"),
      brockville: A("model boundary ~2 km north of Brockville station", "UPSTREAM", "Trains enter and leave the model there; the CN Kingston Sub junction is not modelled"),
    },
  };
}

/** No timetable: the line starts empty and the user dispatches trains (Brockville, Smiths Falls, Fallowfield, Ottawa). */
export function buildCorridorDispatchScenario(data: CorridorData): Scenario {
  const { network } = buildCorridorNetwork(data);
  const commit = data.lock.upstream.commit.slice(0, 7);
  const base = buildCorridorScenario(data, "2026-12-09");
  return {
    id: "corridor-dispatch", title: "Brockville – Ottawa: you dispatch",
    description: "The line starts empty. Send trains between Brockville, Smiths Falls, Fallowfield and Ottawa; the simulation runs them, gives them signals and makes opposing trains wait for each other at sidings and two-track stations.",
    operatorId: "via", network, clockStart: 6 * 3600, durationS: 20 * 3600,
    trainsets: [], services: [], events: [], sandbox: true,
    dispatchTemplate: { consistId: "via-rail.venture-standard-6", seatsPerPassengerCar: 60, passengerCars: 5 },
    notice: `Brockville – Ottawa on RailwayAssets corridor data @ ${commit}: estimated NRWN geometry, assumed sidings, blocks and platforms, timetable-fitted speeds, assumed demand. Trains are yours to dispatch; this is not VIA Rail operations.`,
    dirLabels: base.dirLabels,
    assumptions: {
      ...Object.fromEntries(Object.entries(base.assumptions).filter(([k]) => k !== "timetable")),
      changeEndsS: A(300, "ASSUMED", "Time for the crew to change ends before a train you send back the way it came can leave"),
      dispatching: A("departs once boarded; first come, first served at sidings unless you change priority or hold a train", "ASSUMED", "No timetable: the simulation's own block signalling decides who waits"),
    },
  };
}

export const CORRIDOR_STATION_FOR_CP = STATION_CP;

/** Display names of the passing sidings (upstream cp names without their notes), keyed by block id. */
export function corridorPlaceNames(data: CorridorData): Record<string, string> {
  const out: Record<string, string> = {};
  for (const id of data.geometry.order) {
    const cp = data.geometry.cps[id];
    if (cp.tracks >= 2 && !STATIONS[id]) out[id] = `${cp.name.replace(/\s*\(.*$/, "")} siding`.replace(/siding siding$/i, "siding");
  }
  return out;
}

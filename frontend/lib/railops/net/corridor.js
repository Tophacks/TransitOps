// The Ottawa - Sarnia line as one chained model.
//
// DATA PROVENANCE (kept on every node and section, shown in the UI):
//   "upstream"  : taken from vendored RailwayAssets data. Only Ottawa - Brockville has any: the fitted corridor alignment,
//                 control-point windows (Ottawa, Fallowfield, Dwyer Hill, Richmond, Smiths Falls, loop 0, Brockville) and the
//                 timetable-fitted section speeds. Chainage of those nodes is derived from the CP route files.
//   "assumed"   : everything else (Brockville - Toronto Union - Sarnia). RailwayAssets has NO alignment, track layout or
//                 timetable there (its docs/EXPANSION_UNION_SARNIA.md is a plan only). Station positions are approximate
//                 rail distances typed in by hand; track counts, passing loops, speed caps and platform counts are
//                 planning assumptions. None of it is verified geometry; it only lets trains, crews and passengers persist
//                 over the whole length.
// Line coordinate: km from Ottawa station, increasing towards Sarnia ("toward Sarnia" = dir +1, "toward Ottawa" = dir -1).

export const UPSTREAM = "upstream", ASSUMED = "assumed";
export const DAY = 86400;

// CP files whose chainage places the detailed nodes: [id, name, kind, env id in /railops/infra, passenger weight pax/h]
const REAL = [
  ["OTT", "Ottawa", "terminal", "cp:OTT", 140],
  ["FF", "Fallowfield", "station", "cp:FF", 25],
  ["L2", "Richmond loop", "loop", "cp:L2", 0],
  ["L1", "Dwyer Hill loop", "loop", "cp:L1", 0],
  ["SF", "Smiths Falls", "station", "cp:SF", 22],
  ["L0", "Loop 0", "loop", "cp:L0", 0],
  ["BRK", "Brockville", "station", "cp:BRK", 32],
];

// Approximate rail distances (km). East: from Brockville; GTA and west: from Toronto Union. ASSUMED.
const UNION_FROM_BRK = 356;
const EAST_ASSUMED = [   // [id, name, km from BRK, weight, infra env]
  ["KGN", "Kingston", 94, 70], ["BEL", "Belleville", 166, 35], ["COB", "Cobourg", UNION_FROM_BRK - 111, 20],
];
const GTA_EAST = [       // km from Union toward Ottawa (GO Lakeshore East order)
  ["OSH", "Oshawa", 53, 60, "gta:gta.oshawa"], ["WHT", "Whitby", 46, 30, "gta:gta.whitby"], ["AJX", "Ajax", 40, 35, "gta:gta.ajax"],
  ["PKG", "Pickering", 33, 40, "gta:gta.pickering"], ["RGH", "Rouge Hill", 28.5, 25, "gta:gta.rouge-hill"],
  ["GLD", "Guildwood", 20.5, 70, "gta:gta.guildwood"], ["EGL", "Eglinton", 17, 30, "gta:gta.eglinton"],
  ["SCB", "Scarborough", 13.5, 55, "gta:gta.scarborough"], ["DAN", "Danforth", 7.5, 50, "gta:gta.danforth"],
];
const WEST = [           // km from Union toward Sarnia
  ["BLR", "Bloor", 4.5, 80, "gta:gta.bloor", "station"], ["WSN", "Weston", 12.5, 30, "gta:gta.weston", "station"],
  ["BRM", "Brampton", 35, 50, "gta:gta.brampton", "station"], ["GTN", "Georgetown", 55, 25, null, "station"],
  ["GLP", "Guelph", 80, 40, null, "station"], ["KIT", "Kitchener", 100, 90, null, "station"],
  ["STR", "Stratford", 150, 25, null, "station"], ["STM", "St. Marys loop", 181, 0, null, "loop"],
  ["LON", "London", 212, 80, null, "station"], ["STA", "Strathroy loop", 262, 0, null, "loop"],
  ["SRN", "Sarnia", 317, 30, null, "terminal"],
];

const THROAT_KM = 0.6;
export const HUB = "UNION";

/** @param cp {OTT:{s0,length},...} chainage of each upstream CP window (m, from Brockville); speeds section_kmh from section_speeds.json */
export function buildCorridor(cp, speeds = {}) {
  const centre = (id) => (cp[id].s0 + cp[id].length / 2) / 1000;
  const ottC = centre("OTT"), nodes = [];
  for (const [id, name, kind, env, w] of REAL) nodes.push({ id, name, kind, km: round(ottC - centre(id), 3), weight: w, env, status: UPSTREAM, cp: id });
  const brkKm = nodes.at(-1).km, unionKm = brkKm + UNION_FROM_BRK;
  for (const [id, name, off, w] of EAST_ASSUMED) nodes.push({ id, name, kind: "station", km: round(brkKm + off, 1), weight: w, env: null, status: ASSUMED });
  for (const [id, name, off, w, env] of GTA_EAST) nodes.push({ id, name, kind: "station", km: round(unionKm - off, 1), weight: w, env, status: ASSUMED });
  nodes.push({ id: "UNE", name: "Union east throat", kind: "junction", km: round(unionKm - THROAT_KM, 2), weight: 0, env: null, status: ASSUMED });
  nodes.push({ id: HUB, name: "Toronto Union", kind: "hub", km: round(unionKm, 2), weight: 600, env: "terminal:union", status: ASSUMED, platforms: 6 });
  nodes.push({ id: "UNW", name: "Union west throat", kind: "junction", km: round(unionKm + THROAT_KM, 2), weight: 0, env: null, status: ASSUMED });
  for (const [id, name, off, w, env, kind] of WEST) nodes.push({ id, name, kind, km: round(unionKm + off, 1), weight: w, env, status: ASSUMED });
  nodes.sort((a, b) => a.km - b.km);
  for (const n of nodes) n.berths = n.kind === "junction" ? 0 : n.kind === "hub" ? n.platforms : n.id === "OTT" ? 5 : n.kind === "terminal" ? 2 : 2;
  nodes.forEach((n, i) => { n.i = i; });

  const fit = speeds.section_kmh ?? {};
  const secs = [];
  for (let i = 0; i + 1 < nodes.length; i++) {
    const a = nodes[i], b = nodes[i + 1];
    const real = a.status === UPSTREAM && b.status === UPSTREAM;
    let cap, tracks, status = ASSUMED;
    const ids = a.id + "-" + b.id;
    if (real) {
      status = UPSTREAM; tracks = 1;       // NRWN: NUMTRACKS = 1 on every segment; the loops are the CP windows
      cap = ids === "OTT-FF" ? fit["FF-OTT"] ?? 66.4 : ["FF-L2", "L2-L1", "L1-SF"].includes(ids) ? fit["SF-FF"] ?? 152.1 : fit["BRK-SF"] ?? 96.5;
    } else if (a.id === HUB || b.id === HUB) { cap = 25; tracks = 1; }               // Union throats: one move at a time
    else if (b.km <= unionKm - THROAT_KM + 0.05) { cap = a.km < unionKm - 53 ? 160 : 110; tracks = 2; }       // Kingston sub / GTA east
    else if (a.km >= unionKm + THROAT_KM && b.km <= unionKm + 56) { cap = a.id === "UNW" ? 60 : 100; tracks = 2; }   // Weston sub to Georgetown
    else { cap = 100; tracks = 1; }                                                                       // Georgetown - Sarnia
    secs.push({ i, id: ids, a: a.km, b: b.km, from: a.id, to: b.id, len: round((b.km - a.km) * 1000, 0), cap, tracks, status, blockedUntil: 0, restrict: null });
  }
  // single-track passing places get a third berth: with only two, two trains at each end that all want to cross can lock the line (swap deadlock)
  for (const n of nodes) if (n.berths === 2 && n.kind !== "terminal" && secs.some((x) => (x.from === n.id || x.to === n.id) && x.tracks === 1)) n.berths = 3;
  for (const n of nodes) { const adj = secs.filter((x) => x.from === n.id || x.to === n.id); n.perDir = (n.kind === "station" || n.id === "OSH") && adj.length === 2 && adj.every((x) => x.tracks === 2); }
  return { nodes, sections: secs, byId: Object.fromEntries(nodes.map((n) => [n.id, n])), unionKm: nodes.find((n) => n.id === HUB).km, length: nodes.at(-1).km, speeds };
}
const round = (x, d) => Math.round(x * 10 ** d) / 10 ** d;

export async function corridorFromIO(io) {
  const ids = REAL.map((r) => r[0]), cp = {};
  for (const id of ids) { const r = JSON.parse(await io.readText(`corridor/data/transitops/${id}.routes.json`)); cp[id] = { s0: r.window.s0, length: r.window.length }; }
  const speeds = JSON.parse(await io.readText("corridor/data/section_speeds.json"));
  return buildCorridor(cp, speeds);
}

// ---- service patterns and diagrams -------------------------------------------------------------------------------------------
export const PATTERNS = {
  VIA_THRU: ["OTT", "FF", "SF", "BRK", "KGN", "BEL", "COB", "OSH", "GLD", HUB, "KIT", "STR", "LON", "SRN"],
  GO_E: [HUB, "DAN", "SCB", "EGL", "GLD", "RGH", "PKG", "AJX", "WHT", "OSH"],
  GO_K: [HUB, "BLR", "WSN", "BRM", "GTN", "GLP", "KIT"],
};
export const STOCK = {
  VIA: { label: "VIA Venture 6-car set", cap: 336, len: 165, vmax: 160 / 3.6, a: 0.6, b: 0.7, source: "via-rail.venture-standard-6 (seats and length ASSUMED)" },
  GO: { label: "GO MP40 + 10 bilevel coaches", cap: 1600, len: 280, vmax: 120 / 3.6, a: 0.8, b: 0.9, source: "go-transit.mp40-10-bilevel (capacity ASSUMED)" },
};
const hms = (h, m = 0) => h * 3600 + m * 60;
// VIA through sets: [Ottawa-origin clock, Sarnia-origin clock]. Daily repeating; ASSUMED clock times (RailwayAssets has none past Brockville).
export const DIAGRAMS = [
  { id: "V1", kind: "VIA", pattern: "VIA_THRU", clocks: [hms(5), hms(16)], first: "OTT" },
  { id: "V2", kind: "VIA", pattern: "VIA_THRU", clocks: [hms(9), hms(21, 15)], first: "OTT" },
  { id: "V3", kind: "VIA", pattern: "VIA_THRU", clocks: [hms(13), hms(23, 30)], first: "OTT" },
  { id: "V4", kind: "VIA", pattern: "VIA_THRU", clocks: [hms(5, 30), hms(17)], first: "SRN" },
  { id: "V5", kind: "VIA", pattern: "VIA_THRU", clocks: [hms(9, 30), hms(21)], first: "SRN" },
  ...[0, 1, 2, 3].map((k) => ({ id: "GE" + (k + 1), kind: "GO", pattern: "GO_E", phase: hms(4, 30) + k * 33 * 60, cyc: 2.2 * 3600, first: HUB })),
  ...[0, 1, 2].map((k) => ({ id: "GK" + (k + 1), kind: "GO", pattern: "GO_K", phase: hms(4, 40) + k * 65 * 60, cyc: 3.25 * 3600, first: HUB })),
];

export const DWELL = { VIA: 150, VIA_UNION: 20 * 60, GO: 40, GO_TERM: 8 * 60, VIA_TERM: 40 * 60 };

/** free-running time estimate between two nodes (s), used only to write the nominal timetable; simulation can differ. */
export function runSecs(C, fromId, toId, vmax, a, b) {
  const x = C.byId[fromId].i, y = C.byId[toId].i, lo = Math.min(x, y), hi = Math.max(x, y);
  let t = 0, vm = 0;
  for (let j = lo; j < hi; j++) { const s = C.sections[j], v = Math.min(s.cap / 3.6, vmax); t += s.len / v; vm = Math.max(vm, v); }
  return (t + vm / (2 * a) + vm / (2 * b)) * 1.04;
}

/** stops of a leg in travel order */
export function legStops(d, leg) { const pat = PATTERNS[d.pattern]; return ((leg % 2) + 2) % 2 === (d.first === pat[0] ? 0 : 1) ? pat : [...pat].reverse(); }
/** direction (+1 toward Sarnia) of a leg */
export function legDir(C, d, leg) { const st = legStops(d, leg); return C.byId[st[0]].km < C.byId[st.at(-1)].km ? 1 : -1; }

/** nominal leg timetable [{n, arr, dep}] for a diagram leg departing at `dep0`; stops follow the pattern in the leg direction. */
export function legTimetable(C, d, leg, dep0) {
  const stops = legStops(d, leg), st = STOCK[d.kind];
  const out = []; let t = dep0;
  for (let i = 0; i < stops.length; i++) {
    const n = stops[i], last = i === stops.length - 1;
    let arr = t, dep = t;
    if (i > 0) { arr = t + runSecs(C, stops[i - 1], n, st.vmax, st.a, st.b); dep = arr; }
    if (!last && i > 0) dep = arr + (d.kind === "VIA" ? (n === HUB ? DWELL.VIA_UNION : n === "FF" ? 60 : DWELL.VIA) : DWELL.GO);
    out.push({ n, arr, dep }); t = dep;
  }
  return out;
}
/** nominal departure of leg k (absolute s; k may be negative = earlier days) */
export function nominalDep(d, k) {
  if (d.kind === "GO") return d.phase + k * (d.cyc / 2);
  return Math.floor(k / 2) * DAY + d.clocks[((k % 2) + 2) % 2];
}

/** short fingerprint of the line (node ids, positions, section tracks) so a saved run is only resumed on the same corridor */
export function corridorHash(C) {
  const str = C.nodes.map((n) => `${n.id}:${n.km}`).join("|") + "#" + C.sections.map((x) => `${x.id}:${x.tracks}:${x.cap}`).join("|") + "#" + DIAGRAMS.map((d) => d.id).join(",");
  let h = 2166136261 >>> 0; for (let i = 0; i < str.length; i++) { h ^= str.charCodeAt(i); h = Math.imul(h, 16777619) >>> 0; }
  return h.toString(16);
}

// Permanent station environments. Every VIA / GO station of the unified network is a DATA record built from the export (platforms, tracks served,
// lateral position) and exists for the life of the world, whether or not any 3D visual is loaded: boarding locations, platform faces, building,
// access, lighting and road/parking provisions are all here; view/stationview.js only draws them near the camera and drops the meshes when far.
// Sourced dimensions come from RailwayAssets' platform asset (edge offset 1.753 m / 1.632 m, deck width 4.9 m, canopy 3.483 m above the deck,
// columns 2.44 m behind the edge). Building size, parking, lighting and road layout are ASSUMED generic provisions per station class.
// Limitation of the export: tracks inside a window are 4.5 m apart (schematic), so an island platform can only be drawn at the width left between
// its tracks; see docs/railops-stations.md (upstream request: realistic track spacing at stations).
const EDGE = { via: 1.753, go: 1.632 }, HEIGHT = { via: 0.61, go: 0.127 }, DECK_W = 4.9, ISLAND_W = 7.8;
const CLASS = {
  hub: { building: { len: 120, dep: 28, h: 14 }, parking: 0, lighting: 18, label: "terminal hub" },
  terminal: { building: { len: 44, dep: 13, h: 6.5 }, parking: 80, lighting: 24, label: "terminal" },
  major: { building: { len: 32, dep: 10, h: 5.5 }, parking: 120, lighting: 24, label: "major station" },
  halt: { building: { len: 18, dep: 7, h: 4 }, parking: 30, lighting: 30, label: "station" },
};
const MAJOR = new Set(["kingston", "belleville", "oshawa", "guildwood", "brampton", "georgetown", "kitchener", "london", "cobourg", "guelph", "malton", "brockville"]);
// stations the modelled GO timetable (services.js goScenario) calls at: Union - Oshawa and Union - Kitchener
const GO_STATIONS = new Set(["union", "guildwood", "oshawa", "malton", "brampton", "georgetown", "kitchener"]);
const GLB_STATIONS = new Set(["ottawa", "fallowfield", "smiths-falls"]);          // already carried by RailwayAssets station models with placement data

/** Registry of every station: { stations: {id: rec}, byCp: {cp: id}, report }. `stops` = the VIA/GO stop list of services.js (STOPS). */
export function buildStationEnv(N, net, stops = []) {
  const F = N.frame, ch = Math.cos(F.heading), sh = Math.sin(F.heading), sp = F.spacing, byKey = Object.fromEntries(stops.map((s) => [s.key, s]));
  const at = (x, lat) => ({ x: F.x0 + x * ch - lat * sh, y: F.y0 + x * sh + lat * ch });
  const stations = {}, byCp = {}, report = { procedural: 0, glb: 0, platforms: 0, skipped: [] };
  for (const s of N.stations) {
    const w = N.windows.find((x) => x.id === s.window), stop = byKey[s.id], cp = s.window ?? stop?.cp ?? s.id;
    const goOnly = !!stop?.goOnly, operator = goOnly ? ["go"] : GO_STATIONS.has(s.id) ? ["via", "go"] : ["via"];
    const kind = operator.includes("via") ? "via" : "go";
    const cls = s.id === "union" ? "hub" : w?.kind === "terminal" ? "terminal" : MAJOR.has(s.id) ? "major" : "halt";
    if (GLB_STATIONS.has(s.id) || !w || s.x == null) { stations[s.id] = { id: s.id, cp, name: s.name, operator, class: cls, visual: "glb", basis: "RailwayAssets station model with placement data (existing corridor)", platforms: (s.platforms ?? []).map((p) => ({ id: p.id, kind: p.kind, serves: p.serves })) }; byCp[cp] = s.id; report.glb++; continue; }
    const ntr = w.tracks, edge = EDGE[kind], h = HEIGHT[kind], pf = [];
    for (const p of s.platforms) {
      const ks = [...p.serves].sort((a, b) => a - b), kmin = ks[0], kmax = ks.at(-1);
      let l0, l1, side;
      if (ks.length > 1) { l0 = (kmin - 1) * sp + edge; l1 = (kmax - 1) * sp - edge; if (l1 - l0 < 1) { const c = (l0 + l1) / 2; l0 = c - 0.5; l1 = c + 0.5; } side = 0; }
      else if (kmin === 1) { l1 = -edge; l0 = l1 - DECK_W; side = -1; }
      else { l0 = (kmin - 1) * sp + edge; l1 = l0 + DECK_W; side = 1; }
      const x0 = p.x0, x1 = p.x1, len = x1 - x0, c = at((x0 + x1) / 2, (l0 + l1) / 2);
      pf.push({ id: p.id, kind: ks.length > 1 ? "island" : "side", serves: ks, tracks: ks.map((k) => `${s.window}.T${k}`), x0, x1, length: len, lat0: l0, lat1: l1, width: l1 - l0, side, heightM: h, edgeOffsetM: edge,
        centre: c, canopy: { x0: x0 + len * 0.2, x1: x1 - len * 0.2, underside: 3.483, columnsBehindEdge: 2.44 }, lights: Math.max(2, Math.floor(len / CLASS[cls].lighting)),
        boarding: ks.map((k) => ({ track: `${s.window}.T${k}`, x0: x0 + 12, x1: x1 - 12 })), basis: { height: "RailwayAssets platform asset (sourced Metrolinx/VIA level)", width: ks.length > 1 ? "limited by 4.5 m schematic track spacing" : "RailwayAssets deck width 4.9 m", length: p.status ?? "export" } });
      report.platforms++;
    }
    const cpos = at(s.x, 0), spec = CLASS[cls], lows = pf.filter((p) => p.side <= 0).map((p) => p.lat0), back = Math.min(-edge, ...lows);
    const bld = { ...spec.building, x: s.x, side: -1, lat: back - 7 - spec.building.dep / 2, kind: cls === "hub" ? "terminal concourse" : cls === "terminal" ? "terminal building" : "station building", basis: "ASSUMED generic building (no site survey in the export)" };
    const roadLat = bld.lat - spec.building.dep / 2 - 14, parkW = 24;
    const spots = spec.parking;
    stations[s.id] = { id: s.id, cp, name: s.name, operator, class: cls, classLabel: spec.label, ...cpos, heading: F.heading, x: cpos.x, y: cpos.y, chain: s.x, tracks: ntr, trackIds: Array.from({ length: ntr }, (_, i) => `${s.window}.T${i + 1}`), trackSpacing: sp,
      platforms: pf, building: bld, canopyHeight: 3.483, footbridge: pf.some((p) => p.kind === "island") || pf.length > 1 ? { x: s.x, lat0: back - 4, lat1: Math.max(...pf.map((p) => p.lat1)) + 1, deckHeight: 6, width: 3 } : null,
      road: { lat: roadLat, x0: s.x - 220, x1: s.x + 220, width: 8 }, parking: spots ? { spots, x: s.x + (bld.len / 2 + 30), lat: roadLat + parkW / 2 + 4.5, w: 60, d: parkW } : null,
      lighting: { spacingM: spec.lighting, poleHeightM: 6 }, visual: "procedural", status: "permanent", basis: "ASSUMED provisions on sourced platforms; positions from the export" };
    byCp[cp] = s.id; report.procedural++;
  }
  return { stations, byCp, report };
}

/** World point of a station-local (chainage x, lateral l) pair. */
export function stationPoint(N, x, lat) { const F = N.frame; return { x: F.x0 + x * Math.cos(F.heading) - lat * Math.sin(F.heading), y: F.y0 + x * Math.sin(F.heading) + lat * Math.cos(F.heading) }; }

// Catalogue of RailOps environments assembled from RailwayAssets data, and the readers for their data files.
// An environment is a *recipe* over registry assets (station GLB, surroundings GLB, per-track geometry, walking network): nothing
// here duplicates upstream content, and everything that is missing upstream is reported through `limits`.
import { navFrame, navItems, stationPlacement } from "./frames.js";

/** Corridor control points (Brockville boundary -> Ottawa), in the order a train meets them. `routes` = per-track geometry and routes. */
export const CORRIDOR_CPS = {
  BRK: { name: "Brockville (model boundary)", station: null, nav: null, surroundings: null, priority: 4 },
  L0: { name: "Loop 0 (siding south of Smiths Falls)", station: null, nav: null, surroundings: null, priority: 9 },
  SF: { name: "Smiths Falls", station: "via-rail.smiths-falls-station-generic", nav: "corridor.SF", surroundings: "corridor.SF", priority: 3 },
  L1: { name: "Dwyer Hill (passing siding)", station: null, nav: null, surroundings: null, priority: 9 },
  L2: { name: "Richmond (siding)", station: null, nav: null, surroundings: null, priority: 9 },
  FF: { name: "Fallowfield", station: "via-rail.fallowfield-station-generic", nav: "corridor.FF", surroundings: "corridor.FF", priority: 2 },
  OTT: { name: "Ottawa", station: "via-rail.ottawa-station-generic-rev2", nav: "corridor.OTT", surroundings: "corridor.OTT", priority: 1 },
};

/** GTA stations vendored for the planned corridors (Lakeshore East into Toronto, Kitchener line stations). Station-local frames. */
export const GTA_STATION_IDS = ["gta.danforth", "gta.scarborough", "gta.eglinton", "gta.guildwood", "gta.rouge-hill", "gta.pickering", "gta.ajax", "gta.whitby", "gta.oshawa", "gta.bloor", "gta.weston", "gta.brampton"];

/** Yards with GLBs vendored. `corridor` = the line a yard serves in the upstream spec (for the larger-network agent's placement). */
export const YARD_IDS = ["via.toronto-maintenance-centre", "go.don-yard", "go.bathurst-north-yard", "go.whitby-rmf", "go.whitby-layover-yard", "go.willowbrook-rmf", "go.milton-yard", "up.express-storage-track"];

export const GO_CONSISTS = ["go-transit.mp40-10-bilevel", "go-transit.mp40-12-bilevel", "go-transit.mp40-bilevel-10"];
export const VIA_CONSISTS = ["via-rail.venture-standard-6", "via-rail.venture-standard-6-cab-leading"];

const json = async (io, rel) => JSON.parse(await io.readText(rel));

export const routesPath = (cp) => `corridor/data/transitops/${cp}.routes.json`;
export const navPath = (key) => `passengers/data/stations/${key}.nav.json`;
export const yardSpecPath = (id) => `specifications/stations/yards/${id}.json`;
export const stationSpecPath = (id) => `specifications/stations/${id}.json`;

/** Loads everything RailOps needs to stand a corridor control point up. Missing nav (Brockville, sidings) is an explicit null. */
export async function loadCorridorCP(io, cp, { bestFit = false } = {}) {
  const def = CORRIDOR_CPS[cp];
  if (!def) throw new Error(`unknown corridor control point ${cp}`);
  const routes = await json(io, routesPath(cp));
  const nav = def.nav ? await json(io, navPath(def.nav)).catch(() => null) : null;
  return { cp, def, routes, nav, placement: stationPlacement(routes, { bestFit }), navFrame: nav ? navFrame(nav) : null };
}

/** A GTA station: its spec (sourced/assumed features), walking network (station-local frame) and, if upstream has one, surroundings. */
export async function loadGtaStation(io, id, place) {
  const [nav, spec] = await Promise.all([json(io, navPath(id)), json(io, stationSpecPath(id)).catch(() => null)]);
  return { id, nav, spec, frame: navFrame(nav, { place }), items: navItems(nav, navFrame(nav, { place })) };
}

export async function loadYard(io, id) { return { id, spec: await json(io, yardSpecPath(id)) }; }

/**
 * What a station's spec and walking network contain, by the task's infrastructure categories, with the evidence status upstream
 * records (sourced / estimated / assumed). Counts come from the nav graph (nodes + edges), shelters from the spec's furniture rule.
 */
export function stationFeatureInventory(spec, nav) {
  const nodes = nav?.nodes ?? [], edges = nav?.edges ?? [], devs = nav?.devices ?? [], n = (arr, f) => arr.filter(f).length;
  const sh = spec?.furniture?.shelter_spacing, feat = spec?.features ?? {};
  return {
    platforms: nav?.platforms?.length ?? null, tracks: nav?.tracks?.length ?? null,
    stationBuilding: n(nodes, (x) => x.kind === "entrance") > 0 || n(nodes, (x) => x.kind === "concourse") > 0,
    shelters: sh ? { spacing_m: sh.value, status: sh.status } : null,
    elevators: n(nodes, (x) => x.kind === "elevator"), stairs: n(edges, (e) => e.kind === "stairs"), ramps: n(edges, (e) => e.kind === "ramp"),
    pedestrianTunnels: n(nodes, (x) => x.kind === "tunnel"), tunnelSpecStatus: feat.pedestrian_tunnel?.status ?? null,
    departureBoards: n(devs, (d) => d.kind === "departure_board"), platformDisplays: n(devs, (d) => d.kind === "platform_display"),
    staffPosts: n(devs, (d) => d.kind === "staff_post"), wayfindingSigns: n(devs, (d) => d.kind === "wayfinding_sign"), paSpeakers: n(devs, (d) => d.kind === "pa_speaker"),
    levelBoardingSections: feat.up_express_high_level_sections ? true : false,
  };
}

/**
 * The Union-style terminal's throat (assets/stations/terminal.generic-union-style/throat.n6.json) as a routes-shaped object that the
 * Network class accepts. The throat file gives every edge its own geometry and its end nodes, and each switch's parent/hand, but not
 * which edge end is toe / normal / reverse: that is derived from the topology (the edge ending at the switch node is the toe; of the
 * two that start there, the one that continues the toe's heading is the normal leg). `layout.tracks` supplies the platform tracks.
 */
export function throatRoutes(throat, layout) {
  const edges = {}, tracks = Object.fromEntries(layout.tracks.map((t) => [`T${t.number}`, t]));
  for (const [id, e] of Object.entries(throat.edges)) edges[id] = { id, kind: "own", start_node: e.start_node, end_node: e.end_node, length: e.length, elements: e.elements };
  const poseAt = (e, end) => { const el = e.elements[end === "end" ? e.elements.length - 1 : 0]; return el; };
  const switches = throat.switches.map((sw) => {
    const into = Object.values(edges).filter((e) => e.end_node === sw.id), out = Object.values(edges).filter((e) => e.start_node === sw.id);
    if (into.length !== 1 || out.length !== 2) throw new Error(`throat switch ${sw.id}: expected 1 edge in, 2 out`);
    const toe = into[0], h = (e, end) => { const el = poseAt(e, end); return end === "start" ? el.h0 : el.h0 + (el.k0 + el.k1) / 2 * el.length; };
    const th = h(toe, "end"), diff = (e) => Math.abs(Math.atan2(Math.sin(h(e, "start") - th), Math.cos(h(e, "start") - th)));
    const [normal, reverse] = out.sort((a, b) => diff(a) - diff(b));
    return { id: sw.id, toe: [toe.id, "end"], normal: [normal.id, "start"], reverse: [reverse.id, "start"], turnout: sw.turnout, crossover: null, hand: sw.hand };
  });
  return { tracks, edges, switches, routes: throat.routes };
}

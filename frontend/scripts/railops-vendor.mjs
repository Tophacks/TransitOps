// Vendors the RailwayAssets files RailOps uses, verbatim and read-only, from a pinned revision, and verifies them by hash.
//
//   node scripts/railops-vendor.mjs sync  /path/to/RailwayAssets   copy the allow-list (the checkout must be at PIN) and write the manifest
//   node scripts/railops-vendor.mjs check                          verify every vendored file against the manifest (no checkout needed)
//
// RailwayAssets is never written to. Nothing is converted, patched or regenerated: bytes in = bytes out.
import { createHash } from "node:crypto";
import { copyFileSync, existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const OUT = path.join(here, "..", "public", "railops", "ra");
const MANIFEST = path.join(OUT, "MANIFEST.json");

export const PIN = {
  repo: "https://github.com/Tophacks/RailwayAssets",
  // 2ff4ea9 adds railnet (connected Ottawa - Toronto Union - Sarnia network, export railwayassets.rail-network/1.0.0). Earlier pin b258e3c.
  // integration-v0.2 merges corridor-ottawa, stations-gta and go-rolling-stock (the other feature branches were verified already
  // contained) and publishes the central asset registry (assets/manifest.json). Previous pin: 0266b58 on
  // claude/v0.1-engineering-foundation; the three previously vendored files that differ at this revision differ additively
  // (positioning `doors_status`, `station.best_fit`), see docs/railops-infrastructure.md.
  branch: "phase5/final-integration",
  commit: "2a7c2db223b02c586e381148f5c831fd541647b9",
};

const lods = (stem, which = [0, 1, 2]) => which.map((n) => `${stem}.lod${n}.glb`);
export const ALLOW = [
  // legal
  "LICENSE", "NOTICE", "COMMERCIAL-LICENSING.md", "docs/TRANSITOPS_INTERFACE.md", "docs/PASSENGERS.md",
  // browser modules (used unmodified)
  ...["track", "platform", "train_position", "doors", "profile", "physics_l1", "passengers", "station"].map((m) => `viewer/js/${m}.js`),
  // vehicle physics + positioning data
  "viewer/data/via-rail.venture-standard-6.json", "viewer/data/via-rail.venture-standard-6.positioning.json",
  "viewer/data/via-rail.venture-standard-6-cab-leading.json", "viewer/data/via-rail.venture-standard-6-cab-leading.positioning.json",
  "assets/vehicles/via-rail.siemens-venture-coach/metadata.json", "assets/vehicles/via-rail.siemens-venture-cab-car/metadata.json",
  "assets/vehicles/via-rail.siemens-scv42/metadata.json",
  "specifications/vehicles/via-rail.siemens-venture-coach.json", "specifications/vehicles/via-rail.siemens-venture-cab-car.json",
  "specifications/vehicles/via-rail.siemens-scv42.json",
  // Ottawa corridor data: per-track geometry, switches, routes, platform faces, station placement
  "corridor/data/transitops/OTT.routes.json", "corridor/data/transitops/index.json", "corridor/data/section_speeds.json",
  // the whole Brockville - Smiths Falls - Ottawa line (110.6 km): global geometry, fitted alignment, per-CP tracks/routes, block signals, timetables
  "corridor_demo/data/geometry.json", "corridor/data/brockville_ottawa.alignment.json", "corridor/data/transitops/block_signals.json",
  ...["BRK", "L0", "SF", "L1", "L2", "FF"].map((c) => `corridor/data/transitops/${c}.routes.json`),
  "corridor/data/timetables/via_2026-12-09.json", "corridor/data/timetables/via_2026-12-12.json", "corridor/data/timetables/via_2026-12-13.json",
  // passengers
  "passengers/data/stations/corridor.OTT.nav.json", "passengers/data/params.json", "passengers/data/scenarios/corridor.OTT.example.json",
  "passengers/data/stations/corridor.SF.nav.json", "passengers/data/stations/corridor.FF.nav.json",
  // GLB: station, surroundings, vehicles (doors variants), people, equipment, signals, turnout
  ...lods("exports/glb/via-rail.ottawa-station-generic-rev2"), "exports/glb/surroundings/corridor.OTT.glb",
  "exports/glb/surroundings/corridor.SF.glb", "exports/glb/surroundings/corridor.FF.glb",
  ...lods("exports/glb/stations/via-rail.smiths-falls-station-generic"), ...lods("exports/glb/stations/via-rail.fallowfield-station-generic"),
  ...lods("exports/glb/via-rail.siemens-venture-coach.doors"), ...lods("exports/glb/via-rail.siemens-venture-cab-car.doors"),
  ...lods("exports/glb/via-rail.siemens-scv42"),
  ...["generic", "generic-backpack", "generic-suitcase", "staff"].map((n) => `exports/glb/people/person.${n}.glb`),
  ...["departure-board", "pa-speaker", "platform-display", "staff-post", "wayfinding-sign"].map((n) => `exports/glb/equipment/equipment.${n}.glb`),
  ...lods("exports/glb/track/signal.generic-mast-3"), ...lods("exports/glb/track/signal.generic-dwarf-2"),
  ...lods("exports/glb/track/track.turnout-up-no8-136lb-lh", [1, 2]),
];

// ---- infrastructure expansion (registry-driven loader, docs/railops-infrastructure.md) -------------------------------------
// Station ids whose GLB lives directly under exports/glb (Ottawa); everything else is under exports/glb/stations.
const stationGlb = (id, which) => which.map((n) => (id.startsWith("via-rail.ottawa") ? `exports/glb/${id}.lod${n}.glb` : `exports/glb/stations/${id}.lod${n}.glb`));
// Corridor control points: the three generic corridor stations plus Ottawa v1 (the founder-approved model, kept for comparison).
export const CORRIDOR_STATIONS = ["via-rail.fallowfield-station-generic", "via-rail.smiths-falls-station-generic", "via-rail.brockville-station-generic", "via-rail.ottawa-station-generic"];
// GTA stations along the planned corridors (Lakeshore East into Toronto, plus the founder-approved Brampton and Weston/Bloor on the Kitchener line).
export const GTA_STATIONS = ["gta.danforth", "gta.scarborough", "gta.eglinton", "gta.guildwood", "gta.rouge-hill", "gta.pickering", "gta.ajax", "gta.whitby", "gta.oshawa", "gta.bloor", "gta.weston", "gta.brampton"];
export const GTA_SURROUNDINGS = ["gta.guildwood", "gta.oshawa", "gta.pickering", "gta.bloor", "gta.weston", "gta.brampton"];   // those that exist upstream
export const YARDS = ["via.toronto-maintenance-centre", "go.don-yard", "go.bathurst-north-yard", "go.whitby-rmf", "go.whitby-layover-yard", "go.willowbrook-rmf", "go.milton-yard", "up.express-storage-track"];
export const GO_VEHICLES = ["go-transit.mp40ph-3c", "go-transit.bilevel-coach", "go-transit.bilevel-cab-car"];
export const INFRA_ALLOW = [
  "assets/manifest.json", "docs/INTERFACE.md", "docs/DOWNSTREAM_GUIDE.md", "OPEN_ISSUES.md", "ASSET_REGISTRY.md",
  // corridor control points (Brockville boundary, loops, Smiths Falls, Fallowfield) + block signals
  ...["BRK", "L0", "SF", "L1", "L2", "FF"].map((c) => `corridor/data/transitops/${c}.routes.json`), "corridor/data/transitops/block_signals.json",
  "passengers/data/stations/index.json", "passengers/data/surroundings.json",
  "passengers/data/stations/corridor.FF.nav.json", "passengers/data/stations/corridor.SF.nav.json",
  "exports/glb/surroundings/corridor.FF.glb", "exports/glb/surroundings/corridor.SF.glb",
  ...CORRIDOR_STATIONS.flatMap((id) => stationGlb(id, [0, 1, 2])),
  ...["fallowfield", "smiths-falls", "brockville"].map((n) => `specifications/stations/via-rail.${n}-station-generic.json`),
  // Toronto Union: the schematic (in progress) and the generic Union-style terminal with its N=6 throat/layout/stops
  "exports/glb/stations/gta.toronto-union.schematic.lod0.glb", "specifications/stations/gta.toronto-union.json",
  "exports/glb/stations/terminal.generic-union-style.n6.glb", "exports/glb/surroundings/terminal.generic-union-style.glb",
  "passengers/data/stations/terminal.generic-union-style.nav.json",
  ...["throat", "layout", "stops"].map((k) => `assets/stations/terminal.generic-union-style/${k}.n6.json`),
  // GTA stations: LOD1 + LOD2 (LOD0 is not vendored: 7 MB for 12 stations), spec (features), walking network, surroundings where they exist
  ...GTA_STATIONS.flatMap((id) => [...stationGlb(id, [1, 2]), `specifications/stations/${id}.json`, `passengers/data/stations/${id}.nav.json`]),
  ...GTA_SURROUNDINGS.map((id) => `exports/glb/surroundings/${id}.glb`),
  // yards: LOD1 + LOD2, spec
  ...YARDS.flatMap((id) => [...stationGlb(`yards/${id}`, [1, 2]), `specifications/stations/yards/${id}.json`]),
  // turnouts the corridor uses besides No. 8, platform and track segment
  ...["no15-136-141lb", "no20-136-141lb"].flatMap((t) => lods(`exports/glb/track/track.turnout-up-${t}-lh`, [1, 2])),
  ...["no8-136lb", "no15-136-141lb", "no20-136-141lb"].map((t) => `assets/track/track.turnout-up-${t}-lh/metadata.json`),
  "assets/track/turnout_alignments.json", "exports/glb/track/track.standard-ballasted.straight-50m.glb",
  "exports/glb/stations/platform.generic-side.metrolinx-127.glb", "exports/glb/stations/platform.generic-side.level-610.glb",
  // GO rolling stock (LOD1 + LOD2) with door contracts, physics specs and the three consists
  ...GO_VEHICLES.flatMap((id) => [...lods(`exports/glb/${id}`, [1, 2]), `assets/vehicles/${id}/metadata.json`, `specifications/vehicles/${id}.json`]),
  ...lods("exports/glb/go-transit.bilevel-coach.doors", [1, 2]),
  ...["go-transit.mp40-10-bilevel", "go-transit.mp40-12-bilevel", "go-transit.mp40-bilevel-10"].flatMap((c) => [`specifications/consists/${c}.json`, `viewer/data/${c}.positioning.json`]),
  "viewer/data/go-transit.mp40-bilevel-10.json",
  // Ottawa v1 (approved) and the remaining VIA consist data
  "specifications/consists/via-rail.venture-standard-6.json", "specifications/consists/via-rail.venture-standard-6-cab-leading.json",
];
// the connected network (railwayassets.rail-network/1.0.0) and every yard spec (19), so connected and unconnected yards can all be reported
export const NET_ALLOW = ["railnet/data/export/network.json", "railnet/data/section_speeds.json", "docs/RAILNET.md", "docs/YARDS.md", "HANDOFFS.md",
  ...["barrie-layover", "bathurst-north-yard", "bradford-layover", "don-yard", "georgetown-layover", "hamilton-go-centre-layover", "heritage-road-layover", "kitchener-park-street-layover", "kitchener-shirley-layover", "lakeshore-east-layover-planned", "lewis-road-layover", "milton-yard", "richmond-hill-storage-planned", "stouffville-yard", "whitby-layover-yard", "whitby-rmf", "willowbrook-rmf"].map((y) => `specifications/stations/yards/go.${y}.json`),
  "specifications/stations/yards/up.express-storage-track.json", "specifications/stations/yards/via.toronto-maintenance-centre.json"];
// the geographic export (railwayassets.geo-export/1.1.0): real NRWN centrelines for Ottawa - Brockville, labelled non-track connectors beyond
export const GEO_ALLOW = ["exports/geospatial/1.1.0/manifest.json", "docs/GEOSPATIAL.md",
  ...["ottawa-smiths-falls", "smiths-falls-brockville", "brockville-belleville", "belleville-union", "union-georgetown", "georgetown-kitchener", "kitchener-london", "london-sarnia"].map((n) => `exports/geospatial/1.1.0/segments/${n}.json`)];
NET_ALLOW.push(...GEO_ALLOW);
INFRA_ALLOW.push(...NET_ALLOW);
ALLOW.push(...INFRA_ALLOW.filter((p, i, a) => a.indexOf(p) === i && !ALLOW.includes(p)));

const sha = (file) => createHash("sha256").update(readFileSync(file)).digest("hex");

function sync(src) {
  if (!src) throw new Error("usage: sync /path/to/RailwayAssets");
  const head = execFileSync("git", ["-C", src, "rev-parse", "HEAD"]).toString().trim();
  if (head !== PIN.commit) throw new Error(`checkout is at ${head}, expected pinned ${PIN.commit}`);
  const files = {};
  for (const rel of ALLOW) {
    const from = path.join(src, rel), to = path.join(OUT, rel);
    if (!existsSync(from)) throw new Error(`missing in RailwayAssets@${PIN.commit.slice(0, 7)}: ${rel}`);
    mkdirSync(path.dirname(to), { recursive: true });
    copyFileSync(from, to);
    files[rel] = { sha256: sha(from), bytes: statSync(from).size };
  }
  writeFileSync(MANIFEST, JSON.stringify({ schema: "transitops.railops-vendor/1", pin: PIN, files }, null, 1) + "\n");
  const total = Object.values(files).reduce((a, f) => a + f.bytes, 0);
  console.log(`vendored ${ALLOW.length} files (${(total / 1e6).toFixed(1)} MB) from RailwayAssets@${PIN.commit.slice(0, 7)}`);
}

function check() {
  const m = JSON.parse(readFileSync(MANIFEST, "utf8"));
  if (m.pin.commit !== PIN.commit) throw new Error(`manifest pin ${m.pin.commit} != script pin ${PIN.commit}`);
  let bad = 0;
  for (const [rel, f] of Object.entries(m.files)) {
    const p = path.join(OUT, rel);
    if (!existsSync(p) || sha(p) !== f.sha256) { console.error("MISMATCH", rel); bad++; }
  }
  const extra = ALLOW.filter((r) => !(r in m.files));
  if (extra.length) { console.error("not in manifest:", extra.join(", ")); bad++; }
  if (bad) process.exit(1);
  console.log(`railops vendor OK: ${Object.keys(m.files).length} files match RailwayAssets@${PIN.commit.slice(0, 7)}`);
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const [cmd, arg] = process.argv.slice(2);
  if (cmd === "sync") sync(arg); else if (cmd === "check") check(); else { console.error("sync <checkout> | check"); process.exit(2); }
}

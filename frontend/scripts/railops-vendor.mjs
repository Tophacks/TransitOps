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
  branch: "claude/v0.1-engineering-foundation",
  commit: "673e5bf62fa616a38ee73d2dbda186701a39c230",
  // corridor-ottawa is already merged into this branch (b9f45cf); the other branches (stations-gta, go-rolling-stock,
  // physics-advanced, turnouts-signalling, stations-ottawa) are not needed for the Brockville - Ottawa corridor and are not pinned.
  // Pin history: 0266b58 (Ottawa only) -> 673e5bf (whole Brockville - Smiths Falls - Ottawa corridor, lineside train control).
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

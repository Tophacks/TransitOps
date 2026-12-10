// Loader for the vendored RailwayAssets browser modules (public/railops/ra/**, byte-identical to the pinned revision).
// The simulation takes the loaded modules as an argument, so the same code runs in the browser (fetch + native import)
// and under node (file reads), and nothing here ever modifies a RailwayAssets file.
export const RA_BASE = "/railops/ra";

const MODULES = ["track", "platform", "train_position", "doors", "profile", "physics_l1", "passengers", "station"];
const JSON_FILES = {
  ott: "corridor/data/transitops/OTT.routes.json",
  nav: "passengers/data/stations/corridor.OTT.nav.json",
  pparams: "passengers/data/params.json",
  consist: "viewer/data/via-rail.venture-standard-6.json",
  positioning: "viewer/data/via-rail.venture-standard-6.positioning.json",
  goConsist: "viewer/data/go-transit.mp40-bilevel-10.json",
  goPositioning: "viewer/data/go-transit.mp40-bilevel-10.positioning.json",
  coachMeta: "assets/vehicles/via-rail.siemens-venture-coach/metadata.json",
  cabMeta: "assets/vehicles/via-rail.siemens-venture-cab-car/metadata.json",
  locoMeta: "assets/vehicles/via-rail.siemens-scv42/metadata.json",
  coachSpec: "specifications/vehicles/via-rail.siemens-venture-coach.json",
};

/** @param {{ readText: (rel:string)=>Promise<string>, importModule: (rel:string)=>Promise<any> }} io */
export async function loadRA(io) {
  const out = { modules: {}, data: {} };
  await Promise.all([
    ...MODULES.map(async (m) => { out.modules[m] = await io.importModule(`viewer/js/${m}.js`); }),
    ...Object.entries(JSON_FILES).map(async ([k, rel]) => { out.data[k] = JSON.parse(await io.readText(rel)); }),
  ]);
  return out;
}

export function browserIO(base = RA_BASE) {
  return {
    readText: async (rel) => { const r = await fetch(`${base}/${rel}`); if (!r.ok) throw new Error(`${rel}: HTTP ${r.status}`); return r.text(); },
    importModule: (rel) => import(/* webpackIgnore: true */ `${base}/${rel}`),
  };
}

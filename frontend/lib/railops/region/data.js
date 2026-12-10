// Loads the vendored RailwayAssets corridor exports (public/railops/ra/**, byte-identical to the pinned revision) for the
// Brockville - Smiths Falls - Ottawa line. Pure data: no simulation, no rendering. Works in the browser and under node (same `io`
// objects as ra.js). RailwayAssets is read-only: nothing here writes or patches a vendored file.
export const CORRIDOR_FILES = {
  geometry: "corridor_demo/data/geometry.json",
  alignment: "corridor/data/brockville_ottawa.alignment.json",
  blockSignals: "corridor/data/transitops/block_signals.json",
  speeds: "corridor/data/section_speeds.json",
  navSF: "passengers/data/stations/corridor.SF.nav.json",
  navFF: "passengers/data/stations/corridor.FF.nav.json",
  tt0: "corridor/data/timetables/via_2026-12-09.json",
  tt1: "corridor/data/timetables/via_2026-12-12.json",
  tt2: "corridor/data/timetables/via_2026-12-13.json",
};
export const CP_FILES = ["BRK", "L0", "SF", "L1", "L2", "FF"];     // OTT comes with the base RA data

/** @param io {{readText}} @param RA the object from loadRA (provides RA.data.ott) */
export async function loadCorridorData(io, RA) {
  const out = { cps: { OTT: RA.data.ott } };
  await Promise.all([
    ...Object.entries(CORRIDOR_FILES).map(async ([k, rel]) => { out[k] = JSON.parse(await io.readText(rel)); }),
    ...CP_FILES.map(async (c) => { out.cps[c] = JSON.parse(await io.readText(`corridor/data/transitops/${c}.routes.json`)); }),
  ]);
  // alignment elements are packed [kind, length, k0, k1, s0, x0, y0, h0]
  out.alignmentElements = out.alignment.elements.map(([kind, length, k0, k1, s0, x0, y0, h0]) => ({ kind, length, k0, k1, s0, x0, y0, h0 }));
  out.timetables = [out.tt0, out.tt1, out.tt2];
  return out;
}

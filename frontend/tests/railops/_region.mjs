// Test helper: a RegionWorld over the vendored corridor data.
import { getRA, nodeIO } from "./_ra.mjs";
import { loadCorridorData } from "../../lib/railops/region/data.js";
import { RegionWorld } from "../../lib/railops/region/world.js";
let cache;
export async function makeRegion(o = {}) { const RA = await getRA(); cache ??= await loadCorridorData(nodeIO, RA); return new RegionWorld({ RA, D: cache, ...o }); }
export const runFor = (w, seconds) => { const n = Math.round(seconds / w.dt); for (let i = 0; i < n; i++) w.substep(); };

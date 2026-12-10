// Test helper: a NetWorld (the connected Ottawa - Union - Sarnia network) over the vendored data.
import { getRA, nodeIO } from "./_ra.mjs";
import { loadNetworkData } from "../../lib/railops/network/data.js";
import { NetWorld } from "../../lib/railops/network/world.js";
let cache;
export async function netData() { const RA = await getRA(); cache ??= await loadNetworkData(nodeIO, RA); return { RA, ...cache }; }
export async function makeNet(o = {}) { const { RA, D, N, S, Y } = await netData(); return new NetWorld({ RA, D, N, S, Y, ...o }); }
export const runFor = (w, seconds) => { const n = Math.round(seconds / w.dt); for (let i = 0; i < n; i++) w.substep(); };

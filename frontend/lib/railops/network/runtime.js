// NetRuntime: the one simulation of the unified Ottawa - Toronto Union - Sarnia network, created once per page session (same contract
// as RegionRuntime: the 3D view, panels and navigation are clients of it and can never restart it).
import { loadRA, browserIO } from "../ra.js";
import { RegionRuntime } from "../region/runtime.js";
import { loadNetworkData } from "./data.js";
import { NetWorld } from "./world.js";
import { buildMainLine } from "./places.js";
import { corridorStatus } from "../region/corridors.js";
import { attachJournal, buildWorld, advanceTo, restoreCheckpoint, makeCheckpoint } from "./session.js";

export class NetRuntime extends RegionRuntime {
  constructor(world, RA, D) {
    super(world, RA, D);
    this.focus = { kind: "place", id: "OTT" };
  }
  get corridors() { return corridorStatus(); }
  /** A checkpoint of this simulation (see session.js: actions and clock, never positions). */
  checkpoint(name, view) { return makeCheckpoint(this.world, { name, preset: this.preset ?? null, seed: this.seed ?? 7, view }); }
}
let dataPending = null;
const loadData = (io) => (dataPending ??= (async () => { const RA = await loadRA(io), { D, N, S, Y } = await loadNetworkData(io, RA); return { RA, D, N, S, Y }; })());
const wrapRuntime = (world, data, extra = {}) => { const rt = new NetRuntime(world, data.RA, world.D); Object.assign(rt, { preset: null, seed: 7 }, extra); if (typeof window !== "undefined") window.__railopsRuntime = rt; return rt; };
/** A NEW simulation (the previous runtime object stays valid for whoever still holds it): a ready-to-play scenario or a restored checkpoint.
 *  Fast-forwards headlessly to the scenario's start clock, reporting progress; a refused checkpoint returns { ok: false, reason } and creates nothing. */
export async function createNetRuntime(io = browserIO(), { preset = null, checkpoint = null, onProgress = null } = {}) {
  const data = await loadData(io);
  if (checkpoint) {
    const r = await restoreCheckpoint(data, checkpoint, { onProgress }); if (!r.ok) return r;
    return { ok: true, rt: wrapRuntime(r.world, data, { preset: r.checkpoint.preset, seed: r.checkpoint.seed }), checkpoint: r.checkpoint };
  }
  const { world, setup } = buildWorld(data, preset);
  await advanceTo(world, setup?.startT ?? 0, { onProgress });
  return { ok: true, rt: wrapRuntime(world, data, { preset }), setup };
}
let pending = null;
export function getNetRuntime(io = browserIO()) {
  if (typeof window !== "undefined" && window.__railopsRuntime) return Promise.resolve(window.__railopsRuntime);
  pending ??= (async () => {
    const RA = await loadRA(io), { D, N, S, Y } = await loadNetworkData(io, RA);
    const world = new NetWorld({ RA, D, N, S, Y });
    // the network-wide Ottawa - Sarnia axis lives beside the corridor alignment; `net.main` stays the fitted alignment the
    // Ottawa - Brockville graph was built on (overwriting it used to relocate every corridor section and block window)
    world.net.line = buildMainLine(world.net, world.order, world.cps);
    attachJournal(world);
    world.assignShunters();       // policy: a candidate shunter at every GO yard that can host the work (see shuntops.js); GO consists for extra service are then built by shunting
    const rt = new NetRuntime(world, RA, world.D);
    if (typeof window !== "undefined") window.__railopsRuntime = rt;
    return rt;
  })();
  return pending;
}

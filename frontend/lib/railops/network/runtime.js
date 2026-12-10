// NetRuntime: the one simulation of the unified Ottawa - Toronto Union - Sarnia network, created once per page session (same contract
// as RegionRuntime: the 3D view, panels and navigation are clients of it and can never restart it).
import { loadRA, browserIO } from "../ra.js";
import { RegionRuntime } from "../region/runtime.js";
import { loadNetworkData } from "./data.js";
import { NetWorld } from "./world.js";
import { buildMainLine } from "./places.js";
import { corridorStatus } from "../region/corridors.js";

export class NetRuntime extends RegionRuntime {
  constructor(world, RA, D) {
    super(world, RA, D);
    this.focus = { kind: "place", id: "OTT" };
  }
  get corridors() { return corridorStatus(); }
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
    world.assignShunters();       // policy: a candidate shunter at every GO yard that can host the work (see shuntops.js); GO consists for extra service are then built by shunting
    const rt = new NetRuntime(world, RA, world.D);
    if (typeof window !== "undefined") window.__railopsRuntime = rt;
    return rt;
  })();
  return pending;
}

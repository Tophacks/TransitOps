// Saving and resuming a corridor run. The whole simulation state is plain JSON (see CorridorSim.snapshot), so a run survives a page
// reload, a browser restart, or an export / import. Storage is injected (window.localStorage in the browser, a Map-like in tests).
import { CorridorSim, SCHEMA } from "./sim.js";
import { corridorHash } from "./corridor.js";

export const KEY = "railops.network.v1";

export function serialize(sim) { return JSON.stringify({ format: "railops-network-run", v: SCHEMA, savedAt: Date.now(), clock: sim.clock(), corridor: corridorHash(sim.C), state: sim.snapshot() }); }

/** @returns {CorridorSim|null} null when nothing usable is stored (missing, other schema, or a different corridor) */
export function deserialize(C, text) {
  let o; try { o = JSON.parse(text); } catch { return null; }
  if (!o || o.format !== "railops-network-run" || o.v !== SCHEMA || o.corridor !== corridorHash(C) || !o.state) return null;
  return CorridorSim.restore(C, o.state);
}
export function save(storage, sim) { storage.setItem(KEY, serialize(sim)); }
export function load(storage, C) { const t = storage.getItem(KEY); return t ? deserialize(C, t) : null; }
export function clear(storage) { storage.removeItem(KEY); }

/** Resume the stored run, or start a new one. */
export function openRun(storage, C, create = {}) {
  const sim = storage ? load(storage, C) : null;
  return { sim: sim ?? CorridorSim.create(C, create), resumed: !!sim };
}

// RegionRuntime: the one simulation, created once per page session and outliving every view. The 3D view, the contextual panels and
// the navigation controls are clients of this object; none of them can restart it. `uid` and the monotonic clock let tests (and the
// e2e run) prove that changing location never recreated the simulation, its vehicles or its clock.
import { loadRA, browserIO } from "../ra.js";
import { loadCorridorData } from "./data.js";
import { RegionWorld } from "./world.js";
import { listPlaces } from "./places.js";
import { InProcessVehicleState, OperationalCommands } from "./interfaces.js";
import { corridorStatus } from "./corridors.js";
import { fmtClock } from "./services.js";

/** Most simulated time (s) the runtime will owe the view: beyond this, a slow machine runs the simulation slower instead of catching up. */
export const MAX_BACKLOG_S = 60;

export class RegionRuntime {
  constructor(world, RA, D) {
    this.world = world; this.RA = RA; this.D = D;
    this.uid = `rt-${Math.random().toString(36).slice(2, 8)}`; this.createdAt = Date.now();
    this.vehicles = new InProcessVehicleState(world); this.commands = new OperationalCommands(world);
    this.places = world.placesFn ? world.placesFn() : listPlaces(world);
    this.focus = { kind: "place", id: "OTT" };            // what the view is centred on: view state only, never simulation state
    this.locationChanges = 0; this._sec = 0;
    this.health = { simErrors: 0, lastSimError: null, droppedSimSeconds: 0, budgetHits: 0, effectiveScale: 1, stepMs: 0 };
    world.on(() => {});
  }
  get clock() { return fmtClock(this.world.t); }
  get corridors() { return corridorStatus(); }
  /** Advance the simulation by real seconds (the view's frame loop calls this; it is the only place time passes). */
  //   budgetMs: wall-clock limit for simulation work in this call, so a high time scale cannot stall the frame loop. Unfinished work
  //   stays in the accumulator (the simulation runs slower than asked rather than freezing the picture); the backlog is capped at
  //   MAX_BACKLOG_S simulated seconds so it never spirals, and what is dropped is counted, never hidden. `health.effectiveScale` is the
  //   speed actually achieved. A substep that throws is counted and reported; it does not stop time or the renderer.
  step(dt, { budgetMs = Infinity } = {}) {
    const w = this.world, t0 = w.t, start = performance.now(), H = this.health;
    w.acc += dt * w.scale;
    const cap = MAX_BACKLOG_S; if (w.acc > cap) { H.droppedSimSeconds += w.acc - cap; w.acc = cap; }
    while (w.acc >= w.dt - 1e-9) {
      w.acc -= w.dt;
      try { w.substep(); } catch (e) { H.simErrors++; H.lastSimError = { t: w.t, message: String(e?.message ?? e).slice(0, 200) }; if (H.simErrors <= 3 || H.simErrors % 500 === 0) console.error("RailOps simulation substep failed", e); }
      if (performance.now() - start > budgetMs) { H.budgetHits++; break; }
    }
    const adv = w.t - t0; H.stepMs = performance.now() - start; if (dt > 0) H.effectiveScale = H.effectiveScale * 0.95 + (adv / dt) * 0.05;
    this._sec += adv; while (this._sec >= 1) { this._sec -= 1; this.vehicles.tick(); }
  }
  setFocus(kind, id) { this.focus = { kind, id }; this.locationChanges++; }
  trainSummary() {
    return [...this.world.trains.values()].filter((t) => t.phase !== "gone").map((t) => ({ id: t.id, label: t.label, stage: t.stage, kmh: Math.round(t.speedKmh()), pax: t.pax ?? 0, place: (() => { try { const [, st] = this.world._frontEdge(t); return this.world.placeNameAt(st[0]); } catch { return null; } })(), dest: t.trip?.dest ?? null }));
  }
}
let pending = null;
/** Creates the runtime once; later calls (a remounted component, another view) get the SAME object. */
export function getRegionRuntime(io = browserIO()) {
  if (typeof window !== "undefined" && window.__railopsRuntime) return Promise.resolve(window.__railopsRuntime);
  pending ??= (async () => {
    const RA = await loadRA(io), D = await loadCorridorData(io, RA);
    const rt = new RegionRuntime(new RegionWorld({ RA, D }), RA, D);
    if (typeof window !== "undefined") window.__railopsRuntime = rt;
    return rt;
  })();
  return pending;
}

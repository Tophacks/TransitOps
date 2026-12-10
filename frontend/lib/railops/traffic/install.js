// Attach / detach the autonomous controller to a world. The reactive dispatcher stays in place underneath: every hook calls the original first
// and only ADDS restrictions or choices; `setController("reactive")` removes the hooks. Safety is untouched: the interlocking is not wrapped.
import { TrafficManager, CONTROLLER_VERSION } from "./manager.js";
import { StationController } from "./station.js";

export function installTraffic(world, opts = {}) {
  if (world.tm) return world.tm;
  const rec = opts.recorder ?? world.recorder ?? null, tm = new TrafficManager(world, { ...opts, recorder: rec }); world.tm = tm; world.controller = "autonomous";
  const station = opts.station === true ? new StationController(world, { recorder: rec }) : null; const _unused = null && new StationController(world, { recorder: rec }); world.station = station;
  const orig = { _planLeg: world._planLeg, _onArrive: world._onArrive, dispatch: world.dispatch, extraRouteCheck: world.extraRouteCheck, _disposition: world._disposition, _stopWant: world._stopWant };
  world._tmOrig = orig;
  world.dispatch = function () { station?.tick(); tm.tick(); return orig.dispatch.call(this); };
  if (station) {
    world._planLeg = function (tr) { if (tr._tmReturn && tr.want?.purpose === "stop") return tr.want; return orig._planLeg.call(this, tr); };
    world._onArrive = function (tr, goal) { const r = orig._onArrive.call(this, tr, goal); station.onArrive(tr, goal); return r; };
  }
  world.extraRouteCheck = function (tr, path) {
    const r = orig.extraRouteCheck.call(this, tr, path); if (r) return r;
    const seen = new Set();
    for (const [e, d] of path) { const sid = this.stretchOf?.[e]; if (!sid || seen.has(sid)) continue; seen.add(sid); const why = tm.admit(tr, sid, d); if (why) return why; }
    return null;
  };
  if (opts.dispositionHook === true) world._disposition = function (tr, info, d) {
    const r = orig._disposition.call(this, tr, info, d);
    if (r.kind !== "pass" || /^terminal/.test(info.kind ?? "")) return r;      // never park a train on a dead-end terminal track: it cannot get out again
    const st = this._stretchAfter?.(info.id, d); if (!st) return r;
    if (tm.admit(tr, st.id, d, { peek: true })) { const w = this._holdWant(tr, info, d) ?? (this.holdOnMain ? this._holdWant(tr, info, d, true) : null); if (w) { tm.stats.holds++; return { kind: "hold", want: w }; } }
    return r;
  };
  return tm;
}
export function removeTraffic(world) {
  if (!world.tm) return; const o = world._tmOrig; for (const k of Object.keys(o)) world[k] = o[k]; delete world._tmOrig; delete world.tm; delete world.station; world.controller = "reactive";
}
export { CONTROLLER_VERSION };
/** Switch between the reactive dispatcher (default, unchanged behaviour) and the autonomous traffic manager. Safe at any time: only hooks change. */
export function setController(world, mode, opts = {}) {
  if (mode === "autonomous") return installTraffic(world, opts);
  if (mode === "reactive") { removeTraffic(world); return null; }
  throw new Error(`unknown controller ${mode}`);
}

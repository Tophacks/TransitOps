// Automatic driver model (TEMPORARY ABSTRACTION, UR-12): turns speed limits, a stopping target and a movement
// authority into throttle / brake commands for the *upstream* physics. It contains no vehicle dynamics: the only
// vehicle numbers it uses (service deceleration and brake lag) are MEASURED from the upstream physics by
// `calibrateBraking`, so a RailwayAssets upgrade changes them automatically.
import type { ControlInput, UpstreamBundle } from "../upstream/adapter.ts";
import type { Dir } from "../core/types.ts";

export interface BrakingCalibration {
  /** Mean full-service deceleration between 25 and 5 m/s [m/s2], measured on upstream physics (dry, level). */
  aServiceMax: number;
  /** Equivalent dead time [s]: (stopping distance - v0^2/(2 a)) / v0. Covers brake propagation, apply lag and DB fade. */
  tLag: number;
  v0: number;
}

export function calibrateBraking(bundle: UpstreamBundle, v0 = 30): BrakingCalibration {
  const p = bundle.createPhysics({ dtS: 0.05, v0 });
  p.setControls({ throttle: 0, brake: 1, dynamicBrake: 1 });
  let s25: number | null = null, s5: number | null = null;
  const s0 = p.positionM;
  let guard = 0;
  while (p.velocityMps > 0.02 && guard++ < 200000) {
    p.step();
    if (s25 === null && p.velocityMps <= 25) s25 = p.positionM;
    if (s5 === null && p.velocityMps <= 5) s5 = p.positionM;
  }
  if (s25 === null || s5 === null || s5 <= s25) throw new Error("braking calibration failed");
  const aServiceMax = (25 * 25 - 5 * 5) / (2 * (s5 - s25));
  const dTotal = p.positionM - s0;
  const tLag = Math.max(0, (dTotal - (v0 * v0) / (2 * aServiceMax)) / v0);
  return { aServiceMax, tLag, v0 };
}

export interface DriverTuning {
  /** Planned deceleration as a fraction of the measured service maximum (headroom for control). */
  planFraction: number;
  /** Stop this far short of a movement-authority limit [m]. */
  authorityMarginM: number;
  /** Look-ahead horizon for speed restrictions [m]. */
  horizonM: number;
}
export const DEFAULT_TUNING: DriverTuning = { planFraction: 0.8, authorityMarginM: 30, horizonM: 8000 };

export interface DriverInput {
  v: number;                       // current speed [m/s]
  vCap: number;                    // lowest limit over the span of the train (line/TSR/consist max) [m/s]
  restrictions: { d: number; limit: number }[]; // lower limits ahead (distance to entry, limit)
  stopDist: number | null;         // distance to the stopping mark (can be negative once passed), or null
  authorityDist: number | null;    // distance to the end of movement authority, or null if unlimited
  forceStop: boolean;              // failure / hold: stop as soon as possible
  holdBrake: boolean;              // at standstill, keep brakes applied
}

export interface DriverOutput extends ControlInput {
  vEnvelope: number;               // allowed speed now [m/s]
  braking: boolean;
  binding: "limit" | "restriction" | "stop" | "authority" | "none";
}

/** Pure function: deterministic given the inputs. */
export function drive(inp: DriverInput, cal: BrakingCalibration, tune: DriverTuning = DEFAULT_TUNING): DriverOutput {
  const { v } = inp;
  const aPlan = cal.aServiceMax * tune.planFraction;
  let vEnv = inp.vCap;
  let binding: DriverOutput["binding"] = "limit";
  let aReq = 0;

  const constrain = (cv: number, d: number, kind: DriverOutput["binding"]) => {
    const dEff = d - v * cal.tLag;
    const allowed = dEff <= 0 ? cv : Math.sqrt(cv * cv + 2 * aPlan * dEff);
    if (allowed < vEnv) { vEnv = allowed; binding = kind; }
    if (v > cv) {
      if (dEff <= 0.5) aReq = Math.max(aReq, cal.aServiceMax);
      else {
        const aKin = (v * v - cv * cv) / (2 * dEff);
        if (aKin >= 0.6 * aPlan) aReq = Math.max(aReq, aKin);
      }
    }
  };
  for (const r of inp.restrictions) constrain(r.limit, r.d, "restriction");
  if (inp.stopDist !== null) constrain(0, Math.max(inp.stopDist, 0), "stop");
  if (inp.authorityDist !== null) constrain(0, Math.max(inp.authorityDist - tune.authorityMarginM, 0), "authority");
  if (inp.forceStop) { vEnv = 0; binding = "stop"; aReq = Math.max(aReq, cal.aServiceMax * 0.9); }

  // Following an envelope that drops (e.g. a lower limit entered): brake softly towards it.
  if (v > vEnv + 0.3) aReq = Math.max(aReq, Math.min(cal.aServiceMax, (v - vEnv) / 3));

  let throttle = 0, brake = 0;
  if (inp.holdBrake && v < 0.2) brake = 1;
  else if (aReq > 0) brake = Math.min(1, aReq / cal.aServiceMax);
  else if (v < vEnv - 0.6) throttle = Math.min(1, Math.max(0.15, (vEnv - v) / 4));
  const braking = brake > 0;
  return { throttle, brake, dynamicBrake: brake, vEnvelope: vEnv, braking, binding };
}

export function dirSign(d: Dir): number { return d; }

// TransitOps-owned type shim for the VERBATIM upstream module ./physics_l1.js (RailwayAssets browser L1 port).
// Not part of the upstream import. It describes only the surface the RailOps adapter uses; the compatibility
// tests (tests/railops-upstream-compat.test.mjs) fail if the runtime surface drifts from this declaration.
export const G: number;

export interface LabVehicle {
  label: string; spec: string; reversed: boolean;
  mass: number; meq: number; length: number; centre: number;
  davis_a: number; davis_b: number; c_lead: number; c_trailing: number;
  braked_N: number; emergency_force: number; tau_apply: number; tau_release: number;
  holding_force: number; brake_distance: number;
}
export interface LabUnit {
  index: number; rated_power: number; te_max: number; eta_trans: number; aux_power: number; hep_demand: number;
  tau_engine: number; bsfc: number; idle_fuel_rate: number; db_force_max: number; db_power_max: number;
  db_fade_speed: number; max_speed: number; driven_N: number;
}
export interface LabConsist {
  schema: string; consist_id: string; name: string; generated_by: string;
  vehicles: LabVehicle[]; units: LabUnit[];
  brake_system: { propagation_speed: number; initial_delay: number; service_ratio: number };
  adhesion: { utilisation: number; conditions: Record<string, number> };
  length: number; mass: number;
}
export type RailCondition = "dry" | "wet" | "snow" | "ice" | "leaves" | "contaminated" | "sanded_wet";
export interface L1Options { gradient?: number; rail?: RailCondition; dt?: number; v0?: number; s0?: number }
export interface L1Energy {
  traction: number; dynamic_brake: number; friction_brake: number; mechanical_resistance: number; aero_resistance: number;
  curve_resistance: number; gravity: number; external: number; engine: number; fuel_mass: number;
  db_to_hotel: number; db_to_grids: number; hotel: number;
}
export interface L1Forces {
  traction: number; traction_demand: number; adhesion_limit: number; dynamic_brake: number; friction_brake: number;
  mechanical: number; aero: number; curve: number; gravity: number; engine_power: number; fuel_rate: number;
  slip: boolean; slide: boolean; active: number; resistive: number;
}
export class TrainL1JS {
  constructor(data: LabConsist, opts?: L1Options);
  readonly position: number;
  readonly velocity: number;
  t: number;
  dt: number;
  gradient: number;
  rail: RailCondition;
  acc: number;
  odometer: number;
  last: L1Forces | null;
  energy(): L1Energy;
  setThrottle(x: number): void;
  setReverser(d: number): void;
  setBrake(x: number): void;
  emergency(on?: boolean): void;
  setDynamicBrake(x: number): void;
  step(): this;
}

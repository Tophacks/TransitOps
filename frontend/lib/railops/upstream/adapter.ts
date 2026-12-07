// RailwayAssets integration adapter.
//
// This is the ONLY module in RailOps that touches upstream code. Everything else talks to the TrainPhysics
// port below, so a RailwayAssets upgrade changes (at most) this file plus the vendored import
// (tools/railwayassets/sync.mjs). Upstream is consumed verbatim: the physics integrator, the force laws and the
// braking/traction models are NOT re-implemented anywhere in TransitOps.
//
// Data (JSON) is injected, not imported, so the same adapter runs in the browser (bundler JSON imports,
// see ./browserBundle.ts) and in Node tests (fs reads of the same pinned files).
import type { TrainL1JS, LabConsist, LabVehicle, RailCondition } from "../../../vendor/railwayassets/physics_l1.js";

/** The upstream physics module, injected so `tools/railwayassets/sync.mjs evaluate` can run the very same adapter against a candidate version. */
export interface PhysicsModule { TrainL1JS: new (data: LabConsist, opts?: { gradient?: number; rail?: RailCondition; dt?: number; v0?: number; s0?: number }) => TrainL1JS }

/** Diesel density used by upstream (physics/core/constants.py DIESEL_DENSITY = 835 kg/m3) to turn fuel mass into litres. */
export const UPSTREAM_DIESEL_DENSITY_KG_PER_M3 = 835;

export interface UpstreamLock {
  upstream: { repository: string; version: string | null; commit: string; commit_date: string; subject: string; licence: string };
  synced_at: string;
  files: { src: string; dest: string; role: string; sha256: string; bytes: number }[];
}

export interface ControlInput { throttle: number; brake: number; dynamicBrake: number }

export interface TrainEnergy {
  fuelKg: number; fuelL: number;
  tractionJ: number; dynamicBrakeJ: number; frictionBrakeJ: number; engineShaftJ: number; hotelJ: number;
}

export interface VehicleLayout { label: string; spec: string; centreM: number; lengthM: number; reversed: boolean; kind: "locomotive" | "coach" | "cab_car" }

/** The physics surface RailOps depends on. Owned by TransitOps; implemented over upstream by UpstreamTrainPhysics. */
export interface TrainPhysics {
  readonly lengthM: number;
  readonly massKg: number;
  readonly maxSpeedMps: number;
  readonly vehicles: VehicleLayout[];
  /** Distance travelled by the front coupler face of vehicle 0 since the run started [m]. */
  readonly positionM: number;
  readonly velocityMps: number;
  readonly accelerationMps2: number;
  readonly timeS: number;
  readonly dtS: number;
  setControls(c: ControlInput): void;
  setGradient(g: number): void;
  emergencyStop(on: boolean): void;
  step(): void;
  energy(): TrainEnergy;
  tractionForceN(): number;
  brakeForceN(): number;
  slipping(): boolean;
}

export interface PhysicsOptions { dtS?: number; rail?: RailCondition; gradient?: number; v0?: number }

export interface UpstreamBundle {
  lock: UpstreamLock;
  consist: LabConsist;
  consistId: string;
  /** vehicle spec id -> asset metadata (sockets, wheelset radius, dimensions, status) */
  metadata: Record<string, any>;
  tracks: any;
  finishes: any;
  liveries: Record<string, any>;
  createPhysics(opts?: PhysicsOptions): TrainPhysics;
}

function vehicleKind(spec: string): VehicleLayout["kind"] {
  if (spec.includes("scv42")) return "locomotive";
  if (spec.includes("cab-car")) return "cab_car";
  return "coach";
}

class UpstreamTrainPhysics implements TrainPhysics {
  private readonly sim: TrainL1JS;
  readonly vehicles: VehicleLayout[];
  readonly lengthM: number;
  readonly massKg: number;
  readonly maxSpeedMps: number;
  constructor(mod: PhysicsModule, data: LabConsist, opts: PhysicsOptions) {
    this.sim = new mod.TrainL1JS(data, { gradient: opts.gradient ?? 0, rail: opts.rail ?? "dry", dt: opts.dtS ?? 0.1, v0: opts.v0 ?? 0 });
    this.sim.setReverser(1);
    this.vehicles = data.vehicles.map((v: LabVehicle) => ({
      label: v.label, spec: v.spec, centreM: v.centre, lengthM: v.length, reversed: v.reversed, kind: vehicleKind(v.spec),
    }));
    this.lengthM = data.length;
    this.massKg = data.mass;
    this.maxSpeedMps = Math.min(...data.units.map((u) => u.max_speed));
  }
  get positionM() { return this.sim.position; }
  get velocityMps() { return this.sim.velocity; }
  get accelerationMps2() { return this.sim.acc; }
  get timeS() { return this.sim.t; }
  get dtS() { return this.sim.dt; }
  setControls(c: ControlInput) {
    this.sim.setThrottle(c.throttle);
    this.sim.setBrake(c.brake);
    this.sim.setDynamicBrake(c.dynamicBrake);
  }
  setGradient(g: number) { this.sim.gradient = g; }
  emergencyStop(on: boolean) { this.sim.emergency(on); }
  step() { this.sim.step(); }
  energy(): TrainEnergy {
    const e = this.sim.energy();
    return {
      fuelKg: e.fuel_mass, fuelL: (e.fuel_mass / UPSTREAM_DIESEL_DENSITY_KG_PER_M3) * 1000,
      tractionJ: e.traction, dynamicBrakeJ: e.dynamic_brake, frictionBrakeJ: e.friction_brake, engineShaftJ: e.engine, hotelJ: e.hotel,
    };
  }
  tractionForceN() { return this.sim.last?.traction ?? 0; }
  brakeForceN() { return (this.sim.last?.friction_brake ?? 0) + (this.sim.last?.dynamic_brake ?? 0); }
  slipping() { return Boolean(this.sim.last?.slip); }
}

export interface UpstreamFiles {
  physicsModule: PhysicsModule;
  lock: UpstreamLock;
  consist: LabConsist;
  metadata: Record<string, any>;
  tracks: any;
  finishes: any;
  liveries: Record<string, any>;
}

/** Validates the injected upstream data against the contract this adapter relies on, then builds the bundle. */
export function createUpstreamBundle(files: UpstreamFiles): UpstreamBundle {
  const { consist } = files;
  if (!String(consist.schema).startsWith("railwayassets.lab-consist/0."))
    throw new Error(`Unsupported RailwayAssets lab-consist schema ${consist.schema}`);
  if (!consist.vehicles?.length || !consist.units?.length) throw new Error("lab-consist has no vehicles or powered units");
  for (const v of consist.vehicles) {
    if (!(v.length > 0) || !(v.mass > 0) || !Number.isFinite(v.centre)) throw new Error(`lab-consist vehicle ${v.label} has invalid geometry/mass`);
    if (!files.metadata[v.spec]) throw new Error(`no asset metadata imported for ${v.spec}`);
  }
  return {
    ...files,
    consistId: consist.consist_id,
    createPhysics: (opts: PhysicsOptions = {}) => new UpstreamTrainPhysics(files.physicsModule, consist, opts),
  };
}

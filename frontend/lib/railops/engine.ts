// RailOps simulation engine.
//
// Deterministic fixed-step simulation of a railway corridor. Train motion is delegated to the upstream physics
// through the TrainPhysics port; everything else (timetable, dispatch, block reservations, platforms, dwell,
// delay propagation, analytics) is TransitOps logic and is operator-agnostic: it only reads a Scenario.
//
// Determinism: no wall-clock, no Math.random, fixed dt, trains processed in a stable order. The same scenario,
// upstream version and command sequence always reproduce the same run (tested).
import type { BlockDef, PlatformServiceDef,
  DispatchCommand, Dir, EventLogEntry, Scenario, ScenarioEvent, ServiceDef, StopTime, TrainState, TrainsetDef,
} from "./core/types.ts";
import type { PhysicsOptions, TrainPhysics, UpstreamBundle } from "./upstream/adapter.ts";
import { Network } from "./model/network.ts";
import { BlockSystem } from "./model/signalling.ts";
import { calibrateBraking, drive, DEFAULT_TUNING, type BrakingCalibration, type DriverOutput } from "./model/driver.ts";
import { Demand, boardAndAlight, onboardTotal, type Onboard, type PaxAssumptions } from "./model/passengers.ts";

export interface EngineOptions {
  /** Physics step [s]. Upstream recommends 0.1 s for operations. */
  dtS?: number;
  physics?: Pick<PhysicsOptions, "rail">;
  /** Seconds before scheduled departure that boarding opens at an origin station (ASSUMED). */
  boardingWindowS?: number;
  /** Minimum turnaround at a terminal between arrival and the next departure (ASSUMED). */
  minTurnaroundS?: number;
  /** Pre-measured braking calibration (otherwise measured on the upstream physics at construction). */
  calibration?: BrakingCalibration;
  /** Record a trace sample every N seconds for the time-distance diagram. */
  traceEveryS?: number;
}

export interface StopRecord {
  serviceId: string; trainsetId: string; stationId: string; platformId: string | null;
  schedArr: number | null; actArr: number | null; schedDep: number | null; actDep: number | null;
  alight: number; board: number; limiter: string | null; overrunM: number;
}
export interface RunRecord {
  serviceId: string; trainsetId: string; startT: number; endT: number | null; distanceM: number;
  fuelL: number; fuelKg: number; tractionMJ: number; dynamicBrakeMJ: number; frictionBrakeMJ: number; hotelMJ: number;
}
export interface HoldRecord { trainId: string; blockId: string; by: string | undefined; reason: string; from: number; to: number | null }
export interface TracePoint { t: number; s: number; v: number }

interface Train {
  id: string;                        // trainset id
  set: TrainsetDef;
  services: ServiceDef[];
  runIdx: number;
  /** Times the consist has reversed (push-pull): even = locomotive leading. */
  reversals: number;
  svc: ServiceDef;
  dir: Dir;
  physics: TrainPhysics;
  originS: number;                   // chainage of the front coupler face at the start of this run
  state: TrainState;
  stopIdx: number;                   // index in svc.stops of the station we are at (or last served)
  /** Terminal arrival: doors stay open for alighting until this time (the next service is already staged). */
  alightEndsAt: number; alightStationId: string | null;
  availAt: number;                   // earliest time the train may start boarding at the origin (turnaround)
  boardedAt: number | null;
  dwellNeededS: number;
  arrivedAt: number | null;
  manualHold: boolean;
  delayInjectedS: number;            // extra delay on the departure from the current stop
  failedUntil: number;
  priority: number;
  onboard: Onboard;
  platformOverride: Map<string, string>;
  authorityEnd: number | null;       // chainage where movement authority ends, null = unrestricted to the stop mark
  waitReason: string | null;
  waitSince: number | null;
  waitLogKey: string | null;
  lastDrive: DriverOutput | null;
  runFuelL0: number;
}

export interface TrainSnapshot {
  id: string; serviceId: string; label: string; dir: Dir; state: TrainState;
  noseS: number; tailS: number; speedMps: number; accelMps2: number;
  lat: number; lon: number; bearing: number;
  stopIdx: number; nextStationId: string | null; atStationId: string | null; platformId: string | null;
  /** Platform this train is routed to at its next station: held platform if reserved, else dispatcher override, else the timetable plan. */
  platformNext: string | null;
  /** True when the platform for the next station can no longer be changed (route set). */
  platformLocked: boolean;
  /** Which end leads: the consist reverses at each terminal turnaround, so after an odd number of runs the cab car leads (push-pull). */
  locoLeading: boolean;
  /** Where each passenger door stands (chainage) when the train is stopped at its current or next platform; car = vehicle index. */
  doorStops: { car: number; s: number }[];
  /** Passenger doors open: stopped at the platform mark with boarding/alighting in progress (ASSUMED open/close lead times). */
  doorsOpen: boolean;
  delayS: number | null; priority: number; holdReason: string | null; manualHold: boolean;
  onboard: number; seats: number;
  vEnvelopeMps: number | null; binding: string | null; throttle: number; brake: number;
  tractionKN: number; brakeKN: number;
  fuelL: number; distanceKm: number; lengthM: number; massT: number;
}
export interface BlockSnapshot { id: string; s0: number; s1: number; state: "closed" | "occupied" | "reserved" | "free"; trainIds: string[]; kind: string; tracks: 1 | 2; platforms: { id: string; trainId: string }[] }
export interface ServiceTask {
  id: string; trainId: string; serviceId: string; stationId: string; platformId: string | null;
  kind: PlatformServiceDef["kind"]; label: string; vehicleLabel: string;
  depotS: number; doorS: number; t0: number; t1: number; t2: number; t3: number;
}
export interface ServiceSnapshot {
  id: string; trainId: string; kind: PlatformServiceDef["kind"]; label: string; platformId: string | null; stationId: string;
  /** chainage of the vehicle now, and of the door it serves */
  s: number; doorS: number; phase: "to_train" | "loading" | "returning";
}
export interface EngineSnapshot {
  t: number; clockS: number; trains: TrainSnapshot[]; blocks: BlockSnapshot[]; events: number;
  services: ServiceSnapshot[];
  tsrs: { id: string; s0: number; s1: number; limitMps: number; label: string }[];
}

/** ASSUMED: within this distance of its stopping mark the route into a platform is set and cannot be changed (a train cannot be switched while in the throat). */
export const PLATFORM_ROUTE_LOCK_M = 450;
/** ASSUMED door timing: open this long after boarding/alighting starts, close this long before the earliest departure time. */
export const DOOR_OPEN_DELAY_S = 8, DOOR_CLOSE_LEAD_S = 30;
/** ASSUMED: a service vehicle must have pulled clear of the door this long before the train may depart. */
export const SERVICE_CLEAR_S = 15;
const SERVICE_STOP_TOL_M = 10;       // arrival accepted when the train is stopped within this distance short of its mark (any overrun accepted and logged)

export class RailOpsEngine {
  readonly scenario: Scenario;
  readonly bundle: UpstreamBundle;
  readonly network: Network;
  readonly blocks: BlockSystem;
  readonly cal: BrakingCalibration;
  readonly dt: number;
  readonly opts: Required<Pick<EngineOptions, "boardingWindowS" | "minTurnaroundS" | "traceEveryS">>;
  readonly pax: PaxAssumptions;
  readonly demand: Demand;

  t = 0;
  readonly events: EventLogEntry[] = [];
  readonly stopRecords: StopRecord[] = [];
  readonly runRecords: RunRecord[] = [];
  readonly holdRecords: HoldRecord[] = [];
  readonly trace = new Map<string, TracePoint[]>();
  readonly commandLog: { t: number; cmd: DispatchCommand }[] = [];

  private trains: Train[] = [];
  private readonly pendingSets: TrainsetDef[] = [];
  private readonly entryWaitLogged = new Set<string>();
  /** Trainsets that have left the model (leavesAtEnd). */
  retiredCount = 0;
  private pendingEvents: ScenarioEvent[] = [];
  private pendingUntil: { at: number; fn: () => void }[] = [];
  readonly serviceTasks: ServiceTask[] = [];
  private pendingServiceDelay = new Map<string, number>();
  private openHolds = new Map<string, HoldRecord>();
  private tsrCounter = 0;
  private dispatchCounter = 0;
  private lastTraceT = -1e9;
  private stepCount = 0;
  private readonly controlEvery: number;
  private readonly physOpts: PhysicsOptions;

  constructor(scenario: Scenario, bundle: UpstreamBundle, options: EngineOptions = {}) {
    this.scenario = scenario;
    this.bundle = bundle;
    this.dt = options.dtS ?? 0.1;
    this.controlEvery = Math.max(1, Math.round(1 / this.dt));
    this.opts = {
      boardingWindowS: options.boardingWindowS ?? numAssumption(scenario, "boardingWindowS", 600),
      minTurnaroundS: options.minTurnaroundS ?? numAssumption(scenario, "minTurnaroundS", 900),
      traceEveryS: options.traceEveryS ?? 5,
    };
    this.physOpts = { dtS: this.dt, rail: options.physics?.rail ?? "dry" };
    this.network = new Network(scenario.network);
    this.blocks = new BlockSystem(this.network.blocks, this.network.stations);
    this.cal = options.calibration ?? calibrateBraking(bundle);
    const tr0 = scenario.trainsets[0] ?? scenario.dispatchTemplate;
    if (!tr0) throw new Error("scenario has no trainsets and no dispatch template");
    this.pax = {
      flowPerSecond: numAssumption(scenario, "paxFlowPerSecond", 3),
      fixedDwellS: numAssumption(scenario, "fixedDwellS", 30),
      minDwellS: numAssumption(scenario, "minDwellS", 120),
      seatsPerCar: tr0.seatsPerPassengerCar, passengerCars: tr0.passengerCars,
    };
    this.demand = new Demand(new Map(scenario.network.stations.map((s) => [s.id, s.demandPerHour])));
    this.pendingEvents = [...scenario.events].sort((a, b) => a.at - b.at);
    this.initTrains();
  }

  // ------------------------------------------------------------------------------------------------ setup
  private initTrains() {
    for (const set of this.scenario.trainsets) {
      if (!this.scenario.services.some((s) => s.trainsetId === set.id)) continue;
      if ((set.enterAtS ?? 0) > 0) { this.pendingSets.push(set); continue; }
      const denial = this.spawn(set);
      if (denial) throw new Error(`scenario setup: ${set.id} cannot occupy its origin at t=0 (${denial})`);
    }
    this.pendingSets.sort((a, b) => (a.enterAtS ?? 0) - (b.enterAtS ?? 0) || (a.id < b.id ? -1 : 1));
    this.trains.sort((a, b) => (a.id < b.id ? -1 : 1));
    this.updateOccupancy();
  }

  /** Put a trainset at the origin platform of its first service. Returns a denial reason if the platform is not available. */
  private spawn(set: TrainsetDef): string | null {
    const services = this.scenario.services.filter((s) => s.trainsetId === set.id).sort((a, b) => (a.stops[0].dep ?? 0) - (b.stops[0].dep ?? 0));
    const svc = services[0];
    const physics = this.bundle.createPhysics(this.physOpts);
    const origin = svc.stops[0];
    const noseMark = this.network.stopMark(origin.stationId, svc.dir, physics.lengthM);
    const tr: Train = {
      id: set.id, set, services, runIdx: 0, reversals: 0, svc, dir: svc.dir, physics, originS: noseMark,
      state: "boarding", stopIdx: 0, alightEndsAt: 0, alightStationId: null, availAt: this.t, boardedAt: null, dwellNeededS: 0, arrivedAt: 0,
      manualHold: false, delayInjectedS: this.pendingServiceDelay.get(svc.id) ?? 0, failedUntil: 0, priority: svc.priority,
      onboard: new Map(), platformOverride: new Map(), authorityEnd: null, waitReason: null, waitSince: null, waitLogKey: null,
      lastDrive: null, runFuelL0: 0,
    };
    // The train stands at its origin platform: reserve the station block (and any block it overlaps).
    const lo = Math.min(noseMark, noseMark - svc.dir * physics.lengthM), hi = Math.max(noseMark, noseMark - svc.dir * physics.lengthM);
    const under = this.network.blocks.filter((b) => b.s1 > lo && b.s0 < hi);
    for (const b of under) {
      const denial = this.blocks.canReserve(b, tr.id, tr.dir, b.stationId ? origin.platformId ?? null : null);
      if (denial) return `${b.id}: ${denial.reason}${denial.by ? ` (${denial.by})` : ""}`;
    }
    for (const b of under) this.blocks.reserve(b, tr.id, tr.dir, b.stationId ? origin.platformId ?? null : null);
    this.trains.push(tr);
    if (!this.trace.has(tr.id)) this.trace.set(tr.id, []);
    this.runRecords.push(this.newRunRecord(tr));
    const verb = this.t > 0 ? "enters the model" : "staged";
    this.log("staged", `${svc.label} (${set.name}) ${verb} at ${this.stationName(origin.stationId)}`, { trainId: tr.id, stationId: origin.stationId });
    return null;
  }

  /** Scheduled entries (enterAtS) whose time has come; a set whose platform is taken waits and retries every control step. */
  private admitPending() {
    let added = false;
    for (let i = 0; i < this.pendingSets.length; ) {
      const set = this.pendingSets[i];
      if ((set.enterAtS ?? 0) > this.t + 1e-9) break;
      const denial = this.spawn(set);
      if (denial) {
        if (!this.entryWaitLogged.has(set.id)) { this.entryWaitLogged.add(set.id); this.log("waiting", `${set.name} cannot enter yet: ${denial}`, { trainId: set.id }); }
        i++; continue;
      }
      this.pendingSets.splice(i, 1); added = true;
    }
    if (added) this.trains.sort((a, b) => (a.id < b.id ? -1 : 1));
  }

  /** Sets with leavesAtEnd leave the model once alighting at their last stop has finished. */
  private retireFinished() {
    for (let i = this.trains.length - 1; i >= 0; i--) {
      const tr = this.trains[i];
      if (!tr.set.leavesAtEnd || tr.state !== "arrived" || this.t < tr.alightEndsAt) continue;
      for (const id of this.blocks.heldBlockIds(tr.id)) this.blocks.release(id, tr.id);
      this.trains.splice(i, 1);
      this.retiredCount++;
      this.log("terminated", `${tr.svc.label} leaves the model at ${this.stationName(tr.svc.stops[tr.svc.stops.length - 1].stationId)}`, { trainId: tr.id });
    }
  }

  private newRunRecord(tr: Train): RunRecord {
    return { serviceId: tr.svc.id, trainsetId: tr.id, startT: this.t, endT: null, distanceM: 0, fuelL: 0, fuelKg: 0, tractionMJ: 0, dynamicBrakeMJ: 0, frictionBrakeMJ: 0, hotelMJ: 0 };
  }

  // ------------------------------------------------------------------------------------------------ geometry helpers
  private noseS(tr: Train): number { return tr.originS + tr.dir * tr.physics.positionM; }
  private tailS(tr: Train): number { return this.noseS(tr) - tr.dir * tr.physics.lengthM; }
  private stationName(id: string): string { return this.network.stations.get(id)?.name ?? id; }
  private log(kind: string, message: string, extra: Partial<EventLogEntry> = {}) {
    this.events.push({ t: this.t, kind, message, ...extra });
  }
  private nextStop(tr: Train) { return tr.svc.stops[tr.stopIdx + 1] ?? null; }
  private findTrain(id: string): Train | undefined { return this.trains.find((t) => t.id === id || t.svc.id === id || t.svc.label === id); }

  // ------------------------------------------------------------------------------------------------ public control
  command(cmd: DispatchCommand): string {
    this.commandLog.push({ t: this.t, cmd });
    switch (cmd.type) {
      case "hold": {
        const tr = this.findTrain(cmd.trainId); if (!tr) return "unknown train";
        tr.manualHold = true; this.log("dispatch", `Dispatcher holds ${tr.svc.label}`, { trainId: tr.id }); return "ok";
      }
      case "release": {
        const tr = this.findTrain(cmd.trainId); if (!tr) return "unknown train";
        tr.manualHold = false; this.log("dispatch", `Dispatcher releases ${tr.svc.label}`, { trainId: tr.id }); return "ok";
      }
      case "platform": {
        const tr = this.findTrain(cmd.trainId); if (!tr) return "unknown train";
        const nextId = this.nextStop(tr)?.stationId ?? tr.svc.stops[tr.stopIdx].stationId;
        const st = this.network.stations.get(nextId);
        if (!st?.platforms.some((p) => p.id === cmd.platformId)) return `no platform ${cmd.platformId} at ${nextId}`;
        if (this.platformLocked(tr, nextId)) return `route into ${st.name} is already set for ${tr.svc.label}; platform can no longer be changed`;
        tr.platformOverride.set(nextId, cmd.platformId);
        const blk = this.network.blocks.find((b) => b.stationId === nextId);
        if (blk && this.blocks.holds(blk.id, tr.id)) {
          if (!this.blocks.reassignPlatform(blk.id, tr.id, cmd.platformId)) return `platform ${cmd.platformId} is occupied`;
        }
        this.log("dispatch", `Dispatcher assigns ${tr.svc.label} to platform ${cmd.platformId} at ${st.name}`, { trainId: tr.id, stationId: nextId });
        return "ok";
      }
      case "priority": {
        const tr = this.findTrain(cmd.trainId); if (!tr) return "unknown train";
        tr.priority = cmd.priority; this.log("dispatch", `Dispatcher sets ${tr.svc.label} priority ${cmd.priority}`, { trainId: tr.id }); return "ok";
      }
      case "delay": {
        const tr = this.findTrain(cmd.trainId); if (!tr) return "unknown train";
        tr.delayInjectedS += cmd.seconds; this.log("dispatch", `Dispatcher delays ${tr.svc.label} departure by ${Math.round(cmd.seconds / 60)} min`, { trainId: tr.id }); return "ok";
      }
      case "tsr": {
        const id = `TSR-${++this.tsrCounter}`;
        this.network.addTsr({ id, s0: Math.min(cmd.s0, cmd.s1), s1: Math.max(cmd.s0, cmd.s1), limitMps: cmd.limitMps, label: cmd.label, provenance: "ASSUMED" });
        this.log("dispatch", `Temporary speed restriction ${id}: ${Math.round(cmd.limitMps * 3.6)} km/h, km ${(cmd.s0 / 1000).toFixed(1)}–${(cmd.s1 / 1000).toFixed(1)} (${cmd.label})`);
        return id;
      }
      case "clear_tsr": {
        if (!this.network.removeTsr(cmd.id)) return "unknown restriction";
        this.log("dispatch", `Restriction ${cmd.id} lifted`); return "ok";
      }
      case "dispatch": {
        const tpl = this.scenario.dispatchTemplate ?? this.scenario.trainsets[0];
        if (!tpl) return "this scenario cannot dispatch trains";
        const n = ++this.dispatchCounter;
        const setId = `D${n}`, name = `Train ${n}`;
        const svc = this.makeService(`${name}`, setId, cmd.from, cmd.to, cmd.stops ?? "all", 1);
        if (typeof svc === "string") { this.dispatchCounter--; return svc; }
        const set: TrainsetDef = { id: setId, name, consistId: tpl.consistId, seatsPerPassengerCar: tpl.seatsPerPassengerCar, passengerCars: tpl.passengerCars, enterAtS: this.t, leavesAtEnd: false };
        this.scenario.trainsets.push(set); this.scenario.services.push(svc);
        this.pendingSets.push(set);
        this.pendingSets.sort((a, b) => (a.enterAtS ?? 0) - (b.enterAtS ?? 0) || (a.id < b.id ? -1 : 1));
        this.log("dispatch", `Dispatcher orders ${svc.label}${(cmd.stops ?? "all") === "express" ? " (express)" : ""}`, { trainId: setId, stationId: cmd.from });
        return setId;
      }
      case "send": {
        const tr = this.findTrain(cmd.trainId); if (!tr) return "unknown train";
        if (tr.state !== "arrived") return `${tr.svc.label} is still on its way; send it once it has arrived`;
        const from = tr.svc.stops[tr.svc.stops.length - 1].stationId;
        const n = tr.runIdx + 2;
        const svc = this.makeService(`${tr.set.name}`, tr.id, from, cmd.to, cmd.stops ?? "all", n);
        if (typeof svc === "string") return svc;
        tr.services.push(svc); this.scenario.services.push(svc);
        // Changing ends takes the crew a few minutes (ASSUMED); continuing the same way does not.
        const ready = Math.max(this.t, tr.alightEndsAt) + (svc.dir !== tr.dir ? numAssumption(this.scenario, "changeEndsS", 300) : 0);
        this.handOver(tr, svc, ready);
        this.log("dispatch", `Dispatcher sends ${svc.label}`, { trainId: tr.id, stationId: from });
        return "ok";
      }
      case "remove": {
        const tr = this.findTrain(cmd.trainId); if (!tr) return "unknown train";
        if (tr.state !== "arrived") return `${tr.svc.label} can only be taken off the line once it has arrived`;
        for (const id of this.blocks.heldBlockIds(tr.id)) this.blocks.release(id, tr.id);
        this.trains.splice(this.trains.indexOf(tr), 1); this.retiredCount++;
        this.log("terminated", `${tr.set.name} taken off the line at ${this.stationName(tr.svc.stops[tr.svc.stops.length - 1].stationId)}`, { trainId: tr.id });
        this.updateOccupancy();
        return "ok";
      }
    }
  }

  /** A service with no timetable: it departs as soon as it has boarded and runs as the line allows. */
  private makeService(name: string, setId: string, from: string, to: string, stops: "all" | "express", run: number): ServiceDef | string {
    const a = this.network.stations.get(from), b = this.network.stations.get(to);
    if (!a || !b) return "unknown station";
    if (from === to) return "the train is already there";
    const dir: Dir = b.chainageM > a.chainageM ? 1 : -1;
    const lo = Math.min(a.chainageM, b.chainageM), hi = Math.max(a.chainageM, b.chainageM);
    const ids = stops === "express" ? [from, to] : [...this.network.stations.values()]
      .filter((s) => s.chainageM >= lo && s.chainageM <= hi).sort((x, y) => (x.chainageM - y.chainageM) * dir).map((s) => s.id);
    const st: StopTime[] = ids.map((id, i) => ({ stationId: id, arr: null, dep: i === 0 ? this.t : null }));
    return { id: run === 1 ? name : `${name} #${run}`, label: `${name} ${a.name} → ${b.name}`, trainsetId: setId, dir, priority: 5, stops: st };
  }

  // ------------------------------------------------------------------------------------------------ main loop
  advanceTo(targetT: number, maxSteps = Infinity): number {
    let n = 0;
    while (this.t + this.dt / 2 <= targetT && n < maxSteps) { this.step(); n++; }
    return n;
  }

  step() {
    this.applyScheduled();
    // stable processing order: higher priority first, then id
    // Station and signalling logic runs once per control interval (1 s), motion every physics step.
    if (this.stepCount % this.controlEvery === 0 && (this.pendingSets.length || this.trains.some((x) => x.set.leavesAtEnd))) {
      this.retireFinished();
      this.admitPending();
    }
    const order = [...this.trains].sort((a, b) => b.priority - a.priority || (a.id < b.id ? -1 : 1));
    if (this.stepCount % this.controlEvery === 0) {
      for (const tr of order) this.stationLogic(tr);
      for (const tr of order) this.updateAuthority(tr);
    }
    for (const tr of order) this.motion(tr);
    if (this.stepCount % this.controlEvery === 0) { this.updateOccupancy(); this.blocks.tick(this.dt * this.controlEvery); }
    this.stepCount++;
    this.t += this.dt;
    this.sampleTrace();
  }

  private applyScheduled() {
    while (this.pendingEvents.length && this.pendingEvents[0].at <= this.t + 1e-9) {
      const ev = this.pendingEvents.shift()!;
      switch (ev.kind) {
        case "tsr": {
          this.network.addTsr({ id: ev.id, s0: ev.s0, s1: ev.s1, limitMps: ev.limitMps, label: ev.label, provenance: "ASSUMED" });
          this.log("disruption", `Speed restriction ${Math.round(ev.limitMps * 3.6)} km/h, km ${(ev.s0 / 1000).toFixed(1)}–${(ev.s1 / 1000).toFixed(1)}: ${ev.label}`);
          if (ev.until !== null) this.pendingUntil.push({ at: ev.until, fn: () => { this.network.removeTsr(ev.id); this.log("disruption", `Restriction ${ev.id} lifted`); } });
          break;
        }
        case "delay": {
          const tr = this.trains.find((x) => x.svc.id === ev.serviceId);
          if (tr) { tr.delayInjectedS += ev.seconds; } else this.pendingServiceDelay.set(ev.serviceId, (this.pendingServiceDelay.get(ev.serviceId) ?? 0) + ev.seconds);
          this.log("disruption", `${ev.label}: ${ev.serviceId} +${Math.round(ev.seconds / 60)} min`, { trainId: this.trains.find((x) => x.svc.id === ev.serviceId)?.id });
          break;
        }
        case "failure": {
          const tr = this.trains.find((x) => x.svc.id === ev.serviceId);
          if (tr && tr.state !== "arrived" && tr.state !== "scheduled") {
            tr.failedUntil = this.t + ev.holdSeconds; tr.state = "failed";
            this.log("disruption", `${ev.label}: ${tr.svc.label} stopped for ${Math.round(ev.holdSeconds / 60)} min`, { trainId: tr.id });
          }
          break;
        }
        case "closure": {
          this.blocks.closed.add(ev.blockId);
          this.log("disruption", `Block ${ev.blockId} closed: ${ev.label}`, { blockId: ev.blockId });
          if (ev.until !== null) this.pendingUntil.push({ at: ev.until, fn: () => { this.blocks.closed.delete(ev.blockId); this.log("disruption", `Block ${ev.blockId} reopened`, { blockId: ev.blockId }); } });
          break;
        }
      }
    }
    if (this.pendingUntil.length) {
      this.pendingUntil.sort((a, b) => a.at - b.at);
      while (this.pendingUntil.length && this.pendingUntil[0].at <= this.t + 1e-9) this.pendingUntil.shift()!.fn();
    }
  }

  // ------------------------------------------------------------------------------------------------ stations
  /** Time-based departure conditions, excluding authority. */
  private readyAt(tr: Train): { t: number; limiter: string } {
    const st = tr.svc.stops[tr.stopIdx];
    const sched = (st.dep ?? 0) + tr.delayInjectedS;
    const parts: [number, string][] = [
      [sched, tr.delayInjectedS > 0 ? "injected delay" : "timetable"],
      [(tr.boardedAt ?? tr.arrivedAt ?? 0) + tr.dwellNeededS, "boarding/dwell"],
      [tr.availAt, "turnaround"],
      [tr.failedUntil, "failure"],
    ];
    for (const k of this.serviceTasks) if (k.trainId === tr.id && k.serviceId === tr.svc.id) parts.push([k.t2 + SERVICE_CLEAR_S, `${k.kind} loading`]);
    let best = parts[0];
    for (const p of parts) if (p[0] > best[0]) best = p;
    return { t: best[0], limiter: best[1] };
  }

  private doorsOpen(tr: Train): boolean {
    if (tr.alightEndsAt > this.t && tr.alightStationId && this.isStopped(tr) && tr.arrivedAt !== null) {
      // terminal arrival: passengers alight before the consist is made ready for its next service
      const mark = this.network.stopMark(tr.alightStationId, tr.dir, tr.physics.lengthM);
      if (Math.abs(this.noseS(tr) - mark) <= 15) return this.t >= tr.arrivedAt + DOOR_OPEN_DELAY_S;
    }
    if (!this.isStopped(tr) || !(tr.state === "boarding" || tr.state === "dwelling") || tr.boardedAt === null) return false;
    const st = tr.svc.stops[tr.stopIdx];
    if (!st) return false;
    const mark = this.network.stopMark(st.stationId, tr.dir, tr.physics.lengthM);
    if (Math.abs(this.noseS(tr) - mark) > 15) return false;
    return this.t >= tr.boardedAt + DOOR_OPEN_DELAY_S && this.t < this.readyAt(tr).t - DOOR_CLOSE_LEAD_S;
  }

  /** Chainage of a vehicle's passenger door while the train stands where it is (upstream door socket, consist orientation). */
  doorChainage(tr: Train, vehicleIndex: number, noseAt: number = this.noseS(tr)): number {
    const v = tr.physics.vehicles[vehicleIndex];
    const locoLeading = tr.reversals % 2 === 0;
    const face = locoLeading ? tr.dir : -tr.dir;              // +1: locomotive faces increasing chainage
    const front = locoLeading ? noseAt : noseAt - tr.dir * tr.physics.lengthM;
    const centre = front + face * v.centreM;                   // centreM is negative, measured from the locomotive's front
    const sock = (this.bundle.metadata[v.spec]?.sockets as { id: string; position: number[] }[] | undefined)?.find((k) => k.id === "door_left");
    const doorX = sock ? sock.position[0] : 0;
    return centre + face * (v.reversed ? -1 : 1) * doorX;
  }

  private doorStops(tr: Train): { car: number; s: number }[] {
    const standing = this.isStopped(tr) && (tr.state === "boarding" || tr.state === "dwelling" || tr.state === "arrived" || tr.state === "waiting");
    const ns = this.nextStop(tr);
    const nose = standing || !ns ? this.noseS(tr) : this.network.stopMark(ns.stationId, tr.dir, tr.physics.lengthM);
    const out: { car: number; s: number }[] = [];
    tr.physics.vehicles.forEach((v, i) => {
      const hasDoor = (this.bundle.metadata[v.spec]?.sockets as { id: string }[] | undefined)?.some((k) => k.id === "door_left");
      if (hasDoor) out.push({ car: i, s: this.doorChainage(tr, i, nose) });
    });
    return out;
  }

  private dispatchServices(tr: Train, stationId: string) {
    const defs = (this.scenario.platformServices ?? []).filter((d) => d.stationId === stationId);
    if (!defs.length) return;
    const st = this.network.stations.get(stationId)!;
    const blk = this.network.blocks.find((b) => b.stationId === stationId);
    const platformId = blk ? this.blocks.holds(blk.id, tr.id)?.platformId ?? null : null;
    const plat = st.platforms.find((p) => p.id === platformId) ?? st.platforms[0];
    for (const d of defs) {
      if (d.vehicleIndex >= tr.physics.vehicles.length) continue;
      const depotS = st.chainageM + d.depotEnd * plat.lengthM / 2;
      const doorS = this.doorChainage(tr, d.vehicleIndex);
      const travel = Math.abs(doorS - depotS) / d.speedMps;
      const k: ServiceTask = {
        id: `${tr.svc.id}-${d.kind}`, trainId: tr.id, serviceId: tr.svc.id, stationId, platformId, kind: d.kind, label: d.label,
        vehicleLabel: tr.physics.vehicles[d.vehicleIndex].label,
        depotS, doorS, t0: this.t, t1: this.t + travel, t2: this.t + travel + d.loadS, t3: this.t + 2 * travel + d.loadS,
      };
      this.serviceTasks.push(k);
      this.log("service", `${d.label} dispatched to ${k.vehicleLabel} of ${tr.svc.label} (platform ${platformId ?? "?"})`, { trainId: tr.id, stationId });
      this.pendingUntil.push({ at: k.t2, fn: () => this.log("service", `${d.label} finished loading ${k.vehicleLabel} of ${tr.svc.label}`, { trainId: tr.id, stationId }) });
    }
  }

  private isStopped(tr: Train) { return tr.physics.velocityMps < 0.02; }

  private departureReady(tr: Train): boolean {
    if (!(tr.state === "boarding" || tr.state === "dwelling" || tr.state === "waiting_authority" || tr.state === "failed")) return false;
    if (tr.manualHold) return false;
    if (tr.boardedAt === null) return false;
    return this.t >= this.readyAt(tr).t - 1e-9;
  }

  private stationLogic(tr: Train) {
    // origin boarding window
    if (tr.state === "boarding" && tr.boardedAt === null) {
      const dep = (tr.svc.stops[0].dep ?? 0) + tr.delayInjectedS;
      if (this.t >= Math.max(tr.availAt, dep - this.opts.boardingWindowS)) {
        const stId = tr.svc.stops[0].stationId;
        const out = tr.dir > 0;
        const waiting = this.demand.waiting(stId, out, this.t);
        const downstream = tr.svc.stops.slice(1).map((s) => s.stationId);
        const r = boardAndAlight(stId, downstream, tr.onboard, waiting, this.pax);
        this.demand.take(stId, out, r.board);
        tr.boardedAt = this.t; tr.dwellNeededS = r.dwellNeededS;
        this.dispatchServices(tr, stId);
        const rec = this.currentStopRecord(tr);
        rec.board = r.board; rec.alight = r.alight;
        this.log("boarding", `${tr.svc.label} boarding at ${this.stationName(stId)}: ${r.board} passengers`, { trainId: tr.id, stationId: stId });
      }
    }
    if (tr.state === "failed" && this.t >= tr.failedUntil) {
      tr.state = this.isStopped(tr) && tr.stopIdx >= 0 && this.atStation(tr) ? "dwelling" : "running";
      this.log("recovered", `${tr.svc.label} failure cleared`, { trainId: tr.id });
    }
  }

  private atStation(tr: Train): string | null {
    const st = tr.svc.stops[tr.stopIdx];
    if (!st || !this.isStopped(tr)) return null;
    const mark = this.network.stopMark(st.stationId, tr.dir, tr.physics.lengthM);
    return Math.abs(this.noseS(tr) - mark) < 60 && (tr.arrivedAt !== null) ? st.stationId : null;
  }

  private currentStopRecord(tr: Train): StopRecord {
    const st = tr.svc.stops[tr.stopIdx];
    for (let i = this.stopRecords.length - 1; i >= 0; i--) {
      const r = this.stopRecords[i];
      if (r.serviceId === tr.svc.id && r.stationId === st.stationId) return r;
    }
    const blk = this.network.blocks.find((b) => b.stationId === st.stationId);
    const rec: StopRecord = {
      serviceId: tr.svc.id, trainsetId: tr.id, stationId: st.stationId, platformId: blk ? this.blocks.holds(blk.id, tr.id)?.platformId ?? null : null,
      schedArr: st.arr, actArr: tr.stopIdx === 0 ? this.t : null, schedDep: st.dep, actDep: null,
      alight: 0, board: 0, limiter: null, overrunM: 0,
    };
    this.stopRecords.push(rec);
    return rec;
  }

  // ------------------------------------------------------------------------------------------------ signalling
  private updateAuthority(tr: Train) {
    const nose = this.noseS(tr), tail = this.tailS(tr);
    const lo = Math.min(nose, tail), hi = Math.max(nose, tail);
    const dir = tr.dir;

    // release blocks that the tail has cleared
    for (const b of this.network.blocks) {
      const h = this.blocks.holds(b.id, tr.id);
      if (!h) continue;
      const overlaps = b.s1 > lo && b.s0 < hi;
      if (overlaps) continue;
      const behind = dir > 0 ? b.s1 <= lo : b.s0 >= hi;
      if (behind) this.blocks.release(b.id, tr.id);
    }
    // blocks under the train are always held
    for (const b of this.network.blocks) {
      if (b.s1 > lo && b.s0 < hi && !this.blocks.holds(b.id, tr.id)) this.blocks.reserve(b, tr.id, dir, this.preferredPlatform(tr, b.stationId));
    }

    // Reservations beyond the current position only once the train intends to move.
    const dwellingHere = tr.state === "boarding" || tr.state === "dwelling" || tr.state === "waiting_authority" || (tr.state === "failed" && this.isStopped(tr));
    const wantsToMove = !dwellingHere || this.departureReady(tr);
    tr.authorityEnd = null;
    let blockedBy: { blockId: string; reason: string; by?: string } | null = null;

    if (tr.state !== "arrived" && wantsToMove) {
      const ns = this.nextStop(tr);
      const limitEntry = ns ? this.network.stopMark(ns.stationId, dir, tr.physics.lengthM) : null;
      const horizon = 3000;
      const blocks = this.network.blocks;
      let i = this.network.blockIndexAt(nose) + dir;
      for (; i >= 0 && i < blocks.length; i += dir) {
        const b = blocks[i];
        const entry = dir > 0 ? b.s0 : b.s1;
        if ((entry - nose) * dir > horizon) break;
        if (limitEntry !== null && (entry - limitEntry) * dir >= 0) break;     // never beyond the next stop
        if (this.blocks.holds(b.id, tr.id)) continue;
        const stId = b.stationId;
        const pref = this.preferredPlatform(tr, stId);
        const strict = stId ? tr.platformOverride.has(stId) : false;
        let denial = this.blocks.canReserve(b, tr.id, dir, pref, strict);
        let deniedAt = b;
        // Never enter a single-track section without securing its exit (a platform or double track at the far end).
        // Otherwise two trains can fill a passing place while a third waits on the single line for it: a deadlock.
        const exit = !denial ? this.sectionExit(tr, i, dir) : null;
        if (exit) {
          const exitStrict = exit.stationId ? tr.platformOverride.has(exit.stationId) : false;
          const d2 = this.blocks.canReserve(exit, tr.id, dir, this.preferredPlatform(tr, exit.stationId), exitStrict);
          if (d2) { denial = d2; deniedAt = exit; }
        }
        if (denial) { tr.authorityEnd = entry; blockedBy = { blockId: deniedAt.id, reason: denial.reason, by: denial.by }; break; }
        if (exit) this.blocks.reserve(exit, tr.id, dir, this.preferredPlatform(tr, exit.stationId));
        const h = this.blocks.reserve(b, tr.id, dir, pref);
        if (stId && h.platformId) {
          const planned = tr.svc.stops.find((s) => s.stationId === stId)?.platformId;
          if (planned && planned !== h.platformId) this.log("platform", `${tr.svc.label} re-assigned to platform ${h.platformId} at ${this.stationName(stId)} (planned ${planned} unavailable)`, { trainId: tr.id, stationId: stId });
        }
      }
    }
    this.trackWait(tr, blockedBy);
  }

  /** If block i starts a single-track section the train does not yet hold, the first block after that section. */
  private sectionExit(tr: Train, i: number, dir: Dir): BlockDef | null {
    const blocks = this.network.blocks;
    const b = blocks[i];
    if (b.tracks !== 1 || !b.sectionId) return null;
    if (blocks.some((x) => x.sectionId === b.sectionId && this.blocks.holds(x.id, tr.id))) return null;
    let j = i;
    while (j >= 0 && j < blocks.length && blocks[j].sectionId === b.sectionId) j += dir;
    const exit = blocks[j];
    return exit && !this.blocks.holds(exit.id, tr.id) ? exit : null;
  }

  /** Route is set once the nose is within PLATFORM_ROUTE_LOCK_M of the stopping mark (or the train is already at the station). */
  private platformNextFor(tr: Train, stationId: string | null): string | null {
    if (!stationId) return null;
    const blk = this.network.blocks.find((b) => b.stationId === stationId);
    return (blk ? this.blocks.holds(blk.id, tr.id)?.platformId : null) ?? this.preferredPlatform(tr, stationId);
  }

  private platformLocked(tr: Train, stationId: string): boolean {
    const mark = this.network.stopMark(stationId, tr.dir, tr.physics.lengthM);
    const toGo = (mark - this.noseS(tr)) * tr.dir;           // >0: still approaching
    return toGo <= PLATFORM_ROUTE_LOCK_M && toGo > -60;
  }

  private preferredPlatform(tr: Train, stationId?: string): string | null {
    if (!stationId) return null;
    return tr.platformOverride.get(stationId) ?? tr.svc.stops.find((s) => s.stationId === stationId)?.platformId ?? null;
  }

  private trackWait(tr: Train, blocked: { blockId: string; reason: string; by?: string } | null) {
    const key = blocked ? `${blocked.blockId}|${blocked.by ?? ""}|${blocked.reason}` : null;
    // "Waiting" = held back by the block ahead and (nearly) stopped, not merely approaching it.
    const stoppedForIt = Boolean(blocked) && tr.authorityEnd !== null && (tr.authorityEnd - this.noseS(tr)) * tr.dir < 600 && tr.physics.velocityMps < 1;
    if (key && stoppedForIt) {
      const why = blocked!.reason === "opposing_in_section" ? "single-track section in use by an opposing train"
        : blocked!.reason === "no_platform" ? "no free platform" : blocked!.reason === "platform_requested_busy" ? "requested platform busy"
        : blocked!.reason === "closed" ? "block closed" : "block occupied";
      tr.waitReason = `${why}${blocked!.by ? ` (${this.trainLabel(blocked!.by)})` : ""} at ${blocked!.blockId}`;
      if (tr.waitLogKey !== key) {
        if (tr.waitLogKey !== null) this.closeHold(tr);
        tr.waitLogKey = key; tr.waitSince = this.t;
        this.log("conflict", `${tr.svc.label} waits: ${tr.waitReason}`, { trainId: tr.id, blockId: blocked!.blockId });
        const rec: HoldRecord = { trainId: tr.id, blockId: blocked!.blockId, by: blocked!.by, reason: blocked!.reason, from: this.t, to: null };
        this.holdRecords.push(rec); this.openHolds.set(tr.id, rec);
      }
    } else if (tr.waitLogKey !== null && !stoppedForIt) {
      this.closeHold(tr);
      tr.waitReason = null; tr.waitLogKey = null; tr.waitSince = null;
    }
  }
  private closeHold(tr: Train) {
    const rec = this.openHolds.get(tr.id);
    if (rec) { rec.to = this.t; this.openHolds.delete(tr.id); this.log("cleared", `${tr.svc.label} proceeds after ${Math.round(this.t - rec.from)} s wait`, { trainId: tr.id, blockId: rec.blockId }); }
  }
  private trainLabel(id: string): string { return this.trains.find((t) => t.id === id)?.svc.label ?? id; }

  private updateOccupancy() {
    for (const tr of this.trains) {
      const nose = this.noseS(tr), tail = this.tailS(tr);
      const lo = Math.min(nose, tail), hi = Math.max(nose, tail);
      for (const b of this.network.blocks) {
        const h = this.blocks.holds(b.id, tr.id);
        if (h) h.occupied = b.s1 > lo && b.s0 < hi;
      }
    }
  }

  // ------------------------------------------------------------------------------------------------ motion
  private motion(tr: Train) {
    const p = tr.physics;
    const nose = this.noseS(tr);
    const dir = tr.dir;
    const v = p.velocityMps;
    const tail = this.tailS(tr);
    const lo = Math.min(nose, tail), hi = Math.max(nose, tail);

    // Decide whether the train may move.
    let mayDepart = false;
    if (tr.state === "boarding" || tr.state === "dwelling" || tr.state === "waiting_authority") {
      if (this.departureReady(tr)) {
        // Authority is only worked out ahead of a train that intends to move: do it now, the step it becomes ready,
        // rather than reading the stale "unrestricted" from while it was boarding.
        this.updateAuthority(tr);
        const authority = tr.authorityEnd === null ? Infinity : (tr.authorityEnd - nose) * dir;
        // Starter signal: a train at a station leaves only once the line beyond the station is its own, so it never
        // pulls up in the station throat (where the platform tracks merge) beside another waiting train.
        const stBlk = this.network.blocks.find((b) => b.stationId && b.s0 <= nose && nose <= b.s1);
        const stExit = stBlk ? (dir > 0 ? stBlk.s1 : stBlk.s0) : null;
        const beyondStation = tr.authorityEnd === null || stExit === null || (tr.authorityEnd - stExit) * dir > 1;
        if (authority > 150 && beyondStation) mayDepart = true;
        else if (tr.state !== "waiting_authority") { tr.state = "waiting_authority"; }
      }
    }
    if (mayDepart) this.depart(tr);

    const moving = tr.state === "running" || tr.state === "braking_for_stop";
    const ns = this.nextStop(tr);
    const stopMark = ns ? this.network.stopMark(ns.stationId, dir, p.lengthM) : null;
    const stopDist = stopMark === null ? null : (stopMark - nose) * dir;
    const cap = this.network.limitOverSpan(lo, hi, p.maxSpeedMps);
    const out = drive({
      v,
      vCap: cap,
      restrictions: this.network.restrictionsAhead(nose, dir, DEFAULT_TUNING.horizonM, cap).map((r) => ({ d: r.d, limit: r.limit })),
      stopDist: moving ? stopDist : null,
      authorityDist: moving && tr.authorityEnd !== null ? (tr.authorityEnd - nose) * dir : null,
      forceStop: tr.state === "failed",
      holdBrake: !moving,
    }, this.cal);
    tr.lastDrive = out;
    if (!moving) { out.throttle = 0; out.brake = tr.state === "failed" ? Math.max(out.brake, 1) : 1; out.dynamicBrake = 0; }
    p.setControls(out);
    p.setGradient(this.network.gradientAt(nose));
    p.step();
    if (moving) tr.state = out.braking && (out.binding === "stop" || out.binding === "authority") ? "braking_for_stop" : "running";
    this.checkArrival(tr);
  }

  private depart(tr: Train) {
    const st = tr.svc.stops[tr.stopIdx];
    const ready = this.readyAt(tr);
    const rec = this.currentStopRecord(tr);
    rec.actDep = this.t;
    const waited = tr.waitSince !== null ? this.t - tr.waitSince : 0;
    rec.limiter = waited > Math.max(30, this.t - ready.t - 1) && this.t - ready.t > 30 ? "authority/conflict" : ready.limiter;
    const delay = st.dep !== null ? this.t - st.dep : 0;
    this.log("departure", `${tr.svc.label} departs ${this.stationName(st.stationId)}${this.scenario.sandbox ? "" : delay > 60 ? ` ${Math.round(delay / 60)} min late` : " on time"}`, { trainId: tr.id, stationId: st.stationId });
    tr.state = "running";
    tr.delayInjectedS = 0;
    tr.waitSince = null;
  }

  private checkArrival(tr: Train) {
    if (!(tr.state === "running" || tr.state === "braking_for_stop")) return;
    const ns = this.nextStop(tr);
    if (!ns) return;
    if (tr.physics.velocityMps > 0.05) return;
    const mark = this.network.stopMark(ns.stationId, tr.dir, tr.physics.lengthM);
    const short = (mark - this.noseS(tr)) * tr.dir;          // >0: stopped short of the mark
    if (short > SERVICE_STOP_TOL_M) return;                    // stopped for authority/restriction, not at the platform
    tr.stopIdx++;
    tr.arrivedAt = this.t;
    const overrun = Math.max(0, -short);
    const rec: StopRecord = {
      serviceId: tr.svc.id, trainsetId: tr.id, stationId: ns.stationId, platformId: null,
      schedArr: ns.arr, actArr: this.t, schedDep: ns.dep, actDep: null, alight: 0, board: 0, limiter: null, overrunM: overrun,
    };
    const blk = this.network.blocks.find((b) => b.stationId === ns.stationId);
    rec.platformId = blk ? this.blocks.holds(blk.id, tr.id)?.platformId ?? null : null;
    this.stopRecords.push(rec);
    const late = ns.arr !== null ? this.t - ns.arr : 0;
    const last = tr.stopIdx === tr.svc.stops.length - 1;
    this.log("arrival", `${tr.svc.label} arrives ${this.stationName(ns.stationId)}${rec.platformId ? ` platform ${rec.platformId}` : ""}${ns.arr === null ? "" : late > 60 ? `, ${Math.round(late / 60)} min late` : late < -60 ? `, ${Math.round(-late / 60)} min early` : ", on time"}${overrun > 1 ? ` (overran mark by ${overrun.toFixed(1)} m)` : ""}`, { trainId: tr.id, stationId: ns.stationId });

    const out = tr.dir > 0;
    const downstream = tr.svc.stops.slice(tr.stopIdx + 1).map((s) => s.stationId);
    const waiting = this.demand.waiting(ns.stationId, out, this.t);
    const r = boardAndAlight(ns.stationId, downstream, tr.onboard, waiting, this.pax);
    this.demand.take(ns.stationId, out, r.board);
    rec.alight = r.alight; rec.board = r.board;
    tr.dwellNeededS = r.dwellNeededS; tr.boardedAt = this.t;
    this.log("boarding", `${this.stationName(ns.stationId)}: ${r.alight} alight, ${r.board} board ${tr.svc.label}`, { trainId: tr.id, stationId: ns.stationId });

    if (last) { tr.alightEndsAt = this.t + Math.max(60, r.dwellNeededS); tr.alightStationId = ns.stationId; this.finishRun(tr); }
    else tr.state = "dwelling";
  }

  private finishRun(tr: Train) {
    const rr = [...this.runRecords].reverse().find((r) => r.trainsetId === tr.id && r.endT === null);
    if (rr) this.closeRunRecord(tr, rr);
    const next = tr.services[tr.runIdx + 1];
    if (!next || next.stops[0].stationId !== tr.svc.stops[tr.svc.stops.length - 1].stationId) {
      tr.state = "arrived";
      this.log("terminated", this.scenario.sandbox ? `${tr.svc.label} has arrived and waits for orders` : `${tr.svc.label} terminates; trainset ${tr.set.name} out of service`, { trainId: tr.id });
      return;
    }
    this.handOver(tr, next, this.t + this.opts.minTurnaroundS);
  }

  /** Hand over to the next service. A reversal (push-pull) makes the old tail the new front; same direction keeps the front. */
  private handOver(tr: Train, next: ServiceDef, availAt: number) {
    const reverse = next.dir !== tr.dir;
    const newOrigin = reverse ? this.tailS(tr) : this.noseS(tr);
    tr.runIdx++; tr.svc = next; tr.dir = next.dir;
    if (reverse) tr.reversals++;
    tr.physics = this.bundle.createPhysics(this.physOpts);
    tr.originS = newOrigin;
    tr.stopIdx = 0; tr.state = "boarding"; tr.boardedAt = null; tr.dwellNeededS = 0;
    tr.availAt = availAt;
    tr.delayInjectedS = this.pendingServiceDelay.get(next.id) ?? 0;
    tr.priority = next.priority;
    tr.platformOverride.clear();
    tr.waitSince = null; tr.waitLogKey = null; tr.waitReason = null;
    for (const b of this.network.blocks) { const h = this.blocks.holds(b.id, tr.id); if (h) h.dir = tr.dir; }
    this.runRecords.push(this.newRunRecord(tr));
    this.log("turnaround", next.stops[0].dep !== null && !this.scenario.sandbox
      ? `${tr.set.name} turns round: next ${next.label} (scheduled ${fmtClock(this.scenario.clockStart + (next.stops[0].dep ?? 0))})`
      : `${tr.set.name} ${reverse ? "changes ends" : "is ready"}: next ${next.label}`, { trainId: tr.id });
  }

  private closeRunRecord(tr: Train, rr: RunRecord) {
    const e = tr.physics.energy();
    rr.endT = this.t; rr.distanceM = tr.physics.positionM;
    rr.fuelL = e.fuelL; rr.fuelKg = e.fuelKg; rr.tractionMJ = e.tractionJ / 1e6; rr.dynamicBrakeMJ = e.dynamicBrakeJ / 1e6;
    rr.frictionBrakeMJ = e.frictionBrakeJ / 1e6; rr.hotelMJ = e.hotelJ / 1e6;
  }

  private sampleTrace() {
    if (this.t - this.lastTraceT < this.opts.traceEveryS - 1e-9) return;
    this.lastTraceT = this.t;
    for (const tr of this.trains) this.trace.get(tr.id)!.push({ t: this.t, s: this.noseS(tr), v: tr.physics.velocityMps });
  }

  // ------------------------------------------------------------------------------------------------ queries
  /** Live energy/fuel for runs still in progress is merged into the run records on demand. */
  currentRunRecords(): RunRecord[] {
    return this.runRecords.map((r) => {
      if (r.endT !== null) return r;
      const tr = this.trains.find((x) => x.id === r.trainsetId && x.svc.id === r.serviceId);
      if (!tr) return r;
      const e = tr.physics.energy();
      return { ...r, distanceM: tr.physics.positionM, fuelL: e.fuelL, fuelKg: e.fuelKg, tractionMJ: e.tractionJ / 1e6, dynamicBrakeMJ: e.dynamicBrakeJ / 1e6, frictionBrakeMJ: e.frictionBrakeJ / 1e6, hotelMJ: e.hotelJ / 1e6 };
    });
  }

  trainIds(): string[] { return this.trains.map((t) => t.id); }

  snapshot(): EngineSnapshot {
    const trains: TrainSnapshot[] = this.trains.map((tr) => {
      const nose = this.noseS(tr), tail = this.tailS(tr);
      const pos = this.network.line.at((nose + tail) / 2);
      const heading = tr.dir > 0 ? pos.bearing : (pos.bearing + 180) % 360;
      const st = tr.svc.stops[tr.stopIdx];
      const ns = this.nextStop(tr);
      const here = this.atStation(tr);
      const lastRec = [...this.stopRecords].reverse().find((r) => r.serviceId === tr.svc.id && r.stationId === (here ?? "") );
      const e = tr.physics.energy();
      let delay: number | null = null;
      if (here && st.arr !== null && tr.arrivedAt !== null) delay = Math.round(tr.arrivedAt - st.arr);
      else if (ns && ns.arr !== null) delay = Math.round(Math.max(0, this.t - ns.arr));      // lower bound while running
      else if (tr.stopIdx === 0 && st.dep !== null && tr.boardedAt !== null) delay = Math.round(Math.max(0, this.t - st.dep));
      if (this.scenario.sandbox) delay = null;      // no timetable, nothing to be late against
      const sn: TrainSnapshot = {
        id: tr.id, serviceId: tr.svc.id, label: tr.svc.label, dir: tr.dir,
        state: (tr.state === "running" || tr.state === "braking_for_stop") && tr.physics.velocityMps < 0.1 && tr.waitReason ? "waiting_authority" : tr.state,
        noseS: nose, tailS: tail, speedMps: tr.physics.velocityMps, accelMps2: tr.physics.accelerationMps2,
        lat: pos.lat, lon: pos.lon, bearing: heading,
        stopIdx: tr.stopIdx, nextStationId: ns?.stationId ?? null, atStationId: here, platformId: lastRec?.platformId ?? null,
        platformNext: this.platformNextFor(tr, ns?.stationId ?? null), platformLocked: ns ? this.platformLocked(tr, ns.stationId) : false, locoLeading: tr.reversals % 2 === 0, doorStops: this.doorStops(tr), doorsOpen: this.doorsOpen(tr),
        delayS: delay, priority: tr.priority, holdReason: tr.waitReason, manualHold: tr.manualHold,
        onboard: onboardTotal(tr.onboard), seats: this.pax.seatsPerCar * this.pax.passengerCars,
        vEnvelopeMps: tr.lastDrive?.vEnvelope ?? null, binding: tr.lastDrive?.binding ?? null,
        throttle: tr.lastDrive?.throttle ?? 0, brake: tr.lastDrive?.brake ?? 0,
        tractionKN: tr.physics.tractionForceN() / 1000, brakeKN: tr.physics.brakeForceN() / 1000,
        fuelL: e.fuelL, distanceKm: tr.physics.positionM / 1000, lengthM: tr.physics.lengthM, massT: tr.physics.massKg / 1000,
      };
      return sn;
    });
    const blocks: BlockSnapshot[] = this.network.blocks.map((b) => ({
      id: b.id, s0: b.s0, s1: b.s1, kind: b.kind, tracks: b.tracks, state: this.blocks.state(b.id),
      trainIds: this.blocks.holdersOf(b.id).map((h) => h.trainId),
      platforms: this.blocks.holdersOf(b.id).filter((h) => h.platformId).map((h) => ({ id: h.platformId!, trainId: h.trainId })),
    }));
    return {
      t: this.t, clockS: this.scenario.clockStart + this.t, trains, blocks, events: this.events.length,
      tsrs: this.network.activeTsrs().map((z) => ({ id: z.id, s0: z.s0, s1: z.s1, limitMps: z.limitMps, label: z.label })),
      services: this.serviceTasks.filter((k) => this.t >= k.t0 && this.t < k.t3).map((k) => {
        const f = (a: number, b: number) => Math.min(1, Math.max(0, (this.t - a) / Math.max(1e-6, b - a)));
        const phase: ServiceSnapshot["phase"] = this.t < k.t1 ? "to_train" : this.t < k.t2 ? "loading" : "returning";
        const s = phase === "to_train" ? k.depotS + (k.doorS - k.depotS) * f(k.t0, k.t1) : phase === "loading" ? k.doorS : k.doorS + (k.depotS - k.doorS) * f(k.t2, k.t3);
        return { id: k.id, trainId: k.trainId, kind: k.kind, label: k.label, platformId: k.platformId, stationId: k.stationId, s, doorS: k.doorS, phase };
      }),
    };
  }

  /** Whether every service has terminated or the scenario horizon has been reached. */
  get finished(): boolean {
    if (this.scenario.sandbox) return this.t >= this.scenario.durationS;
    return this.t >= this.scenario.durationS || (this.pendingSets.length === 0 && this.trains.every((t) => t.state === "arrived"));
  }

  /** Scheduled position of each service at time t is analytics-side; here expose the active service per trainset. */
  activeServices(): { trainId: string; service: ServiceDef }[] { return this.trains.map((t) => ({ trainId: t.id, service: t.svc })); }
}

function numAssumption(sc: Scenario, key: string, fallback: number): number {
  const a = sc.assumptions[key];
  return a && typeof a.value === "number" ? a.value : fallback;
}

export function fmtClock(sec: number): string {
  const s = Math.max(0, Math.round(sec));
  const h = Math.floor(s / 3600) % 24, m = Math.floor((s % 3600) / 60), ss = s % 60;
  return `${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}:${String(ss).padStart(2, "0")}`;
}

// Operator-agnostic RailOps domain types. Nothing in this file mentions VIA Rail: operators, fleets and
// scenarios are data (see ../operators and ../scenarios) so GO Transit, Ontario Northland or freight can be added
// without touching the engine.

/** +1 = increasing chainage (outbound), -1 = decreasing (inbound). */
export type Dir = 1 | -1;

/** Where a number came from. Every assumed operating parameter must carry one. */
export type Provenance = "UPSTREAM" | "ASSUMED" | "DERIVED" | "APPROXIMATE_GEO";

export interface Assumed<T> { value: T; provenance: Provenance; note: string }

export interface PlatformDef { id: string; name: string; lengthM: number }

export interface StationDef {
  id: string; name: string; code: string;
  chainageM: number;          // centre of the platform area
  lat: number; lon: number;   // map marker (APPROXIMATE_GEO)
  terminal: boolean;
  platforms: PlatformDef[];
  /** Passengers arriving per hour per direction of travel (ASSUMED, see scenario assumptions). */
  demandPerHour: { out: number; in: number };
}

export type BlockKind = "plain" | "station" | "loop";
export interface BlockDef {
  id: string; s0: number; s1: number;
  /** 1 = single track (bidirectional, exclusive); 2 = one track per direction. */
  tracks: 1 | 2;
  kind: BlockKind;
  /** Blocks of one single-track section may only be used by one direction at a time. */
  sectionId: string | null;
  stationId?: string;
}

export interface SpeedZone { id: string; s0: number; s1: number; limitMps: number; label: string; provenance: Provenance }

export interface WaypointDef { id: string; name: string; lat: number; lon: number }

export interface NetworkDef {
  id: string; name: string;
  waypoints: WaypointDef[];
  stations: StationDef[];
  blocks: BlockDef[];
  zones: SpeedZone[];
}

export interface TrainsetDef {
  id: string; name: string; consistId: string; seatsPerPassengerCar: number; passengerCars: number;
  /** Optional: the set enters the model at its first stop at this time instead of being staged at t = 0 (it waits if the platform is taken). */
  enterAtS?: number;
  /** Optional: after its last service the set leaves the model (blocks released) once alighting ends, instead of standing there. */
  leavesAtEnd?: boolean;
}

export interface StopTime {
  stationId: string;
  /** Scheduled arrival / departure, seconds after scenario start. First stop has no arrival, last no departure. */
  arr: number | null; dep: number | null;
  /** Platform planned by the timetable (the dispatcher may override). */
  platformId?: string;
}

export interface ServiceDef {
  id: string; label: string; trainsetId: string; dir: Dir; priority: number;
  stops: StopTime[];
}

export type ScenarioEvent =
  | { at: number; kind: "tsr"; id: string; s0: number; s1: number; limitMps: number; until: number | null; label: string }
  | { at: number; kind: "delay"; serviceId: string; seconds: number; label: string }
  | { at: number; kind: "failure"; serviceId: string; holdSeconds: number; label: string }
  | { at: number; kind: "closure"; blockId: string; until: number | null; label: string };

export interface Scenario {
  id: string; title: string; description: string;
  operatorId: string; network: NetworkDef;
  trainsets: TrainsetDef[]; services: ServiceDef[];
  events: ScenarioEvent[];
  /** Wall-clock label for t = 0, seconds after midnight. */
  clockStart: number;
  durationS: number;
  /** Optional: platform service vehicles (baggage, catering) dispatched to a car door when a service starts boarding here. */
  platformServices?: PlatformServiceDef[];
  /** Optional: run the scenario forward this many seconds when it is loaded, so the view opens at the interesting part. */
  startAtS?: number;
  /** Optional provenance banner shown above the simulation (defaults to the Toronto - Kitchener notice). */
  notice?: string;
  /** Optional names for the two directions of travel (dir +1 / -1). */
  dirLabels?: { out: string; in: string };
  /** Optional: no timetable; trains are dispatched by the user. The run does not end when every train has arrived. */
  sandbox?: boolean;
  /** Optional: trainset template used for user-dispatched trains (and passenger capacity when there are no trainsets). */
  dispatchTemplate?: Omit<TrainsetDef, "id" | "name" | "enterAtS" | "leavesAtEnd">;
  /** All assumed operating parameters (also surfaced in the UI and docs). */
  assumptions: Record<string, Assumed<number | string>>;
}

export type DispatchCommand =
  | { type: "hold"; trainId: string }
  | { type: "release"; trainId: string }
  | { type: "platform"; trainId: string; platformId: string }
  | { type: "priority"; trainId: string; priority: number }
  | { type: "delay"; trainId: string; seconds: number }
  | { type: "tsr"; s0: number; s1: number; limitMps: number; label: string }
  | { type: "clear_tsr"; id: string }
  /** New train enters the line at `from` and runs to `to` (no timetable: it leaves when boarded and runs as soon as the line allows). */
  | { type: "dispatch"; from: string; to: string; stops?: "all" | "express" }
  /** A train standing at a station after its last run is sent on to another station. */
  | { type: "send"; trainId: string; to: string; stops?: "all" | "express" }
  /** A train standing at a station after its last run leaves the model (blocks released). */
  | { type: "remove"; trainId: string };

export type TrainState =
  | "scheduled"   // not yet staged
  | "boarding"    // at origin, passengers boarding
  | "waiting"     // holding for departure conditions
  | "running"
  | "braking_for_stop"
  | "waiting_authority"
  | "dwelling"
  | "failed"
  | "arrived";

export interface EventLogEntry { t: number; kind: string; trainId?: string; stationId?: string; blockId?: string; message: string }

/** A platform service vehicle task (ASSUMED parameters). The vehicle leaves a depot at one platform end, drives to the
 *  door of the given car, loads for loadS, then returns; the train may not depart until loading is done. */
export interface PlatformServiceDef {
  stationId: string; kind: "catering" | "baggage"; label: string;
  /** index into the consist's vehicles (0 = locomotive) */
  vehicleIndex: number;
  loadS: number; speedMps: number;
  /** depot at the platform end with lower (-1) or higher (+1) chainage */
  depotEnd: -1 | 1;
}

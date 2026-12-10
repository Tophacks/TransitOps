// Fleet SCENARIO configuration for RailOps: which nodes, corridors and network boundaries exist and how many trainsets there are.
// This is a configurable scenario, NOT a real-world VIA schedule. Every number below is a simulation assumption
// (run times, layovers, service intervals, fleet size) and may be replaced by passing a different object to `new Fleet({ scenario })`.

/** Lifecycle states of a trainset (the vehicles in it share the state; a spare vehicle has its own status). */
export const STATES = Object.freeze({
  STORED: "stored",
  PREPARING: "preparing",
  AWAITING_DEPARTURE: "awaiting_departure",
  IN_SERVICE: "in_service",                         // in passenger service
  TURNING_AROUND: "turning_around",
  DEADHEADING: "deadheading",                       // empty-stock movement, no passengers
  AWAITING_REASSIGNMENT: "awaiting_reassignment",
  MAINTENANCE: "maintenance",                       // servicing, inspection or repair
  OUT_OF_SERVICE: "out_of_service",
  RETURNING: "returning_to_operation",
});

/** Allowed transitions. Anything else is refused (or walked through the shortest legal path when the caller asks for `walk`). */
export const TRANSITIONS = Object.freeze({
  stored: ["preparing", "awaiting_reassignment", "maintenance", "out_of_service"],
  preparing: ["awaiting_departure", "awaiting_reassignment", "stored", "maintenance", "out_of_service", "deadheading"],
  awaiting_departure: ["in_service", "deadheading", "preparing", "awaiting_reassignment", "stored", "maintenance", "out_of_service", "turning_around"],
  in_service: ["awaiting_departure", "turning_around", "awaiting_reassignment", "deadheading", "maintenance", "out_of_service", "stored"],
  turning_around: ["awaiting_departure", "in_service", "deadheading", "awaiting_reassignment", "stored", "maintenance", "out_of_service"],
  deadheading: ["awaiting_reassignment", "awaiting_departure", "preparing", "turning_around", "in_service", "stored", "maintenance", "out_of_service"],
  awaiting_reassignment: ["preparing", "awaiting_departure", "deadheading", "turning_around", "stored", "maintenance", "out_of_service", "in_service"],
  maintenance: ["returning_to_operation", "out_of_service"],
  out_of_service: ["maintenance", "returning_to_operation", "stored"],
  returning_to_operation: ["stored", "awaiting_reassignment", "preparing", "maintenance", "out_of_service"],
});

export const SERVICEABLE_STATES = new Set(["stored", "preparing", "awaiting_departure", "in_service", "turning_around", "deadheading", "awaiting_reassignment", "returning_to_operation"]);

/**
 * The default scenario:
 *   OTT  Ottawa            modelled in 3D (RailOps world); its west end is the network boundary OTT.W (towards Fallowfield)
 *   TOR  Toronto Union     NOT modelled: an abstract node with a station and a yard (a stand-in for "Union Station")
 *   SAR  Sarnia            NOT modelled: an abstract terminal
 *   OTT-TOR, TOR-SAR       corridors with an abstract run time (assumption)
 * Group A sets run Ottawa-Toronto, then Toronto-Sarnia and back; group B sets only shuttle Ottawa-Toronto.
 */
export function defaultScenario() {
  return {
    id: "default-ott-tor-sar",
    note: "Configurable fleet scenario; run times, fleet size and patterns are assumptions, not a real-world timetable.",
    nodes: {
      OTT: { label: "Ottawa", modelled: true, yard: true, workshop: true },
      TOR: { label: "Toronto Union", modelled: false, yard: true, workshop: true },
      SAR: { label: "Sarnia", modelled: false, yard: false, workshop: false },
    },
    corridors: {
      "OTT-TOR": { a: "OTT", b: "TOR", runS: 6000, km: 450, label: "Ottawa - Toronto" },
      "TOR-SAR": { a: "TOR", b: "SAR", runS: 5400, km: 250, label: "Toronto - Sarnia" },
    },
    boundaries: {
      "OTT.W": { node: "OTT", corridor: "OTT-TOR", label: "Ottawa approach, west end (towards Fallowfield)", network: "RAILOPS-OTT" },
    },
    // Fleet: `home` is where each set starts; `state`/`place` its starting condition. `spareCoaches` are loose cars (no trainset) at a node.
    fleet: {
      sets: 14,
      homes: [
        // sets 1-6 are introduced by the World demo on the Ottawa tracks (see World._demoScript) and are marked `modelled`
        { count: 6, node: "OTT", place: "modelled" },
        { count: 5, node: "TOR", place: "inbound", towards: "OTT" },     // sets 7-11 arrive at Ottawa over the demonstration
        { count: 2, node: "OTT", place: "yard", state: "stored" },       // sets 12-13: stored at the Ottawa depot, not on the modelled tracks
        { count: 1, node: "TOR", place: "yard", state: "stored" },       // set 14: stored at Toronto
      ],
      spareCoaches: [{ node: "OTT", count: 1 }, { node: "TOR", count: 1 }],
      fuelStartFraction: 0.85,
    },
    timing: { prepareS: 900, turnaroundS: 1200, layoverS: 900, maintenanceS: 4 * 3600, servicingS: 2 * 3600, returnS: 600, yardDwellS: 1800 },
    servicing: { intervalKm: 6000, fuelLowFraction: 0.2, refuelFraction: 0.95, fuelKgPerKm: 4 },   // assumptions
    loads: { default: 60 },                                  // passengers boarded per passenger service (assumption)
    patterns: {
      A: ["OTT>TOR", "TOR>SAR", "SAR>TOR", "TOR>OTT"],      // Ottawa-Toronto, then Toronto-Sarnia and back, then home
      B: ["OTT>TOR", "TOR>OTT"],                             // shuttle
    },
    patternOf: (index) => (index % 2 === 0 ? "A" : "B"),    // set index (0-based) -> pattern
  };
}

/** A continuous-operation scenario for the integrated World: no scripted demo, all sets are rotated by the planner. */
export function continuousScenario() {
  const sc = defaultScenario();
  sc.id = "continuous-ott-tor-sar";
  sc.fleet.sets = 12;
  sc.fleet.homes = [
    { count: 3, node: "OTT", place: "modelled" },                     // stabled on the Ottawa tracks at start
    { count: 7, node: "TOR", place: "yard" },                         // at Toronto, sent to Ottawa by the planner
    { count: 1, node: "SAR", place: "yard" },                         // at Sarnia: repositioned (deadheaded) onto its pattern
    { count: 1, node: "OTT", place: "yard", state: "stored" },
  ];
  sc.nodes.SAR.yard = true;
  return sc;
}

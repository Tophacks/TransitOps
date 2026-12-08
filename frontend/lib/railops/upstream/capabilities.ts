// RailwayAssets capability register. This is the single place that says, for every capability RailOps
// wants, whether it comes from upstream, is partly available, or is a TEMPORARY TransitOps abstraction.
// Each non-INTEGRATED entry points at an upstream integration requirement (docs/railops/UPSTREAM_INTEGRATION_REQUIREMENTS.md).
// tests/railops-upstream-compat.test.mjs fails if an entry lacks a requirement id or the document lacks the id.
//
// RailwayAssets is read-only for TransitOps: nothing here asks upstream to change, it records what is missing.

export type CapabilityStatus =
  | "INTEGRATED"    // consumed from upstream as-is
  | "PARTIAL"       // consumed, with a documented gap
  | "PLACEHOLDER"   // TransitOps temporary abstraction in use
  | "NOT_USED";     // exists upstream but RailOps does not consume it (yet)

export interface Capability {
  id: string;
  title: string;
  status: CapabilityStatus;
  upstream: string;            // what upstream provides today
  transitops: string;          // how RailOps uses it / what stands in for it
  requirement?: string;        // UR-nn; mandatory unless INTEGRATED
  replaceWhen?: string;        // trigger for removing the temporary abstraction
}

export const CAPABILITIES: Capability[] = [
  { id: "asset.locomotive.scv42", title: "Siemens Charger SCV-42 locomotive", status: "INTEGRATED",
    upstream: "GLB LOD0-2, spec, metadata (FOUNDER APPROVED 2026-12-06)", transitops: "Loaded by the 3D inspector from the pinned import" },
  { id: "asset.coach.venture", title: "Siemens Venture passenger coach", status: "INTEGRATED",
    upstream: "GLB LOD0-2, spec, metadata (FOUNDER APPROVED 2026-12-06)", transitops: "Loaded by the 3D inspector from the pinned import" },
  { id: "asset.cabcar.venture", title: "Siemens Venture cab car", status: "INTEGRATED",
    upstream: "GLB LOD0-2, spec, metadata (FOUNDER APPROVED 2026-12-06)", transitops: "Loaded by the 3D inspector from the pinned import" },
  { id: "consist.venture-standard-6", title: "VIA Rail six-vehicle consist", status: "INTEGRATED",
    upstream: "Consist spec + browser lab data (loco, 4 coaches, cab car; loco at the A end)", transitops: "Physics and 3D layout both derive from the same lab data" },
  { id: "consist.cab-leading", title: "Cab-car-leading consist (push-pull return runs)", status: "PARTIAL",
    upstream: "Consist spec exists; no browser lab-data export for it", transitops: "Return runs use the locomotive-leading lab data (orientation not modelled in physics)",
    requirement: "UR-02", replaceWhen: "AVAILABLE at d63dfc4 (vendored: viewer/data/...-cab-leading.json, not yet wired into the adapter); was: upstream exports viewer/data/via-rail.venture-standard-6-cab-leading.json" },
  { id: "infra.track.ballasted-standard", title: "Standard ballasted railway track", status: "PARTIAL",
    upstream: "Generator + registry entry only; no exported mesh, no specification (generators/infrastructure/track.py)", transitops: "3D inspector sweeps a PLACEHOLDER rail/tie/ballast section using dimensions visible in the upstream viewer",
    requirement: "UR-04", replaceWhen: "AVAILABLE at d63dfc4 (track-section spec vendored; GLB not imported); was: upstream exports a track GLB or a track cross-section specification" },
  { id: "physics.l1.browser", title: "Longitudinal physics (browser L1 port)", status: "PARTIAL",
    upstream: "TrainL1JS: per-vehicle forces, traction/adhesion/braking/energy; tangent track, constant gradient, no wind, no curve resistance", transitops: "One TrainL1JS per running train; RailOps sets gradient per step from an optional profile (default 0)",
    requirement: "UR-01", replaceWhen: "AVAILABLE at d63dfc4 (gradient as a function of s, per vehicle; adapter still passes a number); was: upstream browser port supports a chainage-dependent gradient and curve resistance" },
  { id: "physics.l1.python", title: "Longitudinal physics (Python L1/L2 reference)", status: "NOT_USED",
    upstream: "railwayassets.physics (MATHEMATICALLY VERIFIED); the browser port is cross-checked against it upstream", transitops: "Not called at runtime (RailOps is a browser simulation). Planned use: offline golden-trace cross-checks",
    requirement: "UR-05", replaceWhen: "a packaged, versioned Python distribution or a trace-export CLI is published upstream" },
  { id: "physics.l2.couplers", title: "L2 coupler / slack dynamics", status: "NOT_USED",
    upstream: "TrainL2 in Python only", transitops: "Not used; RailOps needs only train-level motion",
    requirement: "UR-05", replaceWhen: "needed for slack-action or in-train force studies" },
  { id: "geometry.alignment.browser", title: "Track alignment and vehicle positioning (browser)", status: "PARTIAL",
    upstream: "Track (straight/arc/clothoid) and vehiclePose in a local metric frame", transitops: "Used by the 3D inspector (straight and R600 oval) to seat the consist on the rails",
    requirement: "UR-03", replaceWhen: "upstream adds georeferencing and polyline/curve fitting" },
  { id: "geometry.geodetic-alignment", title: "Georeferenced corridor alignment", status: "PLACEHOLDER",
    upstream: "None (alignments are local x/y metres)", transitops: "core/geo.ts Polyline: lat/lon polyline with cumulative chainage; no curves, no cant, no elevation",
    requirement: "UR-03", replaceWhen: "PARTLY AVAILABLE: Brockville - Ottawa geometry (NRWN-fitted, estimated) is used via the corridor channel @ 5ac95d6 (unmerged branch); Toronto - Kitchener still placeholder; was: upstream provides a geodetic alignment + elevation/curvature export for a corridor" },
  { id: "infra.stations", title: "Station and platform assets", status: "PLACEHOLDER",
    upstream: "None (ROADMAP v0.4: terminal/platform infrastructure, Experiment F)", transitops: "Platform = placeholder box in the inspector; platforms are data records in the scenario",
    requirement: "UR-06", replaceWhen: "AVAILABLE at d63dfc4 (terminal layout n6 + platform spec vendored; Union scene not yet switched); was: upstream publishes platform/station assets with edge-offset and height specifications" },
  { id: "infra.signalling", title: "Signalling, block and interlocking model", status: "PLACEHOLDER",
    upstream: "None", transitops: "model/signalling.ts: fixed blocks, reservations, single-track section exclusion (simplified)",
    requirement: "UR-08", replaceWhen: "upstream publishes signalling/block infrastructure" },
  { id: "infra.turnouts", title: "Turnout and junction geometry", status: "PLACEHOLDER",
    upstream: "None (listed as not yet implemented in VALIDATION.md)", transitops: "Passing loops are abstract two-track blocks; no switch geometry or speed over turnouts",
    requirement: "UR-09", replaceWhen: "AVAILABLE at d63dfc4 (turnout alignments, throat routes, ASSUMED diverging speeds vendored; not yet used); was: upstream implements turnout geometry" },
  { id: "physics.payload", title: "Passenger payload mass in the physics", status: "PLACEHOLDER",
    upstream: "Fixed vehicle mass; no payload input in the browser port", transitops: "Passenger counts are tracked for dwell and analytics but do not change train mass",
    requirement: "UR-10", replaceWhen: "AVAILABLE at d63dfc4 (TrainL1JS payload option, withPayload; not yet wired); was: upstream browser port accepts a payload mass per vehicle" },
  { id: "physics.line-speed", title: "Line speed limits along the alignment", status: "PLACEHOLDER",
    upstream: "Python Alignment.speed_limit(s); not in the browser port", transitops: "Speed zones and temporary restrictions are scenario data enforced by the RailOps driver model",
    requirement: "UR-12", replaceWhen: "AVAILABLE at d63dfc4 (speedLimit option, profile.stepLimits; informational only upstream); was: browser port exposes alignment speed limits" },
  { id: "fleet.other-operators", title: "GO Transit, Ontario Northland and freight rolling stock", status: "PLACEHOLDER",
    upstream: "Planned (ROADMAP v0.4); not committed", transitops: "Operator/trainset records are data; only the VIA Venture consist exists",
    requirement: "UR-11", replaceWhen: "upstream commits those vehicle specifications and assets" },
  { id: "asset.doors", title: "Passenger doors on rolling stock", status: "INTEGRATED",
    upstream: "Venture coach/cab-car doors variant GLB (LOD1) with leaf nodes, doors contract 1.0.0 (metadata `doors`) and viewer/js/doors.js (doorTranslation, stepDoor); timings ASSUMED upstream, visual status AWAITING VISUAL REVIEW",
    transitops: "Union scene loads the doors variant and moves the leaf nodes with doorTranslation(); only the vestibule behind the opening is a TransitOps placeholder. Engine door chainages are cross-checked against train_position.doorPositions()" },
  { id: "energy.fuel", title: "Fuel and energy accounting", status: "INTEGRATED",
    upstream: "Energy accumulators in TrainL1JS (fuel mass, traction, braking, hotel)", transitops: "Litres = fuel mass / 835 kg/m3 (upstream physics/core/constants.py DIESEL_DENSITY)" },
  { id: "environment.rail-condition", title: "Rail adhesion condition", status: "INTEGRATED",
    upstream: "dry / wet / snow / ice / leaves / contaminated / sanded_wet factors", transitops: "Selectable per scenario; default dry" },
];

export function capabilitySummary(): Record<CapabilityStatus, number> {
  const out: Record<CapabilityStatus, number> = { INTEGRATED: 0, PARTIAL: 0, PLACEHOLDER: 0, NOT_USED: 0 };
  for (const c of CAPABILITIES) out[c.status]++;
  return out;
}

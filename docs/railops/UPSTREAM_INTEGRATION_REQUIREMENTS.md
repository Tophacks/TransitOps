# Upstream integration requirements (RailwayAssets)

RailwayAssets is a **read-only upstream dependency** of TransitOps. This session did not modify, branch or open pull
requests against it. Where RailOps needs something upstream does not yet provide, the need is recorded here, a clearly
labelled temporary abstraction is used in TransitOps (see `frontend/lib/railops/upstream/capabilities.ts`), and the
requirement names the trigger on which the abstraction is replaced.

These are requests for the upstream maintainers to consider, not commitments. Numbering is stable; UR-07 is unused.
A compatibility test fails if a non-integrated capability cites a requirement that has no heading here.

## UR-01
**Gradient and curve resistance as functions of chainage (browser physics).** `TrainL1JS` accepts one constant gradient and models tangent track. RailOps sets the gradient each step from an optional profile (default flat) and ignores curve resistance. *Replace when:* the browser port supports chainage-dependent gradient and curve resistance.

*Upstream status at `d63dfc4`:* addressed (gradient as a function of s evaluated at each vehicle centre; curve resistance per vehicle). Vendored; adapter wiring pending.

## UR-02
**Browser lab-data export for the cab-car-leading consist.** The consist spec exists but no browser lab JSON does. Return (push-pull) runs reuse the locomotive-leading data; orientation is not modelled in the physics. *Replace when:* `via-rail.venture-standard-6-cab-leading` lab data is exported.

*Upstream status at `d63dfc4`:* addressed (`via-rail.venture-standard-6-cab-leading.json`, run with reverser −1). Vendored; adapter wiring pending.

## UR-03
**Georeferenced corridor alignment.** Upstream alignments are local metric `x/y`. RailOps uses a TransitOps-owned lat/lon polyline (`core/geo.ts`, approximate waypoints) with no curvature, cant or elevation. *Replace when:* upstream provides a geodetic alignment with curvature and elevation for a corridor, and polyline/curve fitting.

*Upstream status at `5ac95d6` (unmerged branch `claude/corridor-ottawa`):* addressed for Brockville – Smiths Falls – Ottawa only (NRWN-fitted, estimated, no elevation). Used through the corridor channel. Toronto – Kitchener still uses the TransitOps polyline.

## UR-04
**Standard ballasted track as an asset.** Only a generator and registry entry exist; no mesh or cross-section specification. The 3D inspector sweeps a placeholder rail/tie/ballast section. *Replace when:* a track GLB or a published cross-section specification exists.

*Upstream status at `d63dfc4`:* addressed (`track.standard-ballasted.straight-50m.glb`, `standard_track_section.json`). Section spec vendored; placeholder swap pending.

## UR-05
**Packaged Python physics / trace-export CLI.** The verified Python L1/L2 reference is not consumed at runtime. Planned use is offline golden-trace cross-checks against the browser port. *Replace when:* a versioned distribution or trace-export CLI is published. L2 coupler dynamics are likewise unused until in-train force studies need them.

## UR-06
**Station and platform assets.** None upstream (upstream roadmap lists terminal/platform infrastructure). Platforms are data records in the scenario and a placeholder box in the inspector. *Replace when:* platform assets with edge-offset and height specifications are published.

*Upstream status at `d63dfc4`:* addressed (platform asset, generic Union-style terminal layout N = 6, door-to-platform positioning). Vendored; Union scene switch pending.

## UR-08
**Signalling, block and interlocking infrastructure.** None upstream. RailOps implements simplified fixed blocks, reservations and single-track exclusion in `model/signalling.ts`. This is not a signalling-system model. *Replace when:* upstream publishes signalling/block infrastructure.

## UR-09
**Turnout and junction geometry.** Not implemented upstream. Passing loops are abstract two-track blocks with no switch geometry or diverging-speed limit. *Replace when:* turnout geometry is implemented upstream.

*Upstream status at `d63dfc4`:* addressed (turnout alignments No. 8/15/20, terminal throat routes; diverging speeds computed and ASSUMED upstream). Vendored; not yet used.

## UR-10
**Passenger payload mass.** Vehicle mass is fixed in the browser port. Passenger counts drive dwell and analytics but do not change train mass. *Replace when:* the browser port accepts a payload mass per vehicle.

*Upstream status at `d63dfc4`:* addressed (`payload` option and `withPayload`). Vendored; adapter wiring pending.

## UR-11
**Other operators' rolling stock** (GO Transit, Ontario Northland, freight). Operator records exist as planned placeholders only; just the VIA Venture consist is real. *Replace when:* upstream commits those vehicle specifications and assets.

## UR-12
**Line speed limits along the alignment in the browser port.** Python has `Alignment.speed_limit(s)`; the browser port does not. Speed zones and temporary restrictions are scenario data enforced by the RailOps driver model. *Replace when:* the browser port exposes alignment speed limits.

*Upstream status at `d63dfc4`:* partly addressed (`speedLimit` option is informational; no enforcement upstream, RailOps keeps its driver model).

## UR-13
**Passenger doors as animatable parts.** Upstream already publishes the door *positions* (asset metadata sockets `door_left` / `door_right`: one door per side at the No. 2 end, floor 1.296 m; inferred from photographs) and the *width* (vehicle spec `geometry.side_door_width` = 0.864 m, manufacturer verified). RailOps uses both. What is missing is door geometry: the door is painted into the body, so nothing can open. The Union scene shows a TransitOps-owned dark doorway and a body-coloured leaf that slides toward the car centre while the engine reports doors open (door height 1.95 m ASSUMED). *Replace when:* upstream exports separate door leaf meshes/pivots with stable node names, door height and travel, and a nominal open/close duration.

*Upstream status at `d63dfc4`:* **resolved and integrated.** Doors variant GLBs with leaf nodes, doors contract 1.0.0 and `doors.js`; the Union scene uses them and the TransitOps door panels were removed.

## UR-14
**Passengers viewer: changing station stops the 3D view.** TransitOps hosts `viewer/passengers.html` verbatim (demo channel, `4595eab`) and links it from the landing page. It opens at Bramalea and runs correctly there. Choosing another station in the Station list throws `Cannot read properties of undefined (reading 'track_now')` from the animation frame (`viewer/js/passengers_view.js`, `frame()` reads `sim.trains` / `live.track_now` while `selectStation()` is still loading the new station), and the render loop stops: people and panels freeze and the new station model never appears. Reproduced on an untouched upstream checkout served locally, so it is not a hosting problem. *Request:* guard `frame()` while a station loads (or keep the loop alive on error), and optionally accept `?station=<id>` so TransitOps can link straight to Ottawa, Smiths Falls or Fallowfield. TransitOps does not patch its copy; it re-syncs the demo channel when upstream fixes this.

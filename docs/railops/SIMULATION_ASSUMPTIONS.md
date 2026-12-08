# RailOps simulation assumptions

**Nothing here represents actual VIA Rail operations.** The Toronto–Kitchener scenarios are illustrative. Each parameter
carries a provenance label in `scenarios/via-toronto-kitchener.ts`: `UPSTREAM` (from RailwayAssets), `ASSUMED`,
`DERIVED` (computed from other values) or `APPROXIMATE_GEO` (hand-placed coordinates).

- **Geography:** 11 approximate lat/lon waypoints (about 99.2 km) Union–Guelph–Kitchener. Not surveyed; no curvature, elevation or cant.
- **Stations:** Union (3 platforms), Guelph (2), Kitchener (2). Platform counts are assumed.
- **Track layout:** double track to Georgetown, then single-track sections SEC-1..4 with passing loops at Acton (`ACT-LP`) and Breslau (`BRS-LP`). Entirely assumed.
- **Speed zones:** 40/80/100/90 km/h, assumed. Temporary speed restrictions are scenario events.
- **Timetable:** derived from measured free-run times of the physics model (57.8 and 18.6 min) plus about 7% pad; dwell at Guelph 3 min. Not a real timetable.
- **Signalling:** fixed blocks with reservations, single-track exclusion and opposing-direction exclusion per section. Not a model of any real signalling system.
- **Driver:** automatic braking-envelope controller using the service deceleration measured from the upstream physics (about 1.20 m/s², lag 2.6 s). No driver variability.
- **Passengers:** fluid (non-individual) boarding/alighting with assumed rates and demand.
- **Physics:** upstream browser L1 on level track, dry rail by default; passenger mass not added (UR-10).
- **Fuel:** upstream fuel mass converted to litres with upstream's diesel density, 835 kg/m³.
- **Determinism:** fixed 0.1 s step, no randomness, no wall-clock; identical scenario and commands give identical runs.

## Union Station scenario (`union-terminal`)
- Illustrative morning peak: two inbound sets (RO-10, RO-12) reach Union six minutes apart, both planned for platform 1; one set (RO-11) departs; turnarounds follow. Times and platform numbers are assumed.
- Platform layout in the 3D scene (six platform tracks in pairs around three island platforms — 10.4 m across an island, 4.6 m between pairs — fed by two approach leads; earlier versions had three tracks; island platforms 250 m long, 1.25 m high with the edge 1.75 m from track centre (assumed level boarding with the upstream door floor at 1.296 m), an S-curve throat with R = 400 m, a canopy and a concourse block) is a TransitOps placeholder, not Union's real layout (UR-06, UR-09).
- **Route lock (ASSUMED):** a dispatcher platform change is refused once the nose is within 450 m of the stopping mark, because a route cannot be switched while the train is in the throat.
- **Doors (ASSUMED):** open 8 s after boarding/alighting starts, closed 30 s before the earliest departure time, and closed whenever the train moves. At a terminal the doors open for alighting for at least 60 s. Door positions and width are upstream (sockets and spec); the doorway, sliding leaf and 1.95 m height are placeholders (UR-13). The door is drawn as a plug door (leaf steps out, then slides toward the car centre), with the leaf in the body's livery bands, two window panes, a painted vestibule and a yellow/black threshold plate, modelled on a reference photo of a Venture door; proportions are estimated by eye.
- Platform assignment itself (planned, automatic re-assignment when busy, dispatcher override) is the real RailOps engine logic. Two back-to-back arrivals use different platform tracks; two sets standing on one platform track are not modelled yet.
- **Platform service vehicles: none in the Union scenario.** VIA states that checked baggage is not available on Corridor trains because they have no baggage cars, so no baggage tug is modelled. How Venture catering is restocked (at Union from the platform, or at the maintenance centre) is not documented in any source found; it is left out rather than invented. The engine supports optional `platformServices` (a vehicle drives from a platform-end depot to a car door, loads, returns; departure waits for it) for scenarios where such servicing is sourced.
- **Door-position markers:** yellow "Car N" tiles at the platform edge where each passenger door will stand when the train stops at its mark. Positions come from the engine (upstream door sockets plus the consist's orientation); a train stops within the engine's tolerance of the mark (up to 10 m short), so the doors can be displaced from the markers by that stopping error.
- **Consist orientation:** the consist keeps its physical order through a terminal turnaround, so after an odd number of runs the cab car leads and the locomotive is at the rear (push-pull). The physics still uses the locomotive-leading data (UR-02).

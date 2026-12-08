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
- **Doors (ASSUMED):** open 8 s after boarding/alighting starts, closed 30 s before the earliest departure time, and closed whenever the train moves. At a terminal the doors open for alighting for at least 60 s. Door positions, width, leaves and their plug-and-slide motion are upstream (RailwayAssets doors variant and doors contract 1.0.0, from `d63dfc4`; upstream marks leaf height, plug travel and the 3.0 s / 3.5 s timings as estimated/ASSUMED and the variant AWAITING VISUAL REVIEW). Only the painted vestibule behind the opening and the yellow/black threshold plate are TransitOps placeholders.
- Platform assignment itself (planned, automatic re-assignment when busy, dispatcher override) is the real RailOps engine logic. Two back-to-back arrivals use different platform tracks; two sets standing on one platform track are not modelled yet.
- **Platform service vehicles: none in the Union scenario.** VIA states that checked baggage is not available on Corridor trains because they have no baggage cars, so no baggage tug is modelled. How Venture catering is restocked (at Union from the platform, or at the maintenance centre) is not documented in any source found; it is left out rather than invented. The engine supports optional `platformServices` (a vehicle drives from a platform-end depot to a car door, loads, returns; departure waits for it) for scenarios where such servicing is sourced.
- **Door-position markers:** yellow "Car N" tiles at the platform edge where each passenger door will stand when the train stops at its mark. Positions come from the engine (upstream door sockets plus the consist's orientation); a train stops within the engine's tolerance of the mark (up to 10 m short), so the doors can be displaced from the markers by that stopping error.
- **Consist orientation:** the consist keeps its physical order through a terminal turnaround, so after an odd number of runs the cab car leads and the locomotive is at the rear (push-pull). The physics still uses the locomotive-leading data (UR-02).


## Brockville – Ottawa corridor (scenarios `corridor-2026-12-09/12/13`)
- **Sourced:** the timetable is VIA's published schedule for that day (VIA GTFS, Open Government Licence – Canada), converted upstream. These are planned times, not actual running. Some Brockville pass times are estimated upstream (trains that do not stop there).
- **Upstream, estimated:** geometry fitted to NRCan NRWN Ontario v2.0 centre-lines (source accuracy about 10 m, 2016/17 vintage), run flat (no elevation in the source). Section speed caps (BRK–SF 94.3, SF–FF 135.1, FF–OTT 63.5 km/h) are fitted upstream so one simulated set matches the shortest scheduled time; they include padding and are not speed limits.
- **Upstream, assumed or founder input:** passing places (Smiths Falls 2 tracks, Dwyer Hill, Fallowfield, Richmond unconfirmed, Brockville 3 tracks), Ottawa 5 platform tracks plus 3 yard tracks, block signals about every 2.7 km, layouts and spacing. Brockville is a model boundary about 2 km north of the station; the CN Kingston Sub junction is not modelled.
- **TransitOps, assumed:** each VIA trip is its own trainset (which set works which trip is not in the feed); it enters at its first stop 10 min before departure and leaves the model after alighting at its last stop. A single line between two passing places is one direction-locked section. Platform choice is first free track. Demand (Brockville 40/h, Smiths Falls 15/h, Fallowfield 30–40/h, Ottawa 120/h in) and 300 seats per set are assumed, not ridership.
- **Corridor 3D view (display only, does not affect the simulation):** track, crossovers and station models are upstream (estimated geometry, assumed layouts). Which track a train uses at a two-track place follows the engine's platform (stations) or its direction (sidings: towards Ottawa on track 1); the sideways path between tracks is a smooth ramp (about 1 in 20), not the real turnout geometry. Ground, fields and trees are illustrative scenery from a fixed seed, not land-cover data; the ground is flat (no elevation upstream). The Follow clock sun is computed for Ottawa in early December. Each station model's own site plate (`station_ground`) is hidden in this view because it sits at the scene ground level.
- Result on the weekday (tests): all 15 trains complete; most arrive up to 7 min early (schedule padding), the worst arrives about 17 min late after waiting for opposing trains on the single line.

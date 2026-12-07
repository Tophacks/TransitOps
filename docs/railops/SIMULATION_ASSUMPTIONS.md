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

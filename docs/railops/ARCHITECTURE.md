# RailOps architecture

```
app/railops (UI)  ──►  useRailOps hook ──►  RailOpsEngine (deterministic, fixed step 0.1 s)
                                              ├─ model/network.ts      polyline, stop marks, speed zones, TSRs
                                              ├─ model/signalling.ts   fixed blocks, reservations, platforms
                                              ├─ model/driver.ts       braking-envelope controller
                                              ├─ model/passengers.ts   fluid boarding / alighting
                                              ├─ analytics.ts          KPIs from engine records
                                              └─ upstream/adapter.ts   TrainPhysics port ──► vendored RailwayAssets physics_l1.js
```

- **Ports and adapters.** TransitOps owns the `TrainPhysics` interface. `upstream/adapter.ts` is the only module that
  touches upstream code and validates the data contract on load. The physics module is injected, so a candidate upstream
  version can be tested without changing application code.
- **Vendored, hash-pinned import.** See `UPSTREAM_DEPENDENCIES.md`. Provides physics, alignment, data and GLB assets.
- **Engine.** Motion every 0.1 s step; signalling, station and dispatch logic at 1 Hz. No randomness or wall-clock, so
  runs are reproducible. Emits events, stop/run/hold records and a trace. Handles trainset turnaround (reverse, new
  physics instance, minimum turnaround), failures, closures, TSRs and dispatch commands (hold, release, platform override).
- **Scenarios** are data (`scenarios/`): `single-train`, `two-train-meet`, `disrupted`. Operators are listed in
  `operators/` (VIA experimental; GO Transit, Ontario Northland, freight as planned placeholders) so new operators add data
  rather than code paths.
- **Capability register** (`upstream/capabilities.ts`) lists every upstream capability as INTEGRATED / PARTIAL /
  PLACEHOLDER / NOT_USED with a UR-nn requirement and a replace-when trigger.
- **UI.** Landing page `/` links to `/grt?mode=live`, `/grt?mode=sim` and `/railops`. RailOps has a MapLibre map (block
  colouring, trains, stations, restrictions), schedule board, time-distance chart, occupancy strip, dispatch panel, event
  log, metrics and a three.js inspector rendering the upstream GLBs on upstream-aligned track. GRT code is unchanged apart from moving to `/grt`.
- **Provenance labels** (`UPSTREAM`, `ASSUMED`, `DERIVED`, `APPROXIMATE_GEO`) mark every parameter's origin.

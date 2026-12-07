# TransitOps roadmap

| Phase | Scope | Status |
|---|---|---|
| 1 | Landing page and navigation (GRT Live, GRT Simulator, RailOps); GRT moved to `/grt` | Done |
| 2 | RailwayAssets integration (pinned, hash-verified import, adapter) and 3D rolling stock | Done (track/station geometry are placeholders: UR-04, UR-06) |
| 3 | Single-train physics simulation | Done |
| 4 | Corridor and stations (Toronto–Kitchener, approximate geometry) | Done (illustrative) |
| 5 | Multiple trains, scheduling, dispatching, blocks | Done (simplified signalling, UR-08) |
| 6 | Passenger operations, disruptions, analytics | Done (fluid passenger model) |
| 7 | Adopt newer RailwayAssets releases | Tooling ready (`sync.mjs evaluate/sync`); only one version evaluated |
| 8 | Public demo, performance, validation | Not done: deployment untested, no empirical validation |

Updated after each milestone. Details: `docs/railops/`.

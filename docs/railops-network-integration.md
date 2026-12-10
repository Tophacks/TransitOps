# RailOps — one continuous Ottawa → Toronto Union → Sarnia railway

`/railops` is a single full-screen 3D environment backed by **one** simulation (`NetWorld`): one world, one clock, one graph, one
interlocking, one registry of vehicles, one passenger/staff/comms layer. There is no second engine. Everything below is a *scenario
on that world*; the earlier standalone corridor model (`lib/railops/net/`, `/railops/network`) is superseded (see "Retired").

## What was integrated

| Source | How | Commit / pin |
|---|---|---|
| RailwayAssets `claude/integration-v0.2` (authoritative, **read-only** here) | allow-list byte copy into `frontend/public/railops/ra/` (`npm run railops:verify` checks sha256) | `2ff4ea967b090b29ed0dc0032cf80d42acfc88a5` |
| TransitOps `claude/hopeful-ptolemy-31cz6o` (region: Ottawa–Brockville line layer, streaming 3D view) | merged (`fbcf70f`) | – |
| TransitOps `claude/youthful-lovelace-8971sd` (fleet registry/lifecycle) | merged (`545144d`); supersedes `project-thread-9x7cmq`, which was therefore **not** merged | – |
| TransitOps `claude/cool-faraday-ei15aa` | **not merged**: a divergent second implementation (own engine, vendor tree, add/add conflicts on the page and CSS); merging it would replace RailOps with a different engine | – |
| This branch `claude/great-tesla-9nhmzr` | `NetWorld`, graph build from the export, NetFleet, GO stock/services, maintenance round trip, unified view | see `git log` |

Network data: `railwayassets.rail-network/1.0.0` (`railnet/data/export/network.json`) + `section_speeds.json`, all 19 yard
specifications, `docs/RAILNET.md`, `docs/YARDS.md`, `HANDOFFS.md`. The export's network is **735.6 km** between Ottawa and Sarnia
(the earlier 781 km estimate is retired); the built main line polyline is 733.8 km.

## Architecture

```
network/data.js      loads the export, section speeds and the 19 yard specs
network/build.js     export -> RailOps Network graph (1131 edges, 383 switches); +1 = towards Ottawa (export edges are flipped on load)
network/cps.js       control-point documents (tracks, faces, passing) for every export window, chained after the Ottawa-Brockville corridor
network/world.js     NetWorld extends RegionWorld extends World: ONE engine
                       - physics: RailwayAssets TrainL1JS per stock (Venture / GO MP40 + bilevel)
                       - interlocking (dynamic routes, switch locking), single-track stretch exclusion, rolling movement authority
                       - timetable trips, rosters, stops, passenger flow, comms, watchdog
                       - occupancy-aware routing, no reversal when a set continues in its direction of travel
                       - maintenance round trip over the explicit boundary BND.usrc-west-oakville
network/services.js  VIA scenario (assumed pattern, configurable density/days/through/tmc) and GO scenario (Lakeshore East, Kitchener)
network/fleet.js     NetFleet: persistent registry, consist assembly, yard capacities, conservation audit, snapshot/restore
network/places.js    places (stations, loops, yards, boundary) + main-line polyline for the view
network/runtime.js   page-lifetime singleton used by /railops
view/regionview.js   the one 3D view (streaming tiles, floating origin, instanced distant trains, full cars near the camera)
```

### Why one engine
`RegionWorld` was already a retrofit of the Ottawa station `World`; `NetWorld` runs the same line layer on the larger graph. The
retrofits to shared code (`region/world.js`, `sim/world.js`, `region/build.js`, `sim/network.js`) are flag-gated so the Ottawa–Brockville
region keeps identical behaviour (its 8 tests pass unchanged).

## Fleet

`NetFleet` models **targets from the brief, not confirmed allocations**: 32 VIA Venture trainsets (each 1 locomotive + 4 coaches + cab car,
permanent), 91 GO MP40 locomotives and 979 GO coaches/cab cars (an assumed 150 cab cars / 829 coaches). Vehicles have permanent ids
(`VIA-SCV-01`, `GO-MP-001`, `GO-BL-001`, `GO-CAB-001` …). VIA sets are never split. A GO consist is **assembled** from the pool of a
yard (one loco + coaches + a cab car) and can be dissolved back into it, so 91 locomotives are not 91 consists. Fleet size is
independent of services: vehicles not in a service sit in yards. Yard capacity (consists) = stabling tracks × units per track from the
yard specs; placing into a full yard is refused; the audit checks conservation (no vehicle lost, duplicated or invented), membership,
compatibility and capacity. Locations: yard node, in the network (bound to a simulation train), or at an explicit model boundary.

Active in the simulation (default scenario): 6–7 VIA sets and 4 GO consists; the rest of the registry is parked (counted, not drawn).

## Services (scenario, not a timetable)

Run times: VIA 52 (2026 bulletin) and VIA 85 (2007 timetable) from RailwayAssets docs; **departure times, frequencies, loads and which
trains run where are ASSUMED and configurable** (`viaScenario({density, days, through, tmc})`, `goScenario(...)`). Not every VIA train
runs Ottawa–Sarnia: the through pair 901/902 is an optional hypothetical. GO: Lakeshore East Union–Guildwood–Oshawa hourly, Kitchener
line Union–Malton–Brampton–Georgetown–Kitchener peak pairs. UP Express: **no rolling stock or track in the pinned export**; not simulated
(documented gap). External services (CN freight/Oakville Sub, etc.) lie beyond the boundaries and are not simulated.

## Maintenance round trip (the demonstration)

With `viaScenario({ tmc: true })` one physical set works Ottawa→Union 101, **drives from its Union platform (T5/T6) to the end of
`BND.usrc-west-oakville`** (interlocked like any move), hands over to the VIA Toronto Maintenance Centre (off-model; the registry shows it
at the boundary), is serviced for 3 h, re-enters over the same stub heading east, stops at Union and then works Union→Sarnia 84. The
same `Train` object and registry consist (`TS-01`) throughout; the integration test asserts it.

## Yards

All 19 yard specs are read and capacity-checked (`yardCapacities`). The export records an attachment for 11 of them, but every
attachment is *record only* (the yard track is in RailwayAssets' planning model, not on the graph), so RailOps **does not invent**
switches or leads for them: they are listed as places with status `record-only`, hold fleet stock, and are reachable only through the
registry. Eight yards have no attachment at all (Barrie, Bradford, Hamilton, Lewis Road, Milton, Richmond Hill (planned), Stouffville,
UP Express storage). The VIA TMC and Willowbrook RMF are *explicit boundary* facilities (`BND.usrc-west-oakville`). Ottawa's own yard is
the existing, fully modelled station yard. Full table: `docs/railops-topology-audit.md`.

## Verified vs provisional

* **Mathematically/structurally verified** (tests): graph is complete and continuous, every export edge/switch present, Ottawa routes to Sarnia, vehicle conservation, yard capacity, no interlocking violations over multi-day runs.
* **Software-tested only**: movement, meets, GO/VIA simultaneity, identity, snapshot/restore.
* **Visually checked**: Playwright screenshots (Union, Sarnia, Ottawa) in a real browser.
* **Not empirically validated**: timetable, speeds (section caps are the export's), track geometry (schematic west of Brockville; curvature/gradient BLOCKED upstream), signal positions, Union's 6-of-14 tracks, the double-track direction convention (ASSUMED: track 1 away from Ottawa), crossover use.

## Limitations / outstanding

* Dense stress scenario (`density: "dense"`, 6+4 daily VIA pairs plus GO) can still gridlock in single-track meets (greedy authority without look-ahead); the default service density runs clean for 3 days (tests).
* Stations west of Brockville have track and signals but no station building/platform model in the 3D view (RailwayAssets has station specs but no GLB for them in the pin).
* GO consists run as MP40 + 10 bilevel (the pinned physics data); doors animate only for VIA stock.
* Gradient/curvature blocked upstream; passenger crowd model only at the stations RailwayAssets has nav data for (Ottawa); elsewhere counts only.
* Retired: `lib/railops/net` (1-D corridor estimate) and its page.

## Upstream requests (RailwayAssets maintainers)

Corrections belong upstream; RailOps does not patch the model. Requests: (1) connect yard attachments as real track (leads, switches) for the
11 attached yards and give the other 8 an attachment or an explicit "unconnected" status; (2) add Bloor/Weston/Bramalea stations and the
Weston Sub/UP alignment (RN-D6); (3) publish crossover-direction/track-use conventions for double-track windows; (4) surveyed geometry
and gradients west of Brockville (blocked on NRCan data); (5) a GO bilevel cab-car consist (the pinned consist has none).

## Commands

```
npm run railops:verify          # vendored RailwayAssets files match the pin
npm run railops:audit           # regenerate docs/railops-topology-audit.md
npm run test:railops            # all RailOps suites (incl. network.test.mjs)
node e2e/verify-network-world.mjs   # browser test of the unified view (BASE_URL=http://localhost:3100)
```

## Test results (2026-12-10, pin 2ff4ea9)

| Check | Result | Kind |
|---|---|---|
| `npm run test:railops` (interlocking, world, fleet, fleet-world, infra, region, network) | 65 / 65 pass (≈6 min) | software test |
| `tests/railops/network.test.mjs` | 14 / 14 pass: graph completeness, track routing, 26 h VIA+GO day with 0 violations and all trips complete, simultaneous VIA/GO, bidirectional through trips, meets in loops, identity, TMC round trip of one set, fleet conservation/capacity/snapshot, 2 day run, bounded history | software test |
| `npm run railops:verify` | 233 files match RailwayAssets@2ff4ea9 | integrity |
| `npm run test:motion` (GRT) | 31 / 31 pass | regression |
| `npx tsc --noEmit` | clean | static |
| `e2e/verify-network-world.mjs` (Chromium, SwiftShader) | R1–R10 pass: places span Ottawa→Union→Sarnia, clock monotonic, runtime never recreated, follow keeps running, no page errors, no failed assets | browser |
| Vercel preview build of the branch | READY | build |

Performance (headless, one core): ≈ 1.8–3 s CPU per simulated hour with 10 trains (≈ 1 ms per simulated second); in the browser the view
stayed at 20–30 ms/frame average under software rendering (SwiftShader) with 70–110 draw calls away from stations.

Known behaviour: the watchdog logged ≤ 2 "train stationary > 40 min" events per simulated day in the mixed scenario; each recovered and every trip completed (a possible meet-hold inefficiency, not a deadlock). The dense stress scenario can still gridlock (see Limitations).

## Deployment

* Merged to `main` (fast-forward) at `b68793b`; Vercel production deployment `dpl_7DApsVLQ4yrgnGXLJsCsuE6ATvmQ` (project `transitops`) is READY and aliased to `transitops-phi.vercel.app`. The previous production deployment (`dpl_4JKK6pF6imRJCvEhDkLFG7q4i1g3`) remains available as the rollback target.
* Production site: https://transitops-phi.vercel.app/ — RailOps: https://transitops-phi.vercel.app/railops (the old `/railops/network` forwards there).
* Verified on production: `/railops` returns 200 with the unified-network page and the vendored 1.2 MB `network.json` asset is served. **Not done:** a real-browser run against the production URL — the build sandbox cannot reach that host; the identical build was exercised in Chromium locally and its Vercel preview built READY.

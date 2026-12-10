# RailOps — Phase 1: production stability (milestone report)

Branch `railops/phase1-stability`. Measured in headless Chromium with software WebGL (SwiftShader) and in Node; **no measurement on real GPUs yet** (see limitations).

## Confirmed defects and resolutions

| # | Defect (how it was confirmed) | Resolution |
|---|---|---|
| 1 | **Track gap Ottawa – Fallowfield.** `getNetRuntime` replaced `net.main` with the Ottawa – Sarnia axis after the graph was built; every section, block window and Ottawa approach piece evaluated `net.main` lazily and was drawn 68 – 90 km away (SEC.B32-OTT 85,990 m off). Trains on those edges followed kinked geometry and the physics threw "Rockl formula invalid below ~35 m radius" every frame, so the train from Ottawa never left. | Edges bind the fitted alignment at build time (`region/build.js`); the network axis is `net.line` (`network/runtime.js`). |
| 2 | **mm steps at joints** (export rounds section lengths to 1 cm; CP track fits vs alignment): up to 10 mm at section ends, 8.7 mm at the Ottawa entrance, 22 – 23 mm on the Ottawa crossover diagonals. | Chainage-exact section lengths; `closeJoints()` blends offsets <= 5 cm into the lower-ranked edge. Larger offsets are reported in `net.gaps`, never hidden. Every joint now closes to < 1 mm. |
| 3 | **Intentional second main (upstream phase 2):** the merge into the Ottawa approach started 60 m away from the end of track 2 (B32, between Ottawa and Fallowfield); track 2 joined the Smiths Falls, Loop 1 and Loop 2 windows with a 14.02 m sideways step (Fallowfield's offset used everywhere). | Per-window offsets; one smooth side change in SEC.B28-FF.2 (schematic flyover, documented as **estimated**); 200 m S-curve merge ending on the approach (min. radius ~730 m). |
| 4 | **Frozen / black view.** An exception in the frame callback stops three.js scheduling frames for good; no WebGL context-loss handling (canvas stays black); image-based lighting is a render target with no CPU copy. | Frame guard (errors counted and reported, loop continues); context loss is caught and waited on, restore regenerates GPU-only state; if the browser does not restore within 2.5 s the renderer is replaced (new canvas, controls and input rebound). Simulation, clock and fleet are never touched. |
| 5 | **Simulation blocking the frame loop:** up to 400 substeps per frame with no time budget, and the backlog kept growing when the cap was hit. | `RegionRuntime.step(dt, { budgetMs })`: 8 ms per frame, backlog capped at 60 s simulated, dropped time and achieved speed reported (`health.effectiveScale`), substep errors isolated. |
| 6 | **Memory growth in long sessions** (soak, following trains for 1.6 h simulated at ×20): built signals 25 -> 160, switches 18 -> 66, never freed; every `_lineside` call also scanned all 947 signals and 461 switches. Followed trains stayed pinned at full detail; hidden full-detail trains were kept until the train left the network (13,500 scene objects retained after leaving Toronto). Station-sign geometry and materials were not disposed. | Grid-indexed lineside objects, built inside 1.4 km and freed beyond 1.7 km; previous followed train released; hidden trains released beyond 4.5 km; sign geometry/material disposed. |
| 7 | **One failed model fails the whole view** (`Promise.all` in `init`; rejected promise cached forever). | `loadGLB` retries twice with backoff, then returns an empty placeholder and records the failure (`assetHealth`). |
| 8 | Distant trains are one instanced mesh with a fixed 384-car capacity; past it, trains were silently not drawn. Not reached by today's timetable (peak 80 cars) but reachable with higher frequencies. | Capacity doubles on demand. |

## Streaming and continuous geometry

Track tiles are planned from every focus point: the view target, the camera's ground point, and three look-ahead points along a followed train's own route (25 s of travel at the current speed and time scale, 0.6 – 4 km). Levels: full (2 m ribbons + ties) < 0.9 km, near (10 m) < 3.8 km, simplified far (40 m) out to the camera far plane / fog instead of nothing. A missing tile within 1.5 km of any focus point is built in the same frame regardless of the budget; LOD changes have 300 m hysteresis.

## Measurements

| Measure | Before | After |
|---|---|---|
| Follow 101 Ottawa -> Fallowfield (×6, 7,800 frames): frames with missing track within 1.5 km / under the train | train never departed (physics error every frame) | 0 / 0 |
| Lineside objects resident, 1.6 h simulated follow | 160 signals, 66 switches, growing | 0 – 12 signals, 0 – 19 switches |
| Scene objects after leaving Toronto | 13,500 (retained) | ~3,100 |
| CPU per frame excluding GPU draw (SwiftShader host) | 1.1 – 1.5 ms | 0.6 – 0.8 ms |
| One frame of stepping at ×5000 (Node) | up to 400 substeps (~50 ms on a fast core, unbounded backlog) | < 40 ms incl. one substep over budget; backlog <= 60 s |

## Tests

* `tests/railops/stream.test.mjs` (7): no relocation of corridor edges (fails by 85,990 m on the old code), every joint < 1 mm, closeJoints refuses large gaps, second-main merge/side/curvature, tile planning, headless follow Ottawa -> Fallowfield at ×1/×8/×30 with no hole under or ahead of the train, track under a distant camera.
* `tests/railops/stability.test.mjs` (4): time-boxed stepping and capped backlog, substep error isolation, adaptive-quality policy, asset placeholder.
* Browser: `e2e/verify-track-continuity.mjs` (6/6), `e2e/verify-gpu-recovery.mjs` (context lost+restored, lost+never restored -> renderer replaced, injected frame error; 12/12), `e2e/soak-railops.mjs` (bounded growth, no errors), `e2e/verify-network-world.mjs` (10/10).
* Full `npm run test:railops` and `npm run test:motion` (GRT) pass.

## Remaining limitations

* All browser measurements use SwiftShader; frame rates, GPU memory and adaptive-quality thresholds are not yet measured on real GPUs, and GPU memory is only tracked as three.js object counts.
* Track tiles stay resident up to 160 (hidden ones are reused); the GPU-memory cost of that cap is unmeasured.
* The simulation pauses when the browser tab is hidden (frames stop); it does not catch up afterwards.
* The second-main side change is schematic: in the flat model the two tracks visibly overlap for a few hundred metres.
* `e2e/verify-railops.mjs` targets the older single-station view (`actors.carCentre`, fixed signal counts) and fails after its first checks; it predates this branch.
* Not deployed: `main` auto-deploys to production.

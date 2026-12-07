# RailOps development handoff

## Resume point

Use `feat/railops-environments` in Tophacks/TransitOps. Run `git log -1` and
`git status --short --branch` before resuming. RailOps is a Next.js subsystem
in this repository. RailwayAssets is a read-only upstream dependency.

The branch starts at `d292c17a44b283db004a3515b8d9bbb1579964aa` (operations
intelligence planning), one documentation commit beyond main
`e30439c723293579e6116850f54941c7b0b96c6a`. PR #24 had merged. The earlier
`handoff` branch at `1593899` describes the state before those repairs. At
inspection there were no open TransitOps PRs or published RailOps-specific
commits. The live feed, Route 7, ION operations, fleet and continuous worker
were already implemented. The bus controller's `feat/bus-physics` checkpoint
`ad69f5a` remains independent and untested here.

Two accessible older GRT worktrees had pending changes at commits `0d8493b`
(15 status entries) and `d13e6ba` (5 entries, depot checkout). Five other
accessible older GRT worktrees were clean. Private Claude session buffers
were unavailable. Reconcile any later published branch before adopting
another session's changes.

## Implemented

| Entry | Behaviour and ownership |
| --- | --- |
| `/` | Server-rendered environment selector. GRT preview is a still from the project's Fairway replay. |
| `/grt/live` | Starts the existing Waterloo workspace in live mode. |
| `/grt/simulation` | Starts the same workspace in simulation mode. Existing map, schematic, dispatch, playback and worker own GRT state. Mode buttons still switch in place. Legacy root URLs carrying `fixed` or `e2e` redirect with their query intact. |
| `/railops` | Browser driving desk. Throttle and service brake control a six-car Venture consist on dry, level tangent track. A 1 km marker, scaled consist diagram, speed, chainage and elapsed time show the result. Pause retains model state. Reset constructs a fresh train. |

`frontend/app/railops/DrivingDesk.tsx` owns one upstream TrainL1JS instance per
mounted desk. Each tick advances 0.1 simulated seconds. Background throttling
slows the exercise. The view converts m/s to km/h and uses each car's centre
offset and length for its diagram. The main view renders all six vehicles from the three local approved LOD2
GLBs. The landing card retains the still render. TrainView receives only the
front coupler position from DrivingDesk. Upstream vehiclePose maps the stored
centre offsets onto the straight track, the cab car faces backwards and axle
rotation uses the source rolling radii. The trackside camera holds at departure
and follows beyond 25 m. The track diagram stays available without WebGL2.
R1 enters the generic six-track terminal. The marker lies alongside platform track T1.

## Dependency and integration contract

- Foundation SHA `80bbbd8d35ce2451eba8473c5aeaa89217d75cae`.
  The source URL, commit and SHA-256 for each byte-identical file are in
  `frontend/lib/railops/upstream/pin.json`. Copies build offline.
- Inputs are upstream `viewer/js/physics_l1.js` and
  `viewer/data/via-rail.venture-standard-6.json` (lab-consist schema 0.1.0).
  The latter specifies one SCV-42, four coaches and one cab car.
  The adjacent TypeScript declaration describes the consumed API.
- `frontend/public/environments/venture.webp` is a resized conversion of
  `renders/consist/09_consist.png` from the same SHA. Preserve upstream
  NOTICE, LICENSE, attribution links and modification disclosure when updating.
- To update, read the upstream files with `git show <full-sha>:<path>` from
  a read-only clone. Compare schema, units, source paths, brake semantics and
  asset approval digests. Copy the reviewed files into TransitOps, regenerate
  the lock digests and compare representative acceleration/braking traces.
  Keep the browser module and generated consist data on the same revision.
- Upstream state observed during audit: GO stock at `477e168`, turnout and
  signalling at `3b99e46`, and GTA stations at `749310c`. These are research
  inputs for future pins. On the station branch, H-001 requests registry
  integration for Brampton, H-002 concerns independently moving bogies, and
  H-003 concerns Venture skirt height. Brampton remains provisional.

## Roadmap

| Milestone | Status and acceptance criteria |
| --- | --- |
| Environment selection and GRT compatibility | Implemented. Keep live, simulation, legacy query links and the return path accessible at phone widths. |
| First RailOps driving exercise | Implemented. Local fixed-step runtime with upstream physics, a stopping target and dependency-integrity regression. |
| Moving 3D consist | Implemented on the straight practice track. Each GLB passed the upstream approval content-digest check. Three.js 0.170.0 matches the upstream viewer. Browser regression compares actual rendered frames during motion, pause and reset. Curved routes will also need individual bogie yaw. |
| First route and station | Generic R1 to T1 implemented. For a real station, Select a sourced alignment with chainage, gradients and stopping positions. Carry station provenance, approval and provisional geometry into the UI. |
| Signalling and dispatch | Pending. Pin a reviewed topology and interlocking interface, define occupancy and movement authority ownership, then exercise conflicting routes and stop indications in the simulator. |
| Validation | Pending. Compare representative runs with reference traces and eventually measured data before reporting corridor performance. |

## Reproduction

From `frontend/` install the declared dependencies with npm, run
`npm run test:motion`, `npm run test:railops`, and `npm run build`. For local
GRT API calls start FastAPI on port 8000 and run `npm run dev` in the frontend.
RailOps does not need the Python service or a live feed. Run
`python -m unittest discover -s frontend/tests` from the repository root and
`python -m unittest discover -s tests` from `backend/` with its dependencies.

For a browser smoke check at phone width, visit the selector and open each
entry. On RailOps, raise throttle, start, pause, return throttle to zero,
apply full service brake, resume to a stop and reset. Check position and
elapsed time freeze during pause. On GRT, verify the pressed map mode, switch
to schematic, run a scenario and return using Environments. Check
`/?fixed=1&e2e=1` still reaches GRT with both query parameters.

## Verification at the integration checkpoint

- The production Next build passed. The 31 motion/feed checks, two RailOps
  checks, three frontend map checks, five geometry fixtures, 65 archived-GTFS
  checks and the ION terminal rebuild passed.
- Chromium at 390 × 844 verified start, acceleration, pause, braking to rest,
  reset, all three navigation paths, both legacy query flags and the GRT
  schematic. A scenario POST reached the real local FastAPI backend and
  returned HTTP 200. The mobile return link is outside the hidden status panel.
  Re-run the UI checks with `node e2e/verify-environments.mjs <frontend-url>`
  from `frontend/` using Playwright. External live vehicle availability was
  outside this offline smoke check.
- GRT source pin: `56a9c2aefecdc7e71d36317fe02df5268ab5dec1` in
  `jason897/grt-gtfs-history`. It reproduces both shipped Route 7 JSON files
  byte-for-byte. Later archive head `804ee83` changes block assignments.
  Geometry CI now checks the immutable source and rebuilds Route 7 as well.
  For the existing optional source-backed backend tests, expose the pinned
  archive's bus and lrt directories beneath `/home/user/gtfs/`.
- All 192 backend tests passed across two runs. Initial discovery passed 189,
  skipped two source-dependent tests and failed the Route 7 rebuild using the
  later archive. Rerunning all three source-backed cases with the pinned
  archive passed, including the Route 31 integration and OSM deadhead check.

## Terminal track integration

RailwayAssets interface sections 2–4 at `4bb8787a059f55b8238a4f4fdabed39457bd4f47`
provide the standard ballasted 50.02 m tile, six-track platform GLB, layout and
throat routes. The six-track exporter reproduced the published throat JSON
byte-for-byte. File hashes and paths are in `terminal-pin.json`. R1 takes SW1
normal to T1. Its route length is 1126.059 m. The 1 km stopping marker is
328.941 m along the platform track. The driving exercise ends at the stub.
Only R1 is drivable. The other platforms belong to the supplied generic layout.
For diverging paths use the upstream alignment track builder and per-bogie yaw.

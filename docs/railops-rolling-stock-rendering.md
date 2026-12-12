# RailOps shared rolling-stock rendering — implementation handoff

Status: additive architecture scaffold, not yet wired into either renderer. Baseline main: `1de1cfda`. No physics, upstream assets, or production rendering changes in this scaffold.

## Why

`view/shunterview.js` currently uses `makeCar(v)` to construct rectangular boxes for parked and moving cuts. `view/actors.js` already loads six detailed RailwayAssets GLB families. `view/regionview.js` also uses distant instanced boxes for mainline trains. These are independent mechanisms, not evidence of missing physical fleet data.

## Shared contract

`frontend/lib/railops/view/rolling-stock-assets.js` is the canonical mapping from mainline car key and persistent fleet `spec` to approved GLB LOD1/LOD2 paths. It provides `mainlineAsset(car)`, `yardAsset(vehicle)`, `loadRollingStockTemplates(loadGLB)`, and `selectRollingStockTemplate(templates, key, lod)`. All twelve paths exist in the pinned export. The loader is injected to reuse `env.js` URL caching and asset health diagnostics. Do not create a second GLTFLoader or fetch assets per vehicle or frame.

## Implementation order for Claude

1. Migrate `Actors.load/makeTrain` to the shared catalogue. Preserve all door-leaf bindings, picking, shadows, LOD thresholds and model placement. Verify both mainline LODs still animate doors.
2. Share the loaded templates with `ShunterLayer` through explicit constructor/init dependency injection (check the actual initialization order in RegionView). Replace `makeCar` with per-vehicle cloned model instances for the six supported stock specs. Keep procedural shunter models separate. Never add the cached template itself to a scene. If one LOD fails, use the other; if neither loads or spec is unknown, explicitly surface the missing asset in health diagnostics, not a silent box.
3. Preserve the existing authoritative cut and train pose calculations. Render transforms must follow simulation pose, vehicle identity, current orientation and coupler alignment. Direction of travel is not necessarily vehicle facing: inspect the actual fleet/shunting orientation contract and verify both pull/push and reverse movements. Document any missing orientation data; do not guess from vehicle type. Validate geometry scale/origin against metadata and mainline placement. If simulation STOCK lengths differ from asset dimensions, report the discrepancy rather than changing physics or silently stretching models.
4. For handoff from yard to mainline, inspect ownership and visibility transitions using persistent vehicle/consist IDs. Ensure the vehicle is drawn in exactly one layer at a time, with no pop, duplicate, or stale model. Rendering is never the owner of fleet identity. Keep resource lifecycle explicit: shared geometry/materials belong to the asset cache; yard teardown must not dispose resources still used by mainline clones. Remove per-object listeners/picking references when no longer needed.
5. Review the distant instanced-box LOD separately. Keep performance budgeting, use detailed models near the camera and for selected/followed vehicles, and only use clearly documented distant proxies where warranted. Do not replace all distant vehicles with expensive models indiscriminately. Measure frame time, memory, loading, and context restore on real hardware where possible.

## Acceptance gates

- Run `cd frontend && node --no-warnings --test tests/railops/rolling-stock-assets.test.mjs` (new contract tests), then the full existing RailOps regression suite, TypeScript and production build.
- Add browser tests for each supported asset family, missing GLB diagnostics, yard storage, moving cuts, assembly, push/pull, reverse, commissioned mainline departure and return to storage. Assert active near-camera models contain actual asset meshes and are not placeholder boxes; verify one visual per physical vehicle and no shared-resource disposal on transitions.
- Record visual evidence of a Willowbrook assembly through dispatch, including selected/followed trains at near distances, and test the Ottawa/VIA path.
- Compare frame times and memory against baseline. Report incomplete checks as incomplete. Do not claim physical accuracy from a visual fix.

Scope exclusions: no RailwayAssets writes, changes to shunting/fleet physics, signalling, passenger logic, or operational rules. Do not merge the runtime migration without successful validation. This scaffold intentionally leaves live behaviour unchanged.

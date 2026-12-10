# RailwayAssets downstream interface — version 1.1.0

RailwayAssets is the engineering foundation. **RailOps** and **TransitOps** are downstream applications: they read the
files and call the Python/JavaScript functions listed here, and never need Blender. This document is the single
index of what is stable. It **reuses** the existing contracts; it does not replace them, and each row points to the
detailed contract document that already existed.

* Interface version: `1.1.0` (`railwayassets.registry.INTERFACE_VERSION`; 1.1.0 adds section 9, the connected network). Pin a RailwayAssets commit and read this
  version; see "Versioning" at the end.
* Everything here is a **generic, illustrative model**. No item claims real-world accuracy, and no railway operating
  rule here is an operator's rule. Every asset is engineering **PROVISIONAL** and **NOT empirically validated**
  (see `classification` in the manifest).
* Conformance is tested by `tests/test_interface_contract.py`; a change to any schema id below fails that test until
  this document is updated.

## 1. Asset identifiers and GLB files

| what | where | schema / API |
|---|---|---|
| central asset list (130 assets) | `assets/manifest.json` | `schema_version` 0.2.0; rows `id, kind, name, metadata, spec, glb[], status, approval, variants, classification, glb_content_digest` |
| Python discovery | `railwayassets.registry` | `load_manifest()`, `list_assets(kind=, visual=)`, `get_asset(id)`, `asset_glb(id, lod, variant=)`, `list_consists()` |
| per-asset metadata | `assets/**/<id>/metadata.json` | `schemas/asset-metadata.schema.json` |
| founder approvals | `assets/**/<id>/approval.json` | digest-bound; `classification.approval_digest` = MATCH |
| human-readable registry | `ASSET_REGISTRY.md` | generated; do not parse |

**Status axes are separate and must not be collapsed** (`classification`):
`visual` (FOUNDER APPROVED / AWAITING VISUAL REVIEW / GENERATED), `approval_digest`, `mathematical_verification`
(dimension checks), `software_tests`, `engineering` (PROVISIONAL), `empirical_validation` (NOT VALIDATED).
`status` is the legacy visual status and is kept for backward compatibility.

GLB conventions: glTF 2.0 binary, metres, +Y up, top of rail at y = 0, vehicle +X (Blender) = No. 1 end
(`docs/COORDINATES.md`). GLBs are regular Git binaries (not Git LFS). A consumer can verify a file with
`railwayassets.glb.content_digest(bytes)` against `glb_content_digest`.

## 2. Vehicle specifications and consist definitions

| what | where | schema / API |
|---|---|---|
| vehicle specs (6) | `specifications/vehicles/<id>.json` | `schemas/vehicle-spec.schema.json`; `registry.load_vehicle_spec(id)` |
| consists (5) | `specifications/consists/<id>.json` | `schemas/consist.schema.json`; `registry.load_consist(id)`; manifest `consists` |
| physics | `railwayassets.physics.Simulation` | `physics/api.py`, `API_VERSION` 0.1.0; `docs/PHYSICS.md` |

GO consists: `go-transit.mp40-10-bilevel` and `-12-bilevel` are push-pull with the BiLevel cab car (integration
2026-12-09). `go-transit.mp40-bilevel-10` (all coaches, illustrative) is kept for backward compatibility; prefer the
push-pull consists for new work.

## 3. Track geometry and connected networks

| what | where | schema / API |
|---|---|---|
| alignments | `geometry/alignment.py` (`Alignment`) | elements in the `viewer/js/track.js` format |
| turnouts | `geometry/turnouts.py`, `specifications/track/turnouts.json` | `docs/TRACK_AND_SIGNALLING.md` |
| generic network | `geometry/network.py` | edges, nodes, switches |
| corridor geometry (Brockville–Ottawa) | `corridor_demo/data/geometry.json` | `railwayassets.corridor-geometry/0.1.0` |
| corridor per-track geometry and routes | `corridor/data/transitops/<CP>.routes.json`, `index.json` | `railwayassets.track-routes/1.0.0`, `railwayassets.corridor-transitops-index/1.0.0`; `docs/TRANSITOPS_INTERFACE.md` §8.3 |
| track section | `specifications/track/standard_track_section.json` | `schemas/track.schema.json` |

## 4. Train position and door state

| what | where | schema / API |
|---|---|---|
| positioning data per consist | `viewer/data/<consist>.positioning.json` | `railwayassets.train-positioning/1.0.0` (+ additive `doors_status` per vehicle) |
| Python | `geometry/train_position.py` | `build_positioning, place_train, door_positions, platform_summary, s_front_for_leading_end, s_front_centred_on` |
| JavaScript (same results, tested) | `viewer/js/train_position.js` | `placeTrain, doorPositions, platformSummary, sFrontForLeadingEnd, sFrontCentredOn, sFrontForDoor, facesOnRoute` |
| door animation contracts | metadata `doors` | contract **1.0.0** (Venture: leaf nodes) and **1.1.0** (BiLevel: doorway node + two panels); `viewer/js/doors.js` `doorTranslation, stepDoor, animatedNodes`; `docs/TRANSITOPS_INTERFACE.md` §1 |
| door events in corridor runs | `corridor_demo/data/run-*.json` `events[]` | `type` = `doors_open`, `boarding_window`, ... |

`doors_status` is `contract <v>`, `none expected (<category>)` or `MISSING: ...`. Today only
`go-transit.bilevel-cab-car` is MISSING (OPEN_ISSUES OI-I4): treat its passenger doors as unavailable, not absent.

## 5. Station platforms and passenger navigation networks

| what | where | schema / API |
|---|---|---|
| station specs (63 GTA + corridor + Ottawa) | `specifications/stations/*.json` | `schemas/station-spec.schema.json` |
| platform faces, corridor stations | `<CP>.routes.json` `faces[]` | track-relative (`s0, s1, side, edge_offset, height_above_rail, evidence`) |
| station placement of the GLB | `<CP>.routes.json` `station` | `gltf_matrix` (default, unchanged) and additive `best_fit` (minimax placement on curved track, residual reported) |
| walking networks (66 stations) | `passengers/data/stations/index.json`, `<id>.nav.json` | `railwayassets.station-nav-index/1.0.0`, `railwayassets.station-nav/1.0.0`; `docs/PASSENGERS.md` |
| passenger agents | `passengers/sim.py` (`Sim`, `example_scenario`), `viewer/js/passengers.js` | `railwayassets.passenger-scenario/1.0.0`; events identical in JS and Python (tested) |
| evidence per station parameter | `specifications/stations/evidence_registry.json` | evidence classes 1–7 (ED-5) |

## 6. Yard layouts and servicing operations

| what | where | schema / API |
|---|---|---|
| yard specs (19) | `specifications/stations/yards/<id>.json` | facts sourced or assumed per value (`status`) |
| layout and planner | `generators/infrastructure/yard_spec.py`, `yard_layout.py` | `yard_from_spec(spec)`, `Yard.capacity/route`, `service_plan(yard, units, dwell, speed, gap)` → `events, finish, unserved, released`; `fits(track_length, lengths, gap)` |

The planner is kinematic and greedy (OI-13). Occupancy is checked in metres, so trains of different lengths can be
mixed (fixed 2026-12-09), and a unit that cannot finish releases its reservations.

## 7. Signal aspects, switch positions and occupancy

| what | where | schema / API |
|---|---|---|
| aspects | `signalling/aspects.py` | `Aspect`, `cascade(next, diverging)` |
| interlocking | `signalling/interlocking.py` | `Interlocking.define_route, request, release, can_move_switch, move_switch, conflicts, locked_switches` |
| signal system | `signalling/system.py` | `SignalSystem.aspect(id, occupied), aspects(occupied)`; `occupied_edges`, `edges_covered` |
| corridor block signals | `corridor/data/transitops/block_signals.json` | `railwayassets.block-signals/1.0.0` |
| switch positions per route | `<CP>.routes.json` `routes[].switch_positions` | track-routes/1.0.0 |
| Ottawa signal-box record | `run-*.json` `ottawa` (`signals, switches, tracks, frames, switch_moves`) | additive block in corridor-run/0.1.0 |

All signalling is generic and ASSUMED; it is not CN or VIA signalling (H-029, H-036).

## 8. Simulation telemetry and operational events

| what | where | schema / API |
|---|---|---|
| physics telemetry | `Simulation.state()`, `.telemetry`, `vehicle_states()`, `energy()` | physics API 0.1.0 |
| corridor runs | `corridor_demo/data/run-<scenario>.json`, `runs.json` | `railwayassets.corridor-run/0.1.0`: `events[]` (`t, train, type, cp, track, ...`), `rows[]` (arrivals/departures with `late_s`), `trains{}` sampled `t, v, ch, ph, cars`, `metrics` |
| passenger runs | `passengers/data/example_runs.json` | `railwayassets.passenger-run-summary/1.0.0` |
| Ottawa staff and equipment | `experiments/results/ottawa_staff.json`, `ottawa_equipment.json` | ASSUMED roles and counts |

Note: every corridor run declares the Venture consist (`corridor/export.py`); GO consists are not run on the corridor.

## 9. Connected network Ottawa - Toronto Union - Sarnia (added in 1.1.0)

| what | where | schema / API |
|---|---|---|
| network export (nodes, edges with lon/lat and geometry status, switches, windows, stations and platforms, yards, signals, routes, blocks, control areas, boundaries, speeds, evidence) | `railnet/data/export/network.json` | `railwayassets.rail-network/1.0.0`; `docs/RAILNET.md` |
| build in Python | `railnet/build.py` | `build()` -> `RailNet` (`net`, `il`, `ss`, `windows`, `sections`, `signals`, `stations`, `boundaries`) |
| movement authority | `railnet/operation.py` | `plan_path`, `routes_on_path`, `set_routes`, `signals_on_path`, `movement_authority` |
| automatic train operation / run times | `railnet/operation.py` | `run(rn, calls)`; regression runs in `railnet/data/runs/` |
| evidence and model decisions | `railnet/data/lines.json` | `railwayassets.railnet-lines/1.0.0` |
| fitted section caps (ESTIMATED, not limits) | `railnet/data/section_speeds.json` | chainage ranges on the railnet axis |

* The existing corridor's ids, files and schemas (sections 3, 7, 8) are unchanged; its edges appear in the export with
  `kind: existing` and `geometry_status: nrwn-fitted`.
* New-line geometry is `schematic-straight`: lengths are sourced chainage, lon/lat is ESTIMATED for display, curvature
  and gradient are BLOCKED. Use lon/lat for maps and `length_m` / `x0`-`x1` for distances.
* Union is one shared station: both lines reach all six modelled platform tracks in both directions.

## Versioning and compatibility

* **Patch** (1.0.x): data regenerated, documentation fixed. **Minor** (1.x.0): new optional fields, files or functions;
  existing ones unchanged. **Major**: a field or file removed or its meaning changed.
* Version 1.1.0 adds section 9 only (no existing field, file or function changed). Version 1.0.0 is a minor-compatible index over the pre-existing contracts: all existing schema ids, file paths and
  functions keep their meaning. Additions in this integration: manifest `classification`, `glb_content_digest`,
  `consists`, `data_products`; `station.best_fit`; positioning `doors_status`; yard planner `released`;
  `registry.list_assets/get_asset/asset_glb/list_consists`.
* Downstream applications must ignore unknown fields.

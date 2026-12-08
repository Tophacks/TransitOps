# Integration contract: RailwayAssets corridor ⇄ TransitOps

RailwayAssets owns specifications, geometry, physics, interlocking and recorded runs. TransitOps owns scenarios, timetables and dispatching. Nothing in TransitOps was modified.

## 1. Recorded runs (no code dependency)
- `corridor_demo/data/geometry.json`, schema `railwayassets.corridor-geometry/0.1.0`: `edges{id:{kind,cp,length,pts[x,y,…]}}`, `cps{id:{name,kind,s0,length,origin,heading,lateral,station,…}}`, `order`, `quality`, `sources`. Frame: local tangent plane (x east, y north, m) about the Smiths Falls station point, origin lon/lat in `origin_lonlat`. Chainage runs from Smiths Falls.
- `corridor_demo/data/run-<scenario>.json`, schema `railwayassets.corridor-run/0.1.0`: `events[]` (spawn, depart, authority, hold, arrive, doors_open, boarding_window, reverse, waiting, despawn), `trains{id:{t[],v[],ch[],ph[],cars[x,y,yaw per car]}}`, `consist`, `metrics`, `params`.
- Every document is software-simulated; consumers must show that status.

## 2. Python API
`corridor.network.build()` → `Corridor`; `corridor.engine.Engine(Scenario, cor)` with `Scenario(name, description, [TrainPlan(id, [Call(cp, dwell, track)], depart_t, spawn_t, track0, facing)], horizon)`; `.run(rec_dt)` returns metrics and rows; `corridor.export.pack_run`. Invariants a caller may rely on: `overlaps == 0`; a refused hop is logged as `waiting`, never silently dropped; spawn onto an occupied/locked edge yields `spawn_blocked` and retry.

## 3. Rules
1. TransitOps supplies scenarios (as `Scenario` objects or JSON of the same shape); it does not edit specs. Missing values are requested through HANDOFFS.md.
2. Timetables are TransitOps data; this repo's scenarios are generated stress cases, not timetables.
3. Assumed values (see `docs/CORRIDOR_SIM.md`) must keep their status labels when displayed.
4. Approved exports are digest-bound; request revisions, do not patch GLBs.

## 4. Research hooks (not implemented)
Boarding/dwell models (hook: `doors_open` / `boarding_window` events), delay propagation, double berthing and platform reuse, fleet staging and maintenance moves (hook: `ottawa-staging`), accessibility (level boarding NOT assumed; Ottawa has one elevated platform), disruption recovery (hook: `waiting` reasons), intermediate block signalling, real speed restrictions once sourced.

## 5. Update (2026-12): timetable hand-over, dwell, blocks
* Timetable input: `corridor.timetable.load(path_or_dict)` → `Scenario` (`corridor-timetable/0.1`, format in the module docstring). `Call` gained `board`, `alight`, `arr_t`, `dep_t`; arrival rows gained `boarding` and `late_s`.
* Implemented since section 4 was written: a dwell model (assumed per-passenger times), double berthing, intermediate block signals (assumed ~3 km). Level boarding is now modelled for Ottawa track 1 only (founder statement plus VIA 2019).

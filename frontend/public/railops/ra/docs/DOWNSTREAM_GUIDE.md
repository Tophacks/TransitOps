# Downstream integration guide — RailOps and TransitOps

How RailOps and TransitOps consume RailwayAssets. The contract is `docs/INTERFACE.md` (version 1.0.0); this guide is
the practical path through it. RailwayAssets stays the engineering foundation: downstream code reads its files and
calls its functions, and never edits them. Neither downstream repository was modified by the integration session.

## 1. Pin and install

1. Pin a RailwayAssets commit (for example the merge of `claude/integration-v0.2` once approved) as a git submodule
   or a vendored copy. Read `railwayassets.registry.INTERFACE_VERSION` at start-up and refuse a major version you do
   not support.
2. Python consumers: `pip install -r requirements-ci.txt && pip install --no-deps --no-build-isolation -e <path>`.
   No Blender is needed. JavaScript consumers import ES modules from `viewer/js/` and load JSON/GLB over HTTP.
3. Ignore unknown fields: minor versions add optional fields.

## 2. Discover assets

```python
from railwayassets import registry as R
for a in R.list_assets(kind="coach"):
    print(a["id"], a["classification"]["visual"], a["glb"])
glb = R.asset_glb("go-transit.bilevel-coach", lod=1)                      # Path
doors_glb = R.asset_glb("go-transit.bilevel-coach", 0, variant="doors")
```

Use `classification`, not `status`, to decide what to show: for example, show only FOUNDER APPROVED assets in a
public build, or badge AWAITING VISUAL REVIEW ones. Never present `engineering: PROVISIONAL` assets as accurate.
Verify downloaded GLBs with `railwayassets.glb.content_digest` against `glb_content_digest`.

## 3. Trains: specs, consists, physics, positions, doors

* Consists: `R.list_consists()`; GO work should use `go-transit.mp40-10-bilevel` / `-12-bilevel` (push-pull).
* Physics: `railwayassets.physics.Simulation.from_ids(consist_id, track=alignment)`; read `state()` each step.
* Positions: load `viewer/data/<consist>.positioning.json`; place with `place_train` (Python) or `placeTrain` (JS),
  doors with `door_positions` / `doorPositions` against platform faces. Python and JS agree (tested).
* Door animation: metadata `doors` contract 1.0.0 (Venture leaves) or 1.1.0 (BiLevel doorway + 2 panels); use
  `viewer/js/doors.js` `animatedNodes`, `doorTranslation`, `stepDoor`.
* Check `doors_status` per vehicle. `MISSING` (today: BiLevel cab car) means "doors not available in the data":
  do not open doors on that car and do not report the car as door-less.

## 4. Infrastructure

* **TransitOps (corridor):** `corridor/data/transitops/index.json` lists every control point; each
  `<CP>.routes.json` has per-track geometry, routes with `switch_positions`, track-relative platform `faces`, and the
  station GLB placement. Use `station.gltf_matrix` (unchanged) or the new `station.best_fit.gltf_matrix` for a
  visually closer deck on curves; faces and door logic are identical with either. Block signals:
  `block_signals.json`.
* **RailOps (operations):** signalling through `signalling.interlocking.Interlocking` (routes, conflicts, switch
  locking) and `signalling.system.SignalSystem.aspects(occupied_edges)`; occupancy from
  `signalling.system.occupied_edges` / `edges_covered`. Yards: `yard_spec.yard_from_spec` +
  `yard_layout.service_plan` (check `unserved` and `released`).
* Stations and passengers: `passengers/data/stations/index.json` (66 walking networks), `passengers.sim.Sim` or
  `viewer/js/passengers.js` for agents.


## 4a. RailOps: the connected network (interface 1.1.0)

* Load `railnet/data/export/network.json` (`railwayassets.rail-network/1.0.0`). Topology: `edges[].start`/`end` are node ids; a train
  continues at a node only as `switches[]` allow (toe <-> normal/reverse heel). `windows[]` are control points; `control_areas[]` give the
  dispatching areas and their `boundary_nodes`; `boundaries[]` are out-of-scope continuations.
* Distances: use `length_m` (sourced chainage on the new lines). Maps: use `geometry` lon/lat, honouring `geometry_status`
  (`schematic-straight` positions are ESTIMATED; do not derive curvature from them).
* Signals: `signals[]` (controlled ones need a route from `routes[]`; automatic ones chain through `next_signal`). In Python,
  `railnet.operation.movement_authority` returns the end of authority and the aspects ahead for a path and an occupancy set.
* Bidirectional: every main track is signalled both ways; request routes for the direction of travel.
* Run times: `railnet.operation.run(rn, ["union", "kingston", ...])`; caps are ESTIMATED fits, not limits (`speed.section_caps`).

## 5. Telemetry and events

Corridor runs (`corridor_demo/data/run-*.json`, schema corridor-run/0.1.0) carry `events[]` (spawn, authority,
signal, arrive, doors_open, boarding_window, depart, hold, ...), `rows[]` (arrivals and departures with lateness),
sampled train states and an optional Ottawa signal-box block. Treat event `type` values you do not know as
informational. Runs are regenerated when the engine changes; compare by scenario, not by file hash.

## 6. Labelling obligations

Downstream screens must keep the model's honesty labels: "generic / illustrative model", ASSUMED signalling and
operations, not VIA Rail, CN or Metrolinx data or rules. Licence: CC BY-NC-SA 4.0; commercial use needs a separate
licence (`COMMERCIAL-LICENSING.md`).

## 7. Reporting problems

File a handoff in `HANDOFFS.md` (RailwayAssets side) describing the contract, file and field. Do not patch
RailwayAssets data in the downstream repository.

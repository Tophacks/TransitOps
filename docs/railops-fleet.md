# RailOps — persistent railway vehicle lifecycle (fleet)

Scope: RailOps only. RailwayAssets is read-only and untouched. GRT TransitOps code is untouched.
Code: `frontend/lib/railops/sim/fleet.js`, `fleet-scenario.js`, `fleet-planner.js`, `fleet-bridge.js` (all new) plus small hooks in `world.js`, `train.js`,
`view/actors.js` and the car panel in `app/railops/RailOps.tsx`.

> Run times, fleet size, layovers, servicing intervals and patterns are **configurable scenario assumptions**, not a real-world VIA schedule.

## Model

```
Vehicle (LOC-01, CAR-001, CAB-01 ...)  --member of-->  Trainset (TS-01 ...)  --runs-->  Assignment (train number, corridor, from, to)
                                                              |
                                                              +--is currently represented by--> sim Train (V1, V8 ... in world.trains)
```

* **Identity is physical.** A vehicle id and a trainset id are created once and never reused or deleted. A *train number* is a label on an
  assignment; the sim's own `V#` ids are labels for one appearance of a set in the modelled network. One set runs many workings; one number
  can be run by different sets.
* **Every set is always in exactly one place** (`trainset.loc`): `modelled` (on the RailOps tracks, `trainId` = the sim train), `node` (a
  station or yard of the scenario that is not modelled in 3D, e.g. Toronto Union), `boundary` (waiting at a network boundary to enter) or
  `transit` (between nodes on a corridor). Leaving the modelled network is `fleet.leaveNetwork(...)` through a **boundary** (default `OTT.W`,
  the west end of the Ottawa approach towards Fallowfield): the set stays accounted for, in transit, and is credited the corridor length when
  it arrives. Nothing is silently deleted.
* **Lifecycle** (`STATES`, `TRANSITIONS`): `stored`, `preparing`, `awaiting_departure`, `in_service`, `turning_around`, `deadheading`,
  `awaiting_reassignment`, `maintenance`, `out_of_service`, `returning_to_operation`. Illegal transitions are refused; `walk: true` takes the
  shortest legal path. Deadheading, stored, maintenance and out-of-service sets carry no passengers (enforced).
* **Preserved per vehicle:** position (last known pose + where), consist membership (slot, with `swapVehicle` for replacing a defective car from
  a spare pool), mechanical state (`mech.condition`, defects, door lock, last service), passenger occupancy, cumulative distance (`odometerM`),
  energy (`fuelKg` level, `fuelUsedKg`, `engineWorkJ`, `hotelJ` from the L1 physics), operating history (capped event list + counters).
  Everything is plain JSON: `fleet.snapshot()` / `Fleet.restore()`.
* **Conservation:** `fleet.audit()` checks counts against the construction-time totals, that each vehicle is in exactly one consist or the
  spare pool, slot/kind consistency, one active assignment per set, unique train bindings, and passenger rules. The World runs it every
  60 simulated seconds and emits `FLEET_VIOLATION` events (none are expected).
* **No train from nothing.** `World.spawnArrival` only works if a set is waiting at the boundary; `spawnStabled`/`spawnVenture` take an existing
  unplaced or stored trainset (and refuse with "every trainset in the fleet is in use elsewhere" when none exists).
* **Rendering is a view, not state.** The 3D view only calls `fleet.setRendered(id, bool)`. Unloading every render object, or restoring a
  snapshot cold, changes no identity, state, counter or position (tested).

## Cross-corridor operation

Default scenario (`defaultScenario()`): nodes `OTT` (modelled), `TOR` (Toronto Union, abstract, has a yard and a workshop), `SAR` (abstract);
corridors `OTT-TOR` and `TOR-SAR`; one boundary `OTT.W`. A set that finishes an Ottawa–Toronto working at `TOR` becomes
`awaiting_reassignment` at the station. The planner (or a caller) may keep it there, move it to the yard (`moveWithinNode`), or assign
Toronto–Sarnia (`assignService`), then `depart`; at Sarnia it can come back, deadhead, or go to Toronto and on to Ottawa. Group A sets run
OTT>TOR, TOR>SAR, SAR>TOR, TOR>OTT; group B sets shuttle OTT>TOR, TOR>OTT; a set stranded off its pattern deadheads one corridor towards it.
`continuousScenario()` + `new World({ continuous: true })` removes the scripted demo and lets the planner rotate every set indefinitely.

## Interfaces for the other RailOps agents

World / train-state files are shared. The fleet interface is deliberately a *narrow, read-mostly* seam; please keep these contracts when
editing `world.js` / `train.js`:

| For | Contract |
|---|---|
| **Operational control** (dispatch, signalling, comms) | Read `world.fleet.get(tr.trainset)`: `state`, `assignment` (`fleet.assignments.get(id)` → `trainNumber`, `corridor`, `from`, `to`, `passengers`, `load`), `occupancy`, `vehicles`. Sim trains expose `tr.trainset` and `tr.fleetRole` (`arriving`, `platform`, `leaving`, `to-yard`, `yard-out`). Lifecycle is derived from `tr.stage` in `FleetBridge.stateFor`; if you add a stage, add a case there (unknown stages leave the state unchanged). Ask for maintenance with `world.sendToMaintenance(trainId, { kind, durationS, work })` — the set stays on its yard track with `tr.stage = "maintenance"` and the dispatcher must skip that stage (it does today). The fleet moves it back to `stabled` / `job = "prepare"` when it returns. Hook calls the World makes: `bridge.bind` (set placed), `bridge.arrive` (entered at the boundary), `bridge.atStop`, `bridge.beginDeparture`, `bridge.removed` (left through the boundary), `bridge.pre/post` (1 Hz). |
| **Larger network** (more corridors, other modelled stations) | Add nodes/corridors/boundaries to the scenario object (`nodes[id] = { modelled, yard, workshop }`, `corridors[id] = { a, b, runS, km }`, `boundaries[id] = { node, corridor }`). A modelled node needs a network adapter that (1) polls `fleet.peekInbound(boundaryId)`, (2) puts the set on its tracks and calls `fleet.enterNetwork(tsId, boundaryId, { trainId })`, (3) reports lifecycle with `fleet.setState` / `fleet.serviceArrived` / `fleet.setOccupancy` / `fleet.record` / `fleet.recordPose`, and (4) calls `fleet.leaveNetwork(tsId, boundaryId)` when the set leaves. `FleetBridge` is the reference adapter for Ottawa. An abstract (non-modelled) node needs nothing: the fleet runs it. Events (`fleet.on`): `state`, `assign`, `assignment_cancelled`, `service_completed`, `left_network`, `boundary_pending`, `entered_network`, `arrived_node`, `departed_node`, `maintenance_started`, `maintenance_done`, `defect`, `consist_changed`, `bound`, `moved`. |

## Changes to shared dispatcher/physics code (found by long-run tests)

These were latent defects that only show up when the simulation runs for hours; each is a small, commented change:

1. `train.js` — `TrainL1JS` (vendored RailwayAssets) appends to `cmdT/cmdV` on every brake-target change and scans the whole list each step,
   so a train's cost grew with its age (≈16× slower after two simulated hours). The vendored file is not modified; `Train._compactBrakeLog`
   drops commands older than 60 s from the instance (the one in force stays). Demonstration results are unchanged and a 40-minute run is ~2× faster.
2. `train.js` — an arrival held at a partial hold point and later given the rest of its authority stayed `standing` with brakes applied.
3. `world.js` — an arrival held at an approach hold point in stage `approach` never re-requested its route, blocking the single-track approach.
4. `world.js` — a prepared set kept `job = "prepare"` after leaving the yard, so its next departure was treated as "leave the yard" again and it
   shuttled between yard and platform for ever.

## Tests

`npm run test:railops` (≈ 1 min): the existing interlocking/world tests plus

* `tests/railops/fleet.test.mjs` — fleet core: inventory conservation and unique identities; validated transitions; repeated assignments and
  train numbers vs identity; Ottawa→Toronto→(yard / station / Sarnia) with identity and measurements kept; maintenance transitions; vehicle
  swap; deadheading rules; audit failure detection; **5 simulated days** with a stand-in for Ottawa; snapshot/restore after unloading render flags.
* `tests/railops/fleet-world.test.mjs` — the fleet in the real World: conservation every simulated minute for 40 minutes; boundary crossing with
  measurements and last pose; terminal turnaround and terminate→yard→prepared→service sequences (no forced transitions); passenger occupancy;
  maintenance of a parked set and its return; **persistence when rendered assets are unloaded** (stand-in for `view/actors.js`) plus cold restore;
  placement takes an existing trainset; door locks follow the vehicle; **48 simulated hours of continuous operation** (`RAILOPS_HOURS` to change).

`npm run test:railops:long` runs the continuous scenario for 7 simulated days.

## Coordination notes

* Branch `claude/project-thread-9x7cmq` (commit `35b4ea3`, not merged) keeps departed sim trains in `world.trains` and re-spawns the same `V#` after 600 s,
  and adds a `World.fleet()` *method*. This work supersedes it: vehicles are persistent objects in `world.fleet` (a `Fleet` instance), and a departed set
  travels the corridor and re-enters through the boundary. The two cannot be merged as they stand (`world.fleet` is a property here). If that branch is
  wanted, its test can be ported to `world.fleetReport()` / `world.fleet.list()`; this branch's demonstration run already satisfies its intent
  (no vehicle is ever deleted; see `fleet-world.test.mjs`).

## Outstanding / assumptions

* Corridor run times, lengths (`km`), fuel burn on the unmodelled run (`fuelKgPerKm`), fleet size and patterns are assumptions; the modelled
  Ottawa network measures its own distance and fuel from the physics.
* Only Ottawa is a modelled network; Toronto Union and Sarnia are abstract nodes (a station, a yard and a workshop flag, no tracks).
* A set under maintenance in the Ottawa yard stays physically on its track (it blocks that track); there is no depot track dedicated to it.
* Passenger occupancy is the passenger simulation's boarded + still-alighting count per car; RailwayAssets does not seat passengers.
* The pre-existing demonstration still shows queueing (sets can wait a long time for routes through the ladder); that is the dispatcher's
  behaviour and was not tuned here — flag to the operational-control agent.
* `npm run build` / the browser e2e were not run in the authoring sandbox unless stated in the commit notes (no `node_modules` at the start).

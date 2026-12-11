# RailOps — passenger operations and door control

Scope: doors and passenger movement only. Nothing here changes vehicle physics, passenger physics, traction/braking, vehicle mass or any RailwayAssets
specification. Passengers are bodies that walk along fixed paths and are paced by the existing station flow numbers; no mass is added to a train.

## 1. Platform-side door control (`network/doorside.js`, `sim/world.js`, `region/world.js`)

* `doorPlan()` takes the cars' world poses, the door leaves of each car (`x_range`, `y_surface` from the RailwayAssets coach metadata) and the station record of
  the stop (platform decks `lat0/lat1`, chainage `x0/x1`, tracks served). Every leaf is converted to the **station frame**, so the side test is
  `leaf lateral − track lateral` and does not depend on which way the consist faces; a turned set swaps its local sides but not the station side.
* A leaf may open only when its side has a platform deck **and** the leaf lies within that deck's chainage (±0.5 m). A car with any leaf of a side off the deck keeps
  that side shut (train longer than the platform; unserved side). Island platforms (two tracks), side platforms and several platforms on one track all fall out of
  the same rule.
* Each car has two door sides (`tr.doorPs[car] = [local +y, local −y]`); `tr.doorMask` (from the plan) selects which animate. `tr.doorP[car]` stays the car's largest
  leaf progress, so every existing "doors closed" check keeps its meaning. The 3D views drive each leaf from its own side's progress.
* Doors never open on a moving train: `_setDoors(true)` refuses (`doors_refused` event) and `_doorAnim` forces the target to 0 whenever the train is not standing.
  Departure (`line_depart`) still waits for every door to reach closed. Ottawa station uses the platform faces of the stopped track with the same rule
  (face side in the nav frame, face chainage range).
* Fallowfield and Smiths Falls (RailwayAssets station models, no deck geometry in the export): `glbDoorPlan()` takes the side from the track graph — the tracks are located
  laterally against the stopped track, a platform serving this and another track is the island toward that track, a platform serving only this track is on the outside.
  Platform lengths are not in the export, so they are ASSUMED to cover the stopping area (overhang cannot be detected there; the side rule holds). A track served by two
  platforms (Fallowfield T1: side + island) opens both sides. Ottawa uses its own platform faces. Crowds are not built for these three station models: they have no
  walkable building / bridge / deck data in the export, and inventing it could put people through the model's walls.

## 2. Passenger behaviour (`network/riders.js`)

Per station with a platform record, created only while a train is due (≤ 7 min) and dropped when the station is quiet:

1. **Enter** — passengers for a booked train (the number the timetable boards there) appear inside the station building over the lead time and come out of its door.
2. **Walk** — fixed polylines: building door → apron → deck, or over the **footbridge** for a platform across a track (ramp up, bridge deck, stairs down onto the
   deck). The footbridge is the only way over tracks; `walkable()` is the invariant checked by the tests (building, apron, decks with the yellow-line margin, bridge).
3. **Wait for the correct service** — each passenger holds a trip id and a destination; they wait on the platform of the track last used by their direction and move
   when the train's track is announced (`goal.track`). A passenger boards only a train whose later calls include their destination.
4. **Queue** — at the open doors of the stopped train: nearest door by distance plus queue length, two columns either side of the door, rows back from the yellow
   line (deep queues spill along the platform, never past the back edge). Doors that are closed or off the platform have no queue.
5. **Alight before boarding** — the existing flow ordering (alight, then board) paces the bodies: alighters step out when `tr.flow.done` passes their index; a boarder is
   released only once `done > alight + j`, the door is ≥ 80 % open and they have reached the queue.
6. **Exit / transfer** — alighters walk back to the building door and leave; a share that depends on the station class (assumed: 35 % hub, 25 % major, 20 % terminal, 12 % other), when another train calls soon, transfer: they go to that
   service's platform (via the footbridge) and wait for it.
7. Late arrivals run (2.1 m/s) from the entrance to the doors. Whoever has not boarded when the doors close (bounded grace, `BOARD_GRACE_S = 30 s`) stays on the platform
   and waits for the next service (`riders.stats.missed`).

## 3. Operational integration

* Boarding completion is part of the departure rule of the line stop: the numbers must be through **and** `riders.settled(tr)` (everyone released for this train has gone through
  a door), or the grace has run out. Doors then close; `line_depart` waits for all doors closed (unchanged).
* Positioning, yard and other non-revenue moves (`trip.kind` ∈ positioning, yard, shunt, staging, light) never open doors, never carry a flow and never get a crowd.
* The aggregate ledger (`tr.flow`, station `boarded/alighted/waiting`, `tr.pax`) is untouched: the same numbers, now with bodies.

## 4. Visuals (`view/crowdview.js`)

Instanced torso/head/legs/bags (4 draw calls for up to 1,400 people), distance LOD (full figure with leg swing < 70 m, body + bob to 280 m, nothing beyond), per-person
scale-in/scale-out (0.6 s) so nobody appears or vanishes abruptly, bob and leg swing driven by distance walked, queues and populated decks follow from the sim.

## 5. Checks

`tests/railops/passengers.test.mjs`: orientation-independent side selection (island + side + turned), overhang closed, no open door on a moving train and no door
opening away from the platform over 3 simulated hours, departure only with doors closed, alight-before-board per stop, walkable positions of 8 h of crowds (≈ 2.5 M
samples), footbridge routes for every platform of the registry, boarders only through open doors onto trains serving their destination, non-revenue moves shut.

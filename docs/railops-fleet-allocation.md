# RailOps — Phase 2: dynamic fleet allocation

Code: `frontend/lib/railops/network/mobilize.js` (mixed into `NetWorld`), hooked into `lineOps.applyLines`. Tests: `tests/railops/fleet-alloc.test.mjs`, `e2e/verify-fleet-allocation.mjs`.

## Confirmed defect

`applyLines` gave new departures only to the sets already working (`ros.sets`); everything else became "unserved", so raising a frequency changed the timetable but not the trains.

## What a frequency change does now

**Increase.** For departures the working sets cannot take, real stock is chosen in this order:

1. a set of the right service with nothing left to do (idle at a platform, or stored on a yard track): the same Train object;
2. a VIA trainset the fleet registry holds in a yard on the graph (in practice the Toronto Maintenance Centre);
3. a GO consist (1 locomotive + 9 coaches + cab car) assembled from the loose pool of a yard on the graph.

The source is chosen by when the set could be at the departure station. It is **booked** at once (consist or the exact vehicles), and **stood up** (a simulation Train on a free stabling track of that yard) only when its preparation starts. Its roster then gets: yard release (left as late as the timetable allows), a positioning move if the yard is elsewhere, then the departures, chained with the usual 25 min turnaround. All movements go through the interlocking and movement authority like any other train.

**Decrease.** A set left without revenue work finishes what it is doing and is stored: in a connected yard of its service at its last stop, else in the nearest one within 2 h of positioning, else it stays at its last stop (parked on a siding if the place has one). Yard / positioning moves that no longer start where the set will be are removed. No train is removed from the network.

Planning times (**ASSUMED**, not operator procedures): GO assembly 20 min, preparation 15 min, yard to platform 25 min, ready at the platform 5 min before departure.

## What is shown (Lines panel → Fleet)

Required sets (plan analysis) vs assigned (sets with revenue work today), idle sets, reserves in connected yards (VIA stored trainsets; GO assemblable consists), each mobilization's stage (booked → assembling → preparing → leaving yard → positioning → ready at platform → in service), next departures with their set, and every unserved departure with its specific reason (`too late to mobilize: … could be at Sarnia by 09:47; departure 09:15`, `no serviceable VIA stock in a connected yard`, `… no free stabling track …`).

## Results

Running world at 05:00, Toronto – Sarnia changed to hourly 08:00 – 20:00 and Lakeshore East to 30 min in the morning peak: 9 VIA trainsets (TMC) and 4 GO consists (Bathurst North, Whitby RMF) mobilized; 1 departure unserved (09:15 from Sarnia: too late, stated). Over 10 simulated hours every mobilized set was stood up on a yard track (several in turn on the same TMC track), left the yard, positioned and ran (odometers 98 – 489 km); 1,262 vehicles before and after, fleet audit clean, 0 interlocking violations.

Decrease (Lakeshore East to one round trip, Ottawa – Toronto to one): surplus sets S1, S6 (TMC), G1 (Whitby layover), G3 (Bathurst North) finished their trips, went through the yard's servicing steps and stand stored on stabling tracks, registry and position agreeing; a VIA set at Ottawa stays parked at Ottawa.

## Limitations

* VIA trainsets recorded at `UNI.union`, `OTT.yard` and `via.elsewhere` are not mobilization sources: the first two are registry nodes without physical yard tracks in the graph, the third is off-model.
* A stored set is not dissolved (GO consists keep their identity while stored); re-forming consists from stored sets is not attempted.
* Mobilization does not yet reserve downstream capacity (platforms, single-track stretches): that is Phase 3; a mobilized set can be held by the dispatcher like any other.
* Long positioning moves are allowed for service (e.g. Union → Sarnia ≈ 3.5 h) when that is the only way to work a departure.

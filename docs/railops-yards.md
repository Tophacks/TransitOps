# RailOps — physical maintenance facilities and yards (Phase 1)

Authority: RailwayAssets' yard specifications (`specifications/stations/yards/*.json`, pinned `2ff4ea9`) define every fact the model uses (track roles and counts "outward from the lead", spacing, turnout number, lead radius, turnout pitch, unit length, units per track, track length). The export's `yards[]` only *records* attachments ("record only"), so TransitOps builds the track plan from the specs (`frontend/lib/railops/network/yards.js`) and joins it to the one railway graph. Nothing in RailwayAssets was changed; engineering corrections go upstream.

## What is physical now

Ten facilities are in the graph as normal edges and switches (same interlocking, same movement authority as the corridor):

| Facility | Attached at (dead-end track tail) | Tracks (spec) | Status |
|---|---|---|---|
| Bathurst North Yard | west boundary stub of Union (`BND.usrc-west-oakville`) | 7 stabling | location ESTIMATED, layout ASSUMED |
| VIA Toronto Maintenance Centre | same west spine, +6 km | 2 inspection, fuelling, wash, 3 maintenance, 8 stabling | location SOURCED, layout ASSUMED |
| Willowbrook RMF | same west spine, +3 km further | inspection, fuelling, wash, 2 maintenance, 11 stabling | location SOURCED, layout ASSUMED |
| Don Yard | east end of Union track 6 | 10 stabling | ESTIMATED |
| Whitby layover yard / Whitby RMF | west tail of Oshawa track 3 (RMF +1.8 km) | 3 stabling / 2 inspection, 2 wash, 2 maintenance, 11 stabling | ESTIMATED |
| Heritage Road layover / Georgetown layover | Georgetown siding tail (+1.5 km) | 4 stabling + fuelling / 4 stabling | ESTIMATED |
| Kitchener Park Street / Shirley layover | east / west tail of the Kitchener siding | 2 / 4 stabling | ESTIMATED |

Per facility: a lead (≥ 420 m, so a whole train stands clear of the ladder to shunt), a ladder with one turnout per track (outermost track first, so no track crosses another), and dead-end tracks with a role. Each track has a 30 m *point section* at its turnout and a *storage body* (spec track length), so a stored set never blocks the points. Spines between facilities (Union west, Oshawa, Georgetown) are non-revenue track at 40 km/h; leads 25 km/h; yard tracks 15 km/h (ASSUMED).
Maintenance buildings (sheds over inspection/maintenance tracks, wash building, fuelling canopy with tank) are procedural volumes drawn over the service tracks (`view/yardview.js`).
**Ottawa** storage and servicing continue to be the existing Ottawa station yard (tracks 6/7, 8-unit capacity). **Sarnia**: no yard spec exists upstream, so none is built; the terminal's four tracks are used for stabling (subject to verification; open upstream request).

## Operations (`network/yardops.js`)

A yard visit is a roster trip `{kind: "yard", yard, after, dep, arr}` of the same physical set. The set leaves its platform (Union T5/T6 for the west yards — only they reach the west lead), runs over the spine and lead under normal movement authority, is routed to each service track in turn (fuelling 15 min, wash 20, inspection 45, heavy maintenance 4 h — ASSUMED, configurable; roles the facility lacks are skipped), **shunts** between tracks (pull out to the lead, change ends, push in), is stabled and prepared (15 min) and drives back to a platform of its destination. GO sets can start the day in a yard (`startYard` release trips) and end it in one (`store` trips): `withYardCycle`. The fleet registry places the consist on the yard track while it stands there (`NetFleet.settle`), counts servicing per vehicle, refuses a full yard and the world reports `YARD_FULL` / `YARD_BLOCKED` / `YARD_FAIL` events instead of squeezing a set in. VIA stock that does not fit the modelled yards is accounted at `via.elsewhere` (off-model), never deleted. Initial stock leaves ≥ 3 unit slots free in each maintenance facility.

Known limits: one set per yard track (the specs allow 2 units per track); yard tracks have no signals yet (Phase 2); the real yards were not surveyed — track plans are the specs' generic ladders; positions are schematic (lat/long placement of yard geometry is not claimed).

## Tests

`tests/railops/yards.test.mjs` (7 tests): all ten facilities built from the specs, connectivity both ways from a platform, shared west spine, VIA TMC round trip (same Train object/consist/vehicles, fuelling → wash → inspection → stabling, fleet registry located on the track, no interlocking violations), GO released from / stored in yards (same consists), GO Whitby RMF visit, capacity refusal.

## Shunting (Phase 2, slice 1: `network/shunting.js`, `tests/railops/shunting.test.mjs`)

Works below the line simulation, on the same fleet registry and the same yard graph. **Done:** shunter catalogue (EMD SW1500, EMD MP15DC, road-rail mover — *candidates from the project brief, not confirmed allocations at any VIA or GO facility*; masses, tractive effort and brake rates are ASSUMED); `NetFleet.split/join/extract/reinstate` (coupling and uncoupling re-partition a yard's vehicles only, so the audit still proves no duplicate or lost vehicle; VIA Venture sets are refused in routine operation, split only with `maintenance` and must re-form exactly); `Shunting` (yard tracks as ordered stacks of cuts from the buffer stop, capacity in metres, only the outermost cut can leave, coupling refused above 1 m/s or when not adjacent/compatible, tow limit and coupler adaptation checks, line-train authority check hook); low-speed traction/braking with mass, adhesion, governor and stopping-distance control; direct user control clamped to the end of authority; defective-vehicle removal to a workshop track.
**Routing over the real ladder (slice 2):** a move is a chain of six legs over real graph edges (`net.route`): shunter park track -> lead -> cut's track (stop at contact); shunter + cut out to the lead (the whole rake clear of the ladder), reverse, set back into the destination track (stop short of standing stock, or close below 1 m/s when coupling); shunter out and home. Each leg reserves its route from the *same* interlocking the line trains use (switches set and locked, occupied sections refuse; the move waits and reports why), is driven at yard speed (<= 15 km/h, shunter's own limit if lower) and is released at the end. Standing cuts and moving rakes appear as occupied sections to line trains (`NetWorld.occupiedExcluding`). `NetWorld.shunting` is ticked from `dispatch()` (sub-stepped at 0.25 s so fast-forward stays stable). A shunter must park on a different track from the cut it moves and be the outermost cut there; the lead must hold the rake plus 16 m.
**Hand-over (`network/shuntops.js`):** `NetWorld.handOverToShunting(trainId)` retires a Train standing on a yard track (its consist stays in the registry, on the same track at the same position, no jump) and makes it a cut; `returnToService(consistId)` rebuilds the Train (same id, roster set, consist and pending trip) once the consist is whole and outermost on its track, and it leaves the yard under normal movement authority. Both refuse, changing nothing, when the set is moving, not wholly on its track, already handed over, still a cut, or a train occupies the track. A consist owned by a Train cannot be split.
**Not yet:** sections are released per leg, not progressively; no automated planner (assembly for extra service, storage/retrieval queues); no UI for direct control; no shunter assets in RailwayAssets (read-only here; the catalogue is local).

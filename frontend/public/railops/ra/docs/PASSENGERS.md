# Passengers at stations

Status: **GENERATED**; software tested (`tests/passengers`). No behavioural value is validated against observations.
Nothing here describes a real station's access, equipment, staffing or ridership.

## What it does
Every passenger is an individual agent with its own speed, luggage, mobility and knowledge. A boarding passenger:

1. enters at the station entrance and walks to the concourse;
2. finds out the track: a regular rider (`familiar_share`) already expects the scheduled track. Everyone else waits near the
   **departure board** until the track is announced, hears a **PA announcement** inside a PA zone (concourse, platforms),
   or, close to departure, asks at the **staff post**. On the platform, a **platform display** shows when their train has
   moved to another track;
3. walks the station network to the platform: stairs, ramps, tunnels and elevators. Passengers with reduced mobility use
   only step-free edges and are reported (`no_accessible_route`) when there is none;
4. waits behind the platform edge in the stop zone, then at doors-open picks the door with the shortest walk plus queue,
   queues, and boards one person per door at the per-passenger door time;
5. is left behind if the doors close first (`missed`) and walks back to the concourse.

Arriving passengers step off at the doors (alighting before boarding at each door) and walk out through the entrance.
A track change moves passengers who learn of it (PA, display, staff) to the new platform.

## Who supplies what
| Input | Owner |
|---|---|
| How many people board and alight each train, when trains arrive and depart, the track, when it is announced, track changes, door positions (`doorPositions`) | **TransitOps** (scenario, `railwayassets.passenger-scenario/1.0.0`) |
| Station walking network, platforms and faces, information devices, walking and boarding behaviour | RailwayAssets (`passengers/`) |

The example scenarios in `passengers/data/scenarios/` (60 board and 40 alight per train, one track change) are **assumed** test
demand, not ridership.

## Files
| File | What |
|---|---|
| `passengers/stations.py` | builds `railwayassets.station-nav/1.0.0` for each station |
| `passengers/sim.py` | the agent simulation; `PARAMS` holds every behavioural value with its status |
| `scripts/export_passengers.py` | writes `passengers/data/` (networks, example scenarios, run summaries, params) |
| `passengers/data/stations/<id>.nav.json` | nodes, edges (walk / stairs / ramp / elevator, step-free flag), platforms with faces, platform access points, devices |
| `passengers/data/example_runs.json` | boarded / missed / alighted per train for every example |

## Stations covered (20)
16 generic GTA stations (from their specs; Brampton from its own spec with the two tunnels read from the station map),
the generic 6-track terminal, and the corridor stations Smiths Falls, Fallowfield and Ottawa (CP window frame; world
coordinates through `frame.ref_samples`). Not covered: Toronto Union (schematic only, no platform faces; the generic
terminal stands in), Brockville (no station model), the single generic platform asset.

## What is sourced and what is assumed
| Item | Status |
|---|---|
| Platform positions, lengths, heights, edge offsets, track positions | from the station data (each carries its own evidence) |
| Pedestrian tunnel and elevators at Bramalea, Guildwood, Malton (no elevators), Pickering | feature sourced in the spec; position assumed (mid-platform) |
| Brampton west and east tunnels, elevators at the east tunnel | estimated from the station map (spec) |
| Entrance and concourse on the +y (left / north) side | **assumed** |
| Platforms longer than 250 m without access data: underpass with stairs and elevators at mid-length | **assumed** |
| Short platforms without access data (Smiths Falls, Fallowfield): at-grade crossing past the west end | **assumed** |
| Terminal: concourse across the buffer-stop end | **assumed** |
| Every departure board, platform display, PA zone and speaker, sign and the staff post | **assumed** (positions and ranges) |
| Walking speed 1.2 m/s, elevator dwell 25 s and 0.5 m/s, stair run per rise 1.75 | estimated (Ottawa spec operations) |
| Seconds per passenger per door (2.0 level, 3.5 with steps), door delays | assumed; the same placeholders as `corridor/engine.py`, so dwell and boarding agree |
| Shares (reduced mobility 5 %, luggage 30 %, regular riders 30 %), PA hearing 85 %, reading and staff times | **assumed** |

## Not modelled
Collisions and crowding (people pass through each other), elevator capacity, fare gates and ticket purchase, people
giving up, boarding aids for wheelchairs, staff on platforms.

## 3D assets (AWAITING VISUAL REVIEW)
| Asset | Files | Notes |
|---|---|---|
| Simple people: `person.generic`, `-suitcase`, `-backpack`, `person.staff` | `exports/glb/people/`, `assets/people/<id>/metadata.json`, `generators/people/person.py`, `scripts/build_people.py` | low-poly, unbranded, 1.75 m body (assumed proportions); nodes `P_root`, `P_torso`, `P_head`, `P_leg_L/R`, `P_arm_L/R` (+ `P_case`); one `walk` clip (1.1 s gait cycle drawn for 1.2 m/s); tintable materials `person_top/bottom/skin/hair`; staff wear a plain hi-vis vest, no logo or text |
| Station equipment: departure board, platform display, PA speaker, staff post, wayfinding sign | `exports/glb/equipment/`, `assets/equipment/<id>/metadata.json`, `generators/infrastructure/station_equipment.py` | screens and sign panels blank with UVs (`EQ_screen*`, `EQ_panel*`) for live text; dimensions assumed |
| Station surroundings for all 20 stations | `exports/glb/surroundings/<station>.glb`, index `passengers/data/surroundings.json`, `generators/infrastructure/station_surroundings.py`, `scripts/build_station_surroundings.py` | entrance plaza, concourse shelter, drop-off driveway, parking with stall markings and lights, street, sidewalks, trees, benches, bins, bike racks, bollards, platform benches, and every information device of the walking network (nodes named by device id). In the walking-network frame. Brampton has no added parking (its model has its own); the terminal gets a plaza and street across the buffer-stop end. Generic and assumed: no site plan, map or photograph used |

Review renders: `renders/people/`, `renders/station-equipment/`, `renders/station-surroundings/<station>/` (Bramalea,
the terminal, Fallowfield), with passengers placed from a simulation snapshot and the example consist at the platform.

## Viewer
`viewer/passengers.html` (linked from the main viewer; serve the repository root with `python3 -m http.server` and open
`/viewer/passengers.html`). Pick a station, seed and passengers per train. People are simple unbranded figures
(instanced boxes and spheres) with varied heights, clothing and skin colours, suitcases, and a walk cycle; a ring under
each shows what they are doing. The departure board and platform displays show the live departures; trains appear at the
platform while stopped and their doors light up when open; walking routes are drawn as lines (orange stairs, blue
elevators, green ramps). Corridor stations are drawn in their CP window frame, straightened; their station models are
placed with `station_model`. With "Station model" ticked the page also loads the surroundings GLB (equipment
included) and draws the live departures on its screens; otherwise simple placeholders are drawn (within 0.25 m at Smiths Falls and 1.6 m at Ottawa of the corridor placement, because of the
curve). The page has not been looked at in a browser by the author: it was syntax-checked and its data files are tested.

`viewer/js/passengers.js` is a line-by-line port of `passengers/sim.py`; `tests/passengers/test_js_passengers.py` runs
both on five stations and requires identical events, final states and positions.

## Determinism
Fixed 0.5 s step, mulberry32 seeded generator, fixed iteration order. Same scenario and seed give the same events.

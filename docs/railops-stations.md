# RailOps — permanent station environments (Phase 3)

Every station of the unified network is a **permanent data record** (`frontend/lib/railops/network/stations.js`, exposed as `world.D.stationEnv`): 25 stations — 22 procedural environments plus Ottawa, Fallowfield and Smiths Falls, which keep their RailwayAssets station models. The records exist for the life of the world; `view/stationview.js` only draws them near the camera (level 1 < 2.4 km: platforms, building, name board, footbridge; level 2 < 520 m: canopies, lighting, benches, access road, forecourt, parking) and drops the meshes beyond 3.6 km. Loading and unloading visuals never touches the simulation.

| Provision | Source |
|---|---|
| Platform position, length, tracks served, kind | RailwayAssets export `stations[].platforms` (sourced / export status) |
| Deck height (VIA 0.61 m level-610, GO-only 0.127 m metrolinx-127), edge offset 1.753 / 1.632 m, deck width 4.9 m, canopy underside 3.483 m, columns 2.44 m behind the edge | RailwayAssets `platform.generic-side` asset (sourced values) |
| Building size, forecourt, road, parking, lamp spacing, footbridge | **ASSUMED** generic provisions per station class (hub / terminal / major / halt) |
| Boarding faces | `p.boarding` = track + chainage range of every platform face |
| Operators | VIA everywhere; GO at Union, Guildwood, Oshawa, Malton, Brampton, Georgetown, Kitchener (the modelled GO timetable) |

Reuse of RailwayAssets models: the existing station GLBs at Ottawa / Fallowfield / Smiths Falls (with placement data). GLBs exist for Brockville, Oshawa, Guildwood, Brampton, Bloor, Weston … but the export carries **no placement matrices** for them, so procedural stand-ins are used and the gap is recorded as an upstream request.

## Known limitations (upstream requests)
* Tracks inside station windows are 4.5 m apart (schematic), so an island platform can only be drawn 1.0 m wide; RailwayAssets uses 7.8 m islands. Realistic track spacing at stations is needed upstream.
* Placement metadata for the station GLBs (Brockville, Oshawa, Guildwood, Brampton, Weston, Bloor, Pickering …) and station photographs/survey data (the supplied photos are visual references only; no imagery is embedded).
* Building footprints, parking and roads are generic: no OSM/municipal data could be fetched from this environment.

Verified in a headless browser at Kingston, Toronto Union and Sarnia (`tests/railops/stations.test.mjs` covers the registry: counts, platforms vs export, clearance of decks from tracks, GO/VIA stops, places at station positions, level rules).

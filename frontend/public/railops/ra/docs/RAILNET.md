# Connected network: Ottawa - Toronto Union - Sarnia (`railnet`)

Corridor-expansion workstream, 2026-12-09. Extends the existing 110.6 km Ottawa - Brockville corridor into one connected
network: Ottawa - Brockville - Toronto Union - Sarnia, with Toronto Union as one shared station for both corridors.
Generic, illustrative engineering model: not VIA Rail, CN, CPKC or Metrolinx infrastructure, signalling or operating rules.

## 1. What is reused, what is new

| part | source | status |
|---|---|---|
| Ottawa - Brockville (stations, loops, Ottawa ladder, signals, runs) | `corridor.network.build()`, unchanged | existing; ids, geometry and data byte-identical (tested) |
| Brockville link (station point -> existing BRK window, ~2.0 km, contains the junction curve) | slice of the existing NRWN-fitted alignment | sourced geometry (NRWN) |
| Brockville - Toronto Union (CN Kingston Subdivision) | `railnet/data/lines.json` | sourced chainage; layout ASSUMED; geometry schematic |
| Toronto Union (shared) | `lines.json` `union` | sourced position and facts; 6 of 14-16 tracks modelled |
| Toronto Union - Sarnia (Weston, Halton, Guelph, Strathroy subs) | `lines.json` | sourced chainage; layout ASSUMED; geometry schematic |
| Track, turnouts | `geometry.network.TrackNetwork`, `geometry.turnouts` (UP No. 20 / No. 15) | existing systems |
| Interlocking, aspects, block signals | `signalling.Interlocking`, `SignalSystem`, `Aspect` | existing systems |
| Train dynamics and driver | `railwayassets.physics.Simulation`; driver law and parameters from `corridor.engine` (`PARAMS`) | existing systems |

Code: `railnet/build.py` (network, windows, sections, signals, routes), `railnet/operation.py` (movement authority, path
planning, automatic train operation), `railnet/export.py` (versioned export). Scripts: `scripts/fit_railnet_speeds.py`,
`scripts/run_railnet_sim.py`, `scripts/export_railnet.py`. Tests: `tests/railnet/`.

## 2. Evidence classes

Every value in `railnet/data/lines.json` carries a status: **sourced** (operator, government or encyclopedia source),
**independent** (OpenStreetMap, enthusiast timetable listing), **forum** (forum/blog, low reliability), **derived**,
**estimated**, **assumed**, **hypothetical** (operating arrangement or infrastructure for simulation only) or **blocked**.
Sources are in `references/sources.json`. Mathematical checks, software tests and schedule fits are separate from
empirical validation: nothing here is empirically validated.

## 3. Chainage, geometry, curvature, gradient

* **Chainage (sourced).** Station positions come from VIA timetable kilometres (2007, archived by Library and Archives
  Canada; rounded to 1 km) and subdivision mileposts where available (Guelph Sub listing; Strathroy Sub, CTA).
  Cross-checks: Kingston Sub mileposts (TSB: Brockville mile 124.88, Toronto mile 333.8) give 336.2 km vs 335 km in the
  timetable; Guelph Sub mileposts give Kitchener 101.4, Stratford 142.9, St. Marys 160.9 km vs 101, 143, 161 in the
  timetable. Through the built network Ottawa - Union measures **446.0 km** (VIA timetable: 446) and Union - Sarnia
  291.2 km including half of Union (timetable: 290).
* **Geometry (schematic).** Straight lines between sourced station coordinates are 5% shorter than the sourced
  chainage overall (up to 10% per section), so fitting geometry through station points would understate run times and
  invent curves. The new lines are therefore built on a **chainage-true straight axis**; lon/lat display positions are
  interpolated between the sourced station coordinates and marked ESTIMATED (`geometry_status: schematic-straight`).
* **Curvature: BLOCKED** on the new lines (no surveyed geometry reachable), so no curve speed restrictions are modelled
  there; the existing corridor and the Brockville link keep their NRWN-fitted curvature.
* **Gradients: BLOCKED** everywhere (NRWN Z values are 0).
* Upgrade path: `scripts/extract_nrwn_segment.py` now has presets `brockville-toronto` and `toronto-sarnia`; with the
  NRWN Ontario shapefiles the same method as the existing corridor yields fitted alignments to replace the schematic axis.

## 4. Network contents

* 37 windows (control points): 21 stations on the new lines, Union, the Sarnia terminal, 7 ASSUMED Kingston Sub
  crossover interlockings (one midway between stations more than 25 km apart), 8 passing places on the single-track
  Guelph and Strathroy subs (Kellys forum-supported; others HYPOTHETICAL at sourced timetable locations).
* Main tracks: Kingston Sub double (sourced), Guildwood - Union triple (sourced as triple to Pickering Jct; modelled
  only to Guildwood because Pickering Jct's position was not found); Union - Georgetown double (ASSUMED);
  Georgetown - Sarnia single with passing places (ASSUMED; single-track stations sourced).
* Every window end with two or more tracks has universal crossovers between each pair of adjacent tracks (lo end in
  increasing order, hi end mirrored, so every track reaches every main in both directions). Main-line crossovers are
  UP No. 20 with 45 mph diverging speed (Kingston Sub crossover speed sourced; turnout type ASSUMED); loops, sidings
  and Union ladders UP No. 15 at 30 mph (ASSUMED).
* Junctions and boundaries (out-of-scope continuations as 2 km stubs): Kingston Sub east of Brockville (to Cornwall and
  Montreal), Silver (CN Halton Sub, Guelph Sub mile 30.0), London (Dundas Sub), Komoka (line towards Windsor), Union
  west (USRC to the Oakville Sub and the VIA Toronto Maintenance Centre).
* Brockville: the Kingston Sub station window starts at the NRWN station point (zero joint gap with the existing
  corridor); track 1 joins the existing corridor through the link, track 2 the Kingston Sub east boundary. The real
  junction is east of the station (sourced); the existing BRK model boundary (3 tracks, founder) is unchanged.
* Yards: connection records for 11 yard specs on or next to the modelled lines (`export.yards`); yard track stays in
  the yard planning model.

## 5. Signalling and movement authority (generic, ASSUMED)

* Sections between windows are split into ~3 km blocks. Every main track is signalled **in both directions**
  (bidirectional operation; CTC on the Kingston Sub is sourced, elsewhere BLOCKED). 817 signals: controlled entry (E)
  and starting (S) signals at windows, automatic block signals between; 501 interlocking routes.
* Routes begin on the edge after their entry signal, so consecutive routes of one train never share a section, and
  opposing routes into one section conflict (interlocking R6).
* Movement authority (`railnet.operation`): `plan_path`, `routes_on_path`, `set_routes`, `signals_on_path`,
  `movement_authority(rn, path, s_front, occupied)` -> end of authority before the first STOP signal plus the aspects
  ahead. The driver stops at the end of authority when it is short of the scheduled stop.
* The existing corridor keeps its own signalling (corridor engine, `corridor/data/transitops/block_signals.json`);
  railnet signals stop at the Brockville link.

## 6. Speeds

* Line speed upper bound 160 km/h (ASSUMED; Canadian passenger limit per the Siemens data sheet).
* Section caps (`railnet/data/section_speeds.json`, ESTIMATED): fitted by bisection so one simulated Venture set,
  stop to stop, matches VIA train 52 (2026 schedule) on the Kingston Sub and VIA train 85 (2007 timetable) to Sarnia.
  They include schedule padding and all unmodelled restrictions and are **not speed limits**. Ottawa - Brockville keeps
  the corridor's own fitted caps unchanged.
* Brockville link: 15 mph (forum report, low reliability). Check: Brockville -> Smiths Falls through the link and the
  existing corridor simulates 2077 s against 2100 s scheduled for train 52, without any refit.

## 9. Fitted caps and cross-corridor regression runs

Section caps (ESTIMATED; they absorb padding, unknown curves, grades and slow orders; **not limits**):

| stretch | reference | cap km/h | scheduled s | simulated s | uncapped s |
|---|---|---|---|---|---|
| union~guildwood | via-52 | 75.2 | 1080 | 1079 | 615 |
| guildwood~oshawa | via-52 | 121.7 | 1020 | 1020 | 838 |
| oshawa~cobourg | via-52 | 125.5 | 1860 | 1864 | 1520 |
| cobourg~belleville | via-52 | 134.2 | 1980 | 1981 | 1704 |
| belleville~kingston | via-52 | 125.0 | 2220 | 2219 | 1792 |
| kingston~brockville | via-52 | 95.2 | 3120 | 3118 | 1944 |
| union~brampton | via-85-2007 | 52.9 | 2400 | 2403 | 907 |
| brampton~georgetown | via-85-2007 | 78.0 | 660 | 663 | 428 |
| georgetown~guelph | via-85-2007 | 80.7 | 1500 | 1503 | 858 |
| guelph~kitchener | via-85-2007 | 58.8 | 1440 | 1439 | 639 |
| kitchener~stratford | via-85-2007 | 84.0 | 1860 | 1860 | 1074 |
| stratford~st-marys | via-85-2007 | 60.5 | 1140 | 1137 | 541 |
| st-marys~london | via-85-2007 | 57.5 | 2220 | 2217 | 905 |
| london~strathroy | via-85-2007 | 110.8 | 1140 | 1137 | 859 |
| strathroy~sarnia | via-85-2007 | 110.5 | 2160 | 2151 | 1560 |

Regression runs (`scripts/run_railnet_sim.py`, `railnet/data/runs/`): one Venture set, interlocking routes set along its path,
movement authority from the signals, corridor driver parameters.

| run | calls | path km | run time | max abs diff, new lines | max abs diff, existing corridor | routes set | refused | protection | max km/h |
|---|---|---|---|---|---|---|---|---|---|
| via52-toronto-ottawa | 10 | 446.4 | 4 h 48 min | 14 s | 666 s | 35 | 0 | 0 | 151.0 |
| via52-reverse-ottawa-toronto | 10 | 446.4 | 4 h 30 min | - | - | 35 | 0 | 0 | 151.0 |
| via85-toronto-sarnia | 10 | 291.2 | 4 h 10 min | 39 s | - | 38 | 0 | 0 | 109.7 |
| via85-reverse-sarnia-toronto | 10 | 291.2 | 4 h 10 min | - | - | 38 | 0 | 0 | 109.7 |
| through-ottawa-sarnia | 8 | 735.6 | 8 h 32 min | - | - | 73 | 0 | 0 | 151.0 |

* New lines: every VIA 52 call Union - Brockville within 14 s of the 2026 schedule; every VIA 85 call within 39 s of the 2007 timetable.
* Existing corridor: Brockville -> Smiths Falls within 16 s without refitting; Smiths Falls -> Fallowfield arrives 600 s early because the
  corridor's cap was fitted to the fastest scheduled train there (train 54, 1500 s) while train 52 is scheduled 2040 s. Not refitted here (the
  corridor caps belong to the corridor workstream); recorded as RN-D10.
* Both directions run on every line; the hypothetical Ottawa - Sarnia through train uses Union as one shared station (73 routes set, none refused,
  no protection intervention). These are mathematical and software checks against schedules, not empirical validation.

## 7. Recorded discrepancies (not resolved by choosing values)

| id | discrepancy |
|---|---|
| RN-D1 | Brockville - Toronto: 336.2 km from Kingston Sub mileposts vs 335 km in the VIA timetable (0.4%). Timetable km used. |
| RN-D2 | Union: 16 tracks (Wikipedia 2026) vs 14 numbered tracks (station spec, secondary text). 6 modelled. |
| RN-D3 | Oshawa VIA platforms: 1 side + 1 island (2026-12-07 reading) vs 1 side (2026-12-09 summary) of the same page. |
| RN-D4 | Brockville tracks: founder "3 tracks" (existing BRK model boundary) vs 2 Kingston Sub mains through the station in the new window. Both kept. |
| RN-D5 | Guelph Sub meets: a Dec 2025 forum post names only Stratford and Kellys; the model adds HYPOTHETICAL sidings at other timetable locations. |
| RN-D6 | Malton: a 2025 blog lists VIA calls; Wikipedia says VIA ended service there on 2026-10-25. Not a VIA stop in the model. |
| RN-D7 | Straight-line distances are 5% shorter than sourced chainage: geometry is schematic (section 3). |
| RN-D8 | St. Marys: Wikipedia lists no platform, yet VIA stops there; a stopping place is ASSUMED. |
| RN-D9 | Venture trainset mass (existing D-1 / IR-V1) is unchanged and affects every run time. |
| RN-D10 | Existing corridor caps are fitted to the fastest scheduled train per stretch; VIA 52 runs 600 s early Smiths Falls -> Fallowfield in the model. |

## 8. Blocked in this session (documented for a later session)

* NRWN Ontario shapefiles (NRCan hosts) and VIA's GTFS feed (viarail.ca) are not reachable from the session's network
  (proxy 403). Allowing those hosts and running the prepared presets would replace the schematic geometry and refresh
  stop coordinates and schedules.
* Real interlocking, signal, siding positions and speed limits are not public in the gathered sources.

# GO and VIA yards (2026-12-07)

Nineteen yards are generated from specs in `specifications/stations/yards/<id>.json`, **AWAITING VISUAL REVIEW**, none founder approved, none validated.
Every number in a spec carries a status (`sourced` / `assumed`). **Facts about what a facility has and does are sourced; the track plan is an assumed generic ladder.**
No photograph or map was used and no operator logo is reproduced.

| Yard | Operator | Kind | What the sources say (selection) |
|---|---|---|---|
| `go.willowbrook-rmf` | GO | maintenance | Etobicoke, north half of the former CN Mimico Yard; storage for 21 trains; 28 trains serviced a day (2021); diesel shop for 4-6 locomotives; coach shop with drop pit; semi-automatic wash bay; 8-day inspection bay; fuelling for up to 4 locomotives (200 gal/min); seven buildings; opened 7 Nov 1980 |
| `go.whitby-rmf` | GO | maintenance | Capacity 22 twelve-car trains; 13 storage bays (2 preventative-maintenance + 11 canopy tracks); 11 locomotive-repair and 12 coach-repair bays; paint shop, locomotive wash, train wash, wheel shop; 68 switches; over 13 miles of track |
| `via.toronto-maintenance-centre` | VIA | maintenance | South half of the Mimico Yard, 50 Drummond St, since 1985; stores and services VIA trains; operational turntable at the west end; a wye built from an industrial spur; the Islington Ave flyover bisects it |
| `go.bathurst-north-yard` / `go.don-yard` | GO | layover | Downtown layovers, busy on weekdays after the morning peak; 7 and 10 trains stored (Wikipedia table); Bathurst North opened 1987 |
| `go.barrie-layover` | GO | layover | Outlying, busier overnight; 6 trains (the Wikipedia row is Allandale GO; identity with the Metrolinx "Barrie Layover" is assumed) |
| `go.georgetown-layover` | GO | layover | 4 trains; cannot store 12-car trains |
| `go.heritage-road-layover` | GO | layover | Under construction (2025) near Brampton: up to 12 cars, fuelling, toilet-tank servicing, light cleaning and minor maintenance |
| `go.bradford-layover` | GO | layover | 3 trains; temporary, permanent facility under EA |
| `go.whitby-layover-yard` | GO | layover | 3 trains, 1300 Henry Street |
| `go.milton-yard` | GO | layover | 10 trains, 7374 5th Line |
| `go.stouffville-yard` | GO | layover | 6 trains; the table says the yard consists of 6 tracks (the basis for one train per modelled track) |
| `go.hamilton-go-centre-layover`, `go.lewis-road-layover` | GO | layover | 4 trains each; Lewis Road is outlying and busier overnight (Hamilton, outside the GTA proper) |
| `go.kitchener-park-street-layover`, `go.kitchener-shirley-layover` | GO | layover | 2 and 4 trains; both in use as of Sept 2023 (outside the GTA) |
| `up.express-storage-track` | UP Express | layover | 1 train (single storage track, 175 City View Drive) |
| `go.richmond-hill-storage-planned`, `go.lakeshore-east-layover-planned` | GO | planned | Richmond Hill line facility south of Oriole GO near York Mills Rd (size not given, 4 tracks assumed); Lakeshore East layover for 5 trains just east of Midland Ave |

Sources: `wikipedia-go-rail-services` (layover table: addresses and trains stored, undated), `wikipedia-willowbrook-rmf`, `wikipedia-whitby-rmf`, `wikipedia-via-tmc`, `metrolinx-layover-article-2025` and the standard `metrolinx-rmf-std-001` (all in `references/sources.json`).
Wayside power (engines off overnight while onboard systems stay powered) is stated for layovers in general, not for each yard.

## What a yard does (functions)
Each spec has `functions` mapped to a track role: **stabling** (overnight/midday storage; wayside power), **inspection** (regulatory inspection, preventative maintenance),
**fuelling**, **wash** (train and locomotive wash), **maintenance** (locomotive and coach shops, repair bays). Layovers store, and Heritage Road also fuels, empties toilet tanks and does
light cleaning. Heavy repair, paint and wheel work are only at the maintenance facilities.

## Planning model (`generators/infrastructure/yard_layout.py`)
A single lead with a ladder of turnouts; each track leaves through an S-curve of two arcs of angle alpha = 2 atan(1/(2N)) (N frog number) with a straight between. The model gives
**capacity** (whole units per track with gaps), **route** (distance and turnouts between two tracks; a move reverses on the lead) and a greedy **service plan** (arrival -> inspection ->
fuelling -> wash -> stabling, with dwell times and move speed). It is **kinematic and static**: no signalling, interlocking, timetable, crew, locomotive power or conflict-free scheduling is
modelled, and the greedy plan is not optimal. A facility a yard does not have is skipped; units that find no stabling space are reported as unserved. Track occupancy is checked in metres (gap + sum of unit length + gap <= track length), so trains of different lengths can share a track only if they physically fit; a unit that fails part-way releases the reservations it already took (integration fixes D-Y1, D-Y2, 2026-12-09; `tests/infrastructure/test_yard_integration_defects.py`). `scripts/yard_service_report.py`
prints the capacity table below.

Values taken from the Metrolinx standard MX-RMF-STD-001 (cited, not redistributed): 12-car 2L train 353.321 m; track centres 7.35 m with a one-way service road; fence at least 3.8 m from the
layover track centre; progressive maintenance bay at least 364 m. Assumed: frog number 8, lead radius 150 m, turnout pitch 45 m, track counts per role (sized so that stabling capacity reaches the
sourced 21 / 22 trains where one exists), 2 units per stabling track (1 at layovers), dwell times (inspection 30 min, fuelling 15 min, wash 10 min) and move speed 4 m/s. The VIA unit is 6 x 25.908 m
(assumed trainset). The Georgetown unit length (200 m) is an assumption.

Layover rows: tracks = trains stored (one train per track), so modelled stabling capacity equals the sourced number (tested). Run `scripts/yard_service_report.py` for the full table; examples
(10 units arriving 10 min apart): Willowbrook 22 stabled (21 sourced), 10 of 10 serviced in 3.2 h; Whitby 22 (22 sourced), 10 of 10 in 2.3 h; VIA 16 (assumed), 10 of 10 in 2.5 h;
Milton Yard and Don Yard 10 of 10; Stouffville Yard 6 of 10; Georgetown 4 of 10 (6 unserved).

## Build and not modelled
`generators/infrastructure/yard_builder.py` (+ `yard_kit.py`) builds the lead, S-curve tracks, generic sheds over maintenance and inspection tracks (length from the unit, at least 364 m when the
unit is the sourced 12-car train), a wash portal, a fuel stand, a crew building, lights, a perimeter fence at the sourced 3.8 m, and (VIA) a turntable pit. `scripts/build_yard.py` writes
`exports/glb/stations/yards/<id>.lod{0,1,2}.glb` and `assets/stations/yards/<id>/metadata.json`; dimension checks (track count, frog angle, track offset, track length, stabling capacity vs the
sourced number) are measured on the built alignments; tests check the built ballast at each track end. `scripts/render_yard.py` renders `renders/stations/yards/<id>/`.
Turnouts are drawn as S-curves with a curvature step, not switch-and-frog components. Not modelled: signalling, crossovers and the real ladder, real building outlines, roads, parking, the wye,
the Islington flyover, the control centre, the drop pit, and the individual repair bays. The Wikipedia layover table is undated and may be out of date; the planned facilities have no published design. The VIA
wheel lathe and modernization details are not in a source retrieved here, so they are not claimed.

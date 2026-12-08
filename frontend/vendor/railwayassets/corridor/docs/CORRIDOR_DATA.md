# Smiths Falls – Ottawa corridor: capability audit and geographic data (corridor session)

Owner: corridor session (branch `claude/corridor-ottawa`). Code: `corridor/`, `scripts/extract_corridor_nrwn.py`. Status date 2026-12-07.

## 1. Audit of what already exists (reused, not rebuilt)

| Need | Existing implementation (owner) | Used how |
|---|---|---|
| Alignment geometry | `geometry/alignment.py` (`Alignment`, elements, grade/cant/speed) | importer emits real `Alignment` objects |
| Network + turnouts | `geometry/network.py`, `geometry/turnouts.py` | station ladders, passing loop, route tracing |
| Interlocking / signalling | `signalling/interlocking.py`, `system.py`, `aspects.py` | route requests, conflicts, movement authority |
| Physics | `railwayassets.physics.Simulation` + Venture spec `via-rail.venture-standard-6` | stop-at-berth controller (from `generators/stations/ottawa_ops.py`) |
| Stations | `generators/stations/*` (station kit, spec-driven generic station, Ottawa) | Ottawa rev2, Smiths Falls, Fallowfield |
| Doors / platform contract | doors contract with `doorAtPlatform`, platform asset | boarding events |
| Viewer / browser physics | `viewer/`, browser physics L1 | 3D demo foundation |
| Evidence registry | `scripts/build_station_evidence.py` | every station spec cites `references/sources.json` |

Dimension audit: all GTA station specs use a **315 m planning platform length (assumed, not surveyed)**; Brampton and the generic terminal are *estimated*; Ottawa v1 used 160 m (modelled, approved, digest-bound). None is surveyed. Toronto Union is schematic. These are flagged for review in `HANDOFFS.md` rather than edited (other sessions own those specs).

## 2. Geographic datasets – what they actually provide

| Dataset | Result |
|---|---|
| **NRWN Ontario v2.0** (NRCan, Open Government Licence – Canada) | Downloaded and read. Centre-line polylines with `TRACKCLASS` (Main, Siding, Yard, Spur, Connecting, Crossover), operator, subdivision, station points, junction points. **Positional accuracy attribute 10 m. Vintage 2016/2017.** |
| **ORWN** (Ontario, Open Government Licence – Ontario) | Same data model. Only hub web pages reachable from this environment; no verified direct download. **Not used yet** – open item. |

Per-requirement verdict for the corridor:

| Requirement | Provided? |
|---|---|
| Centre-line geometry, 65.7 km Smiths Falls→Ottawa | **Yes** (connected through CP-owned track at Smiths Falls, `VIA Rail` Smiths Falls/Alexandria subdivisions) |
| Connectivity / junctions | Yes at segment level (endpoints snap within 3 m) |
| Horizontal curvature | **Derived, ESTIMATED** from 10 m-accuracy digitisation (smoothing window 120 m); min radius ~240 m is a digitisation artefact bound, not a surveyed radius |
| Elevation / gradient | **No** – all Z are 0 → gradient BLOCKED; simulation runs flat |
| Speed restrictions | **No** – `SPEEDPASSE`/`SPEEDFREIT` = −1 on every segment → BLOCKED; scenario speed is an explicit *assumed scenario parameter* |
| Individual tracks at stations | **No** – `NUMTRACKS` = 1 on every segment. Sidings/crossovers appear only as classified segments (9 attach to the path) |
| Turnout types / crossover geometry | **No** – must be supplemented; station ladders are *assumed* layouts built from `geometry.turnouts` |
| Passing sidings | Partly – NRWN `Siding` segments attach at chainages listed in `corridor/data/smiths_falls_ottawa.alignment.json` (`sidings_per_nrwn`); length/capacity unverified |
| Chainage | Computed along the fitted alignment from Smiths Falls (0) – **not** subdivision mileposts |
| Station locations | Snapped NRWN points: Smiths Falls 0 m, Fallowfield ≈50.4 km, Ottawa ≈65.7 km (offsets ≤ 3.1 m) |

Importer quality report (committed, regression-tested): length 65,678 m vs source polyline 65,699 m; p95 lateral deviation 1.4 m; **max deviation 7.2 m** (inside terminal/yard throats, below source accuracy of 10 m); max heading jump between elements 0.40°.

## 3. Rules followed
* Raw downloads stay out of the repo; a small attributed derived extract (`references/corridor/nrwn_smiths_falls_ottawa.geojson`) is committed so tests and builds are reproducible offline.
* Nothing assumed is presented as verified: every document carries `status` (`geometry: estimated`, `tracks_sidings_turnouts: NOT verified`, `elevation: blocked`, `speed_restrictions: blocked`).

## 4. Open items / requests
* Obtain ORWN (or Ontario LIO) layer and compare against NRWN (better vintage, possible per-track detail).
* Supplementary licensed sources for station track layouts (e.g. OpenStreetMap ODbL extracts) – to be evaluated before use.
* Requests to other sessions: see `HANDOFFS.md` (platform-length review for GTA station specs).

## Update: straight windows and use
The alignment now contains merged straight windows at the three control points (≈ 22.4 km, 35.8 km, 50.0 km; 600 m, 600 m, 920 m) so station and loop layouts sit on exactly straight track. The network, engine and demo that consume it are described in `docs/CORRIDOR_SIM.md`.

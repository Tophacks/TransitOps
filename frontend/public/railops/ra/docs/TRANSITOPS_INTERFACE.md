# TransitOps interface (consumer contract)

TransitOps vendors an allow-list of RailwayAssets files verbatim and checks them by hash. This page lists what each
request added, which files to import, the schema/contract versions, and compatibility notes. Rule kept throughout:
**existing files, schemas and GLB node names stay as they were**; new capability arrives in new files or as optional,
additive JSON keys. Validation labels: *mathematically verified* (closed-form checks), *software validated*
(automated consistency and cross-language tests), *not empirically validated* (no measured data).

## 1. Vehicle doors (Venture coach and cab car)
* Files: `exports/glb/via-rail.siemens-venture-{coach,cab-car}.doors.lod{0,1,2}.glb` (new), `viewer/js/doors.js` (new),
  `assets/vehicles/via-rail.siemens-venture-{coach,cab-car}/metadata.json` (additive keys `doors`, `variants`,
  components of kind `door_leaf`), specs `specifications/vehicles/via-rail.siemens-venture-{coach,cab-car}.json`
  (additive group `doors`), `schemas/vehicle-spec.schema.json` (optional `doors` group).
* The approved `.lod*.glb` files are byte-identical (approval digests unchanged). The doors GLBs contain every node of the
  approved GLB plus `VCOACH_door_L_1`, `VCOACH_door_R_1` (`VCAB_…` for the cab car), each with a `_trim` child.
* Contract `doors.contract_version` 1.0.0: animate the leaf node's **translation only**:
  `t(p) = rest + plug_delta·min(p/f,1) + (open_delta − plug_delta)·max(0,(p−f)/(1−f))`, p ∈ [0,1], f = `plug_phase_fraction`.
  All vectors are given in glTF (`*_gltf`) and Blender (`*_blender`) frames. `doorTranslation()` and `stepDoor()` in
  `viewer/js/doors.js` implement it; `nominal_open_time_s` 3.0 / `nominal_close_time_s` 3.5 are ASSUMED.
* Passenger door sides: both (`L` = left facing the No. 1 / +X end = glTF −Z; `R` = glTF +Z). One leaf per side at the
  No. 2 (−X) end. Clear width 0.864 m and sill (floor) height 1.296 m are data-sheet values; leaf height, plug travel,
  slide direction and timings are estimated/assumed (spec `doors` group carries status per value).
* SCV-42: not done (optional; it has crew doors only).
* **BiLevel coach (added 2026-12-08, contract 1.1.0):** `exports/glb/go-transit.bilevel-coach.doors.lod{0,1,2}.glb`;
  metadata `doors`, `variants`, components `doorway` / `door_leaf`; spec group `doors`. Two bi-parting doorways per side
  (`BLC_door_<L|R>_<1|2>`, 1 nearer the No. 1 end). The doorway node does **not** move; its two panel children
  `…_a` (slides −X) and `…_b` (slides +X) do, by their own width after a 50 mm outward step, with translations local
  to the doorway node. `animatedNodes(doors)` in `viewer/js/doors.js` lists the nodes to drive for either version
  (v1.0.0 Venture leaves, v1.1.0 BiLevel panels); `doorTranslation` is unchanged. Sill 0.457 m (documented lower-level
  floor); doorway positions and widths (1.21 m and 1.40 m) are photo estimates; the modelled doorway's bottom edge is
  0.16 m above the floor (unresolved). Base BiLevel GLBs are byte-identical.
* Labels: software validated (tests/assets/test_doors.py); kinematics not empirically validated; visual status of the
  doors variant AWAITING VISUAL REVIEW (renders/venture-doors/).

## 2. Platforms, terminal layout and door-to-platform positioning
* Files (all new):
  * `exports/glb/stations/platform.generic-side.{metrolinx-127,level-610}.glb`, data `assets/stations/platform.generic-side/<variant>.json`
    (schema `railwayassets.platform-asset/1.0.0`), spec `specifications/stations/platform.generic-side.json`.
  * `exports/glb/stations/terminal.generic-union-style.n6.glb`, data `assets/stations/terminal.generic-union-style/layout.n6.json`
    (schema `railwayassets.terminal-layout/1.0.0`), spec `specifications/stations/terminal.generic-union-style.json`
    (`terminal-spec/1.0.0`). Other sizes: `scripts/build_transitops_stations.py --tracks N` (1–14 tested; layout data
    also from `generators.infrastructure.terminal_layout.terminal_layout(N)`, no Blender needed).
  * `viewer/js/platform.js` (`lateralOffset`, `doorAtPlatform`), Python `generators/infrastructure/terminal_layout.py`.
* **Platform asset.** Frame: +X along the serving track (chainage s = x), +Y left, +Z up; origin on the track centreline at
  top of rail at the platform start; the platform is on the left (+Y), so mirror in Y for a right-hand one. Nodes:
  `platform_body` (deck edge at y = `edge_offset`, top at `height_above_rail`), `platform_tactile_strip`,
  `platform_canopy` (optional: hide or drop the node). Variants: `metrolinx-127` (0.127 m / 1.632 m) and `level-610`
  (0.610 m / 1.753 m), both sourced Metrolinx values via `baselines.json`; width 4.9 m and strip 0.61 m sourced; length
  315 m is a planning value. Canopy underside 3.483 m above the deck (sourced), columns 2.44 m behind the edge (sourced),
  roof leading edge 0.4 m in front of the column line, depth 3.2 m (assumed).
* **Terminal layout.** N parallel straight tracks `T1..TN` (T1 north at y = 0, then −y), s = 0 at the throat end; the
  platforms run s = 120…435 m, the stub ends at s = 455 m (buffer stops not modelled). Island `I<i>` between Ti and
  Ti+1 (deck 7.8 m, sourced planning width), side platforms `S1` and `S<N>` outside. Track spacing = island width + the
  two edge offsets (11.064 m with 127 mm faces), so the decks have exactly the spec width. Each track's `elements` use
  the `viewer/data/tracks.json` format and load directly into `new Track(...)` (track.js). Each **face** (`T<n>L` /
  `T<n>R`) gives the track, side, `s0`/`s1`, `height_above_rail`, `edge_offset`, `edge_lateral` (signed),
  category, evidence status and placeholder berths. GLB nodes: `platform_<face>`, `tactile_<face>`, `canopy_<platform>`
  (placeholder flat canopies; island canopy columns on the centre line). Track geometry is not in this GLB.
* **Positioning convention.** A vehicle stands on track T with its body centre (midway between the bogie pivots, the
  GLB origin) at chainage `s_c`. `reversed = false` means the vehicle's +X (No. 1 end) points towards increasing s, so
  vehicle-left = track-left. The body lies on the chord between the pivots at `s_c ± tc/2` (`vehiclePose`).
  `doorAtPlatform(track, face, s_c, reversed, tc, leaf, sill)` (JS) and `door_at_platform` (Python) give, for a door
  leaf from the doors contract (section 1): the chainage range the doorway covers, the track side it is on,
  `faces_platform`, `within_platform`, `lateral_gap` (edge offset − lateral distance of the closed door surface, on the
  door's mid line) and `step_height` (sill − platform height). On straight track s_door = s_c ± x_door exactly. To
  stop door 1 at a chainage s*, set s_c = s* − x_door (or + x_door when reversed).
* Labels: software validated (tests/infrastructure/test_terminal.py: GLB dimensions against the data, layout rules for
  N = 1, 2, 6, 14, JS = Python on a curve and a straight, closed-form chord offset on R 300 m); the positioning
  geometry is mathematically verified for the straight and circular cases tested; nothing is empirically validated
  and the terminal is not any real station. Visual status GENERATED (not rendered or reviewed).

## 3. Turnouts and the terminal throat
* Files (all new): `assets/track/turnout_alignments.json` (schema `railwayassets.turnout-alignments/1.0.0`),
  `assets/stations/terminal.generic-union-style/throat.n6.json` (schema `railwayassets.track-routes/1.0.0`),
  `specifications/track/diverging_speed.json`, `generators/infrastructure/throat.py`,
  `scripts/export_transitops_track.py [--tracks N] [--turnout id]`. Existing turnout specs, GLBs and the
  `geometry.turnouts` / `geometry.network` APIs are unchanged and used as they are.
* **Turnout alignments.** For each published turnout (UP No. 8, No. 15, No. 20) and each hand: the through route and the
  diverging centre line (P.S. at the origin, facing +x, 50 m tangent tail) as track.js `elements`, plus lead, curve
  length, frog chainage, switch angle and curve-end heading. Load an entry with `new Track(entry.diverging)`.
* **Throat.** Approach track `A` on the T1 line → right-hand turnout `SW1` at s = 200 m starts a ladder at the turnout's
  curve-end angle; on the ladder, left-hand turnouts `SW2…SWN` of the same type return each route exactly parallel at
  the platform track's y (both turn by the same curve-end heading), with a straight tail ending at x = 0 where T_k
  starts. Default turnout No. 8 (an assumed choice for a low-speed terminal; `--turnout` changes it; No. 15 is tested).
  Each route `R<k>` runs from the approach start to T_k's stub end and gives `elements` (load with `new Track(route)`),
  `edges` (network edge ids), `switch_positions` (normal/reverse per switch, for TransitOps' interlocking),
  `platform_track_chainage_offset` (s_track = s_route − offset; add it to a face's `s0`/`s1` from section 2) and
  `speed_limits`. The network `edges` (with nodes) are also exported for consumers that route themselves.
* **Joints.** As in `geometry.network`, the turnout model's diverging centre line starts at `centre_start()`, 22.19 mm
  from the P.S. for No. 8 (9.35 mm No. 15, 6.84 mm No. 20), and the heading steps by the switch angle (1.772° for No. 8)
  at the P.S.; `joint_gaps` lists them. Elements carry their own start poses, so track.js reproduces this exactly.
  The tail-to-platform-track joint is exact (< 1 µm, 0 rad).
* **Diverging speed.** No published diverging speed exists in the drawings used. The limit is **computed and ASSUMED**:
  v = √(g·E_u·R_min/G_c) with an assumed 76 mm cant deficiency, no cant, and G_c = 1.5 m, rounded down to 1 km/h:
  **No. 8 32 km/h, No. 15 60 km/h, No. 20 80 km/h**. It is an upper bound from lateral acceleration alone (switch entry,
  frog and rule-book limits are not considered) and is not any operator's authorised speed: TransitOps should override
  it with a timetable value where one exists. In routes it applies from each reverse-leg P.S. over the turnout curve
  length; elsewhere `null` (no limit from this geometry).
* **vehiclePose through a turnout.** The existing `Track` and `vehiclePose` (track.js) evaluate the route elements; they
  agree with Python `vehicle_pose` to 1e-7 m / 1e-10 rad through all switches and the ladder (tests/geometry/test_throat.py).
* Labels: geometry software validated and mathematically verified for the properties tested (routes coincide with the
  platform tracks to 1e-9 m, exact parallel return, mirror symmetry of hands, route = network edges, JS = Python);
  turnout geometry itself is as checked against the drawings in docs/TRACK_AND_SIGNALLING.md; diverging speed ASSUMED;
  nothing empirically validated.

## 4. Standard ballasted track
* Files (new): `exports/glb/track/track.standard-ballasted.straight-50m.glb` (one node `track_standard`),
  `assets/infrastructure/track.standard-ballasted/metadata.json`, cross-section spec `specifications/track/standard_track_section.json`
  (schema `railwayassets.track-section-spec/1.0.0`), `scripts/build_track_segment.py`. `generators/infrastructure/track.py`
  is unchanged; the spec publishes its constants.
* Frame as the vehicles: +X along the track, origin on the centreline at top of rail. The segment is 50.02 m = 82 tie
  pitches of 0.61 m, ties at (i + 0.5)·0.61 m, so copies placed at x = k·50.02 m tile with a continuous tie pitch.
  Gauge 1.435 m; rail centres ±0.7524 m; simplified 115RE-class rail (168.3 mm); ties 2.59 × 0.28 × 0.23 m; ballast crest
  2.9 m at −0.25 m, toe ±2.9 m at −0.75 m (ground). For curves, sweep the same section along an alignment with
  `build_track(alignment=...)`.
* Labels: software validated (tests/assets/test_track_segment.py: bounds, top of rail, rail centres, gauge, tie pitch
  against the spec); rail outline estimated, ties and ballast assumed generic values; not empirically validated.

## 5. Browser physics (`viewer/js/physics_l1.js`, additive options)
* `new TrainL1JS(data, { gradient, speedLimit, payload, ... })`; existing options and behaviour are unchanged
  (a number for `gradient` behaves exactly as before).
  * `gradient`: number or function s → grade, now evaluated **at each vehicle's centre** (gravity and the driven-axle
    normal load per vehicle), as Python `TrainL1`. Curve resistance was already per vehicle via `curvature`.
  * `speedLimit`: function s → m/s; `tr.speedLimit` gives the limit at the front (as Python `telemetry()["speed_limit"]`).
    The model does not enforce it (no driver or ATP logic); it is information for TransitOps.
  * `payload`: kg per vehicle; `withPayload(data, payload)` applies it as `physics/core/consist.py` does (mass and
    equivalent mass + payload; Davis A + `davis_a_per_kg`·Δm; Davis B, braked and driven normal loads, emergency and
    holding brake forces × mass ratio).
* New `viewer/js/profile.js`: `piecewiseLinear([[s, grade]…])` (Alignment grade semantics, steps allowed) and
  `stepLimits([[s, m/s | null]…])` (Alignment speed_limit semantics). Route `speed_limits` from section 3 load directly.
* Lab data (`viewer/data/*.json`, schema id unchanged `railwayassets.lab-consist/0.1.0`): two optional per-vehicle keys,
  `payload` and `davis_a_per_kg`; everything else byte-for-byte the same values. `withPayload` needs them (re-export
  older files with `scripts/export_lab_data.py`).
* Labels: software validated (tests/viewer/test_js_profile_payload.py: JS = Python to 1e-6 m/s and 1e-5 m with grade
  steps, a vertical curve, an R 400 curve with transitions, speed limits and payloads; parameters after `withPayload` =
  Python consist to 1e-12); the physics itself is as documented in docs/PHYSICS*.md and is not empirically validated.

## 6. Data
* **Cab-car-leading Venture consist**: `viewer/data/via-rail.venture-standard-6-cab-leading.json` (new), from
  `specifications/consists/via-rail.venture-standard-6-cab-leading.json`: brake propagation starts at the cab car
  (brake distances 127.5 … 0 m), run with reverser −1 so the train moves towards decreasing chainage. Cross-checked
  JS = Python in the cab-leading scenario of tests/viewer/test_js_profile_payload.py. Software validated only.
* **Georeferenced alignment: BLOCKED.** No corridor dataset (surveyed or open centre-line geometry with elevations)
  is in the repository, and none was fetched, so nothing is exported. Proposed format when one is available
  (`railwayassets.georef-alignment/0.1.0`, not yet implemented): `{ crs: "EPSG:4326", geoid/vertical datum,
  source: {id, licence, date, accuracy}, origin: {lat, lon, h, projection: "local ENU tangent plane"},
  elements: [track.js elements in the local plane], stations: [{s, lat, lon, h, curvature, grade, cant}] }`,
  with a test that the elements reproduce the sampled stations within the stated source accuracy.

## Compatibility summary (items 1–6)
* No existing file was removed or renamed, and no existing GLB node name was changed; approved GLBs are byte-identical.
* Changed existing files, additively: Venture metadata/specs (`doors`, `variants`, components), `schemas/vehicle-spec.schema.json`
  (optional `doors`), `viewer/data/via-rail.venture-standard-6.json` (2 optional keys per vehicle, so its hash changes),
  `viewer/js/physics_l1.js` (new options and export `withPayload`; defaults unchanged), `viewer/tools/run_scenario.mjs`
  (optional scenario keys), `scripts/export_lab_data.py`, `specifications/stations/evidence_registry.json` (22 entries
  added for the new station specs), and the registry, roadmap, validation and changelog documents.
* New schema/contract versions: doors contract 1.0.0, platform-asset 1.0.0, terminal-spec 1.0.0, terminal-layout 1.0.0,
  turnout-alignments 1.0.0, track-routes 1.0.0, diverging-speed-spec 1.0.0, track-section-spec 1.0.0.

## 7. Train position system
See docs/TRAIN_POSITION.md. New files: `geometry/train_position.py`, `viewer/js/train_position.js`,
`viewer/data/via-rail.venture-standard-6{,-cab-leading}.positioning.json` (schema `railwayassets.train-positioning/1.0.0`),
`scripts/export_train_positioning.py`, example `assets/stations/terminal.generic-union-style/stops.n6.json`
(`railwayassets.train-stops-example/1.0.0`). No existing file's behaviour changed. Software validated.

## 8. Corridor (Brockville – Ottawa): one pin, station placement, per-track geometry, signals
Everything below is an illustrative model: NRWN centre-lines with ASSUMED control-point (CP) layouts and generic
station models. None of it describes VIA Rail's (or any railway's) actual track, signalling or operations. Values are
labelled sourced / estimated / assumed in the data files; no TransitOps file was modified.

### 8.1 One commit for both channels (request 1: done)
`claude/corridor-ottawa` @ 5ac95d6 was **merged** into `claude/v0.1-engineering-foundation` (merge commit b9f45cf;
the data in 8.3–8.5 is in the following commit). Both histories are kept; the only conflicts were append-only entries
in CHANGELOG.md and ROADMAP.md (both sides kept). **No path moved.** The corridor files TransitOps imports are
byte-identical to 5ac95d6:
`corridor_demo/data/geometry.json`, `corridor/data/section_speeds.json`, `corridor/data/timetables/via_2026-12-{09,12,13}.json`,
`assets/stations/{via-rail.ottawa-station-generic-rev2,via-rail.smiths-falls-station-generic,via-rail.fallowfield-station-generic}/metadata.json`.
Existing files changed since d63dfc4 (the main-channel pin), all additive:
* from this workstream: BiLevel `metadata.json` / spec (new `doors`, `variants`), `assets/manifest.json` (BiLevel
  `variants.doors`), `viewer/js/doors.js` (new export `animatedNodes`), `viewer/index.html` + `viewer/js/app.js` (viewer
  features), `scripts/export_train_positioning.py`, and `assets/stations/terminal.generic-union-style/stops.n6.json`
  (**content changed**: one case added for the GO consist; existing cases unchanged);
* from the corridor branch: `geometry/network.py` (optional `s_pb` for curved crossovers; existing calls unchanged,
  `throat.n6.json` byte-identical), `schemas/station-spec.schema.json` (+35 lines, additive),
  `references/sources.json`, `specifications/stations/evidence_registry.json`, DEPENDENCIES.md, HANDOFFS.md.
Full test suite on the merged tree: 492 passed (before 8.3–8.5 were added).

### 8.2 Station placement contract (request 2: done for Ottawa rev2, Smiths Falls, Fallowfield; Brockville has no model)
Source of truth: `geometry.json` → `cps.<id>` (written by `corridor/export.py`), restated with an explicit matrix in
`corridor/data/transitops/<id>.routes.json` → `station`.
* **CP frame.** `cps.<id>.origin` [x, y] and `heading` (rad, CCW from +x/east) define a local frame: **u** along
  `heading`, **v** to its left (m). For a straight CP window u = 0 is the window start. For a curved window (SF, OTT)
  the exported origin/heading are the tangent at the **platform centre** and u = 0 there (SF also gives `frame_u0`, the
  window u of that point); the tracks themselves follow the curve (see "fit" below).
* **Station model frame.** Blender +X along the tracks, +Y left, +Z up; glTF (x, z, −y). Origin: SF/FF x = 0 at the
  middle of the platforms, y = 0 at the northernmost element's north edge/centre; Ottawa x = middle of the platforms,
  y = centreline of track 3. **Height datum: top of rail z = 0** in every model and in the corridor (no elevation).
* **Placement.** `cps.<id>.station = {asset, glb, u, v, mirror}` puts the model origin at CP-frame point (u, v), model +X
  along `heading`. A Blender model point (x, y, z) goes to u = station.u + x, v = station.v + y·(−1 if mirror else 1),
  world = origin + u·(cos h, sin h) + v·(−sin h, cos h), z unchanged. `mirror: true` (Ottawa) flips the model's lateral
  axis because the corridor numbers Ottawa tracks from the building side (track k of the model ↔ CP track k:
  lateral = v − y_model). In the place file, `station.gltf_matrix` is the same mapping as a column-major 4×4 from glTF
  model coordinates to glTF world coordinates (three.js: `object.matrixAutoUpdate = false; object.matrix.fromArray(m)`).
  When mirrored it has a negative determinant: three.js flips the face winding itself; other engines may need it
  flipped. `model_origin_world` and `model_yaw` are given too.
  This is exactly what `corridor_demo/app.js buildStations()` does.
* **GLB paths.** `station.glb` with `{lod}` = 0, 1, 2. Ottawa rev2 is under `exports/glb/`, SF and FF under `exports/glb/stations/`.
* **Fit (read this before building the Ottawa scene).** The station GLBs are straight; at SF and OTT the tracks curve.
  `station.fit` gives, for every track drawn in the model, the lateral offset of the model's track centreline from the
  exported track along the platform (x_model, misfit m; + = model left of track):
  Fallowfield ≤ 0.004 m; Smiths Falls 0.25 m (west end) … 0 (centre) … 0.67 m (east end);
  **Ottawa rev2 ≤ 0.04 m from x = −150 m to the east end, then 0.14 m (−175), 0.38 m (−200), 0.83 m (−225),
  1.6 m (−250, west end)** on all five tracks. Near the west end the drawn platform deck therefore stands off the
  track by up to the platform edge offset (1.76 m). The faces below are track-relative, so doors placed with
  `doorPositions` stand correctly against the faces; only the GLB deck is off. A curved rev3 of the models would fix
  this; it was not made (it changes GLBs awaiting review — founder decision).
* **Platform faces.** `corridor/data/transitops/<id>.routes.json` → `faces[]`, in the terminal-layout face form:
  `id` (`T<n><L|R>`), `platform`, `kind`, `track` (number), `track_id`, `side` (of increasing track chainage), `s0`/`s1`
  (track chainage, see 8.3), `u0`/`u1` (CP window), `height_above_rail`, `edge_offset`, `edge_lateral`,
  `edge_strip_width`, `level` (`low`/`standard`), `evidence` (status of each value) and `notes`. Each route also carries
  its target track's faces already moved into route chainage (`routes[].faces`, sides flipped for routes run against
  the track direction), so `doorPositions(new Track(route), pos, sFront, route.faces)` works directly.

| Station | Face (track, side) | Height above rail | Edge offset | Notes |
|---|---|---|---|---|
| Ottawa rev2 | S1: T1 L (standard) | 1.22 m estimated | 1.76 m estimated | real heights BLOCKED; platform–track assignment illustrative |
| | I1: T2 R, T3 L · I2: T3 R, T4 L · I3: T4 R, T5 L (low) | 0.15 m estimated | 1.76 m estimated | 500 m long (founder visual estimate) |
| Smiths Falls | P1: T1 R (low) | 0.127 m estimated | 1.76 m estimated | |
| | P2: T2 L (low) | 0.127 m | 1.76 m | **not in the GLB** (the spec has 1 track, sourced; the corridor's 2nd track is ASSUMED); side assumed |
| Fallowfield | P1: T1 L · P2 (island): T1 R, T2 L (low) | 0.127 m estimated | 1.76 m estimated | |
| Brockville | P1: T1 R · P2 (island): T2 L, T3 R (low) | 0.127 m **assumed** (borrowed) | 1.76 m assumed | **no station model or spec**; P2 is a **geometry conflict**: tracks 4.5 m apart leave 0.98 m of island deck |

Checked: a Venture set (151.3 m) centred on every face has all its doors on that side `at_platform` in Python and in
JS (`viewer/js/train_position.js`), with positive gaps.

### 8.3 Per-track geometry and routes (request 3: done)
`corridor/data/transitops/<CP>.routes.json` for every multi-track CP: **BRK** (Brockville boundary, 3 tracks), **L0**
(siding south of Smiths Falls, 2), **SF** (Smiths Falls, 2), **L1** (Dwyer Hill, 2), **L2** (Richmond, 2), **FF**
(Fallowfield, 2), **OTT** (Ottawa: platform tracks T1–T5, yard T6–T8; T8 is the approach), listed in `index.json`.
Schema `railwayassets.track-routes/1.0.0` (as `throat.n6.json`), plus optional keys `tracks`, `faces`, `station`,
`window`, `cp_status`, `routes[].{from_section, entry, direction_in_window, track_chainage, faces}`.
* `tracks["<CP>.T<n>"]`: one track.js alignment per track (`new Track(t)` loads it) — `elements`, `length`, `role`
  (main / passing / siding / platform / yard), `lateral_offset`, `edges` (the network pieces in order with their track
  chainage `s0`/`s1` and window `u0`/`u1`), `element_gaps` (see limits).
  **Track chainage** starts at each track's west end (lowest u) and increases eastwards (towards Ottawa).
* `edges`: every network edge of the CP, with the **same ids as `geometry.json` edges** (documented mapping:
  `edges[id].track` and `track_s`); crossover diagonals (`*.diag`) carry their own `elements`.
* `switches`: id (`<CP>.X<W|E><a><b>.<A|B>`), toe / normal / reverse edge ends, turnout type, crossover.
* `routes`: from the main line to **each** track, from each side the CP is joined to the main line (`entry` west /
  east; BRK east only, OTT west only). `id` `<CP>.<W|E><n>`, `edges`, `switch_positions` (every switch the route passes,
  facing and trailing), `elements` (the route as one track.js alignment), `length`, `speed_limits`, `joint_gaps`.
  Route chainage s = 0 where the main-line section (`from_section`, a `SEC.*` edge of geometry.json) joins the window.
  `track_chainage = {route_s, track_s, direction}` maps it onto the target track
  (s_track = track_s + direction·(s_route − route_s)); `platform_track_chainage_offset` (throat convention) is given
  for west routes and is null for east routes (they run against track chainage).
* Main-line routes keep every switch normal; diverging routes take the fewest crossovers.
* `speed_limits`: 25 km/h on crossover spans (estimated: the value the corridor engine uses, `corridor.engine
  PARAMS["diverging_kmh"]`), null elsewhere — line and section speeds stay in `corridor/data/section_speeds.json`.
  `turnout_speed_upper_bound` gives the computed (ASSUMED) bound of the turnout type, as in the throat export.
* Built by `scripts/export_corridor_transitops.py` (`corridor/transitops.py`); tests `tests/corridor/test_transitops_export.py`
  (edges = geometry.json, polylines on the tracks, routes reproduce themselves when their switch positions are set,
  JS Track = Python on every track and route, doors on every face).
* Limits: no elevation, cant or real layouts. Offset tracks inherit small heading kinks of the fitted NRWN line as
  position steps between elements (`element_gaps`, > 5 cm listed): up to 3.5 cm at SF and **0.05–0.26 m on Ottawa T1–T5**,
  mostly in the ladder; inside the platform faces the largest are 9 cm (T1 at s 91 m), 8 cm (T2), 6 cm (T3) and 5 cm (T4).
  track.js draws them as small steps; the same steps are in geometry.json and the corridor runs.

### 8.4 Station GLB status (request 4)
| Asset | LOD0 / LOD1 / LOD2 triangles | Visual status | Approval digests |
|---|---|---|---|
| via-rail.ottawa-station-generic-rev2 | 8,772 / 4,296 / 1,380 (485 / 241 / 80 KB) | AWAITING VISUAL REVIEW; **no renders exist yet** | none (not approved) |
| via-rail.smiths-falls-station-generic | 2,916 / 2,436 / 952 (141 / 123 / 46 KB) | AWAITING VISUAL REVIEW; no renders | none |
| via-rail.fallowfield-station-generic | 6,268 / 5,084 / 2,832 (285 / 238 / 126 KB) | AWAITING VISUAL REVIEW; no renders | none |
| via-rail.ottawa-station-generic (v1) | 8,772 / 4,296 / 1,380 | FOUNDER APPROVED 2026-12-07 | `approval.json`; all three LODs verified identical today |
Content digests of every LOD match their `metadata.json` (checked 2026-12-08). **rev2 does not replace v1 as an
approved asset**: v1 (160 m platforms) stays approved and unchanged; rev2 (provisional 500 m platforms, a standard-level
platform at track 1) is the model the corridor places, and becomes the approved Ottawa model only if the founder approves it.
LOD: all are light; use **LOD0 within ~500 m and LOD2 beyond** (what `corridor_demo` does); LOD1 adds little.

### 8.5 Block signals (request 5: partial)
`corridor/data/transitops/block_signals.json` (`railwayassets.block-signals/1.0.0`): two signals per block CP B01–B32
(64), one per direction, with `position` (world x, y, z = 0), `yaw` (asset +X = direction governed), `chainage`, `edge`
and `edge_s`. Location ASSUMED at the end of the 60 m block window (the engine's hold point is 2 m before it), right
of the direction of travel (ASSUMED, `signalling.system.Signal` default), 3.2 m from the track centre (ESTIMATED,
asset socket); block spacing ~3 km ASSUMED. Asset: `signal.generic-mast-3` (FOUNDER APPROVED, `exports/glb/track/signal.generic-mast-3.lod{0,1,2}.glb`).
**The aspect lamps are materials, not nodes**: the GLB has one node `signal_generic-mast-3`; drive aspects through
materials `sig_lamp_red` / `sig_lamp_yellow` / `sig_lamp_green` (`aspect_lamps`: stop / approach / clear; on/off
finishes in `lamp_states`). Lamp nodes would need a new variant and re-approval: not made.

### 8.6 Compatibility (section 8)
New files only: `corridor/transitops.py`, `scripts/export_corridor_transitops.py`, `corridor/data/transitops/*.json`,
`tests/corridor/test_transitops_export.py`. New schema: `railwayassets.block-signals/1.0.0`,
`railwayassets.corridor-transitops-index/1.0.0`; track-routes 1.0.0 gains optional keys only. No GLB, node name or
existing data file changed.

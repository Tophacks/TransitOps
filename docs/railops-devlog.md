# RailOps shared development log

One log for all three workstreams (traffic/fleet, physical infrastructure/shunting, UX/stability/integration). Newest first. Each entry: what was done,
integration decisions, test results, deployment status, remaining limitations.

## 2026-12-11 — Controls, navigation and user experience overhaul (brief 3)

Full reference for players: [railops-controls.md](railops-controls.md).

### Completed
* **One input vocabulary** (`view/controls.js`): left click selects; double click / double tap focuses and follows; right click or touch long-press opens the operations menu;
  right-drag pans; middle-drag and one-finger drag rotate; scroll / pinch zoom. Keys: WASD (+arrows) move, Q/E down/up, F follow, M map, Space pause, +/- speed, Esc, H hide UI, R reset.
  Shortcuts never fire inside text fields, with Ctrl/Cmd/Alt, or when Space is activating a focused button. Legacy manual-driving controls (Take control, Drive panel, T/X/Z) are removed.
* **Camera**: smooth glides between targets, stable follow, ground clamp and lift over car roofs, free / overhead / platform / cab / cinematic views, FOV slider, reset. Cab and platform need a train and say so.
* **Direct interaction** (`view/ctxmenu.js`): context menu for cars, platforms, stations, yards, signals, switches, track and ground — follow, inspect, movement authority, contact crew/station/yard,
  hold/release, reassign service, reposition, maintenance, shunting, turn around, storage. Everything goes through `world.command` after `previewCommand`; refusals show the world's own reason. Nothing bypasses interlocking.
* **Network map** (`NetMap.tsx`, `network/mapdata.js`): retractable, whole corridor, live trains, stations/yards, occupancy, conflicts forecast by the traffic manager, selected train's remaining journey,
  search, operator/service filter, click to navigate. Phone: bottom sheet.
* **Time controls**: compact toolbar (clock, pause, 1/2/4/8/16/32/60×, camera, map, capture). Speed limiter lowers the maximum when the browser cannot keep up; unsupported speeds are disabled.
  Simulation advancement is a fixed 0.1 s step independent of rendering; state, events and stats are identical at every speed and frame rate (test).
* **Scenarios** (`network/presets.js`, `Scenarios.tsx`): normal morning, GO rush hour, Kitchener expansion, Union congestion, Willowbrook assembly/dispatch, VIA fleet shortage, single vs double track.
  Each is labelled *typical* or *hypothetical*. Checkpoints (`network/session.js`) store the seed, preset, and a journal of player actions, restore by deterministic replay, and are refused unless the state digest matches;
  a file cannot place trains. Save / restore / download / open / copy link.
* **First-time UX**: skippable 7-step tutorial (auto-detects each action), controls reference (`?`), plain-language "why is this train stopped / what is it waiting for / what next" (`network/explain.js`).
* **Capture**: hide UI, automated cinematic shot plan (chase, trackside, orbit, aerial), day/night lighting, screenshot, WebM recording.
* Phone layout: toolbar fits 390 px, panel strip stops above the toolbar, cards dock instead of covering the tap point, map is a bottom sheet.

### Integration decisions
* RailwayAssets untouched. GRT and ION demos untouched. No vehicle or passenger physics changed; `network/world.js` only gained a `noSecondMain` option for the single-track preset.
* The old view-side keyboard handler was replaced rather than extended, so there is one place that interprets keys.

### Tests
* New unit suites: session (5), speed (7), controls (9), mapdata (5), ctxmenu (6), all in `npm run test:railops`.
* Browser, desktop (`e2e/verify-controls.mjs`): 50+ checks incl. selection, follow, right-click menu, pan/rotate/zoom, map, hide UI, scenarios, checkpoint save/restore/tamper refusal, tutorial, cinematic, lighting, screenshot, recording, no page errors.
* Browser, phone 390x844 touch (`e2e/verify-controls-touch.mjs`): tap, long-press menu, drag, pinch, double tap, map sheet — all pass.
* Note: browser runs use software WebGL, so frame times are not representative of real GPUs; the speed check measures simulated seconds per frame-second instead.

### Deployment
* Rollback target before this merge: production `dpl_81WMGYLVCNgVb4PkppNZsHmhqhDk` (`57e8084`, previous main). Merged by fast-forward after merging latest `origin/main` into the branch;
  full `test:railops` (207 tests), `tsc`, `next build`, desktop + phone browser suites and `verify-ops-ui` passed on the merged tree. Preview of the branch commit `a4bcb53` was READY.
* `e2e/verify-shunter-cab.mjs` (other workstream) clicks a tab named "Maintenance & yards" that does not exist on main; with the real tab label "Yards" every check passes against this build.

### Limitations
* No building collision for the camera (terrain and trains only). Night lighting has no lamps.
* The map draws the corridor as one polyline; labels can overlap at full zoom-out.
* Signal, switch, door and equipment actions are not journaled, so a checkpoint does not replay them.
* Scenario service levels are simplified / assumed unless marked typical; none is a verified timetable.

## 2026-12-10 — UX, security and integration (workstream 3)

### Completed
* **Security** (see [Security](#security-measures)): CSP and security headers, backend rate limit / body limit / concurrency gate / job timeout, SUMO WebSocket
  origin + connection caps, feed-processing limits for GRT GTFS, request validation, lockfiles (`frontend/package-lock.json` now tracked, `backend/requirements.lock`
  with hashes), CI `npm ci`, dependency audit, in-repo secret scan, private env files ignored, `window.__railops` only with `?debug=1` in production, API docs off in production.
* **Passenger service labels** (`lib/railops/network/labels.js`): `KI — Kitchener Express`, `LE — Union Station`, `VIA 48 — Ottawa`, `VIA 41 — Toronto`;
  non-revenue moves read `Positioning to Union Station`, `Staging for KI — …`, `Returning to Willowbrook`, `Maintenance — TMC`. Internal ids stay on the objects
  and are shown only under "Technical details".
* **Vehicle card** replaces the technical train panel: line, destination, next stop, remaining stops with estimated times, express/all-stop, status, next workings.
* **Operational commands** (`lib/railops/network/opscmd.js`): reposition, change line, turn around, hold, resume, maintenance, return to storage, shunting request —
  each previewed, schedulable ("now / in N min / at HH:MM"), tracked to completion; all executed by the existing control-room operations. No manual-driving controls were added.
* **Yard panel**: stock, tracks, consists, maintenance, shunting moves and assembly jobs read from the real registries; assemble / disassemble / move requests go to the
  shunting subsystem. A switcher is stationed on first request (ASSUMED one per yard; before this no yard had one, so no request could run).
* **Network overview**, searchable trains/stations/yards, **scenario save/load** (plan + queued commands + camera/graphics; validated; never restarts the world).

### Integration decisions
* Commands are a thin layer over `controlOps` / `lineOps` / `Shunting` / `AssemblyPlanner`; nothing moves a train itself. Refusals carry the world's reason verbatim.
* Scenarios store the *plan*, not train positions (a file must not be able to place trains).
* VIA train numbers are applied in departure order from the published 4x/5x series; every scenario trip is flagged `hypothetical` because no timetable is verified here.

### Tests
* `npm run test:fast` (labels, feed limits, GRT feed), `tests/railops/{labels,ops,scenario}.test.mjs`, backend `tests/test_security.py` (8),
  browser: `e2e/verify-security-headers.mjs`, `e2e/verify-ops-ui.mjs` (18 checks).

### Security measures
| Finding / area | Measure |
|---|---|
| Unbounded API requests | 64 KiB body cap, per-IP sliding-window rate limit (120/min, 12/min on `/api/simulate*`), 2 concurrent simulations, 25 s timeout (slot held until the thread truly ends) |
| SUMO WebSocket | origin allow-list (`TRANSITOPS_ALLOWED_ORIGINS`), 2 connections per IP / 8 total, 15 min lifetime, no exception text sent to clients, `/network/ensure` rate-limited and serialised |
| Input validation | id patterns, list lengths, incident-rate bounds, line + scenario validators |
| External feeds | download size cap while streaming, zip-bomb guard (entry size, total, ratio), CSV row caps, shapes `id` validation, per-IP limit on feed routes |
| Supply chain | lockfiles, `npm ci`, `npm audit --audit-level=high`, `pip-audit`, weekly scheduled scan |
| Secrets | `tools/secret-scan.mjs` in CI, `.env*` / key files git-ignored and blocked |
| Browser | CSP (no plugins, no framing, `wasm-unsafe-eval` only for Pyodide/WebAssembly, workers `self`/`blob:`), nosniff, frame deny, referrer, permissions, HSTS, COOP/CORP |
| Debug | OpenAPI/docs off in production; `__railops` handle opt-in |

### Remaining limitations
* Rate limits are per serverless instance; add a Vercel Firewall rate rule for a global limit (a dashboard setting, not code).
* `npm audit` reports 3 *moderate* findings (glob via protobufjs-cli, a build-time dependency of gtfs-realtime-bindings); not reachable at runtime, CI fails only on high/critical.
* `script-src 'unsafe-inline'` is required by Next.js inline bootstrap scripts (a nonce would make every page dynamic).
* GO line codes/colours and VIA numbers are not re-verified against official sources in this build (see `labels.js` provenance notes).
* Frame rate / GPU memory still measured on SwiftShader only.
* The vehicle card docks top-right when the selected vehicle is off-screen.

### Deployment — 2026-12-10
* `main` @ `66d72cf` (security + labels/commands/yards/scenarios merged with Agents 1/2 work) deployed to production as `dpl_7hpHigXmoWiPM1imCocZ65H9cFYN` — READY, aliased to transitops-phi.vercel.app.
* Verified: `/railops` HTTP 200 with the new CSP/HSTS/nosniff/frame-deny headers; `/api/health` 200 with API security headers; OpenAPI docs not exposed.
* Pre-deploy: tsc clean, `test:railops` 133/133, browser e2e (security headers, ops UI 18/18, network world R1–R10) pass on a local production build.
* **Rollback target:** `dpl_QaTsbDHWQByq7zE93xC8Bt5iS6V3` (`b5022b8`), the previous stable production deployment.
* Not yet done: real-browser run against the production URL (the build sandbox cannot reach it directly).

## Kitchener line — real Metrolinx infrastructure (overlay) and destination handling

- Simulation runs on a corrected export: three mains Union – Malton (Georgetown South), two tracks and platforms at Guelph Central, the 2.6 km Breslau passing track. Planned work (Acton, Breslau extension, fourth track, Halton Sub) is listed, not modelled. See `railwayassets-upstream-corrections.md`.
- Fix: a train held at its own destination (platforms busy on arrival) re-plans from the destination itself. It used to skip it and run on (a GO set held at Kitchener drove towards Stratford). Standing at a platform there is the terminal stop; otherwise it waits.
- Fix: a layover made for a departure that a plan change replaced no longer stops the set from laying over again (a set had sat on Kitchener's only platform for 4.5 h).
- Busy-day stress run: arrivals 172 → 203, stalls 19 → 17, deadlocks 1 → 0, 0 safety violations. Default day unchanged (135 arrivals, 0 failures).


## Phase: network-wide operational control (radio, reservations, user-directed services)

**Design — reuse, no duplicates.** One command front door (`world.command`, `network/command.js`) for the vehicle card, station/yard panels and the radio. It validates, records the request in the existing `ops.queue` ledger and calls what already existed (`scheduleCommand`, `requestYardOperation`, `assembly`, `shunting`, `_commission` of fleet mobilization). Stages (requested → accepted → queued → preparing → awaiting movement authority → executing → completed / refused / cancelled) are **derived from live state** every time they are read, so "completed" can only appear after the trip / shunting job really finished.

| Module | What it adds | What it reuses |
|---|---|---|
| `network/radio.js` | directory of control, 2 dispatchers, every station, every yard/maintenance facility, every live crew; per-channel histories; deterministic text parser; `stationView` | `world.command`, `yardView`, platform occupancy (`_yardOccupant`), `serviceLabel` |
| `network/bookings.js` | reservations of vehicles / consists / sets / yard tracks (max 8 h, max 24 active, never more than half a yard's loco/cab/coach stock, never the last free track), expiry, `bookingImpact` explanations | the exclusion sets autonomous planning already reads: `_mobHold`, `_yardBlocked`, assembly `_free` |
| `network/custom.js` | `createService`: put a reserved consist or an idle set to work on a chosen line/time, optionally held until the user authorizes departure; plan preview with earliest possible departure | fleet mobilization `_commission`, `_spawnOnStabling`, `lines.js` stops/express patterns |
| UI | Radio / Lines / Trains / Stations / Yards / Network Control sections; station board; reservations panel; service form; yard camera follow (`view.focusYard`) | existing panels and view |

**Defects fixed on the way.** `Shunting.audit()` reported "on a track while in motion" for a consist that had already landed while the shunter was still returning; it now ignores cuts already on their track.

**Validation.** `tests/railops/radio.test.mjs` (7) and `workflow.test.mjs` (2): request a GO consist from Willowbrook over the radio → assembled by the real shunter (audit clean each 5 min) → reserved → commissioned as the Kitchener express held for authorization → still held 15 min past its time → released over the radio → completes under signalling → turnaround accepted → reassigned to Lakeshore East → reservation returned to autonomy; fleet size constant, `violations = 0`, empty protection log, no >120 m jump between 5 s samples, autonomous trips kept completing. Stations outside Ottawa (Oshawa, Kitchener, Guelph, London, Sarnia) answer from live state and hold/release a staged train. Browser: `e2e/verify-radio-ui.mjs`, `verify-ops-ui.mjs`.

**Not done yet (next):** platform-window reservations and explicit platform assignment requests (no engine hook exists for choosing a platform), "terminate the current service at a station", clicking a platform / yard vehicle in 3D to open its card, per-line reservations for stock transfer between facilities beyond maintenance/storage moves, voice (interface is text-only by design: `radioSend` takes recognised text).

### Deployment: network-wide operational control (Agent 3)
- Merged with Agent 1's traffic management v1 and the station-passenger work; TMS idle-train assignment and storage now skip trains under a user reservation. User equipment bookings (`bookings.js`) are distinct from TMS planning reservations.
- Checks before push: `tsc` clean, `test:railops` 164/164, production build OK, browser: verify-radio-ui and verify-ops-ui passed (simulation never restarted).
- Production: commit `e98065c` (`dpl_CfPee3LUkcyyYTqbKD7frRfy5s9T`). Rollback target: `dpl_CH3Wr1WCMGBYPRHWDc8oY2ZCbLR1` (`1481899`).


## Phase 5.3 — geographic RailOps (branch `phase5/integration`, in progress)

**Baseline (before any Phase 5.3 change, `origin/main` @ `dce6213`).**
- `npm run test:railops`: 210/210 pass, 829 s (software CPU, no GPU needed).
- Python scenario tests (`cd backend && python -m unittest discover -s tests -p "test_*.py"`): 200 run, **11 errors**, 3 skipped. All 11 were **pre-existing on main**, not Phase 5 regressions: the security-hardening commit (`d7e8bc0`) made `simulate` and `continuous_settings` `async` (rate/concurrency gate), and `test_continuous.py` / `test_incidents.py` still called them as plain functions, so they received coroutines. Fixed in the tests only (they now call the sync implementations `_simulate` / `_continuous_settings`); production code unchanged. After the fix: `test_continuous` + `test_incidents` 17/17 OK.
- Frame rate and GPU memory: not re-measured; this sandbox has software WebGL (SwiftShader) only. Earlier phases' SwiftShader numbers stand and are not hardware numbers.

**Source versions.** RailwayAssets pin unchanged: `claude/integration-v0.2` @ `2ff4ea9` (`railwayassets.rail-network/1.0.0`). No newer validated commit and no infrastructure-variant (existing / planned / hypothetical-capacity) export from Agent 2 exists in the repository or in RailwayAssets' remote branches, so **items 7 and 8 (variants, re-pin, overlay reconciliation) are blocked on that hand-off**, not skipped.

**Delivered so far.**
- `lib/railops/geo/contract.js` — the shared positioning contract: simulation plane (x, y) ⇄ distance along the line (s) ⇄ WGS84. Forward and inverse are exact to < 1 mm. Ottawa–Brockville is the NRWN-fitted alignment, so the plane inverts directly; east of Brockville the export's axis is schematic ("Not real geometry: use lon/lat for display"), so position is derived from chainage by linear interpolation between the export's station coordinates (exact at every sourced station, tested), and each span carries an accuracy label (`fitted` / `sourced` / `estimated`) shown on the map. Yards are placed at their station's chainage (≤ 360 m from the real facility).
- `app/railops/GeoMap.tsx` — MapLibre geographic mode of the retractable network map (OpenFreeMap vector tiles, OpenMapTiles schema, ODbL © OpenStreetMap contributors; attribution shown). Trains, occupied track, selected-train journey, predicted conflicts, stations and yards are drawn from `mapState` — the same state the schematic map and the 3D scene read; nothing is animated or interpolated separately. Clicking a train calls the same `onTrain(id)` as the schematic map, so the selected train is the identical simulation train in 3D. The schematic canvas remains as the "Schematic" engineering view. If the base map cannot load, the line and trains still draw and a message says so.
- `tests/railops/geo.test.mjs` (6 tests, added to `test:railops`): round-trip transforms, datum, Ottawa location, exact station anchors, s → lon/lat → s round trip along 733 km, accuracy labels, map trains are simulation trains.
- Browser check (SwiftShader): basemap tiles load (HTTP 200), trains and the line render in geography, toggle works, no page errors.

**Known limitations / not done.** Streamed 3D geography (terrain, building footprints, roads, waterways, vegetation), tile-failure handling and preloading for 3D tiles, infrastructure-variant scenarios, vendor re-pin and overlay reconciliation, checkpoint journaling for outstanding actions, real-GPU measurements, and deployment. The east-of-Brockville line is a chord between stations, not the surveyed alignment; the map says so.

## Phase 5 final integration - deployment record

Merged by pull request [Tophacks/TransitOps#30](https://github.com/Tophacks/TransitOps/pull/30) (all 7 CI checks green) as `1de1cfd`; no concurrent change to `main` (it was still `dce6213`).
Production deployment `dpl_6rjq67k2QYTcpboG6JeDnS1EprNr` (`1de1cfd`): **READY**, aliased to the production domain.
**Rollback target (retained): `dpl_jxaMGYohhbyBjC7fCE9ju8CnC5JC` (`dce6213`, READY); older: `dpl_81WMGYLVCNgVb4PkppNZsHmhqhDk` (`57e8084`).**

Post-deployment smoke tests (server-side fetches through the Vercel tool; the sandbox cannot open the production hostnames in a browser, so the 3D scene and map were **not** rendered on production):
`/railops` 200 (RailOps shell, loading state), `/transit` 200 (Waterloo scenario, UW and ION presets, controls present), `/railops/ra/exports/geospatial/1.1.0/manifest.json` 200 (`geo-export/1.1.0`), runtime errors in the first hour after deploy: none.

Seven browser scripts do not complete in the sandbox (`verify-uw`, `-map`, `-yard`, `-rail`, `-fleet`, `-continuous`, `-railops`). Built from current `main` (`dce6213`) in a separate worktree and run the same way, they fail the same way (same timeouts, same step). They are **not** counted as passed; they are an environment limit, not a Phase 5 regression. A page probe of `/transit` (Waterloo scenario, UW controls, ION, page errors) is identical on `main` and on the branch.

Outstanding, documented: GEO-D2 (Brockville link / `KGS.brockville` frame ~0.35-0.55 km from NRWN), routing trains through the upstream yard ladders, running infrastructure variants in the live world, railhead elevation, NRWN geometry for Brockville-Toronto and Toronto-Sarnia (NRCan hosts refused). Fallback chords are drawn as a labelled schematic connector, never as surveyed alignment.

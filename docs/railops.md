# RailOps — immersive interactive railway environment

RailOps is a full-screen 3D railway inside TransitOps, reached from the **RailOps ▶** entry in the main page's top bar
(`/railops`). One scene, one authoritative simulation: the user can look around, select any train / car / signal / turnout /
person / piece of equipment, drive a train, answer the radio and edit the layout, all at the same time, while the yard keeps
running on its own. **Access:** see [Access](#access).

> Station dimensions and operating rules are simulation assumptions, not verified real-world specifications.

## Using it

| Do | How |
|---|---|
| Look around | drag to rotate, right-drag to move, wheel to zoom, arrow keys to glide |
| Select | click a locomotive, a *single car* of a set, a signal, a turnout, a staff member, equipment |
| Dismiss | click empty space |
| Follow a vehicle | select it → **Follow train** (→ **Free camera**) |
| Drive | select a locomotive / the leading cab car → **Take control** (power / brake controls and W S Space Z appear only while you drive) → **Return to ATO** |
| Doors, boarding | select a coach → open / close the doors, lock the car, see boarding status |
| Place a Venture set | click a platform / yard track → **Place set → east / ← west** |
| Place equipment | click a platform → pick a board, display, staff post, sign or PA speaker; select equipment to move or remove it |
| Signals and turnouts | select → hold at danger / throw / send inspection / tag out (all through the interlocking) |
| Radio | the small pill at the top centre. It pulses and chirps on an incoming message; expand it to answer requests |
| Time | **T** cycles 1× / 2× / 4× / 8× |

The default view contains only a tiny TransitOps mark (top-left, links back to the site), the collapsed radio pill and a hint
that fades after 14 s. Nothing is labelled or measured unless it is selected.

## What the simulation does

`frontend/lib/railops/sim/` is one authoritative state (`World`) stepped at 10 Hz, also runnable under node (the tests).

* **Network** — Ottawa's 8 tracks, 14 turnouts, crossovers and routes from RailwayAssets' `OTT.routes.json`, plus a
  900 m single-track approach (`OTT.APP.*`) that stands for the main line towards Fallowfield (**assumption**).
* **Interlocking** — rules R1–R7 and the aspect cascade (`signalling/interlocking.py`, `aspects.py`) ported to JS and checked
  against Python reference values (`tests/railops/interlocking.test.mjs`). Routes lock turnouts and sections; a locked
  turnout refuses to move; routes are released section by section as the train clears them; the approach carries one
  direction of traffic at a time.
* **Trains** — RailwayAssets' own `TrainL1JS` physics over stitched paths, positioned with `train_position.placeTrain`.
  The automatic train operator and the protection check (overspeed, passing the end of movement authority → emergency brake)
  are ports of `corridor/engine.py`. A manually driven train is subject to the same protection and authority.
* **Passengers** — RailwayAssets' `PassengerSim`, one per station stop, re-timed to the real stop (the `open`/`close`
  schedule entries are rewritten; the engine is untouched). Doors use `doors.js` (`doorTranslation`, `stepDoor`) on the door
  leaf nodes of the `*.doors` vehicle GLBs.
* **Dispatcher** — approach → platform assignment → route → berth (far, or the near half of an occupied track for **double
  berthing**) → dwell, boarding and alighting → departure authority → exit; terminating sets go to the yard, are prepared, and
  return as service sets. Single-track throughput is the limit; gridlock is prevented by reserving berths and by only
  admitting an arrival when a berth is free.
* **Fleet** — every locomotive, coach, cab car and trainset is a persistent object with its own identity, lifecycle state, consist membership, distance, fuel,
  passenger occupancy and history; train numbers, services and sim train ids are separate labels. Nothing is created or deleted during a run, including when a set leaves
  the modelled network or when its 3D objects are unloaded. Details, interfaces and tests: [railops-fleet.md](railops-fleet.md).
* **Communications** — every message is raised by a simulation event: operators request a platform / movement authority and
  report delays and protection brakes; platform attendants and station staff report boarding progress, missed passengers and
  departure readiness; the yard reports prepared sets; maintenance asks for possession of a turnout. Requests are decisions for
  the user. If the user does not answer, the **automated controller** (toggle in the radio panel) answers after 12 s of
  simulated time using the same rules a controller would.

The continuous Ottawa → Toronto Union → Sarnia run (`/railops/network`) is described in [railops-network.md](railops-network.md).

## Reuse of RailwayAssets (read-only)

RailwayAssets is **never modified**. `frontend/scripts/railops-vendor.mjs sync <checkout>` copies an allow-list of files,
byte for byte, to `frontend/public/railops/ra/` and writes `MANIFEST.json` (sha256 per file); `npm run railops:verify` checks
them. The pinned revision is

* repo `Tophacks/RailwayAssets`, branch `claude/integration-v0.2`, commit `b258e3cb2c3bebe11ed8450785aa632bfbc25c71`
  (previously `claude/v0.1-engineering-foundation` @ `0266b58`; see `docs/railops-infrastructure.md` for the change history).
  The interface contract is `docs/TRANSITOPS_INTERFACE.md` (vendored).
* The corridor/GTA/Union stations, yards, GO stock and turnout models are now vendored too and consumed by the
  registry-driven infrastructure loader at `/railops/infra`; see `docs/railops-infrastructure.md` and the generated
  `docs/railops-asset-compatibility.md`. Still not pinned: `physics-advanced`.

Reused as-is: the Ottawa station GLB (rev2, placed with its own `gltf_matrix`) and `corridor.OTT.glb` surroundings and equipment
(live departure boards drawn onto the equipment screens), Venture SCV-42 / coach / cab-car GLBs with door leaf nodes, person and
staff GLBs, equipment GLBs, signal mast and dwarf GLBs (lamp materials driven by the aspect), the Venture consist, positioning
and door data, the passenger parameters and Ottawa navigation graph, the L1 physics, track geometry and platform faces.

### Unavailable or incompatible — reported, not papered over

* **No JS interlocking exists in RailwayAssets** (only Python). The rules were ported and are verified against Python output; the
  port is TransitOps code, not a RailwayAssets module.
* **Lineside-signal driving is not ported.** Trains run on movement authority (cab-signalling style); signals show the aspect of
  the interlocking but trains are not driven by them. The home signal and starters are TransitOps assumptions.
* **The turnout GLB (`track.turnout-up-no8-136lb-lh`) is a single static mesh with no moving blades**, and RailwayAssets has no
  rule for placing it on the corridor network. Track, ties and ballast are drawn procedurally from RailwayAssets' track
  geometry, and point blades plus a point-position lamp are drawn by RailOps so turnout operation is visible.
* **The Ottawa station GLB is marked "AWAITING VISUAL REVIEW"** in RailwayAssets and fits the curved track within ~1.6 m at its
  west end; it is used as delivered.
* The passenger simulation opens doors on both sides of a train on island platforms (one train per platform face is not modelled).
* Passengers aboard are reported per car from the door each boarded agent used; RailwayAssets does not seat passengers.
* Arrivals appear on the approach at 60 m from a trainset waiting at the network boundary `OTT.W`; a set that departs leaves through the same boundary and stays
  accounted for (in transit towards Toronto, then wherever the fleet scenario sends it) — see [railops-fleet.md](railops-fleet.md). The line beyond is not modelled.

## Access

RailOps is **public** (released on the owner's explicit approval). During the private preview `frontend/proxy.ts` gated `/railops`
behind `RAILOPS_ACCESS_KEY`; that file was removed at release (see git history to restore the gate).

## Deployment

No new infrastructure: RailOps is part of the existing Next.js frontend service in the root `vercel.json`. The vendored assets
(≈18 MB) are static files under `public/railops/ra/`; `three` is the only new dependency and is loaded only on `/railops`.

## Verification

```bash
cd frontend
npm run railops:verify       # vendored files match the pinned manifest
npm run test:railops         # interlocking vs Python reference + headless world behaviour + fleet lifecycle (about a minute)
npm run test:railops:long    # + 7 simulated days of continuous fleet operation
npm run build                # existing app + /railops build
npm run dev &                # then:
BASE_URL=http://localhost:3000 node e2e/verify-railops.mjs ./railops-verify
```

`e2e/verify-railops.mjs` drives a real browser: main-site access, existing UI intact, unobstructed default view, asset loading,
selection of each car / signal / turnout / staff member, panel dismissal, contextual controls changing simulation state, manual
and ATO together, spawning and placement, doors and boarding, radio messages and replies, camera control.

---

# RailOps region: the continuous Ottawa–Brockville line

RailOps now simulates the whole ~110.6 km Ottawa–Brockville alignment as **one persistent network** instead of the Ottawa yard alone.
Source of truth: the RailwayAssets corridor exports at pinned commit `673e5bf` (vendored read-only, SHA-256 manifest, `npm run railops:verify`).

## Architecture

| Layer | Files (`frontend/lib/railops/`) | Role |
|---|---|---|
| Data | `region/data.js` | Loads geometry, alignment, block signals, per-CP routes, timetables, SF/FF nav. Nothing is invented; missing data is reported. |
| Graph | `region/build.js` | One global `Network`: 200 edges, 38 switches (worst node gap 0.023 m). Sections are slices of the main alignment; the last 900 m into Ottawa is the real approach (`OTT.APP.0..8`). Dijkstra routing across the whole line. |
| Simulation | `region/world.js`, `region/services.js` | `RegionWorld extends World`: timetable-driven trips (VIA 2026-12-09), 5 sets running several assignments each (S1: 41→50→47→46), single-track stretches between passing places carry one direction at a time, meets at Richmond/Dwyer Hill/Smiths Falls, rolling movement authority. |
| Persistence | `region/runtime.js` | `RegionRuntime` singleton (`window.__railopsRuntime`). The view is a client; it never creates or resets vehicles, and `uid` plus the monotonic clock prove it. |
| Interfaces | `region/interfaces.js`, `region/corridors.js` | `InProcessVehicleState` (stand-in for the vehicle-lifecycle agent), `OperationalCommands` (hold/release/depart train, set/tag switch, hold signal) for the operational-control agent; `validateCorridorExport` + `poseTransform` for future corridor modules (contract `railops.corridor-module/1`). Toronto Union is registered as **one** shared junction for both Toronto corridors. |
| View | `view/regionview.js`, `view/stream.js`, `view/actors.js` | Floating origin; 1000 m track tiles built on demand at 3 LODs with an LRU cache; an always-on overview polyline; station GLBs by distance; signals/switches only near the view; distant trains as one instanced mesh, near trains with full GLB cars; render interpolation between 10 Hz physics states. |

**Changing location is view state only.** `RegionView.goTo/follow` move the camera; `RegionRuntime.step` is the only thing that advances time, and it is independent of the camera.

## Using it

No permanent dashboards. `G` opens a temporary chooser (stations, passing places, yards, and every train; unavailable corridors are listed disabled). Clicking a train offers *Follow train*; a small pill shows what is being followed and where. Radio messages carry the place they came from and a *Go there* action. The retractable radio panel and direct clicking of cars, signals, switches, staff and equipment are unchanged.

## Integration status

| Item | Status |
|---|---|
| Ottawa–Brockville (Ottawa, Fallowfield, Richmond, Dwyer Hill, Smiths Falls, passing loops, Brockville boundary) | Integrated and verified |
| Detailed stations | Ottawa (full), Fallowfield and Smiths Falls (platforms and station GLBs from the exports). Brockville has tracks only: `BRK.routes.json` has `station: null`, so there is no placement and none was invented. |
| Brockville–Toronto Union, Toronto Union–Sarnia | **Blocked on upstream**: no corridor export exists (`docs/EXPANSION_UNION_SARNIA.md` is a plan; `gta.toronto-union` is a schematic GLB with no placement or track data). Re-checked against all upstream branches on 2026-12-10. Registered as `awaiting-upstream`; dropping in a valid export needs no redesign. |
| Vehicle-lifecycle / operational-control agents | No outputs found in the repository or any branch. The in-process interfaces above are the documented stand-in. |
| Deployment | `main` auto-deploys to production (Vercel git integration), so **nothing was pushed to `main`**. Work is on branch `claude/hopeful-ptolemy-31cz6o` only. |

## Decisions, approximations and limitations

- Passenger loads are **assumed** (`ASSUMED_LOAD`); the timetables carry no counts. Station staff and passenger ledgers exist for every station, but detailed passenger/staff *animation* only exists at Ottawa.
- Section speed caps (BRK–SF 96.5, SF–FF 152.1, FF–OTT 66.4 km/h) are timetable-fitted estimates from the exports, not legal limits.
- Movement authority is granted by rolling extension (`HOP_REACH`) to the next passing place. Trains are never approximated: every train is simulated at 10 Hz whether or not it is in view. The only render-side approximations are LOD (ties dropped at distance, ribbons instead of ties, boxes instead of cars far away); they do not feed back into the simulation.
- The Ottawa station GLB is "awaiting visual review" upstream.
- **Known limitation - evening single-track deadlock.** The dispatcher is greedy (no look-ahead meet planning). The service day is verified clean (0 violations, 0 stalls, 0 protection events, 10 trips complete) up to 19:00. After roughly 19:30, when four or five sets are around Brockville, trains can end nose to nose at Richmond/L0 (one passing loop for three trains) and wait for ever; the watchdog reports these as `STALL` events. The 24 h run was made reliable up to that point by: holding trains short of a terminal with no free platform track, retrying refused first requests, treating only trains that *face* each other on a stretch as conflicting, and fixing a base yard-request crash when no yard track is free. Next step: schedule-aware meet planning (reserve the loop for the train that will arrive first).
- **Physics cost.** The vendored `physics_l1` keeps every brake command since t=0; `Train._pruneCommands` drops commands older than the brake-propagation delay (identical results, verified over 2 h: 18x cheaper by midday).
- Web Workers were **not** adopted: see the benchmark below.

### Benchmark (headless node, 5 trains, shared CPU)

| Phase | ms per 0.1 s substep |
|---|---|
| 04:00–05:00 | 0.029 |
| 05:00–09:00 | 0.354 |
| 09:00–13:00 | 1.590 (before `_pruneCommands`; ≈0.02 after) |

Data load 14 ms, world build 6 ms, spatial index 16 ms (6,346 samples, 148 tiles). At ×1 a frame needs ~1.7 substeps (≈2.7 ms at the midday rate); at ×32 about 5.3 substeps (≈8.5 ms), which fits a 16.7 ms frame, so a Worker is not justified yet. The cost grew through the day because the vendored physics rescans an ever-growing brake-command list; this is fixed by `Train._pruneCommands` (0.415 → 0.023 ms/substep at 07:00 in the same scenario, 24 h of simulation now takes about 40 s).

## Tests and benchmarks

```bash
cd frontend
npm run railops:verify       # vendored files match RailwayAssets@673e5bf
npm run test:railops         # interlocking, Ottawa world, and region tests (graph, service hour, continuity, interpolation, comms tags, spatial index, corridor registry)
node scripts/railops-bench.mjs
npm run dev &                # then:
BASE_URL=http://localhost:3000 node e2e/verify-region.mjs ./region-verify
```

`e2e/verify-region.mjs` jumps between Smiths Falls, Fallowfield, Brockville, Richmond and Ottawa, follows a train at ×8, and asserts: same runtime `uid`, same train objects, monotonic clock, chooser opens, no permanent toolbars, no page errors, no failed asset loads.

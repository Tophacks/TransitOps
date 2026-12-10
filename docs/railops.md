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

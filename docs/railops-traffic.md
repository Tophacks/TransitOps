# RailOps — autonomous traffic management and fleet operations (phase 3)

Code: `frontend/lib/railops/traffic/`. Tests: `tests/railops/traffic.test.mjs` (in `npm run test:railops`). Bench: `scripts/railops-traffic-bench.mjs`.
Status: **opt-in, not wired into the UI, default controller stays reactive.** Measured gain on congested days only (below). `setController(world, "autonomous" | "reactive")` in `traffic/install.js`.

## What exists

| Part | File | What it does |
|---|---|---|
| Topology | `topology.js` | Passing control points as nodes (track capacity, platforms), links = the world's 15 single-track stretches (verified identical to `stretchList`), intermediate stations folded into link time. |
| Planner | `plan.js` | Deterministic discrete-event simulation of the remaining routes of every live train (single-track exclusion, headway, no passing inside a link, node capacity, blocking). Exhaustive search over the precedence of up to 9 contested pairs minimising weighted delay; reports predicted conflicts and the reactive cost. No learning, no language model. |
| Manager | `manager.js` | Rolling horizon (replans every 20 s): priority = class + lateness + **aging** (+1 per 10 min waiting); admission control (a node with no free track is not entered; planned meets with a 15-minute aging override); wait-for monitoring with **deadlock recovery** (drop the cycle's precedences, force the highest-priority member to retry). |
| Hooks | `install.js` | Wraps `dispatch`, `extraRouteCheck`, `_disposition`. Hooks only *add* restrictions; the interlocking (`World.requestHop` → `Interlocking.request`) is untouched and remains the safety authority. Never parks a train on a dead-end terminal track. |
| Commands | `commands.js` | reposition, reassign, terminate (short-turn) at a station, turnaround, reverse, begin service (custom stopping pattern via `skip`), hold/resume, maintenance, storage, staging. Triggers: now, next_station, after_service, when_available, at_time. Each command has a status, a movement-plan preview and a refusal reason. Execution only edits the set's roster (like `sendToMaintenance`): same set, same consist, nothing created, copied, teleported or deleted. Yard work goes through the existing maintenance/shunting interfaces (Agent 2's engine is not duplicated). |
| Fleet | `fleetplan.js` | `requestFrequency()` over `applyLines`/mobilization, `fleetAllocation()` reporting **requested / feasible / delivered** per line, `conservation()` independent of the registry (vehicle count constant, no consist on two trains). |
| Recorder | `recorder.js` | Bounded ring buffers (trajectories, movements, service stops with delay/passengers, decisions, conflicts predicted/actual/resolved, movement-authority requests, fleet, maintenance, occupancy); manifest with scenario, seed, controller version; JSON and CSV export; identical runs give identical exports (tested). |
| Scenarios | `scenarios.js` | normal, dense (increased frequencies), failures (held departures + a set sent to maintenance), multiday; `runScenario`, `compare`. |

## Validation (identical conditions; `node --no-warnings scripts/railops-traffic-bench.mjs <scenario> --out <dir>`)

Delay = mean lateness at revenue stops (seconds); wait = train-minutes held or waiting for a route on running trips.

| scenario | controller | completed | stalls | violations | mean delay | VIA delay | GO delay | wait (min) | fleet conserved |
|---|---|---|---|---|---|---|---|---|---|
| normal 26 h | reactive | 28/28 | 0 | 0 | 77 | 47 | 149 | 74 | yes |
| normal 26 h | autonomous | 28/28 | 0 | 0 | 77 | 47 | 149 | 74 | yes |
| dense 26 h | reactive | 35/36 | 2 | 0 | 204 | 167 | 383 | 752 | yes |
| dense 26 h | autonomous | 35/36 | 2 | 0 | **185** (-9 %) | **140** (-16 %) | 391 (+2 %) | 738 | yes |
| failures 26 h | reactive | 34/36 | 2 | 0 | 283 | 244 | 383 | 893 | yes |
| failures 26 h | autonomous | 34/36 | 2 | 0 | **264** (-7 %) | **216** (-11 %) | 391 (+2 %) | 879 | yes |
| three days | reactive | 84/84 | 0 | 0 | 72 | 47 | 131 | 197 | yes |
| three days | autonomous | 84/84 | 0 | 0 | 72 | 47 | 131 | 197 | yes |

**Reading.** Safe everywhere (0 violations, stock conserved). On the uncongested days (normal, three-day) the controller makes no decision that differs from the reactive dispatcher, so results are identical. On the congested days it lowers mean delay by 7-9 % and VIA delay by 11-16 % (VIA outranks GO in the priority weights); GO is about 2 % later. Completed services and stalls are unchanged: it does not fix the Sarnia single-platform stall. Cost: about 10-25 % more simulation time (planning ~5 s per simulated 8 h).

What produced the gain, found by ablation on the failures day: admission by **planned meets** (`extraRouteCheck`) with precedences pruned to those that save at least `MIN_GAIN` = 300 weighted seconds (with 0 the dense gain falls from 188 to 202 s; lookahead 1500 vs 3600 s makes no difference). What did **not** work: holding trains at loops from the plan (`_disposition` hook; 23/36 completed, 4 stalls, 1050 min waiting: trains stopped mid-section with "no destination ahead"). That hook is now off by default (`dispositionHook: true` to experiment).

## Found and fixed while validating
- Precedences are pruned (`MIN_GAIN`): a rule that saves less than 300 weighted seconds is dropped; unpruned they were noise.
- Planner enumeration skipped "the waiting train goes first", so it could never flip a meet.
- Aging override clock was reset by admission on unrelated links, and was not started during peeks.
- A capacity "reservation" (keep one track free) refused same-direction and passing trains and cut a dense day from 38 to 22 completions; the rule is now "refuse only a node with no free track".
- Holding a train at the Brockville model boundary parked it on a dead-end track ("no path"): the hook now never holds at terminal nodes.

## Known limits / not done
- **Station controller (`station.js`) is experimental and off by default** (`installTraffic(w, {station: true})`): it shifts a layover set from a platform to a side track when an arrival needs the platform, and brings it back before departure. At Sarnia and Kitchener the platform is a dead-end stub and the side tracks cannot be reached by one routed hop (a two-step shunt through the throat is needed, which is the yard engine's job), so it refuses there and has no measured effect. It never ran a successful shift in the scenarios.
- **Platform allocation, overtaking, timetable retiming and passing-loop planning are not implemented as separate controllers**; overtaking/meets only arise through planned precedence at loops. Station/fleet/yard controllers are the manager, `CommandCentre` and the existing yard engine respectively, not separate agents.
- The planner sees live trains only, not departures still to be spawned.
- Remaining stall in the dense/failures days: a Sarnia arrival waits for the one platform track while the next outbound rake layovers on it (timetable conflict: arrival 11:26, outbound 12:15). Neither controller can fix it without shunting the layover off the platform (yard engine), and infrastructure was not changed to hide it.
- Oshawa, Georgetown–Kitchener, Guildwood and Union conflicts of the assumed layout were **not individually resolved**; they appear in `analyseLines().conflicts`.
- Only one seed; the scenarios are deterministic, so seeds do not vary them.
- The controller is not exposed in the UI.

## Relation to `network/opscmd.js` (UI command layer, another workstream)
`opscmd.js` is the world-integrated, UI-facing command queue (reposition, change line, turn around, hold/resume, maintenance, storage, shunting request; "now / in N min / at HH:MM"). `traffic/commands.js` was written in parallel and **overlaps** it. It adds what `opscmd.js` lacks: terminate at a suitable station (short-turn, with the following positioning move), reverse direction, begin a new service with a custom stopping pattern, and the `after_service` / `when_available` triggers. It should be folded into `opscmd.js` (same queue, same preview/refusal format) rather than kept as a second queue; that merge was not done here to avoid editing another agent's module without coordination.

## Interfaces
Agent 2 (yards): `sendToMaintenance`, `applyLines`/`mobilize`, `_storageFor` are called, never reimplemented. Agent 3 (stations/stability): the manager reads `trip.stops`, `cps[*].platformTracks` and the dispatch ledger (`operationalReport`, `waitFor`, `detectDeadlocks`).

Rollback: `setController(world, "reactive")` removes every hook; the module is additive.

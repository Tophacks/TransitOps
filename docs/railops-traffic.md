# RailOps — autonomous traffic management and fleet operations (phase 3)

Code: `frontend/lib/railops/traffic/`. Tests: `tests/railops/traffic.test.mjs` (in `npm run test:railops`). Bench: `scripts/railops-traffic-bench.mjs`.
Status: **opt-in, not wired into the UI, default controller stays reactive.** `setController(world, "autonomous" | "reactive")` in `traffic/install.js`.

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

## Validation (identical conditions, 1 seed)

| scenario | controller | completed | missed | violations | stalls | mean delay (s) | fleet use | fleet conserved | wall (s) |
|---|---|---|---|---|---|---|---|---|---|
| normal 26 h | reactive | 28/28 | 0 | 0 | 0 | 72 | 0.89 | yes | 94 |
| normal 26 h | autonomous | 28/28 | 0 | 0 | 0 | 82 | 0.89 | yes | 105 |
| failures 26 h | reactive | 34/36 | 0 | 0 | 2 | 285 | 0.82 | yes | 174 |
| failures 26 h | autonomous | 34/36 | 0 | 0 | 2 | 296 | 0.82 | yes | 198 |
| three days | reactive | 84/84 | 0 | 0 | 0 | 67 | 0.89 | yes | 273 |
| three days | autonomous | 84/84 | 0 | 0 | 0 | 77 | 0.89 | yes | 303 |
| dense 12 h | reactive | 25/36 | 0 | 0 | 1 | 216 | 0.86 | yes | 90 |
| dense 12 h | autonomous | 25/36 | 0 | 0 | 1 | 230 | 0.86 | yes | 101 |

Reproduce: `node --no-warnings scripts/railops-traffic-bench.mjs normal failures multiday --out <dir>`.

**Honest reading.** The autonomous controller is safe (0 violations everywhere, stock conserved) but, on these assumed scenarios, **not better than the reactive dispatcher**: same completions, same stalls, ~10 s more mean delay and ~10 % more compute. The reactive dispatcher already resolves the single-track meets on these timetables. The planner itself does flip precedence when that is cheaper (unit test: toy meet cost 1663 vs 7100), but with a 15-minute override and loop-only holds that rarely changes real outcomes. Not merged to `main` for that reason: nothing here is a measured improvement yet.

## Found and fixed while validating
- Planner enumeration skipped "the waiting train goes first", so it could never flip a meet.
- Aging override clock was reset by admission on unrelated links, and was not started during peeks.
- A capacity "reservation" (keep one track free) refused same-direction and passing trains and cut a dense day from 38 to 22 completions; the rule is now "refuse only a node with no free track".
- Holding a train at the Brockville model boundary parked it on a dead-end track ("no path"): the hook now never holds at terminal nodes.

## Known limits / not done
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

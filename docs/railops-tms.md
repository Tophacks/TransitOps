# RailOps traffic management system (TMS) — baseline v1

One engine, one clock, one fleet registry. The TMS (`lib/railops/network/tms.js`) is a *client* of the NetWorld: it reads shared state, keeps a rolling
forecast and acts only through the existing control surface (departure holds, service assignment). It never moves a train, releases a lock or bypasses
movement authority; the interlocking still refuses anything unsafe.

## What is implemented
- **Modes** — `manual` (forecast + record only), `assisted` (recommendations; `approve` / `dismiss`), `autonomous` (default; applies decisions). Per-train and per-station manual override leaves automation running elsewhere.
- **Rolling forecast** (60–120 min, default 90) rebuilt at most every 60 sim-seconds or when invalidated by an event (lines applied, defect, assignment). Occupancy windows over every single-track stretch and platform are stored as *planning reservations* (`Reservations`), separate from the interlocking's physical route locks.
- **Predicted conflicts** — opposing meets on single track, faster-catches-slower, platform/terminal overload (counting idle sets), unserved departures (fleet shortage), delay propagation down a set's rotation.
- **Resolution** — candidates scored by passenger-weighted delay and priority; the cheapest feasible one is applied (planned departure hold at the stop/origin before the stretch). Holds are bounded (15 min), released by plan or *priority ageing*, never applied to a train somebody else waits on (deadlock prevention). `assign-reserve` gives an unserved departure to an idle compatible set. Storage of idle sets is **advisory only**: it is reported, not applied (storage reach is not verified for every yard).
- **Priorities** — configurable class bases (recovery > intercity > commuter > maintenance > positioning/shunting), passenger weighting, ageing, and an operator-fairness term.
- **Deadlock incidents** — extends the dispatch ledger: origin, trains, resources, candidates, selected action, delay, status. `detected` is never reported as `resolved`; `resolved` only when the wait-for cycle has disappeared.
- **Service levels** — requested / feasible / delivered per line and the identified constraint.
- **Operational data** (`oplog.js`) — bounded in-memory rings (configurable retention): trajectories, events, authority refusals, decisions, conflicts, occupancy, fleet, maintenance, delivered services. Each stream carries provenance (`simulated` / `estimated` / `external`). JSON export includes seed, controller + version and scenario; CSV per stream.
- **Replaceable controllers** — `CONTROLLERS["tms-1"]` and `reactive` (no intervention = previous behaviour) run on identical initial conditions for A/B comparison (`scripts/railops-benchmark.mjs`).
- **UI** — "Traffic management" tab in the retractable panels: mode, forecast, recommendations, requested/feasible/delivered, holds, decisions with explanations, deadlock incidents, exports.

## Measured (see Benchmarks below) and not yet done
Measured results are in the benchmark section; anything not listed was **not** validated. Not implemented in v1: Web Workers (forecast cost is ~1–2 ms per tick, so it stays on the main thread), automatic platform re-allocation, overtaking plans, alternative-route selection, automatic storage of idle sets, energy modelling, maintenance rescheduling, infrastructure-closure and vehicle-failure scenarios, multi-day runs. Infrastructure was not changed to hide dispatching deficiencies; passing loops / double track west of Georgetown are a separate engineering evaluation.

## Benchmarks (measured; same seed 7, timetable and infrastructure; `node scripts/railops-benchmark.mjs <normal|hf> <hours>`)
| scenario | controller | completed | avg delay | max delay | passenger-weighted delay | stalls | deadlocks | violations |
|---|---|---|---|---|---|---|---|---|
| normal day, 26 h | reactive | 28/28 | 72 s | 1618 s | 14,228 pax-min | 0 | 0 | 0 |
| normal day, 26 h | tms-1 | 28/28 | 72 s | 1618 s | 14,228 pax-min | 0 | 0 | 0 |
| dense GO + VIA, 16 h | reactive | 48/58 | 280 s | 5666 s | 115,163 pax-min | 3 | 0 | 0 |
| dense GO + VIA, 16 h | tms-1 | 48/58 | 272 s | 5666 s | 99,422 pax-min | 3 | 0 | 0 |

Reading: on a normal day the TMS changes nothing measurable (3 holds). On the dense timetable it cuts passenger-weighted delay by about 14 % (21 holds, 68 recorded decisions) but does **not** reduce the 3 stalls, the maximum delay or the 10 services that do not complete (Oshawa terminal clog and the single track west of Georgetown remain capacity limits, not dispatching problems the TMS can hold its way out of). One seed, one timetable per row: this is evidence of a modest effect, not a general claim. TMS cost: ~0.5 s CPU per simulated day, worst tick ~2 ms. Zero safety violations in all runs.

# Operations Intelligence — Phase 1 audit and plan
Baseline: e30439c723293579e6116850f54941c7b0b96c6a. Preliminary static inspection only; no tests executed. No production merge or deployment authorized.

## Audit
backend/simulation_engine.py is a large corridor-specific module with GTFS-derived average speeds; backend/models.py contains passenger queues, capacities and second-resolution transfer readiness. backend/continuous.py extends paired adaptive and baseline runs. backend/controller.py contains legacy fixed thresholds (55, 6, 5) and references bus states absent from the inspected backend/models.py enum; verify actual imports/reachability before changing. backend/drivers.py models seeded driving profiles, not verified workforce shifts. backend/road_traffic.py uses modeled following and merge parameters. frontend/app/feeds/grt/route.ts decodes positions with a 120-second freshness limit; GTFS best practice recommends 90 seconds. simulation/ contains a separate synthetic SUMO corridor. README appears stale regarding rail modeling. Existing tests and geometry, ION, fleet, garage and incident components must be preserved. Audit root duplicate modules, actual entry points, full call graphs, CI and tests before implementation.

## Research register (initial, not exhaustive)
- Daganzo 2009, TR-B 43(10), 913–921: https://doi.org/10.1016/j.trb.2009.04.002 ; independent index https://trid.trb.org/View/902039
- Daganzo/Pilachowski, cooperative control: https://doi.org/10.1016/j.trb.2010.06.005 ; https://its.berkeley.edu/node/4627
- Predictive transfer control: https://www.sciencedirect.com/science/article/pii/S0968090X18308878
- Holding, skipping, short-turn optimization: https://www.sciencedirect.com/science/article/pii/S0968090X15003095
- Robust predictive regulation: https://www.sciencedirect.com/science/article/pii/S0968090X21001078
- TRB reliability guide: https://trid.trb.org/View/1747283
- GRT feeds: https://www.grt.ca/about-grt/open-data/
- GRT performance: https://www.grt.ca/about-grt/ridership-and-performance/
- TTC standards review: https://www.ttc.ca/transparency-and-accountability/transit-planning/Service-Standards-Review
- TTC short-turn definition: https://www.ttc.ca/en/riding-the-ttc/Service-Information-FAQs
- Metrolinx disruption communications: https://www.metrolinx.com/en/discover/how-our-free-on-the-go-alerts-can-keep-you-in-the-know
- GTFS schedule and realtime: https://gtfs.org/documentation/schedule/reference/ ; https://gtfs.org/documentation/realtime/reference/ ; https://gtfs.org/documentation/realtime/realtime-best-practices/
Public standards are not internal dispatch authorizations. No verified agency-specific intervention limits or crew agreements. Mark policies documented, research-derived, experimental or unknown; unknown permissions default denied. Full-text methodology review and calibration remain required.

## Architecture and workstreams
1. Research/data: inventory feeds, licenses, timestamps, service dates, trips/blocks/transfers, missingness and provenance; separate observed, simulated and predicted state. Archive permitted feed snapshots for replay.
2. Simulation: versioned shared state and ordered event queue; bridge existing minute/second clocks and SUMO without double-counting traffic delay. Preserve legacy endpoints. Model time-varying Poisson walk-up demand and correlated transfer waves; capacity-constrained FIFO boarding, destination alighting and dwell. E[W]=E[H²]/(2E[H]) only for independent random arrivals and stationary headways, no capacity denial. Validate passenger conservation and nonnegative queues.
3. Dispatch: pure candidate evaluator, hard policy/crew/capacity/geometry constraints; no-op always available. Start schedule recovery, holding, headway control, connection protection; then spare/reassignment, short-turn, skip/express, simulated TSP and cancellation. Reject stranded riders and infeasible turns. Score waiting, riding, headway variance, schedule deviation, transfer penalties, costs, cancellations and crowding in consistent units without double-counting. Rolling horizon scenario evaluation with uncertainty; never issue real infrastructure commands.
4. Agents: vehicle, passenger, traffic, network, scheduling and dispatch components with immutable observations and explicit commands to a single simulation state owner. No LLM numerical decision making.
5. OCC: extend existing map, FleetPanel and DecisionInspector; expose provenance, headways, delays, occupancy, ETA intervals, interventions and before/after predicted impact versus no-op. Unknown values remain unknown.
6. Validation: compare uncontrolled, schedule, headway, predictive and coordinated policies across normal, congestion, late bus, bunching, breakdown, demand surge, missed transfer and simultaneous disruption. Paired common exogenous random streams, multiple independent seeds, confidence intervals on paired differences; report unfinished trips and denied boarding, tail waits, passenger-minutes, headway CV, cancellations, operating hours and feasibility violations. No claimed improvements before execution.

## Gates
A: complete code audit, dependency/entrypoint inventory and run existing CI locally; record baseline failures.
B: contracts and adapters, deterministic replay and conservation tests; no regressions.
C: feasible baseline controllers and experiments; validate against analytical cases.
D: predictive optimization and multi-agent coordination, out-of-sample scenarios and sensitivity.
E: OCC integration, accessibility and API compatibility; document results and limitations.
F: regional expansion only after corridor validation, calibration data availability and runtime benchmarking.
One integration branch; research, contracts, data, dispatch, UI and validation workstreams own separate paths; contract changes reviewed first. No main merge or deployment without approval. No live commands. This document is a planning artifact, not implemented functionality.

## Environment integration

The GRT live and simulated entry points share the existing Waterloo environment.
The intercity RailOps workstream has a separate model and release sequence.
Track its milestones and pinned dependency in [the RailOps handoff](railops-handoff.md).

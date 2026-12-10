# RailOps yard shunting (physical movements, coupling, assembly, staging)

`frontend/lib/railops/network/shunting.js`, view `view/shuntview.js`, tests `tests/railops/shunting.test.mjs`. Same engine, same clock, same fleet registry.

## Request interface (for the traffic management system or the user panel)
`world.shuntRequest({ kind, yard, consist?, vehicles?, coaches?, track?, priority? })` returns `{ ok, job }` (queued, with the generated plan) or
`{ ok: false, reason }`. Kinds: `assemble`, `disassemble`, `retrieve`, `reposition`, `maintenance`, `stage`, `store`, `turnaround`.
`world.shuntJobs()`, `world.shuntCancel(id)`, `world.shuntYard(id)` report progress, queue and track contents. Events: `shunt_queued`, `shunt_started`,
`couple`, `uncouple`, `consist_formed`, `consist_split`, `staged`, `shunt_done`, `shunt_refused`; milestones are announced on the radio and recorded in the operational data.

## How a request becomes physical movements
A yard track is one dead-end graph edge; vehicles are listed from the lead end, so only the vehicle at the lead end can leave. The planner works on a copy
of the yard and emits single **cut moves** (run light to the track, couple, pull clear of the turnout, change direction, push into the destination, uncouple).
A vehicle deeper in a track gets its blockers moved to a scratch track first and returned afterwards in their original order. GO consists are built
deepest vehicle first (cab car, coaches, locomotive) so the order on the track is correct; consecutive wanted vehicles travel as one cut.
Each move's duration comes from the shunter spec (mass, adhesion-limited starting effort, braking with/without cut, 15 km/h yard limit, 4 km/h coupling
approach, assumed coupling 60 s / uncoupling 45 s / change of direction 20 s). The shunter and the cut are drawn moving in the live view.

## Protection and conservation
* A move never starts while a live train holds a track it needs (it waits up to 30 min, then the job is refused with the reason); while shunting uses or stores vehicles on a track, the train yard allocator sees it as occupied. Until a yard receives its first shunting request nothing changes for trains.
* Vehicles keep ids and only change track / consist membership (`NetFleet.assembleFrom`, `dissolve`); `shunting.audit()` and `nfleet.audit()` prove nothing is lost, duplicated or over a track's length. VIA Venture trainsets are permanent and refused for splitting.
* Refusals: unknown yard/kind, insufficient serviceable stock, permanent trainset, consist bound to a train, no track with room, no scratch track, layout changed.

## Not done / assumptions
All shunter and vehicle values are ASSUMED (see RailwayAssets `specifications/shunters`, branch `feat/shunting-vehicles`, not yet merged or pinned). Facility-specific shunter types are unverified: one `yard-switcher-1200` per yard is assumed. Shunting moves happen on yard tracks only (the lead is modelled as straight extension); consists assembled here are not yet auto-bound to a Train object for departure (staged consists are reported as ready); no cab-car-leading dynamics, no workshop-internal positioning, no defective-vehicle removal workflow beyond `retrieve`/`maintenance` repositioning, no shunter-vs-shunter conflict (one shunter per yard). Rendering uses functional boxes, not RailwayAssets models.

# Test results

Three kinds of evidence are kept distinct. Tests are tagged in their names.

- **`[math]` mathematical verification:** internal consistency of computations (e.g. polyline lengths, kinematic identities, braking envelope stops within its computed distance).
- **`[software]` software validation:** the code does what it is specified to do (safety invariants, determinism, contracts, hash verification, documentation completeness).
- **`[drift]` golden-trace regression:** upstream physics output compared with a recorded trace; a difference after an upgrade is a *warning to review*, not proof of an error.
- **Empirical railway validation: none.** No result here has been compared with measurements from a real railway.

## Suites (`npm run test:railops`)
| File | Tests | Covers |
|---|---|---|
| `railops-upstream-compat.test.mjs` | 12 | upstream data contract, adapter behaviour, track geometry, capability register vs. docs, golden-trace drift |
| `railops-engine.test.mjs` | 15 | determinism, station stops, speed limits, block exclusion, platform handling, delay propagation, disruptions |
| `railops-timetable.test.mjs` | 1 | timetable feasibility under the physics |

Other checks: `node tools/railwayassets/sync.mjs verify` (30 files hash-match the lock); GRT `npm run test:motion` and the
Python backend unit tests are run as regressions; `tsc --noEmit` and `npm run build` pass. The latest run counts are in `PROGRESS.md`.

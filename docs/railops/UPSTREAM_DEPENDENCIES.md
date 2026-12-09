# Upstream dependency: RailwayAssets

| Item | Value |
|---|---|
| Repository | https://github.com/Tophacks/RailwayAssets (read-only) |
| Pinned commit | `d63dfc4905719ffc9f59c55c415a9c8497234606` (2026-12-08; previously `80bbbd8d35ce`) |
| Upstream version | 0.1.0.dev0 |
| Licence | CC BY-NC-SA 4.0 (attribution in `frontend/vendor/railwayassets/NOTICE`) |
| Lock file | `frontend/vendor/railwayassets/upstream.lock.json` |

## How it is consumed
A fixed allow-list (`tools/railwayassets/imports.json`, 46 files) is copied **verbatim** into
`frontend/vendor/railwayassets/` and `frontend/public/railwayassets/glb/`, with a SHA-256 for each file in the lock.
Contents: browser physics (`physics_l1.js`), alignment (`track.js`), the six-vehicle consist lab data, track/finish/livery
data, vehicle and consist specs, asset metadata and approvals, nine GLBs (SCV-42, Venture coach, Venture cab car at LOD0–2), the Venture doors-variant GLBs at LOD1 with `doors.js`, and
(from `d63dfc4`) the train position system (`train_position.js`, `platform.js`, positioning data), `profile.js`, the
cab-leading lab data, the generic Union-style terminal layout/throat/stops (N = 6), turnout alignments, the diverging-speed
and track-section specs.
Only `frontend/lib/railops/upstream/adapter.ts` touches upstream code; the rest of RailOps uses the TransitOps-owned
`TrainPhysics` port. The physics is not re-implemented anywhere in TransitOps. TransitOps-owned type shims
(`physics_l1.d.ts`, `track.d.ts`, `doors.d.ts`, `package.json`) sit beside the verbatim files and are never overwritten by sync.

The tool reads upstream only through `git show <sha>:<path>` on a local clone; it never writes to it.

## Commands
```bash
node tools/railwayassets/sync.mjs status                       # pinned vs. candidate commit
node tools/railwayassets/sync.mjs verify                       # vendored files match the lock hashes
node tools/railwayassets/sync.mjs evaluate --source <clone> [--commit <sha>]   # stage a candidate, run compat tests
node tools/railwayassets/sync.mjs sync     --source <clone> [--commit <sha>]   # adopt it (refuses if incompatible)
```

## Upgrade procedure
1. `evaluate` the candidate. It diffs the allow-list, checks static contracts, then runs the compatibility tests against the staged copy.
2. Result is COMPATIBLE, PASS with DRIFT (only `[drift]` golden-trace tests differ: review whether the physics change is expected, then regenerate with `UPDATE_GOLDEN=1`) or NOT COMPATIBLE (adapter or data contract broke: fix `adapter.ts`).
3. `sync`, run `npm run test:railops`, `npm run test:motion`, and the build; update the capability register for newly available features and retire the matching UR-nn entries.
4. Commit the lock, vendored files and docs together.

## Corridor channel (second, separate pin)
| | |
|---|---|
| Pinned commit | `5ac95d6433901009cf3969f1b9075e1f150f9eb8` (2026-12-08) on the **unmerged** upstream branch `claude/corridor-ottawa` |
| Allow-list | `tools/railwayassets/imports.corridor.json` (15 files: data, docs, station metadata and the three station LOD1 GLBs) |
| Lock file | `frontend/vendor/railwayassets/corridor/upstream.lock.json` |
| Contents | Brockville – Smiths Falls – Ottawa geometry (NRWN-fitted, estimated), VIA GTFS timetables for 9, 12 and 13 Dec 2026, timetable-fitted section speeds, Ottawa/Smiths Falls/Fallowfield station metadata, the upstream corridor data and integration notes |
| Why separate | The branch split from the integration branch before `d63dfc4`; pinning it on the main channel would drop the train position system. The two channels import disjoint files. |
| Exit | When the branch is merged upstream, move these entries into `imports.json`, evaluate and sync on the main channel, and delete the corridor channel. |

```bash
node tools/railwayassets/sync.mjs evaluate --channel corridor --source <clone> --commit <sha>
node tools/railwayassets/sync.mjs verify   --channel corridor
```
The corridor channel's compatibility test is `frontend/tests/railops-corridor.test.mjs` (builds the network and all three timetable days, runs the weekday to completion).

*Note (2026-12-09):* upstream merged `claude/corridor-ottawa` into the integration branch (`b9f45cf`), so the exit above is now possible. Not done yet: it needs a main-channel evaluation from `d63dfc4` (see ROADMAP 7d).

## Demo channel (hosted upstream demo pages)
| | |
|---|---|
| Pinned commit | `4595eab` (2026-12-09) on the integration branch `claude/v0.1-engineering-foundation` |
| Allow-list | `tools/railwayassets/imports.demo.json` (88 files, about 15 MB) |
| Lock file | `frontend/vendor/railwayassets/demo/upstream.lock.json` |
| Contents | The "Passengers at stations" viewer (`viewer/passengers.html`, its CSS and two JS modules), the passenger data for its 20 stations (nav graphs, example scenarios, parameters) and the station and surroundings GLBs it loads, plus LICENSE and NOTICE |
| Served at | `/demos/railwayassets-passengers/viewer/passengers.html` (files under `frontend/public/demos/railwayassets-passengers/`, upstream directory layout kept so the page's relative paths work); linked from the landing page |
| Verbatim | No file is edited. The page loads three.js 0.170.0 from cdn.jsdelivr.net through its own import map, so it needs that CDN at runtime (same version as TransitOps' own three). |
| Known upstream issue | UR-14: changing station stops the 3D view; the page opens at Bramalea, which works. |

```bash
node tools/railwayassets/sync.mjs evaluate --channel demo --source <clone> --commit <sha>
node tools/railwayassets/sync.mjs verify   --channel demo
```
Contract checks: the page still loads `js/passengers_view.js` with an import map, `ROOT` is still `".."`, every relative module and every station listed in the index is imported. Compatibility test: `frontend/tests/railops-demo.test.mjs` (all fetched files present; the passenger sim runs the Ottawa example headless).

## Upgrade log
| date | from → to | verdict | what changed for TransitOps |
|---|---|---|---|
| 2026-12-09 | demo channel: (none) → `4595eab` | COMPATIBLE (contract checks and demo tests PASS) | Passengers viewer hosted and linked from the landing page. Station switching broken upstream (UR-14). |
| 2026-12-08 | corridor channel: `5ac95d6` (same commit), +3 files | COMPATIBLE | Station LOD1 GLBs (Smiths Falls, Fallowfield, Ottawa rev2) imported for the Corridor 3D view. |
| 2026-12-08 | corridor channel: (none) → `5ac95d6` | COMPATIBLE (contract checks and corridor tests PASS) | New Brockville – Ottawa scenarios (three VIA timetable days). UR-03 addressed for this corridor only. |
| 2026-12-08 | `80bbbd8` → `d63dfc4` | COMPATIBLE (compat tests PASS; 7 vendored files changed additively: physics_l1.js options, lab data +2 optional keys, Venture specs/metadata `doors`, manifest) | +16 files imported. UR-13 resolved and integrated (doors). UR-01/02/04/06/09/10 addressed upstream and vendored; wiring tracked in ROADMAP 6d–6f. |

## Open decisions
- The vendored files are CC BY-NC-SA 4.0 (NonCommercial, ShareAlike). The TransitOps licence has not been chosen; the owner should decide before public release.
- About 13 MB of GLBs are committed. Consider Git LFS or fetching at build time if this grows.

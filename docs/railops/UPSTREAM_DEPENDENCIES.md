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

## Upgrade log
| date | from → to | verdict | what changed for TransitOps |
|---|---|---|---|
| 2026-12-08 | `80bbbd8` → `d63dfc4` | COMPATIBLE (compat tests PASS; 7 vendored files changed additively: physics_l1.js options, lab data +2 optional keys, Venture specs/metadata `doors`, manifest) | +16 files imported. UR-13 resolved and integrated (doors). UR-01/02/04/06/09/10 addressed upstream and vendored; wiring tracked in ROADMAP 6d–6f. |

## Open decisions
- The vendored files are CC BY-NC-SA 4.0 (NonCommercial, ShareAlike). The TransitOps licence has not been chosen; the owner should decide before public release.
- About 13 MB of GLBs are committed. Consider Git LFS or fetching at build time if this grows.

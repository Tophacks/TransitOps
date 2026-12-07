# RailOps development progress

Branch `claude/cool-faraday-ei15aa`. Upstream pinned: RailwayAssets `80bbbd8d35ce` (read-only; verified clean, nothing written there).

## Latest regression results
- `npm run test:railops`: 28/28 pass (compat 12, engine 15, timetable 1)
- `npm run test:motion` (GRT): 31/31 pass
- `sync.mjs verify`: 30 files match the lock. `sync.mjs evaluate` against the pinned upstream: COMPATIBLE
- `tsc --noEmit` clean; `next build` OK (routes `/`, `/grt`, `/railops`, `/feeds/grt*`)
- Python backend: untouched this session; baseline run 192 tests OK (3 skipped). Not re-run after the changes.
- Browser checks (headless Chromium): landing page, GRT live/sim entry, RailOps map/trains/clock, 3D inspector with a moving consist, no page errors.
- Not checked: Vercel deployment; the GRT e2e scripts (only their default base URL was changed to `/grt`).

## Milestones
See `ROADMAP.md` for phase status.

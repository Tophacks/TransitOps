# RailOps development progress

Branch `claude/cool-faraday-ei15aa`. Upstream pinned: RailwayAssets `d63dfc490571` (upgraded from `80bbbd8d35ce` on 2026-12-08) (read-only; verified clean, nothing written there).

## Latest regression results
- `npm run test:railops`: 35/35 pass (compat 12, engine 19, timetable 1, corridor 3)
- `npm run test:motion` (GRT): 31/31 pass
- `sync.mjs verify`: 46 files match the lock. `sync.mjs evaluate --commit d63dfc4`: COMPATIBLE (compat tests PASS). Corridor channel `5ac95d6` (unmerged upstream branch): 15 files match its lock. Demo channel `4595eab`: 88 files match its lock
- `tsc --noEmit` clean; `next build` OK (routes `/`, `/grt`, `/railops`, `/feeds/grt*`)
- Python backend: untouched this session; baseline run 192 tests OK (3 skipped). Not re-run after the changes.
- Browser checks (headless Chromium): landing page, GRT live/sim entry, RailOps map/trains/clock, 3D inspector with a moving consist, no page errors.
- Not checked: Vercel deployment; the GRT e2e scripts (only their default base URL was changed to `/grt`).

## Milestones
See `ROADMAP.md` for phase status.

## Union Station scene
`/railops?scenario=union-terminal` opens the Union Station tab at T+66 min. Verified in headless Chromium: sets standing on platforms, a departure through the throat, an inbound set re-assigned to platform 3 by the dispatcher UI and arriving there, doors opening on the platform side only while stopped. No page errors.

Union build-out verified in headless Chromium: six tracks and three islands render; inbound sets arrive on platforms 1 and 2 with door markers at each car's door; no page errors.

- Where trains cross: meet forecast (engine run, test-checked), live crossing labels and rings at sidings in Corridor 3D, meets list with Show / Skip to, meets on the time–distance chart.
- One map and you dispatch: single MapLibre map with the 3D corridor inside it when zoomed in (icons and labels when zoomed out), train and station cards with actions, cab view over the map, scrolling sections instead of tabs; engine `dispatch` / `send` / `remove` commands and a no-timetable Brockville – Ottawa scenario (tests/railops-dispatch.test.mjs).
- Trains no longer pile up or lock each other up: a train enters a single-track section only with its far end secured (fixes three trains one way plus one the other jamming at Smiths Falls; regression test in tests/railops-dispatch.test.mjs). On the map, trains close together are spread apart, each with its own label row; the occupancy strip stacks labels with direction arrows.
- Wheels on the rails and no overlaps in 3D: trains follow each track's real path through the upstream turnouts (lib/railops/corridorPaths.ts); siding and station blocks end at the clearance points; trains no longer leave a platform without a set route (an engine bug read "no limit" on the step boarding ended) and stop centred on the upstream platforms. tests/railops-3d-paths.test.mjs checks every bogie stays within 5 cm of a rail and no two trains come within 3 m over a busy four-hour run.

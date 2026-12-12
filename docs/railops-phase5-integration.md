# RailOps phase 5: final integration and data acquisition

Pins: RailwayAssets `phase5/final-integration` @ `0bde2ba` (contains `claude/integration-v0.3`: phase 5.2 infrastructure + phase 5.1 geospatial), TransitOps `phase5/integration` + this branch.
Nothing here is surveyed or empirically validated. Every number below was produced by the tests named next to it.

## Completed

| Item | Result | Evidence |
|---|---|---|
| Geographic export contract finalised: `railwayassets.geo-export/1.1.0` | Fallback segments carry **no centreline** (`samples: null`, `usable_as_track_geometry: false`); the chords live in a labelled display-only `schematic_connector`; `consumer_rules` and a GEO-D1 `migration` ship with the data | `scripts/verify_geospatial.py` 162 pass / 7 warn / 0 fail; `tests/geospatial` |
| GEO-D1 resolved | The old "positions displaced up to ~12 m" finding was wrong (measured to the nearest 25 m sample). Real effect: a 0.085 % / -0.09 % **length scale**; positions agree to 0.96 m / 0.29 m. Resolved by an exact LocalPlane pair plus a plane-to-geodesic chainage map (1 km steps); stored alignments intentionally unchanged | `geospatial/migrate.py`, verifier section "GEO-D1 migration" |
| rail-network 1.1.0 reconciled | Re-pinned; build accepts 1.0.0 and 1.1.0; 130 yard edges, 33 more switches and the split western boundary load; overlay regenerated on the new base (the generator now attaches yards like the default path) | `tests/railops/network.test.mjs` 12/12 |
| Track geometry / geographic map / 3D agree | Geo contract now uses the simulation plane's own projection (it used 110 574 m/deg latitude, 0.5 % off, about 200 m near Ottawa). Fitted track is within 5 m of the NRWN centreline in the geo export; trains and stations on the fitted alignment use their exact plane position (Ottawa platforms are 0.9 km beyond the line polyline's first point, so `s`-only mapping was 0.9 km off); the 3D frame, plane and map round-trip to 1 mm | `tests/railops/geo.test.mjs` |
| Fallback chords are never track | The map draws the stretch east of Brockville dashed and labelled; `isTrack(s)` is false there; attribution says so | `geo.test.mjs`, `GeoMap.tsx` |
| Infrastructure variants | All six variants build and validate (0 joint defects, 0 unreachable pairs); capacity benchmark runs | `scripts/run_infrastructure_benchmark.py`, `tests/railnet` |
| Regression found and fixed | The split `BND.usrc-west-oakville.*` edges keep the unsplit 2 km x0/x1 (upstream H-054); a train on them moved 2.9x its speed ("teleporting", 745 m per 5 s). Edges whose span disagrees with their length are now placed from their length | `tests/railops/workflow.test.mjs` |

## Partial or not done (honest status)

* **Brockville - Toronto and Toronto - Sarnia track geometry: NOT acquired.** NRCan hosts (`ftp.maps.canada.ca`, `open.canada.ca`) are still refused by the session proxy (HTTP 403, re-probed once this phase); Overpass resets TLS. Six of eight segments (599 km) are fallback station polylines, 3.8-5.7 % shorter than sourced chainage, with no curvature, elevation or junctions. Bramalea has no coordinates. To unblock: allow the NRCan hosts, run `scripts/extract_nrwn_segment.py` presets `brockville-toronto` and `toronto-sarnia`, then `scripts/build_geospatial.py`; segment ids and the 1.1.0 contract do not change.
* **GEO-D2 (open, H-053):** the 1.96 km Brockville link and the `KGS.brockville` frame sit up to ~350 m / ~0.55 km from the NRWN Brockville end. The 3D scene and the map agree with each other; both are off against the real map there.
* **GEO-D1 migration is a map, not a rebuild:** window chainages, signals and sim chainage stay in the old plane; consumers that need true distance use `manifest.migration`. TransitOps does not yet apply it (sim distances are unchanged by design).
* **Yard graphs:** the 1.1.0 yard ladders load into the graph (positioned schematically from lon/lat), but RailOps keeps operating its own yard model; routing trains through the upstream ladders is not wired.
* **Variants** are benchmark and geometry artefacts in RailwayAssets; RailOps lists them but does not run an alternative variant in the live world.
* Elevation is terrain context only (not railhead); no gradients.
* The OSM layers exist only as one demonstration tile (Smiths Falls).
* The three TransitOps docs the infrastructure audit could not find (`railwayassets-upstream-corrections.md` etc.) were not reconstructed.

## Open upstream items (RailwayAssets `HANDOFFS.md`)

H-051 geo-export schema proposal (now 1.1.0), H-052 GEO-D1 (resolved by map), H-053 GEO-D2, H-054 split-boundary x0/x1. The duplicate H-049 numbering was fixed.

## Validation record

| Suite | Result |
|---|---|
| RailwayAssets `pytest` (all, incl. geospatial, railnet, geometry) | 919 passed, 20 skipped (before the docs-only commits) |
| RailwayAssets `verify_geospatial.py 1.1.0 --rebuild` | 162 pass, 7 warn (expected fallback shortfalls), 0 fail; rebuild byte-identical |
| TransitOps `npm run test:railops` | 220 / 220 (after fixing the boundary regression) |
| TransitOps backend `pytest` | 197 passed, 3 skipped |
| `tsc --noEmit`, `next build` | clean |
| Browser: `verify-ops-ui` 19, `verify-controls` 50, `verify-controls-touch` 11, `verify-network-world` 10, `verify-infra` 51, `verify-region` 10, `verify-track-continuity` 6, `verify-live` 16 | all pass, 0 fail |
| Browser: `verify-uw`, `verify-map`, `verify-yard`, `verify-rail`, `verify-fleet`, `verify-continuous`, `verify-railops` | **did not complete in this sandbox**: the page's map style never reports loaded under software GL (or the script needs the dev server / Python backend); `verify-live` on the same page passes. Not a failed assertion, but not evidence either. Waterloo, GRT, yard and continuous code is not touched by this change, and the backend tests covering UW station, yards, rail ops and continuous pass. |

Test fixes made: `verify-controls-touch` (picks the visible canvas; the geographic map adds a second one), `verify-region` (the panel strip is a `nav`), the 1.1.0 edge/switch counts and the pin in the unit tests.

Not deployed: merging this branch to `main` (which auto-deploys to production) is left for the owner. Rollback target if it is deployed: `dpl_jxaMGYohhbyBjC7fCE9ju8CnC5JC` (`dce6213`).

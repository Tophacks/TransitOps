# TransitOps roadmap

| Phase | Scope | Status |
|---|---|---|
| 1 | Landing page and navigation (GRT Live, GRT Simulator, RailOps); GRT moved to `/grt` | Done |
| 2 | RailwayAssets integration (pinned, hash-verified import, adapter) and 3D rolling stock | Done (track/station geometry are placeholders: UR-04, UR-06) |
| 3 | Single-train physics simulation | Done |
| 4 | Corridor and stations (Toronto–Kitchener, approximate geometry) | Done (illustrative) |
| 5 | Multiple trains, scheduling, dispatching, blocks | Done (simplified signalling, UR-08) |
| 6 | Passenger operations, disruptions, analytics | Done (fluid passenger model) |
| 7 | Adopt newer RailwayAssets releases | Tooling ready (`sync.mjs evaluate/sync`); only one version evaluated |
| 8 | Public demo, performance, validation | Not done: deployment untested, no empirical validation |

| 6b | Union Station terminal scene: platform board, dispatcher platform changes with route lock, doors during dwell, driven by the engine | Done (placeholders: UR-06, UR-09, UR-13); same-track back-to-back sets not yet |
| 6c-u | RailwayAssets upgrade `80bbbd8` → `d63dfc4` (evaluated COMPATIBLE); doors from the upstream doors variant + doors contract; engine door chainages cross-checked against upstream train_position | Done (UR-13 retired) |
| 7 | Brockville – Smiths Falls – Ottawa: RailwayAssets corridor data (separate pin, unmerged branch) as RailOps scenarios for three VIA timetable days; scheduled entry/exit of trains at the model boundaries | Done (map, chart, dispatch; no 3D corridor or Ottawa station scene yet) |
| 7b | Corridor 3D: whole Brockville – Ottawa line loaded at once, every train always drawn (vehicle LOD + labels), upstream station models (Smiths Falls, Fallowfield, Ottawa), camera modes (whole line, follow, cab, trackside, station jumps), illustrative trees/fields, winter/summer, sun from the sim clock | Done |
| 7b-2 | 3D corridor next: doors and platform-side logic, signals, real turnout paths between tracks (upstream edge graph), Brockville station model (upstream) | Next |
| 7b-3 | Where trains cross: meet forecast per day (engine run, checked by test), live crossing detection, labels and rings at sidings, meets list with Show / Skip to (runs to 3 min before, then 5×), meets on the time–distance chart | Done |
| 7f | One map: the RailOps page is a single MapLibre map (route, stations, sidings, a train icon + label at every zoom) with the 3D corridor drawn inside it from zoom 13 (three.js custom layer, same world aligned to Web Mercator); click a train for a card (follow, cab view, hold, priority, platform, send on, take off); click a station to send a train from it; sections you scroll instead of tabs | Done |
| 7g | You dispatch: Brockville – Ottawa starts empty and the user sends trains (no timetable); VIA timetable days and Toronto – Kitchener hidden from the page for now (still built and tested, `?scenario=`) | Done |
| 7h | No overlaps: exit-secured single-track entry (deadlock fix), spread-out train icons/labels on the map; 3D wheels follow the real turnout paths, blocks end at clearance points, starter-signal departures | Done |
| 7d | Re-pin: move the corridor channel into the main channel now that upstream merged it (`b9f45cf`); evaluate the main channel from `d63dfc4`; consider upstream per-track routes and block signals (`9e0b7b5`) for the Corridor 3D | Next |
| 7e | Passengers demo hosted from the landing page (demo channel, `4595eab`); later: passengers inside RailOps stations | Done (first step) |
| 7c | Toronto – Brockville (Kingston Sub) once upstream has it; join to the Kitchener line at Union | Blocked upstream |
| 6d | Union scene on the upstream terminal layout (N = 6), platform asset, throat routes and No. 8 turnouts (diverging speed ASSUMED upstream; TransitOps may override) | Next (UR-06, UR-09 available upstream) |
| 6e | Adapter: cab-leading lab data for push-pull return runs, gradient as a function of chainage | Planned (UR-01, UR-02 available upstream) |
| 6f | Adapter: passenger payload mass from onboard counts; upstream track section for the placeholder sweep | Planned (UR-10, UR-04 available upstream) |
| 6c | Union build-out: six platform tracks, two approach leads, door-position markers, consist orientation kept through turnarounds | Done (placeholder layout); east approach, more tracks and same-track back-to-back sets not yet |

Updated after each milestone. Details: `docs/railops/`.

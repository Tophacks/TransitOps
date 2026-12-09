# Known limitations

- Not empirically validated against any real railway; no real VIA Rail timetable, track or ridership data is used.
- Corridor geometry is approximate and flat; no curves, grades, cant or turnout speed limits (UR-01, UR-03, UR-09).
- Block/signalling logic is simplified (UR-08); no interlocking, no cab signalling, no fleeting.
- Passenger load does not alter train mass (UR-10); passengers are a fluid count.
- Return runs use locomotive-leading data (UR-02).
- Stations and track in the 3D inspector are placeholder geometry (UR-04, UR-06).
- Only the VIA Venture consist exists; GO Transit, Ontario Northland and freight are placeholders (UR-11).
- Speed-up is CPU-limited in the browser (about 1300× real time headless for two trains; the UI shows the achieved rate and says when it is limited).
- The basemap needs network access to a public tile style; offline it falls back to a blank map.
- The Vercel deployment of the new routes has not been tested. Phase 7 (adopting newer upstream releases) has only the tooling, not a second evaluated version. Phase 8 optimisation and a public demo are not done.
- The TransitOps licence versus the CC BY-NC-SA vendored files is an open owner decision.
- Union Station: two sets coupled/standing back-to-back on one platform track are not modelled (each platform holds one set); throat conflicts are resolved by block reservation, not by a switch-level interlocking; platforms and throat are still placeholders (UR-06, UR-09; upstream layout now available, ROADMAP 6d). Doors are upstream. The vestibule behind an open door is a painted placeholder. In headless renders the open door leaf looks a little lighter than the body side; this was not investigated.
- Union has six platform tracks (the real station has more) and only a west approach; there is no through running to the east, and the two leads are not connected by crossovers.
- Timetables are hidden from the page for now (the user dispatches); the VIA timetable days and Toronto – Kitchener (with the Union Station scene) remain in the code and tests and open with `?scenario=`.
- No shadows in the 3D map view (drawn in the map's own GL context); labels in the map need the basemap font server.
- 3D in the map (Brockville – Ottawa): no doors, signals or level crossings are drawn; trains change tracks at stations and sidings on an approximate ramp, not along the turnouts; Brockville has placeholder platforms (no upstream model); trains leave the view when the engine retires them after their last stop.

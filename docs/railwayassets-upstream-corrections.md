# Proposed upstream corrections for RailwayAssets

RailwayAssets is read-only during TransitOps development. Corrections TransitOps applies downstream are listed here so they can be adopted upstream; until then TransitOps rebuilds the export with RailwayAssets' own, unmodified generator from corrected data (`frontend/scripts/railops-railnet-overlay.py`, corrections in `frontend/data/railnet-overlay/corrections.json`, output `frontend/public/railops/overlay/railnet/network.json`). The pinned vendored files stay byte-identical; the overlay build reproduces the pinned export exactly when no correction is applied.

Base: `Tophacks/RailwayAssets` branch `claude/integration-v0.2`, commit `2ff4ea9`, file `railnet/data/lines.json`.

## 1. Kitchener line (SAR) track configuration — Metrolinx infrastructure as built

| Change in `lines.json` | From | To | Evidence |
|---|---|---|---|
| `SAR.main_tracks` 0 – 26 km | 2 (assumed) | 3 (sourced) | Georgetown South: corridor expanded to three tracks Union – Bramalea, fourth track deferred (Wikipedia, Kitchener line); 26 km Toronto – Bramalea purchased by Metrolinx 2009 |
| `SAR.main_tracks` 26 – 47 km | part of 0 – 47 (2, assumed) | 2 (assumed, split out) | no source for the Halton Subdivision track count |
| `SAR.main_tracks` 47 – 290 km note | "assumed" | Georgetown – Kitchener single active track with passing tracks (sourced, Metrolinx) | Metrolinx |
| `stations[guelph].tracks`, `platforms` | 1 track, P1 | 2 tracks, P1 (north) + P2 (south) | Metrolinx: second platform at Guelph Central completed (May 2024) |
| `passing_places[breslau].status` | hypothetical | sourced | Metrolinx: 2.6 km passing track in Breslau completed |

## 2. Generator feature: per-passing-place loop length

`railnet/build.py` gives every passing place the constant `PASSING_LOOP`. Breslau's real passing track is 2.6 km. Proposed: an optional `loop_m` on a passing place, used as `Window.middle` (the overlay script does exactly this after `_windows()`).

## 3. Not proposed as existing (planned / under construction)

Acton GO passing track, eastward extension of the Breslau second track, a passing track at Guelph GO, the fourth track Union – Bramalea, Halton Subdivision expansion. Sources in `corrections.json` (`planned_not_modelled`). They belong in scenario data, not in the existing-infrastructure configuration.

## 4. Observed with the corrected export (downstream, not an upstream change)

The model's Kitchener station has one platform track (T1) and one other track (T2). In a busy-day stress run (GO every 2 h, VIA hourly Toronto – Sarnia) this is the tightest point west of Georgetown; the CN Guelph Subdivision west of Kitchener stays single track. If Kitchener GO has more platform tracks in reality, that would be a further sourced correction; none is applied without a source.

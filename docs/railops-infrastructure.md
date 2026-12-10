# RailOps — RailwayAssets infrastructure integration

Scope: RailOps only. RailwayAssets is read-only; nothing upstream is modified, replaced or re-modelled. Existing GRT TransitOps
code is untouched. The Ottawa scene (`/railops`) keeps its behaviour; the new loader is exercised by `/railops/infra`.

## Dependency pin

| | Repo | Branch | Commit |
|---|---|---|---|
| Before | `Tophacks/RailwayAssets` | `claude/v0.1-engineering-foundation` | `0266b5894430e4723836a1b229f4fefce3624642` |
| **Now** | `Tophacks/RailwayAssets` | `claude/integration-v0.2` | `b258e3cb2c3bebe11ed8450785aa632bfbc25c71` |

`frontend/scripts/railops-vendor.mjs sync <checkout>` copies an allow-list byte for byte into `frontend/public/railops/ra/` (212
files, 49.4 MB) and writes `MANIFEST.json` with sha256 per file; `npm run railops:verify` checks it. Re-pinning changed three
already-vendored files, all additively (positioning `doors_status`, Ottawa `station.best_fit`). New allow-lists: corridor
Fallowfield / Smiths Falls / Brockville / Ottawa CP data, 12 GTA stations (LOD1+2), 8 yards (LOD1+2), GO vehicles and consists, the
Union schematic and generic Union-style terminal, turnout no15/no20 models and `turnout_alignments.json`, the standard track
segment, platform GLBs, and `assets/manifest.json` (the central registry). LOD0 is not vendored for GTA stations, yards or GO stock (size).

## Loader (`frontend/lib/railops/infra/`)

| Module | Role |
|---|---|
| `registry.js` | `AssetRegistry` over upstream `manifest.json`: `get/list/files/availability/tier/glb/lodForDistance/surroundingsFor/consists`. Tier = visual axis only (approved, provisional, schematic, generated, unavailable) with an honesty label. |
| `frames.js` | Placement maths: station `gltf_matrix` (or additive `best_fit`), CP frame, nav frame (`cp_window` / `model`), turnout pose + conformance vs `turnout_alignments.json`, platform-face strips, consist alignment to a face. |
| `catalog.js` | What to load: corridor CPs, GTA stations, yards, consists; per-station feature inventory; Union throat routes derived from topology. |
| `loader.js` | `InfraLoader`: GLB cache, THREE.LOD ladders, instance tagging (every station part, bench, device, material is individually pickable), consist placement with doors variant, `resolveHit`. |
| `rigs.js` | `TurnoutRig` (switch position → GLB/procedural blades), `SignalRig` (aspect → lamp material), `EquipmentRig` (screens, speakers, device nodes), `faceOverlay`. |
| `gallery.js` | `InfraGallery`: 29 environments, `window.__infra` for tests. |

Placement conventions follow upstream `docs/INTERFACE.md`: world x east / y north, top of rail z=0, glTF (x, z, −y); turnout GLB
origin = point of switch, +X straight route, LH diverges left, RH is the mirror.

Two small backward-compatible hooks were added to existing RailOps modules: `Network(ott, RA, { approach })` and
`buildTrack(..., { cull })` (procedural trackwork removed where a real turnout GLB is placed). Defaults reproduce the old output.

## What is real and what is procedural

* **Turnouts**: upstream GLB used where it conforms to the declared alignment within 3 cm over 4–24 m. Fallowfield, Brockville, L0, L1,
  L2 and the Union throat conform (≤1.4 mm); Smiths Falls 0/4 and Ottawa 2/14 do not (the GLB has a straight through leg), so those
  keep procedural trackwork. The GLB has a single static pose: in reverse the `trk_switch_point` primitive is hidden and
  procedural tongues are drawn. Non-conforming switches are listed in the selection panel's limits.
* **Signals**: upstream mast/dwarf GLBs; aspect drives `sig_lamp_*` materials. Upstream defines block signals only (B01–B32,
  ≈3 km apart); station home/starter signals are TransitOps assumptions and labelled so.
* **Platforms / doors**: platform faces from upstream data; consists aligned to a face; door leaves/panels animated from the doors
  contract (1.0.0 / 1.1.0). GO cab car has no doors variant upstream (OI-I4) and is reported.
* **Equipment / boards / speakers**: upstream device nodes; screen content and announcements are rendered by RailOps.
* **Not available upstream, so not drawn**: elevators, stairs, ramps, pedestrian tunnels, shelters as models (nav-graph data and a
  spec spacing rule only), Brockville station model, 46 GTA stations' surroundings (OI-I3), Union terminal beyond the schematic
  (IN PROGRESS) and the generated generic terminal.
* **Visual review status**: only 13 upstream assets are FOUNDER APPROVED; the Ottawa corridor places the rev2 model, which is
  AWAITING VISUAL REVIEW (v1 is the approved one). Nothing is empirically validated; every environment shows its tier.
* Station best-fit reduces model-to-track residual (Ottawa ≈1.61 → <0.8 m; Smiths Falls 0.67 → 0.34 m); it is an option, off by default.

Full per-asset table: `docs/railops-asset-compatibility.md` (regenerate with `npm run railops:report`, `-- --check` to detect staleness).

## Coordination

* **Corridor agent**: needs upstream infrastructure for Brockville (station model/spec/nav), shelters, elevators/stairs/tunnels
  models, station home/starter signal definitions. RailOps consumes the corridor CP route files as-is.
* **Larger-network agent**: environment loading is `InfraGallery.show(id)`; `Network`'s `approach:false` and `buildTrack` `cull`
  are the two integration points. GTA stations get procedural straight tracks from nav track offsets until upstream track data exists.
* **Operational-control agent**: turnout and signal rigs expose `setSwitch(id, pos)` / `setAspect(id, aspect)`; the simulation
  remains authoritative.

## Verification

```bash
cd frontend
npm run railops:verify     # vendored bytes match the pin
npm run test:railops       # 26 tests (14 existing + 12 infrastructure)
npm run dev                # then, in another shell:
BASE_URL=http://localhost:3000 node e2e/verify-infra.mjs <outDir>      # 29 environments, selection, turnouts, doors, signals, equipment
BASE_URL=http://localhost:3000 node e2e/verify-railops.mjs <outDir>    # existing Ottawa checks
```

Results at this pin: unit tests 26 pass / 0 fail; `verify-infra` all checks pass (29 environments, 65 GLB requests, no 4xx, no
console errors). `verify-railops` passes A1–H2 and G1–G9, then times out at H3 (`Free camera` button click, line 212). This is
**pre-existing**: it reproduces identically with this branch's changes to `sim/network.js` and `view/env.js` stashed, and
`RailOps.tsx` is unchanged. It was not investigated further (existing e2e, out of scope), so checks after H3 have not run at this pin.

## Screenshots (headless SwiftShader renders from `verify-infra.mjs`)

| | |
|---|---|
| ![Fallowfield](media/railops-infra/cp_FF.png) | ![Ottawa](media/railops-infra/cp_OTT.png) |
| ![Union terminal with platform-face overlay](media/railops-infra/terminal_union.png) | ![Fallowfield turnout, reverse](media/railops-infra/FF_turnout_reverse.png) |
| ![Venture set with doors open at an island platform](media/railops-infra/FF_venture_doors_open.png) | |

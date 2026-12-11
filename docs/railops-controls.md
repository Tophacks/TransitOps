# RailOps controls, navigation and experience

Goal: a first-time visitor understands and operates the railway within about 30 seconds. The railway itself is the interface: click a train, right-click for what
you can ask it to do. Everything else is compact and retractable.

## Controls (one table: `lib/railops/view/controls.js`)

| Input | Action |
|---|---|
| Left click | select a train, car, platform, station, yard, signal or switch |
| Double click / double tap | focus the camera (follows a train) |
| Right click / press and hold (touch) | operations menu for what is under the pointer |
| Right-drag / two-finger drag | pan |
| Middle-drag, left-drag, one-finger drag | rotate |
| Scroll / pinch | zoom |
| `W A S D` (or arrows) | move the camera; `Q` / `E` lower / raise it |
| `F` | follow the selected train (again: stop) |
| `M` | network map |
| `Space` | pause / resume |
| `+` / `-` | faster / slower simulation |
| `Esc` | close a menu, then dialogs, then deselect |
| `H` | hide / show the interface |
| `R` | reset the camera if lost |
| `V` | next camera view |
| `G` | go to a station, yard or train |
| `?` | controls reference |

Keys are never intercepted while typing in a field (radio, searches, names), with Ctrl / Alt / Meta held, or from `contentEditable`/`role=textbox`.
The old manual-driving keys (`W/S` throttle, `Space/X` brake, `Z`) and the *Take control* / *Drive* panel were removed from operations mode: `W A S D` and
`Space` now mean camera and pause. Trains are driven only by the automatic train operation under the interlocking.

Pointer handling uses the **event timestamp**, not handling time, to tell a click from a long press, so a slow frame cannot turn a click into a hold.

## Camera (`view/regionview.js`)

* Views: free, overhead, platform (a fixed spot beside the track, the train passes), cab (driver's eye), cinematic. Changing view, following a train or resetting
  leaves an **offset that decays to nothing** (`_beginBlend`/`_reblend`), so the new pose is reached without a jump even while the subject moves.
* Collision: the camera is kept above the ground (`clampHeight`) and lifted over the roof of any car it would enter (`pushOutOfBox`). The cab view sits inside its own
  train on purpose. **Limitation:** station buildings are not part of the collision test (the camera can be placed inside a building or canopy).
* Camera movement is in real time and independent of the simulation speed. Following is rigid (exactly locked to the train's interpolated pose), which stays smooth at ×60.
* Changing location never touches the simulation (as before). `R` / *Reset* returns to the current location with a free camera and default field of view.

## Operations menu (`view/ctxmenu.js`)

Built from the live world. Trains: follow, inspect (why stopped, waiting for, next movement), movement authority and status, contact the crew (radio), hold / release
the departure, reassign service, request repositioning, request maintenance, request shunting, turn around, return to storage. Platforms / stations / yards: look at, contact the
station controller / yard operator, occupancy and reservations. Signals: aspect and authority, hold at danger / release. Switches: status, throw, inspect, tag out.
Every command goes through `world.command` (the unified command system) after `previewCommand`; a refused one is shown disabled **with the simulation's own reason**. Nothing
bypasses the interlocking or movement authority: `Throw` is refused while a route is locked, a signal can only be held at danger, never forced clear.

## Network map (`app/railops/NetMap.tsx`, `network/mapdata.js`)

Every marker is read from simulation state each refresh: train positions projected on the Ottawa – Sarnia line, occupied stretches (train length), stations and yards with
**waiting-train counts** (amber / red outline), predicted conflicts (`world.tms.forecast`), and the selected train's **remaining journey** from `stopsAhead`. Search (trains,
stations, yards), operator filter (VIA / GO) and service filter. Click a train (follow) or place (go), or anywhere on the line to move the camera there. Pan / zoom / fit.
**Limitation:** the map is one polyline (the main axis); sidings, yard tracks and the second main are not drawn, trains in yards project to the nearest point of the line.

## Speed (`region/runtime.js`)

Speeds 1, 2, 4, 8, 16, 32, 60×. A speed is the **same fixed 0.1 s physics step run more often per frame**; rendering and simulation advance are separate (the frame loop
asks the runtime for time, which is time-boxed to 8 ms per frame). Validated by `tests/railops/speed.test.mjs`: after the same simulated time, every speed (and 30 / 60 / 144 fps
frame pacing) gives the identical train state digest, event count, statistics and fleet audit; two hours at ×60 on the congestion scenario have no safety violations. A speed limiter
lowers the offered maximum (and the running speed) when the device cannot sustain it for several seconds and raises it again after a minute of headroom; it never runs inaccurately.
Pausing stops simulated time only.

## Scenarios and checkpoints (`network/presets.js`, `network/session.js`)

Eight ready-to-play starting conditions: normal morning, GO rush hour, Kitchener expansion, Union congestion, Willowbrook assembly and dispatch, VIA fleet shortage and
double- vs single-track Ottawa – Smiths Falls. Each is a **clock + service plan + infrastructure variant** applied through the same `applyLines` the Lines panel uses, and is labelled
*Follows published service (simplified)* or *Hypothetical: not a real service*; a hypothetical scenario also shows a badge while it runs. The single-track variant is the sourced
configuration; the double-track one is the project's intentional upgrade.

A **checkpoint** stores the preset, the seed, an action journal (plan changes, queued commands and cancellations, departure holds, radio answers) and the clock, plus a digest of
the live trains. It never stores positions. Restoring rebuilds the world, replays the journal at the recorded times and runs the ordinary physics to the checkpoint clock; the digest must
match or the restore is **refused and the running simulation is untouched**. A hand-edited file can therefore not place or move anything. Checkpoints can be kept in the browser, downloaded,
or shared as a link (small ones) / file. **Limitation:** signal, switch, door and equipment actions are not journaled, so a checkpoint taken after them fails verification instead of
restoring a different state.

## First-time experience

Welcome card (tour / pick a scenario / just explore, remembered), a seven-step skippable tour whose steps complete when the thing is actually done (look around, select, follow, open the menu,
change a service, radio an operator, assemble a train), the `?` reference, and plain-language train status (`network/explain.js`): why a train is stopped, what it is waiting for, what happens next.

## Cinematic and capture

Hidden interface, automatic shots (chase, trackside, station / yard orbit, aerial) with glides between them and trains pinned at full detail, field of view, lighting
(day / follows the simulation clock / dusk / night), PNG screenshot, WebM recording of the canvas (`MediaRecorder`). Any pointer input or movement key returns control. **Limitation:** night
lighting dims the sun and sky and tints fog; trains and buildings have no lamps or lit windows.

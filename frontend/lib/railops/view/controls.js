// The one input vocabulary of RailOps: which key does what, where keys must be ignored, and the pure helpers the camera uses.
// Pure functions only (no DOM, no three.js) so the rules are unit-tested and the controls reference is generated from the same table.

/** Mouse / touch bindings, shown in the controls reference. */
export const POINTER_HELP = [
  ["Left click", "Select a train, car, platform, signal or switch"],
  ["Double click / double tap", "Focus the camera on it"],
  ["Right click / press and hold", "Open the operations menu for what is under the cursor"],
  ["Right-drag / two-finger drag", "Pan"],
  ["Middle-drag / left-drag / one-finger drag", "Rotate"],
  ["Scroll / pinch", "Zoom"],
];
/** Keyboard bindings: [display keys, action id, description]. `code` is KeyboardEvent.code (layout independent) or the key for symbols. */
export const KEYS = [
  { keys: "W A S D", action: "move", hold: true, codes: ["KeyW", "KeyA", "KeyS", "KeyD"], text: "Move the camera" },
  { keys: "Q / E", action: "vertical", hold: true, codes: ["KeyQ", "KeyE"], text: "Lower / raise the camera" },
  { keys: "F", action: "follow", codes: ["KeyF"], text: "Follow the selected train (again to stop)" },
  { keys: "M", action: "map", codes: ["KeyM"], text: "Show or hide the network map" },
  { keys: "Space", action: "pause", codes: ["Space"], text: "Pause or resume the simulation" },
  { keys: "+ / −", action: "speed", chars: ["+", "=", "-", "_"], codes: ["NumpadAdd", "NumpadSubtract"], text: "Faster / slower simulation" },
  { keys: "Esc", action: "escape", codes: ["Escape"], text: "Deselect, or close a menu" },
  { keys: "H", action: "hide", codes: ["KeyH"], text: "Hide or show the interface" },
  { keys: "R", action: "reset", codes: ["KeyR"], text: "Reset the camera if you are lost" },
  { keys: "V", action: "view", codes: ["KeyV"], text: "Next camera view (free, overhead, platform, cab, cinematic)" },
  { keys: "G", action: "goto", codes: ["KeyG"], text: "Go to a station, yard or train" },
  { keys: "? ", action: "help", chars: ["?"], text: "Show this reference" },
];
export const CAMERA_VIEWS = ["free", "overhead", "platform", "cab", "cinematic"];
export const VIEW_LABEL = { free: "Free", overhead: "Overhead", platform: "Platform", cab: "Cab", cinematic: "Cinematic" };

/** True where typing must never trigger a shortcut: form fields, editable content, the radio panel's inputs. */
export function isTypingTarget(el) {
  if (!el || typeof el !== "object") return false;
  const tag = String(el.tagName ?? "").toUpperCase();
  if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return true;
  if (el.isContentEditable) return true;
  const role = el.getAttribute?.("role"); return role === "textbox" || role === "combobox" || role === "searchbox" || role === "slider";
}

/** The action a key event asks for, or null. Modified keys (Ctrl/Alt/Meta) belong to the browser; typing fields are never intercepted;
 *  `held` keys (WASD/QE) are reported as { action:"move" } and tracked by the caller. */
export function actionFor(e) {
  if (!e || e.ctrlKey || e.metaKey || e.altKey || isTypingTarget(e.target)) return null;
  const tag = String(e.target?.tagName ?? "").toUpperCase();
  if (e.code === "Space" && (tag === "BUTTON" || tag === "A" || tag === "SUMMARY" || e.target?.getAttribute?.("role") === "button")) return null;   // Space activates a focused control (keyboard users); pointer clicks blur buttons so Space pauses again
  for (const k of KEYS) if (k.codes?.includes(e.code) || k.chars?.includes(e.key)) {
    if (k.action === "speed") return { action: "speed", dir: e.key === "-" || e.key === "_" || e.code === "NumpadSubtract" ? -1 : 1 };
    return { action: k.action, hold: !!k.hold, code: e.code };
  }
  return null;
}

/** Camera motion for the held keys: { forward, right, up } in -1..0..1. */
export function moveVector(held) {
  const h = (c) => (held.has(c) ? 1 : 0);
  return { forward: h("KeyW") - h("KeyS"), right: h("KeyD") - h("KeyA"), up: h("KeyE") - h("KeyQ") };
}
/** Camera speed (m/s) from its height above the ground: slow near the ground, fast from altitude. Independent of the simulation speed on purpose. */
export const moveSpeed = (height) => Math.max(8, Math.min(900, height * 1.1 + 8));

/** Keep the camera out of the ground. Returns the corrected height. */
export const clampHeight = (y, ground = -0.62, clearance = 1.4) => Math.max(y, ground + clearance);

/** Push a camera position out of a car-shaped box (car frame: x along the car, z across, y up). Returns the corrected local position
 *  (lifted over the roof when the point is inside the box expanded by `pad`) or the same point. */
export function pushOutOfBox(local, half, pad = 1.2) {
  const hx = half.x + pad, hz = half.z + pad, hy = half.y + pad;
  if (Math.abs(local.x) < hx && Math.abs(local.z) < hz && local.y < hy && local.y > -pad) return { x: local.x, y: hy, z: local.z, moved: true };
  return { ...local, moved: false };
}

/** Sun, sky and fog for an hour of the day (0-24). Piecewise smooth; used by cinematic mode and the day/night control. */
export function lightingFor(hour) {
  const h = ((hour % 24) + 24) % 24, sunElev = Math.sin(((h - 6) / 12) * Math.PI), up = Math.max(0, sunElev);          // sunrise 06:00, sunset 18:00
  const dusk = Math.max(0, 1 - Math.abs(sunElev) * 4) * (sunElev > -0.3 ? 1 : 0), night = Math.min(1, Math.max(0, (-sunElev + 0.05) * 3));
  const mix = (a, b, k) => a.map((v, i) => v + (b[i] - v) * k);
  const day = { sky: [[95, 143, 198], [185, 199, 212], [201, 204, 196]], fog: [185, 199, 212], sun: [255, 241, 220] };
  const dsk = { sky: [[70, 70, 120], [235, 150, 100], [120, 100, 90]], fog: [200, 140, 110], sun: [255, 170, 110] };
  const nit = { sky: [[6, 10, 28], [14, 20, 40], [10, 14, 24]], fog: [12, 18, 32], sun: [120, 150, 220] };
  const tint = (key) => { const d = Array.isArray(day[key][0]) ? day[key].map((c, i) => mix(mix(c, dsk[key][i], dusk), nit[key][i], night)) : mix(mix(day[key], dsk[key], dusk), nit[key], night); return d; };
  return {
    hour: h, elevation: sunElev, sunIntensity: 0.06 + 2.34 * Math.pow(up, 0.6) * (1 - night), hemi: 0.12 + 0.43 * (1 - night), env: 0.1 + 0.45 * (1 - night), exposure: 1.05 + 0.2 * night,
    sunColor: tint("sun"), skyTop: tint("sky")[0], skyMid: tint("sky")[1], skyLow: tint("sky")[2], fog: tint("fog"), night, dusk, lamps: night > 0.35,
    sunDir: [0.55, Math.max(0.12, sunElev) * 1.4 + 0.05, 0.4],
  };
}
/** Hour of day for a world clock t (seconds since 04:00). */
export const hourOfWorld = (t) => (4 + (t ?? 0) / 3600) % 24;

/** A cinematic shot list for the current state: pure description, executed by the view. `trains` = [{ id, kmh, pax }], `places` = [{ id, kind, name }]. */
export function planShots({ trains = [], places = [], focus = null, seed = 1 } = {}) {
  const moving = trains.filter((t) => t.kmh > 20).sort((a, b) => b.pax - a.pax || b.kmh - a.kmh), hubs = places.filter((p) => ["station", "hub"].includes(p.kind)), yards = places.filter((p) => p.kind === "yard");
  const pick = (a, i) => (a.length ? a[(i + seed) % a.length] : null), shots = [];
  const t0 = pick(moving, 0), t1 = pick(moving, 1) ?? t0, st = focus && places.find((p) => p.id === focus) || pick(hubs, 0), yd = pick(yards, 0);
  if (t0) shots.push({ kind: "chase", train: t0.id, dur: 16 }, { kind: "trackside", train: t0.id, dur: 12 });
  if (st) shots.push({ kind: "orbit", place: st.id, dur: 14 });
  if (t1) shots.push({ kind: "aerial", train: t1.id, dur: 14 });
  if (yd) shots.push({ kind: "orbit", place: yd.id, dur: 12, low: true });
  return shots.length ? shots : [{ kind: "orbit", place: hubs[0]?.id ?? null, dur: 12 }];
}
/** Speed ladder helper for the UI: the steps, which one is current and which are refused. */
export function speedSteps(speeds, current, max) { return speeds.map((s) => ({ speed: s, current: s === current, disabled: s > max })); }

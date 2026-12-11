import test from "node:test";
import assert from "node:assert/strict";
import { actionFor, isTypingTarget, moveVector, clampHeight, pushOutOfBox, lightingFor, planShots, speedSteps, KEYS, hourOfWorld } from "../../lib/railops/view/controls.js";

const ev = (code, o = {}) => ({ code, key: o.key ?? code.replace("Key", "").toLowerCase(), target: o.target ?? { tagName: "DIV" }, ...o });
test("each documented key maps to its action", () => {
  const want = { KeyF: "follow", KeyM: "map", Space: "pause", Escape: "escape", KeyH: "hide", KeyR: "reset", KeyV: "view", KeyW: "move", KeyQ: "vertical", KeyE: "vertical" };
  for (const [code, a] of Object.entries(want)) assert.equal(actionFor(ev(code))?.action, a, code);
  assert.deepEqual(actionFor(ev("Equal", { key: "+" })), { action: "speed", dir: 1 });
  assert.deepEqual(actionFor(ev("Minus", { key: "-" })), { action: "speed", dir: -1 });
  assert.equal(actionFor(ev("Slash", { key: "?" }))?.action, "help");
});
test("legacy manual-driving keys are gone from operations mode", () => {
  for (const code of ["KeyX", "KeyZ", "KeyT"]) assert.equal(actionFor(ev(code)), null, code);
  assert.ok(!KEYS.some((k) => /drive|throttle|brake/i.test(k.text)));
});
test("shortcuts never fire while typing (radio messages, search fields) or with browser modifiers", () => {
  for (const tag of ["INPUT", "TEXTAREA", "SELECT"]) assert.equal(actionFor(ev("KeyW", { target: { tagName: tag } })), null);
  assert.equal(actionFor(ev("Space", { target: { tagName: "DIV", isContentEditable: true } })), null);
  assert.equal(actionFor(ev("KeyF", { target: { tagName: "DIV", getAttribute: () => "textbox" } })), null);
  assert.equal(actionFor(ev("KeyR", { ctrlKey: true })), null); assert.equal(actionFor(ev("KeyH", { metaKey: true })), null); assert.equal(actionFor(ev("KeyM", { altKey: true })), null);
  assert.equal(isTypingTarget(null), false);
});
test("Space on a focused button activates the button, not the pause shortcut; other keys still work from a button", () => {
  assert.equal(actionFor(ev("Space", { target: { tagName: "BUTTON" } })), null);
  assert.equal(actionFor(ev("KeyF", { target: { tagName: "BUTTON" } }))?.action, "follow");
});
test("held movement keys combine, opposite keys cancel", () => {
  assert.deepEqual(moveVector(new Set(["KeyW", "KeyD"])), { forward: 1, right: 1, up: 0 });
  assert.deepEqual(moveVector(new Set(["KeyW", "KeyS", "KeyE"])), { forward: 0, right: 0, up: 1 });
});
test("camera never goes under the ground or inside a car", () => {
  assert.ok(clampHeight(-5) >= 0.7); assert.equal(clampHeight(30), 30);
  const half = { x: 12, y: 2.4, z: 1.7 };
  assert.equal(pushOutOfBox({ x: 3, y: 1, z: 0.5 }, half).moved, true); assert.ok(pushOutOfBox({ x: 3, y: 1, z: 0.5 }, half).y > 2.4);
  assert.equal(pushOutOfBox({ x: 30, y: 1, z: 0.5 }, half).moved, false); assert.equal(pushOutOfBox({ x: 3, y: 9, z: 0.5 }, half).moved, false);
});
test("lighting is brighter at noon than at night and varies smoothly", () => {
  const n = lightingFor(12), m = lightingFor(0); assert.ok(n.sunIntensity > 1.5); assert.ok(m.sunIntensity < 0.2); assert.ok(m.night > 0.9 && n.night < 0.1);
  let prev = lightingFor(0).sunIntensity; for (let h = 0.25; h <= 24; h += 0.25) { const c = lightingFor(h).sunIntensity; assert.ok(Math.abs(c - prev) < 0.5, `jump at ${h}`); prev = c; }
  assert.equal(hourOfWorld(0), 4); assert.equal(Math.round(hourOfWorld(7200)), 6);
});
test("a cinematic plan always has shots, with and without moving trains", () => {
  assert.ok(planShots({}).length >= 1);
  const s = planShots({ trains: [{ id: "a", kmh: 80, pax: 40 }, { id: "b", kmh: 30, pax: 10 }], places: [{ id: "OTT", kind: "station" }, { id: "Y", kind: "yard" }], focus: "OTT" });
  assert.deepEqual([...new Set(s.map((x) => x.kind))].sort(), ["aerial", "chase", "orbit", "trackside"]);
});
test("speed steps mark the current speed and the refused ones", () => {
  const r = speedSteps([1, 2, 4], 2, 2); assert.deepEqual(r.map((x) => [x.current, x.disabled]), [[false, false], [true, false], [false, true]]);
});

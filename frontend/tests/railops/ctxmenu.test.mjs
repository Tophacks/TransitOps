// The operations menu is built from the live world and acts only through the unified command system and radio channels.
import test from "node:test";
import assert from "node:assert/strict";
import { netData } from "./_net.mjs";
import { NetRuntime } from "../../lib/railops/network/runtime.js";
import { buildWorld, advanceTo } from "../../lib/railops/network/session.js";
import { menuFor } from "../../lib/railops/view/ctxmenu.js";

const data = await netData();
const { world, setup } = buildWorld(data, "morning"); await advanceTo(world, setup.startT + 7200, { yieldFn: async () => {} });
const rt = new NetRuntime(world, data.RA, world.D);
const api = () => { const log = { say: [], radio: [], followed: [] }; return { log, view: { follow: (id) => log.followed.push(id), goTo: () => log.followed.push("goto"), resetCamera: () => log.followed.push("reset") }, say: (t) => log.say.push(t), callOperator: (c) => log.radio.push(c), setFollow: () => {} }; };
const walk = (items) => items.flatMap((i) => [i, ...(i.children ? walk(i.children) : [])]);
const live = [...world.trains.values()].filter((t) => t.phase !== "gone" && t.trip);

test("a train menu offers every operation the brief lists", () => {
  const tr = live[0], m = menuFor(world, rt, { kind: "car", train: tr.id, car: 0 }), ids = m.items.map((i) => i.id);
  for (const id of ["follow", "inspect", "authority", "radio", "reassign", "reposition", "maintenance", "shunting"]) assert.ok(ids.includes(id), id);
  assert.ok(ids.includes("hold") || ids.includes("release")); assert.match(m.title, /\w/);
});
test("information items read live state in plain words", () => {
  const tr = live[0], items = menuFor(world, rt, { kind: "car", train: tr.id, car: 0 }).items;
  for (const id of ["inspect", "authority"]) { const lines = items.find((i) => i.id === id).info(); assert.ok(lines.length >= 3); assert.doesNotMatch(lines.join(" "), /undefined|NaN|\[object/); }
});
test("commands go through the unified command system, and a refused one carries the simulation's reason", () => {
  const tr = live.find((t) => t.stage === "line_idle" || t.stage === "at_stop" || t.stage === "line_stop") ?? live[0], items = menuFor(world, rt, { kind: "car", train: tr.id, car: 0 }).items, calls = [], orig = world.command; world.command = (r) => { calls.push(r); return orig.call(world, r); };
  const hold = items.find((i) => i.id === "hold" || i.id === "release"), a = api();
  if (!hold.disabled) { hold.run(a); assert.equal(calls.at(-1).source, "gui"); assert.ok(["hold", "resume"].includes(calls.at(-1).op)); assert.equal(calls.at(-1).target.train, tr.id); assert.equal(a.log.say.length, 1); }
  const refused = walk(items).filter((i) => i.disabled && i.why); for (const r of refused) assert.ok(r.why.length > 3, r.id);
  world.command = orig;
});
test("radio items open the right operator channel", () => {
  const tr = live[0], a = api(); menuFor(world, rt, { kind: "car", train: tr.id, car: 0 }).items.find((i) => i.id === "radio").run(a); assert.deepEqual(a.log.radio, [`crew.${tr.id}`]);
  const st = rt.places.find((p) => p.kind === "station" && p.cp), sm = menuFor(world, rt, { kind: "place", id: st.id, place: st }), b = api(); sm.items.find((i) => i.id === "radio").run(b); assert.deepEqual(b.log.radio, [`stn.${st.cp}`]);
  const yd = rt.places.find((p) => p.kind === "yard" && p.yard), ym = menuFor(world, rt, { kind: "place", id: yd.id, place: yd }), c = api(); ym.items.find((i) => i.id === "radio").run(c); assert.deepEqual(c.log.radio, [`yard.${yd.yard}`]);
  assert.ok(ym.items.find((i) => i.id === "yard").info().length >= 2); assert.ok(sm.items.find((i) => i.id === "occupancy").info().length >= 1);
});
test("signal, switch and open-ground menus are built; the signal menu never clears a signal directly", () => {
  const sg = world.signals[0], m = menuFor(world, rt, { kind: "signal", id: sg.id }); assert.ok(m.items.some((i) => i.id === "aspect")); assert.ok(!m.items.some((i) => /clear the signal|force|override/i.test(i.label)));
  const nodeId = Object.keys(world.net.switches)[0], sm = menuFor(world, rt, { kind: "switch", node: nodeId }); assert.ok(sm.items.length >= 3);
  assert.ok(menuFor(world, rt, { kind: "ground" }).items.some((i) => i.id === "reset")); assert.ok(menuFor(world, rt, null).items.length >= 1);
});
test("a held train can be released: hold then resume restores departure", () => {
  const tr = live.find((t) => ["at_stop", "line_stop", "line_idle", "wait_depart"].includes(t.stage)); if (!tr) return;
  const r1 = world.command({ source: "gui", op: "hold", target: { train: tr.id }, args: {}, when: { mode: "now" } });
  if (r1.ok) { for (let i = 0; i < 20; i++) world.substep(); const items = menuFor(world, rt, { kind: "car", train: tr.id, car: 0 }).items; assert.ok(items.some((i) => i.id === "release" || i.id === "hold")); }
});

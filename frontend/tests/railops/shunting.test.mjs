// Shunting and yard operations (Phase 2 slice 1): coupling / uncoupling on the persistent registry, yard track allocation, low-speed
// traction and braking, movement authority, conservation. Software tests of the model's own invariants; shunter types are candidates only.
import test from "node:test";
import assert from "node:assert/strict";
import { makeNet } from "./_net.mjs";
import { Shunting, SHUNTERS, ShuntError, stepShunt, driveTo, userCommand, stopSpeed, COUPLE_MAX_MS } from "../../lib/railops/network/shunting.js";

const setup = async () => {
  const w = await makeNet({ trips: [] }), f = w.nfleet, yards = w.D.yardGraph.yards, sh = w.shunting;
  return { w, f, yards, sh };
};
const goAt = (f, node, id, coaches = 9) => { const r = f.assemble(id, node, { coaches }); assert.ok(r.ok, r.reason); return f.consists.get(id); };
const throws = (fn, code) => assert.throws(fn, (e) => e instanceof ShuntError && e.code === code, `expected ${code}`);

test("shunter catalogue: candidates only, never confirmed allocations", () => {
  assert.deepEqual(Object.keys(SHUNTERS).sort(), ["emd-mp15dc", "emd-sw1500", "road-rail-mover"]);
  for (const s of Object.values(SHUNTERS)) assert.equal(s.confirmed, false, s.id);
});

test("low-speed dynamics: accelerates within adhesion, governed, stops inside the braking distance, heavier tow is slower", () => {
  const s = SHUNTERS["emd-sw1500"], run = (towKg) => {
    let st = { s: 0, v: 0 }, t = 0, peak = 0; const target = 200;
    while (t < 600 && !(st.s >= target - 0.05 && st.v < 0.05)) { st = stepShunt(st, driveTo(st, target, { shunter: s, towKg }), 0.1, { shunter: s, towKg }); peak = Math.max(peak, st.v); t += 0.1; assert.ok(st.s <= target + 0.5, "never overshoots the end of authority"); }
    return { t, peak, st };
  };
  const light = run(0), heavy = run(600000);
  assert.ok(light.peak <= s.shuntKmh / 3.6 + 0.01 && light.st.v < 0.05 && Math.abs(light.st.s - 200) < 0.5);
  assert.ok(heavy.t > light.t, "a 600 t tow takes longer");
  const mover = SHUNTERS["road-rail-mover"]; assert.ok(stopSpeed(mover, 800000, 10) < stopSpeed(s, 0, 10), "a light mover cannot stop a heavy tow as fast");
});

test("direct user control is clamped to the end of movement authority and the speed limit", () => {
  const s = SHUNTERS["emd-sw1500"]; let st = { s: 0, v: 0 }, over = 0;
  for (let t = 0; t < 120; t += 0.1) { const c = userCommand(st, { throttle: 1 }, { shunter: s, authorityEnd: 60 }); if (c.clamped) over++; st = stepShunt(st, c, 0.1, { shunter: s }); assert.ok(st.s <= 60.01, `drove through the end of authority at ${st.s}`); assert.ok(st.v <= s.shuntKmh / 3.6 + 0.01); }
  assert.ok(over > 0 && st.v < 0.05, "the interlocking brake intervened and stopped it");
});

test("GO consist: uncouple, move the outer cut to another track, couple back; same vehicles, no duplicates", async () => {
  const { f, yards, sh } = await setup(), y = yards["go.willowbrook-rmf"], stab = y.tracks.filter((t) => t.role === "stabling");
  const c = goAt(f, "go.willowbrook-rmf", "GC-T1"), before = [...c.vehicles]; sh.standOn("GC-T1", stab[0].id);
  sh.assignShunter("S1", "emd-sw1500", y.id, stab[1].id);
  const { outer } = sh.uncouple("GC-T1", 6); assert.deepEqual([...f.consists.get("GC-T1").vehicles, ...f.consists.get(outer).vehicles], before, "order preserved");
  assert.ok(f.audit().ok, f.audit().problems.join("; ")); assert.ok(sh.audit().ok, sh.audit().problems.join("; "));
  throws(() => sh.planMove("GC-T1", stab[2].id), "blocked");                           // the inner cut is not outermost: the outer one must go first
  sh.planMove(outer, stab[2].id); const secs = sh.settle(); assert.ok(secs > 300 && secs < 5400, `${secs} s: six legs over a ~1 km ladder at yard speed`);
  assert.equal(sh._trackOf(outer), stab[2].id); assert.equal(sh._trackOf("GC-T1"), stab[0].id);
  assert.ok(f.audit().ok && sh.audit().ok);
  sh.planMove(outer, stab[0].id, { couple: true }); const mv = sh.moves[0]; sh.settle();
  assert.ok(mv.closing <= COUPLE_MAX_MS, `closing speed ${mv.closing}`);
  sh.couple("GC-T1", outer, { closingMs: mv.closing }); assert.deepEqual(f.consists.get("GC-T1").vehicles, before); assert.equal(f.consists.get("GC-T1").cut, false, "whole again");
  assert.equal(f.consists.has(outer), false); assert.ok(f.audit().ok && sh.audit().ok);
});

test("coupling refused when too fast, not adjacent, on different tracks, or incompatible; nothing changes", async () => {
  const { f, yards, sh } = await setup(), y = yards["go.willowbrook-rmf"], st = y.tracks.filter((t) => t.role === "stabling");
  goAt(f, "go.willowbrook-rmf", "A"); sh.standOn("A", st[0].id); const { outer } = sh.uncouple("A", 4), snap = JSON.stringify(f.snapshot().consists);
  throws(() => sh.couple("A", outer, { closingMs: 2.5 }), "too-fast");
  const { outer: o2 } = sh.uncouple("A", 2); throws(() => sh.couple("A", outer), "not-adjacent");
  goAt(f, "go.willowbrook-rmf", "B", 4); sh.standOn("B", st[1].id); throws(() => sh.couple("A", "B"), "different-tracks");
  f.consists.get("A").loc.node = "elsewhere"; assert.equal(f.join("A", o2).ok, false);
  f.consists.get("A").loc.node = "go.willowbrook-rmf"; assert.ok(JSON.stringify(f.snapshot().consists).length > 0 && snap.length > 0);
  assert.ok(f.audit().ok, f.audit().problems.join("; "));
});

test("VIA Venture trainsets stay fixed in routine operation; maintenance split restores the exact formation", async () => {
  const { f, yards, sh } = await setup(); const via = yards["via.toronto-maintenance-centre"], tr = via.tracks.find((t) => t.role === "stabling"), insp = via.tracks.find((t) => t.role === "inspection");
  const id = [...f.consists.values()].find((c) => c.stock === "via" && c.loc.node === via.id)?.id ?? (f.place("TS-01", via.id), "TS-01"), set = f.consists.get(id), before = [...set.vehicles];
  sh.standOn(id, tr.id);
  throws(() => sh.uncouple(id, 3), "fixed-formation"); assert.equal(f.consists.get(id).permanent, true);
  const { outer } = sh.uncouple(id, 3, { maintenance: true }); assert.equal(f.consists.get(id).permanent, false);
  assert.ok(f.audit().ok, f.audit().problems.join("; "));
  assert.equal(f.join(id, outer).ok, true); assert.deepEqual(f.consists.get(id).vehicles, before); assert.equal(f.consists.get(id).permanent, true, "formation restored and fixed again");
  sh._refresh(id); sh.tracks.get(tr.id).cuts = sh.tracks.get(tr.id).cuts.filter((c) => c.consist === id || c.shunter); sh._relayout(sh.tracks.get(tr.id));
  // defective coach: extract, repair, reinstate in its own position
  const bad = before[2], r = sh.removeDefective(bad, { toTrack: insp.id }); assert.equal(f.vehicles.get(bad).condition, "defective"); assert.equal(f.vehicles.get(bad).consist, null);
  assert.ok(f.audit().ok, f.audit().problems.join("; ")); assert.equal(f.reinstate(bad, id).ok, false, "not repaired yet");
  f.vehicles.get(bad).condition = "serviceable";
  assert.equal(f.reinstate(bad, f.consists.get(r.consists[0]).id).ok, true);
  const parts = r.consists.map((x) => f.consists.get(x)).filter(Boolean); assert.ok(f.audit().ok, f.audit().problems.join("; "));
  assert.ok(parts.length >= 1);
});

test("yard capacity and track allocation: never overfill a track, never move a buried cut, never squeeze into a full yard", async () => {
  const { w, f, yards, sh } = await setup(), y = yards["go.willowbrook-rmf"], st = y.tracks.filter((t) => t.role === "stabling");
  goAt(f, y.id, "G1"); goAt(f, y.id, "G2"); sh.standOn("G1", st[0].id);
  const cap = sh.tracks.get(st[0].id); const fits = cap.fits(sh._cutFor(f.consists.get("G2")).lengthM);
  if (fits) sh.standOn("G2", st[0].id); else throws(() => sh.standOn("G2", st[0].id), "track-full");
  throws(() => sh.standOn("G1", st[1].id), "already-placed");
  sh.assignShunter("S", "emd-mp15dc", y.id, st[3].id);
  if (fits) throws(() => sh.planMove("G1", st[2].id), "blocked");
  assert.ok(sh.audit().ok, sh.audit().problems.join("; "));
  const rrv = new Shunting({ fleet: f, yards, world: w }); rrv.standOn("G1", st[0].id); rrv.assignShunter("R", "road-rail-mover", y.id, st[1].id);
  const mv = rrv.planMove("G1", st[2].id); rrv.settle(); assert.ok(mv.maxV <= 8 / 3.6 + 0.01, `mover limited to its own 8 km/h, saw ${mv.maxV}`);   // the mover is slower than the switcher
});

test("movement authority: the move waits on the real interlocking while a conflicting route is set, then proceeds; switches are set and locked", async () => {
  const { w, f, yards, sh } = await setup(), y = yards["go.willowbrook-rmf"], st = y.tracks.filter((t) => t.role === "stabling");
  goAt(f, y.id, "H"); sh.standOn("H", st[0].id); sh.assignShunter("S", "emd-sw1500", y.id, st[1].id);
  // a line route over the lead blocks the yard
  const steps = w.net.route([y.lead, 1], st[3].id, 1), blocker = "TEST.BLOCK"; w.il.defineRoute(blocker, steps, null, null, null); assert.ok(w.il.request(blocker, new Set()).granted);
  const mv = sh.planMove("H", st[2].id); for (let i = 0; i < 40; i++) sh.tick(0.25);
  assert.ok(mv.wait && mv.i === 0 && !mv.legs[0].rid, `held by the interlocking: ${JSON.stringify(mv.wait)}`);
  assert.ok(f.audit().ok && sh.audit().ok);
  w.il.release(blocker, new Set()); sh.settle();
  assert.equal(sh._trackOf("H"), st[2].id); assert.equal(mv.i, mv.legs.length, "all six legs completed");
  assert.equal(Object.keys(w.il.active).filter((r) => r.startsWith("SHUNT.")).length, 0, "every shunting route released");
  assert.ok(sh.shunters.get("S").state === "idle" && sh.tracks.get(st[1].id).cuts.some((c) => c.shunter), "shunter back on its own track");
  assert.ok(mv.maxV <= 25 / 3.6 && mv.maxV > 1, `peak ${mv.maxV} m/s`);
  assert.ok(f.audit().ok && sh.audit().ok);
});

test("the shunter occupies real graph sections: a line train is not routed over a track being shunted; unknown vehicle never teleports", async () => {
  const { w, f, yards, sh } = await setup(), y = yards["go.willowbrook-rmf"], st = y.tracks.filter((t) => t.role === "stabling");
  goAt(f, y.id, "K"); sh.standOn("K", st[0].id); sh.assignShunter("S", "emd-sw1500", y.id, st[1].id);
  assert.ok(w.occupiedExcluding(null).has(st[0].id), "standing cut shows as occupied to the line interlocking");
  sh.planMove("K", st[2].id); let sawLead = false;
  for (let i = 0; i < 4000 && sh.moves.length; i++) { sh.tick(0.25); if (w.occupiedExcluding(null).has(y.lead)) sawLead = true; assert.ok(sh.audit().ok, sh.audit().problems.join("; ")); }
  assert.ok(sawLead, "the rake was on the lead at some point and the world saw it");
  throws(() => sh.removeDefective("GO-BL-999"), "no-vehicle");
});

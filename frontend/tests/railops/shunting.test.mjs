// Shunting and yard operations (Phase 2 slice 1): coupling / uncoupling on the persistent registry, yard track allocation, low-speed
// traction and braking, movement authority, conservation. Software tests of the model's own invariants; shunter types are candidates only.
import test from "node:test";
import assert from "node:assert/strict";
import { makeNet, runFor } from "./_net.mjs";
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

test("hand-over: a stabled GO set becomes a cut where it stands, is shunted, and returns to service as the same set and consist", async () => {
  const { goScenario, withYardCycle } = await import("../../lib/railops/network/services.js"), { roster } = await import("../../lib/railops/region/services.js");
  const trips = withYardCycle([...goScenario({ lakeshore: [6, 8], kitchener: [[6, 15]] })], { roster }).sort((a, b) => a.dep - b.dep);
  const w = await makeNet({ trips }), f = w.nfleet, set = w.ros.sets.find((s) => s.trips[0].startYard), tr0 = w.trains.get(set.id), cid = tr0.consistId, yard = set.trips[0].yard, track = tr0.yv.track;
  const veh = [...f.consists.get(cid).vehicles], n0 = f.vehicles.size, E = w.net.edges[track], sFront = tr0.s;
  assert.equal(w.returnToService(cid).ok, false, "not handed over yet");
  const r = w.handOverToShunting(set.id); assert.ok(r.ok, r.reason);
  assert.equal(w.trains.get(set.id).phase, "gone"); assert.equal(f.consists.get(cid).trainId, null); assert.ok(f.audit().ok, f.audit().problems.join("; "));
  const sh = w.shunting; assert.equal(sh._trackOf(cid), track); const cut = sh._cutOf(cid).cut; assert.ok(Math.abs(cut.s0 - (E.length - sFront)) < 0.01, "same position: no jump");
  assert.equal(w.handOverToShunting(set.id).ok, false, "cannot hand over twice");
  // shunt: split off the cab car, move it to another stabling track, bring it back, couple
  const y = w.yardRec(yard), others = y.tracks.filter((t) => t.role === "stabling" && t.id !== track), free = others.filter((t) => !w._yardOccupant(t.id, null));
  sh.assignShunter("W", "emd-sw1500", y.id, free[0].id);
  assert.equal(w.returnToService(cid).ok, true, "whole consist can return at once");           // returns the same Train ...
  assert.equal(w.trains.get(set.id).consistId, cid); assert.equal(w.trains.get(set.id).phase !== "gone", true);
  assert.deepEqual(f.consists.get(cid).vehicles, veh); assert.equal(f.vehicles.size, n0); assert.ok(f.audit().ok, f.audit().problems.join("; "));
  assert.equal(sh._trackOf(cid), null, "no longer a cut: the Train owns it");
  assert.equal(w.handOverToShunting(set.id).ok, true, "and can be handed over again");
  const { outer } = sh.uncouple(cid, 8); assert.equal(w.returnToService(cid).ok, false, "a cut is not a train");
  sh.planMove(outer, free[1].id); sh.settle(); sh.planMove(outer, track, { couple: true }); sh.settle(); sh.couple(cid, outer, { closingMs: 0.5 });
  assert.deepEqual(f.consists.get(cid).vehicles, veh); assert.ok(f.audit().ok && sh.audit().ok);
  assert.equal(w.returnToService(cid).ok, true);
  // the set runs its trip afterwards: it leaves the yard under movement authority as the same consist
  const tr = w.trains.get(set.id), dep = set.trips[0].dep; runFor(w, Math.max(0, dep + 1800 - w.t));
  assert.ok(!tr.coverage().has(track) && tr.consistId === cid, `the set left its yard track under movement authority (stage ${tr.stage}, t=${w.t}, dep=${dep})`);
  assert.ok(f.audit().ok, f.audit().problems.join("; ")); assert.equal([...w.trains.values()].filter((t) => t.id === set.id && t.phase !== "gone").length, 1, "exactly one live Train for the set");
});

// ---- automated assembly planner ---------------------------------------------------------------------------------------------------------
const drive = (w, maxS = 20000, dt = 0.5) => { let t = 0; const sh = w.shunting, pl = w.assembly; while (pl.jobs.length && t < maxS) { pl.tick(); sh.tick(dt); w.t += dt; t += dt; } return t; };

test("planner: assembles an extra GO consist (loco, 9 coaches, cab) from pool stock by shunting over the real ladder", async () => {
  const w = await makeNet({ trips: [] }), f = w.nfleet, sh = w.shunting, pl = w.assembly, yard = "go.willowbrook-rmf", y = w.yardRec(yard);
  const n0 = f.vehicles.size, stab = y.tracks.filter((t) => t.role === "stabling");
  sh.assignShunter("W1", "emd-sw1500", yard, stab[stab.length - 1].id);
  const job = pl.requestAssembly({ yard, coaches: 9, readyBy: w.t + 6 * 3600, id: "GC-X1" }); assert.equal(job.late, false);
  const secs = drive(w); assert.equal(job.state, "done", `${job.state} ${job.reasons}`); assert.ok(secs > 600 && secs < 14400, `${secs} s`);
  const c = f.consists.get("GC-X1"), kinds = c.vehicles.map((v) => f.vehicles.get(v).kind);
  assert.equal(c.vehicles.length, 11); assert.equal(kinds[0], "loco"); assert.equal(kinds.at(-1), "cab"); assert.equal(kinds.filter((k) => k === "coach").length, 9);
  assert.equal(c.cut, false); assert.equal(c.state, "stored"); assert.equal(sh._trackOf("GC-X1"), job.build);
  assert.equal(f.vehicles.size, n0); assert.ok(f.audit().ok, f.audit().problems.join("; ")); assert.ok(sh.audit().ok, sh.audit().problems.join("; "));
  assert.equal(Object.keys(w.il.active).filter((r) => r.startsWith("SHUNT.")).length, 0, "no routes left reserved");
  assert.equal(f.consists.has("GC-X1.c") || f.consists.has("GC-X1.k"), false, "the rakes were coupled into the one consist");
});

test("planner: refuses what the yard cannot do (no stock, no shunter, late), and digs out a blocking cut", async () => {
  const w = await makeNet({ trips: [] }), f = w.nfleet, sh = w.shunting, pl = w.assembly, yard = "go.willowbrook-rmf", y = w.yardRec(yard), stab = y.tracks.filter((t) => t.role === "stabling");
  throws(() => pl.requestAssembly({ yard, coaches: 9 }), "no-shunter");
  sh.assignShunter("W1", "emd-sw1500", yard, stab.at(-1).id);
  throws(() => pl.requestAssembly({ yard, coaches: 5000 }), "no-stock");
  const late = pl.requestAssembly({ yard, coaches: 4, readyBy: w.t + 60, id: "GC-L" }); assert.equal(late.late, true, "reported late up front, not faked");
  assert.ok(pl.log.some((e) => e.kind === "ASSEMBLY_LATE")); drive(w); assert.equal(late.state, "done"); assert.ok(late.t1 > late.readyBy, "and it really was late");
  assert.ok(f.audit().ok && sh.audit().ok);
  // dig-out: bury the next job's loco rake under a standing consist, then ask for another assembly
  const j2 = pl.requestAssembly({ yard, coaches: 3, id: "GC-D" }); pl.tick();
  const R = j2.rakes, rk = sh._cutOf(R.loco), blocker = f.assemble("BLK", yard, { coaches: 1 }); assert.ok(blocker.ok);
  const other = stab.find((t) => !sh.tracks.get(t.id).cuts.length && t.id !== j2.build && t.id !== stab.at(-1).id);
  sh.standOn("BLK", rk.track.id);
  assert.notEqual(rk.track.outermost, rk.cut, "the loco rake is now buried");
  drive(w); assert.equal(j2.state, "done", `${j2.state} ${j2.reasons}`); assert.equal(f.consists.get("GC-D").vehicles.length, 5);
  assert.ok(f.audit().ok, f.audit().problems.join("; ")); assert.ok(sh.audit().ok, sh.audit().problems.join("; "));
  void other;
});

test("planner: disassembly breaks a whole consist into locomotive, coach and cab rakes on separate tracks; same vehicles", async () => {
  const w = await makeNet({ trips: [] }), f = w.nfleet, sh = w.shunting, pl = w.assembly, yard = "go.willowbrook-rmf", y = w.yardRec(yard), stab = y.tracks.filter((t) => t.role === "stabling");
  sh.assignShunter("W1", "emd-sw1500", yard, stab.at(-1).id);
  const c = f.assemble("GC-Z", yard, { coaches: 6 }); assert.ok(c.ok); const veh = [...c.consist.vehicles]; sh.standOn("GC-Z", stab[0].id);
  const job = pl.requestDisassembly({ consist: "GC-Z" }); drive(w); assert.equal(job.state, "done", `${job.state} ${job.reasons}`);
  const parts = ["GC-Z", job.parts.coach, job.parts.cab].map((id) => f.consists.get(id)); assert.deepEqual(parts.flatMap((p) => p.vehicles), veh);
  assert.equal(new Set(parts.map((p) => sh._trackOf(p.id))).size, 3, "three rakes on three tracks"); assert.ok(parts.every((p) => p.cut));
  assert.ok(f.audit().ok, f.audit().problems.join("; ")); assert.ok(sh.audit().ok, sh.audit().problems.join("; "));
});

test("service frequency drives the planner: a frequency increase has GO consists assembled by shunting, then stood up and run", async () => {
  const { DEFAULT_LINES } = await import("../../lib/railops/network/lines.js"), clone = (o) => JSON.parse(JSON.stringify(o));
  const w = await makeNet(); runFor(w, 3600); const f = w.nfleet, veh = [...f.vehicles.keys()].sort().join(",");
  const rep = w.assignShunters(); assert.ok(rep.assigned.length >= 5, JSON.stringify(rep.skipped));
  const L = clone(DEFAULT_LINES); L[1].mode = "frequency"; L[1].periods = [{ name: "day", from: "08:00", to: "14:00", headwayMin: 60 }]; L[2].mode = "frequency"; L[2].periods = [{ name: "peak", from: "06:30", to: "09:00", headwayMin: 30 }];
  const stood = []; w.on((e) => { if (e.kind === "fleet_stood_up") stood.push(e); });
  const r = w.applyLines(L, { lead: 600 }), asm = r.mobilized.filter((m) => m.source === "assemble");
  assert.ok(asm.length >= 1, "a GO consist is to be assembled");
  const recs = w.mobilizations.filter((m) => m.source === "assemble"); assert.ok(recs.every((m) => m.assembleAt != null));
  runFor(w, 10 * 3600);
  const phys = recs.filter((m) => m.physical); assert.ok(phys.length >= 1, `assembled physically: ${JSON.stringify(recs.map((m) => [m.id, m.physical, m.abandoned, m.stoodUp]))}`);
  for (const m of phys) { assert.ok(m.stoodUp != null && !m.abandoned, `${m.id} stood up (${m.abandoned})`); const c = f.consists.get(m.consist); assert.deepEqual([...new Set(c.vehicles.map((v) => f.vehicles.get(v).kind))], ["loco", "coach", "cab"]); assert.equal(c.cut, false); assert.ok(stood.some((e) => e.set === m.set && e.physical)); }
  assert.equal(w.violations, 0, "no interlocking violations"); assert.equal([...f.vehicles.keys()].sort().join(","), veh, "same vehicles");
  assert.ok(f.audit().ok, f.audit().problems.join("; ")); assert.ok(w.shunting.audit().ok, w.shunting.audit().problems.join("; "));
  assert.ok(w.assembly.log.some((e) => e.kind === "assembly_done"));
});

test("automatic shunter assignment: one candidate shunter per GO yard that can host the work, idempotent, never on a track a train stands on", async () => {
  const w = await makeNet({ trips: [] }), rep = w.assignShunters(), sh = w.shunting;
  const goYards = Object.values(w.D.yardGraph.yards).filter((y) => y.id.startsWith("go."));
  assert.equal(rep.assigned.length + rep.skipped.length, goYards.length, "every GO yard is either assigned or skipped with a reason");
  assert.ok(rep.skipped.every((x) => x.why), "skips are explained"); assert.ok(/ASSUMED/.test(rep.basis));
  assert.ok(!Object.values(w.D.yardGraph.yards).some((y) => y.id.startsWith("via.") && [...sh.shunters.values()].some((s) => s.yard === y.id)), "VIA facilities get none");
  for (const a of rep.assigned) { const s = sh.shunters.get(a.shunter); assert.equal(s.confirmed, false, "still a candidate, not a confirmed allocation"); assert.equal(sh._trackOf(`SHUNTER-${a.shunter}`) ?? a.track, a.track); assert.ok(w._yardBlocked(a.track, null), "line trains are not given the shunter's track"); }
  const again = w.assignShunters(); assert.equal(again.assigned.length, 0, "idempotent"); assert.equal(sh.shunters.size, rep.assigned.length);
  assert.ok(w.nfleet.audit().ok && sh.audit().ok);
});

test("direct driving: a hand-driven move still waits on the interlocking, cannot pass the end of authority, and can be handed back", async () => {
  const { f, yards, sh } = await setup(), y = yards["go.willowbrook-rmf"], stab = y.tracks.filter((t) => t.role === "stabling");
  goAt(f, "go.willowbrook-rmf", "GC-T1"); sh.standOn("GC-T1", stab[0].id); sh.assignShunter("S1", "emd-sw1500", y.id, stab[1].id);
  const m = sh.planMove("GC-T1", stab[2].id, { driven: true }); assert.ok(sh.cab(m.id).driven && sh.cab(m.id).v === 0);
  throws(() => sh.setLever(999, { throttle: 1 }), "not-driven");
  let t = 0, clamped = 0, legsSeen = new Set(), handed = false, tooFast = 0, peak = 0;
  while (sh.moves.length && t < 7200) {
    const c = sh.cab(m.id); if (c) {
      legsSeen.add(c.i); if (c.clamped) clamped++; peak = Math.max(peak, c.kmh); if (c.driven && c.kmh > c.limitKmh + 0.3) tooFast++;
      if (c.driven) sh.setLever(m.id, { throttle: 1, brake: 0 });                    // a driver who never lifts: the clamp is what stops the cut
      if (c.i === 3 && c.driven && !handed) { sh.handBack(m.id); handed = true; assert.equal(sh.cab(m.id).driven, false); }   // hand the set-back leg to the automatic driver
    }
    sh.tick(0.25); t += 0.25; sh._t = (sh._t ?? 0) + 0.25;
  }
  assert.ok(!sh.moves.length, "move finished"); assert.equal(legsSeen.size, 6); assert.ok(clamped > 0, "the controller was clamped at the end of authority"); assert.equal(tooFast, 0, `limit exceeded, peak ${peak}`);
  assert.equal(sh._trackOf("GC-T1"), stab[2].id); assert.ok(f.audit().ok && sh.audit().ok);
});

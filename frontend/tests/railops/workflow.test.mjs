// The complete user-directed workflow, over the radio and the unified command interface, in the real network world: request a GO consist from
// Willowbrook, watch it assembled by the shunter, reserve it, run it as a Kitchener express held until authorized, turn it around, reassign it to
// another line and hand it back to autonomous management — while the autonomous timetable keeps running, with fleet conservation, no safety
// violation and no jump in position.
import test from "node:test";
import assert from "node:assert/strict";
import { makeNet, runFor } from "./_net.mjs";

const WB = "go.willowbrook-rmf";

test("Willowbrook -> assemble -> reserve -> Kitchener express held for authorization -> run -> turn around -> reassign -> back to autonomy", async () => {
  const w = await makeNet({}); runFor(w, 30);
  const say = (ch, t) => w.radioSend(ch, t).reply, vehicles0 = w.nfleet.vehicles.size, autoDone0 = w.trips.filter((t) => !t.custom && t.state === "complete").length;
  const jumps = []; let last = null;
  const watch = (id) => { const tr = w.trains.get(id); if (!tr || tr.phase === "gone") { last = null; return; } const p = tr.carPosesAt(1)[0]; if (last && last.id === id && Math.hypot(p.x - last.x, p.y - last.y) > 120) jumps.push(`${id} jumped ${Math.round(Math.hypot(p.x - last.x, p.y - last.y))} m at ${w.t | 0}s`); last = { id, x: p.x, y: p.y }; };
  const run = (secs, id = null) => { for (let i = 0; i < secs; i += 5) { runFor(w, 5); if (id) watch(id); } };

  // 1. request over the radio; a real assembly job, physically performed by the yard's shunter
  const r1 = say(`yard.${WB}`, "assemble 9 coaches"); assert.equal(r1.status, "accepted", r1.text);
  let g = 0; while (w.assembly.jobs.length && g++ < 40) { runFor(w, 300); assert.equal(w.shunting.audit().ok, true); }
  assert.equal(w.commandEntry(r1.cmd).stage, "completed"); const cid = w.commandEntry(r1.cmd).job;
  const c = w.nfleet.consists.get(cid); assert.equal(c.vehicles.length, 11); assert.ok(w.shunting._cutOf(cid), "stands on a real yard track");

  // 2. reserve it: autonomous planning must not use it
  const rv = say(`yard.${WB}`, `reserve consist ${cid} for 6 hours`); assert.equal(rv.status, "accepted", rv.text); assert.ok(w.isReserved(cid));
  assert.ok(!w._mobSources("go", new Set()).sources.some((s) => s.consist === cid));

  // 3. run it as the Kitchener express, held until authorization; the plan is previewed first
  const pv = w.previewService({ consist: cid, lineId: "go-kitchener" }); assert.ok(pv.ok, pv.reason); assert.ok(pv.steps.length >= 2 && pv.steps.every((s) => s.clock));
  const early = w.command({ source: "radio", op: "service", args: { consist: cid, lineId: "go-kitchener" }, when: { mode: "in", minutes: 5 } });
  assert.equal(early.ok, false); assert.match(early.reason, /earliest/, "too early: refused with the earliest possible time"); assert.equal(w.commandEntry(early.id).stage, "refused");
  const r4 = w.command({ source: "radio", op: "service", args: { consist: cid, lineId: "go-kitchener", hold: true } }); assert.ok(r4.ok, r4.reason);
  const set = r4.result.set, trip = r4.result.trip; assert.deepEqual(trip.stops.map((s) => s.key), ["union", "malton", "brampton", "georgetown", "kitchener"], "express: skips Guelph");
  assert.equal(w.commandEntry(r4.id).stage, "preparing");
  g = 0; while (!(w.trains.get(set) && w.trains.get(set).phase !== "gone") && g++ < 90) run(120);
  let tr = w.trains.get(set); assert.ok(tr, "the consist was stood up from its yard track"); assert.equal(tr.consistId, cid); assert.ok(tr.holdDep, "held for authorization");
  // 4. the hold is respected beyond the departure time
  run(Math.max(0, trip.dep + 900 - w.t), set); assert.ok(tr.holdDep && trip.state !== "running" && trip.state !== "complete", "does not depart without authorization");
  const lbl = say(`crew.${set}`, "status"); assert.match(lbl.text, /held/);
  // 5. authorize over the radio; it runs the service under the normal signalling
  const rel = say(`crew.${set}`, "release"); assert.equal(rel.status, "accepted", rel.text); assert.ok(!tr.holdDep);
  g = 0; while (trip.state !== "complete" && g++ < 60) run(300, set);
  assert.equal(trip.state, "complete"); assert.equal(w.commandEntry(r4.id).stage, "completed");
  // 6. turn around at Kitchener
  const ta = say(`crew.${set}`, "turn around"); assert.equal(ta.status, "accepted", ta.text);
  // 7. reassign to another line
  tr = w.trains.get(set);
  const re = w.command({ source: "radio", op: "service", args: { train: set, lineId: "go-lakeshore-east", hold: true } }); assert.ok(re.ok, re.reason);
  assert.equal(re.result.trip.stops.at(-1).key, "oshawa");
  // 8. return everything to autonomous management
  const bk = w.bookings().find((b) => b.ids.includes(cid)); assert.ok(bk && bk.ids.includes(set));
  const rl = say(`yard.${WB}`, `release reservation ${bk.id}`); assert.equal(rl.status, "accepted", rl.text);
  assert.ok(!w.isReserved(cid) && !w.isReserved(set) && !w._mobHold.has(set));
  w.holdDeparture(set, false);
  run(1800, set);

  // invariants
  assert.equal(w.violations, 0); assert.equal(w.protectionLog.length, 0); assert.equal(w.shunting.audit().ok, true);
  assert.equal(w.nfleet.vehicles.size, vehicles0, "fleet conserved"); assert.equal(w.nfleet.audit().ok !== false, true);
  assert.deepEqual(jumps, [], "no teleporting");
  assert.ok(w.trips.filter((t) => !t.custom && t.state === "complete").length > autoDone0, "autonomous services kept running throughout");
});

test("communications and requests at stations outside Ottawa: Oshawa and Kitchener answer from live state and act through the same command interface", async () => {
  const w = await makeNet({}); runFor(w, 900);
  const dir = (re) => w.radioDirectory().find((d) => d.kind === "station" && re.test(d.name));
  for (const [re, name] of [[/Oshawa/, "Oshawa"], [/Kitchener/, "Kitchener"], [/Guelph/, "Guelph"], [/London/, "London"], [/Sarnia/, "Sarnia"]]) {
    const d = dir(re); assert.ok(d, name); const r = w.radioSend(d.id, "platform availability").reply; assert.match(r.text, new RegExp(name)); assert.equal(r.status, "info");
  }
  const staged = w.stationView("KGS.oshawa").staged[0]; assert.ok(staged, "a set is staged at Oshawa");
  const osh = dir(/Oshawa/), tr = w.trains.get(staged.train);
  const h = w.radioSend(osh.id, `hold the ${staged.label}`).reply; assert.equal(h.status, "accepted", h.text); assert.ok(tr.holdDep);
  assert.ok(w.stationView("KGS.oshawa").restrictions.some((x) => /held/.test(x)), "the restriction is shown on the station board");
  const r = w.radioSend(osh.id, `release the ${staged.label}`).reply; assert.equal(r.status, "accepted", r.text); assert.ok(!tr.holdDep);
  const bad = w.radioSend(osh.id, "turn around the express to nowhere").reply; assert.equal(bad.status, "refused");
  const before = w.trains.size; runFor(w, 600); assert.ok(w.trains.size >= before - 2, "services continue");
});

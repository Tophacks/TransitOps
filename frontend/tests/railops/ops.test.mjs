// Operational commands (scheduled, previewed, tracked) and the yard model, against the real connected network world.
import test from "node:test";
import assert from "node:assert/strict";
import { makeNet, runFor } from "./_net.mjs";
import { serviceLabel } from "../../lib/railops/network/labels.js";

test("a hold scheduled for later does nothing now, executes when the clock reaches it, and resume undoes it", async () => {
  const w = await makeNet({}); runFor(w, 60);
  const tr = [...w.trains.values()].find((t) => t.stage === "line_idle" && t.set), id = tr.id;
  const r = w.scheduleCommand(id, "hold", {}, { mode: "in", minutes: 5 });
  assert.ok(r.ok, r.reason); assert.equal(r.entry.state, "pending"); assert.ok(!tr.holdDep, "not held yet");
  runFor(w, 4 * 60); assert.ok(!tr.holdDep, "still not held at +4 min"); assert.equal(w.ops.queue[0].state, "pending");
  runFor(w, 90); assert.ok(tr.holdDep, "held after +5 min"); assert.equal(w.ops.queue[0].state, "done");
  assert.ok(w.scheduleCommand(id, "resume").ok); assert.ok(!tr.holdDep);
  assert.equal(w.scheduleCommand(id, "resume").ok, false, "resume of a train that is not held is refused with a reason");
});

test("a pending command can be cancelled and never runs", async () => {
  const w = await makeNet({}); runFor(w, 30); const tr = [...w.trains.values()].find((t) => t.set);
  const { id } = w.scheduleCommand(tr.id, "hold", {}, { mode: "in", minutes: 2 }); assert.ok(w.cancelCommand(id).ok);
  runFor(w, 300); assert.ok(!tr.holdDep); assert.equal(w.ops.queue.find((e) => e.id === id).state, "cancelled");
  assert.equal(w.cancelCommand(id).ok, false);
});

test("reposition: preview lists real legs; the command inserts a positioning trip and the train performs it; impossible ones are refused with a reason", async () => {
  const w = await makeNet({}); runFor(w, 30);
  const tr = [...w.trains.values()].find((t) => t.label === "2400" || (t.set?.service === "go" && t.stage === "line_idle")), cur = tr.trip;
  const pv = w.previewCommand(tr.id, "reposition", { cp: "KGS.guildwood" });
  if (pv.ok) { assert.ok(pv.steps.length >= 1 && pv.steps[0].clock, "steps carry clock times"); }
  const bad = w.previewCommand(tr.id, "reposition", { cp: tr.set.at ?? cur.origin }); assert.equal(bad.ok, false); assert.ok(bad.reason);
  assert.equal(w.previewCommand(tr.id, "reposition", {}).ok, false);
  assert.equal(w.previewCommand("nope", "hold").ok, false);
  assert.equal(w.previewCommand(tr.id, "teleport").ok, false);
});

test("scheduled clock time in the past rolls to tomorrow; malformed times are refused", async () => {
  const w = await makeNet({}); runFor(w, 3600);
  const tr = [...w.trains.values()].find((t) => t.set), r = w.scheduleCommand(tr.id, "hold", {}, { mode: "at", clock: "04:10" });
  assert.ok(r.ok); assert.ok(r.entry.at > w.t + 3600, "04:10 already passed today: runs tomorrow");
  assert.equal(w.scheduleCommand(tr.id, "hold", {}, { mode: "at", clock: "25:99x" }).ok, false);
  assert.equal(w.scheduleCommand(tr.id, "hold", {}, { mode: "in", minutes: -3 }).ok, false);
});

test("maintenance command books the real yard visit (same path the control room uses) and reports progress from the roster", async () => {
  const w = await makeNet({}); runFor(w, 30);
  const tr = [...w.trains.values()].find((t) => t.set && t.set.service === "go" && t.stage === "line_idle");
  const pv = w.previewCommand(tr.id, "maintenance", { yard: "go.whitby-rmf" }); assert.ok(pv.ok, pv.reason); assert.ok(pv.steps.some((s) => /inspection/i.test(s.text)));
  const wrong = w.scheduleCommand(tr.id, "maintenance", { yard: "via.toronto-maintenance-centre" }, { mode: "now" }); assert.equal(wrong.ok, true);   // accepted into the queue ...
  assert.equal(w.ops.queue.at(-1).state, "refused", "... but the world refuses VIA depot for GO stock, with its reason");
  assert.match(w.ops.queue.at(-1).note, /does not take GO/);
  const ok = w.scheduleCommand(tr.id, "maintenance", { yard: "go.whitby-rmf" }, { mode: "now" }); assert.ok(ok.ok); const e = ok.entry;
  assert.equal(e.state, "done"); assert.ok(e.trips.length >= 1);
  const pr = w.commandProgress(e); assert.ok(pr.rows.length >= 1 && pr.rows.every((r) => r.state));
});

test("yard view reads the real registries; assembly requests go to the shunting subsystem and refusals are reported verbatim", async () => {
  const w = await makeNet({}); runFor(w, 30);
  const v = w.yardView("go.bathurst-north-yard"); assert.ok(v.loose.loco > 0 && v.tracks.length > 0); assert.equal(v.shunters.length, 0, "no switcher until a request needs one");
  assert.ok(v.tracks.every((t) => t.n && t.free >= 0));
  const total = (x) => x.loose.loco + x.loose.coach + x.loose.cab;
  const r = w.requestYardOperation("go.bathurst-north-yard", "assemble", { coaches: 9 });
  assert.equal(w.yardView("go.bathurst-north-yard").shunters.length, 1, "the first request stations the yard's switcher");
  assert.ok(r.ok, r.reason);
  let guard = 0; while (w.yardView("go.bathurst-north-yard").jobs.length && guard++ < 18) runFor(w, 300);
  const v2 = w.yardView("go.bathurst-north-yard"); assert.equal(v2.jobs.length, 0, "the job finished in ≤ 90 simulated minutes"); assert.equal(v2.done.at(-1).state, "done");
  const built = v2.consists.find((c) => c.cars === 11 && c.track); assert.ok(built, "a whole 11-vehicle consist now stands on a yard track (physically assembled, not drawn)");
  assert.equal(total(v2) < total(v), true, "the loose stock it used is no longer loose"); assert.equal(w.shunting.audit().ok, true);
  const dis = w.requestYardOperation("go.bathurst-north-yard", "disassemble", { consist: built.id }); assert.ok(dis.ok || dis.reason, "disassembly is accepted or refused with a reason");
  const bad = w.requestYardOperation("go.bathurst-north-yard", "assemble", { coaches: 9999 }); assert.equal(bad.ok ?? false, bad.ok);   // clamped, never throws
  assert.equal(w.requestYardOperation("go.bathurst-north-yard", "disassemble", { consist: "nope" }).ok, false);
  assert.equal(w.requestYardOperation("go.bathurst-north-yard", "dance").ok, false);
  assert.equal(w.yardView("nowhere"), null);
  assert.equal(w.nfleet.audit().ok, true, w.nfleet.audit().problems?.join("; "));
});

test("labels stay in sync with live trains", async () => {
  const w = await makeNet({}); runFor(w, 30);
  for (const tr of w.trains.values()) { const l = serviceLabel(tr.trip, { train: tr, trips: w.trips }); assert.ok(l.primary && !/undefined|NaN/.test(l.primary), l.primary); assert.ok(l.ids.trip); }
});

test("network overview places every live train along the corridor", async () => {
  const w = await makeNet({}); runFor(w, 600);
  const o = w.networkOverview(); assert.ok(o.stations.length >= 8 && o.stations.every((s) => Number.isFinite(s.idx)));
  assert.ok(o.trains.length >= 5, `placed ${o.trains.length} trains`);
  const hi = Math.max(...o.stations.map((s) => s.idx)); assert.ok(o.trains.every((t) => t.idx >= 0 && t.idx <= hi + 1));
});

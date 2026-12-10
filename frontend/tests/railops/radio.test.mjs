// Network-wide radio, the unified command interface and user reservations, against the real connected network world.
import test from "node:test";
import assert from "node:assert/strict";
import { makeNet, runFor } from "./_net.mjs";

const WB = "go.willowbrook-rmf";
const say = (w, ch, text) => w.radioSend(ch, text).reply;

test("the directory covers central control, dispatchers, every station, every yard / maintenance facility and every live train crew; search narrows it", async () => {
  const w = await makeNet({}); runFor(w, 60);
  const all = w.radioDirectory(), kinds = (k) => all.filter((d) => d.kind === k);
  assert.equal(kinds("control").length, 1); assert.equal(kinds("dispatcher").length, 2);
  assert.ok(kinds("station").length >= 20, "stations all along the line, not only Ottawa");
  for (const y of Object.values(w.D.yardGraph.yards)) assert.ok(all.some((d) => d.yard === y.id), `${y.id} has an operator`);
  assert.ok(kinds("maintenance").some((d) => d.yard === WB));
  assert.equal(kinds("crew").length, [...w.trains.values()].filter((t) => t.phase !== "gone").length);
  assert.ok(w.radioDirectory("oshawa").some((d) => d.kind === "station"));
  assert.ok(w.radioDirectory("willowbrook").some((d) => d.kind === "maintenance"));
  assert.equal(w.radioDirectory("zzzz").length, 0);
});

test("channels keep separate histories; an operator answers platform questions from the live platform occupancy (outside Ottawa)", async () => {
  const w = await makeNet({}); runFor(w, 600);
  const osh = w.radioDirectory().find((d) => d.kind === "station" && /Oshawa/.test(d.name)), ott = w.radioDirectory().find((d) => d.kind === "station" && /Ottawa/.test(d.name));
  const r = say(w, osh.id, "platform availability"); assert.match(r.text, /Oshawa/); assert.match(r.text, /track \d+: /);
  say(w, ott.id, "platform availability");
  assert.equal(w.radioHistory(osh.id).length, 2); assert.equal(w.radioHistory(ott.id).length, 2); assert.notDeepEqual(w.radioHistory(osh.id), w.radioHistory(ott.id));
  assert.equal(w.radioSend("nobody", "hi").ok, false);
});

test("a hold asked over the radio and the same hold asked on the panel produce the same state and the same ledger entry", async () => {
  const w = await makeNet({}); runFor(w, 60);
  const idle = [...w.trains.values()].filter((t) => t.stage === "line_idle" && t.set && t.phase !== "gone"); assert.ok(idle.length >= 2);
  const [a, b] = idle, ch = `crew.${a.id}`;
  const rr = say(w, ch, "hold"); assert.equal(rr.status, "accepted"); assert.match(rr.text, /Accepted CMD\d+/); assert.ok(a.holdDep);
  const pr = w.command({ source: "gui", op: "hold", target: { train: b.id } }); assert.ok(pr.ok); assert.ok(b.holdDep);
  const ea = w.commandEntry(rr.cmd), eb = w.commandEntry(pr.id);
  assert.equal(ea.cmd, eb.cmd); assert.equal(ea.state, eb.state); assert.equal(ea.stage, eb.stage); assert.equal(ea.source, "radio"); assert.equal(eb.source, "gui");
  const rel = say(w, ch, "release the train"); assert.equal(rel.status, "accepted"); assert.ok(!a.holdDep);
});

test("a request that cannot be done is refused with its reason, recorded as refused, and changes nothing", async () => {
  const w = await makeNet({}); runFor(w, 60);
  const idle = [...w.trains.values()].find((t) => t.stage === "line_idle" && t.set), before = JSON.stringify([idle.holdDep, idle.set.trips.length]);
  const r = say(w, `crew.${idle.id}`, "resume"); assert.equal(r.status, "refused"); assert.match(r.text, /Unable — /);
  assert.equal(w.commandEntry(r.cmd).stage, "refused"); assert.equal(JSON.stringify([idle.holdDep, idle.set.trips.length]), before);
  const u = say(w, "control", "do the impossible"); assert.equal(u.status, "refused"); assert.match(u.text, /did not understand/);
  const nt = say(w, "stn." + w.radioDirectory().find((d) => d.kind === "station").cp, "turn around"); assert.equal(nt.status, "refused"); assert.match(nt.text, /which train/);
});

test("scheduled and immediate requests move through the stages and are never reported complete before the movement happened", async () => {
  const w = await makeNet({}); runFor(w, 60);
  const tr = [...w.trains.values()].find((t) => t.stage === "line_idle" && t.set && t.set.service !== "go") ?? [...w.trains.values()].find((t) => t.stage === "line_idle" && t.set);
  const r = w.command({ source: "radio", op: "hold", target: { train: tr.id }, when: { mode: "in", minutes: 4 } }); assert.ok(r.ok);
  assert.equal(w.commandEntry(r.id).stage, "queued"); runFor(w, 100); assert.equal(w.commandEntry(r.id).stage, "queued");
  runFor(w, 100); assert.equal(w.commandEntry(r.id).stage, "queued"); runFor(w, 60); assert.equal(w.commandEntry(r.id).stage, "completed"); assert.ok(tr.holdDep);
  const log = w.commandEntry(r.id).log.map((x) => x.stage); assert.deepEqual(log.slice(0, 2), ["requested", "accepted"]); assert.ok(log.includes("queued") && log.at(-1) === "completed", log.join());
});

test("willowbrook: a GO consist is requested over the radio, assembled by the real shunter, and reserved; fleet and shunting audits stay clean", async () => {
  const w = await makeNet({}); runFor(w, 30);
  const r = say(w, `yard.${WB}`, "assemble 9 coaches"); assert.equal(r.status, "accepted", r.text);
  const entry = w.commandEntry(r.cmd); assert.ok(["preparing", "executing", "queued"].includes(entry.stage), entry.stage);
  let guard = 0; while (w.assembly.jobs.length && guard++ < 24) { runFor(w, 300); assert.equal(w.shunting.audit().ok, true); }
  assert.equal(w.commandEntry(r.cmd).stage, "completed", "completed only once the job really finished");
  const c = [...w.nfleet.consists.values()].find((x) => x.id === entry.job); assert.ok(c && c.vehicles.length === 11 && !c.cut, "a whole 11-vehicle consist");
  assert.equal(w.shunting._cutOf(c.id) != null, true, "it stands on a real yard track");
  const rv = say(w, `yard.${WB}`, `reserve consist ${c.id} for 3 hours`); assert.equal(rv.status, "accepted", rv.text);
  assert.ok(w._mobHold.has(c.id) && w.isReserved(c.id));
  assert.ok(w.nfleet.audit().ok !== false, "fleet conserved");
  // autonomous planning does not take it
  const src = w._mobSources("go", new Set()); assert.ok(!src.sources.some((s) => s.consist === c.id));
  const rel = say(w, `yard.${WB}`, `release reservation ${c.id}`); assert.equal(rel.status, "accepted", rel.text); assert.ok(!w.isReserved(c.id) && !w._mobHold.has(c.id));
});

test("reservations: window limits, one at a time, expiry, the half-of-stock rule, the last-free-track rule and a plain-language impact", async () => {
  const w = await makeNet({}); runFor(w, 30);
  const loose = (k) => [...w.nfleet.vehicles.values()].filter((v) => !v.consist && v.loc?.node === WB && v.kind === k && v.condition === "serviceable");
  assert.equal(w.reserve({ kind: "vehicle", id: loose("loco")[0].id, hours: 99 }).ok, false, "longer than 8 h refused");
  const locos = loose("loco"), total = locos.length; let held = 0, refusedAt = null;
  for (const c of locos) { const r = w.reserve({ kind: "vehicle", id: c.id, hours: 1 }); if (r.ok) held++; else { refusedAt = r.reason; break; } }
  assert.ok(held >= 1 && held <= Math.max(1, Math.floor(total / 2)), `held ${held} of ${total}`); if (held < total) assert.match(refusedAt, /at least half/);
  const coaches = [locos[0]];
  assert.equal(w.reserve({ kind: "vehicle", id: coaches[0].id, hours: 1 }).ok, false, "double reservation refused");
  const imp = w.bookingImpact(); assert.ok(imp.rows.some((r) => /reserved/.test(r.text) && r.name));
  const b = w.bookings()[0]; w.releaseBooking(b.id);
  const loco = loose("loco")[0], lr = w.reserve({ kind: "vehicle", id: loco.id, hours: 1 }); if (lr.ok) { runFor(w, 3700); assert.equal(w.bookings({ all: true }).find((x) => x.id === lr.booking.id).state, "expired"); assert.ok(!w._mobHold.has(loco.id), "expired reservation returns equipment to autonomous management"); }
  const y = w.yardRec(WB), stab = y.tracks.filter((t) => t.role === "stabling" && !w._yardBlocked(t.id, null) && !w._bookedTracks.has(t.id));
  let okT = 0; for (const t of stab) { const r = w.reserve({ kind: "track", id: t.id, hours: 1 }); if (r.ok) okT++; else { assert.match(r.reason, /no free stabling track left/); break; } }
  assert.ok(okT >= 1 && okT < stab.length, "never takes the last free track");
});

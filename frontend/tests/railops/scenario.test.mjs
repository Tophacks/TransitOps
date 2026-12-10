import test from "node:test";
import assert from "node:assert/strict";
import { makeNet, runFor } from "./_net.mjs";
import { DEFAULT_LINES } from "../../lib/railops/network/lines.js";
import { applyScenario, exportScenario, validateLine, validateScenario, MAX_BYTES } from "../../lib/railops/network/scenario.js";

const clone = (o) => JSON.parse(JSON.stringify(o));

test("default lines validate and round-trip unchanged", () => {
  for (const l of DEFAULT_LINES) { const r = validateLine(l); assert.ok(r.ok, r.errors.join(";")); assert.equal(r.line.id, l.id); assert.equal(r.line.origin, l.origin); }
});

test("hostile or broken scenarios are rejected with reasons and never throw", () => {
  const good = { format: "railops-scenario", version: 1, name: "t", lines: clone(DEFAULT_LINES), commands: [] };
  assert.ok(validateScenario(good).ok);
  const mut = (f) => { const s = clone(good); f(s); return validateScenario(s); };
  assert.equal(mut((s) => { s.lines[0].origin = "atlantis"; }).ok, false);
  assert.equal(mut((s) => { s.lines[0].origin = s.lines[0].dest; }).ok, false);
  assert.equal(mut((s) => { s.lines[0].stock = "go-bilevel"; }).ok, false);                       // GO stock on a VIA line
  assert.equal(mut((s) => { s.lines[1].mode = "frequency"; s.lines[1].periods = [{ from: "06:00", to: "20:00", headwayMin: 1 }]; }).ok, false);
  assert.equal(mut((s) => { s.lines[1].times = Array(500).fill("06:00"); }).ok, false);
  assert.equal(mut((s) => { s.lines[1].times = ["6am"]; }).ok, false);
  assert.equal(mut((s) => { s.lines[1].id = "../../etc"; }).ok, false);
  assert.equal(mut((s) => { s.lines[1].code = s.lines[0].code; }).ok, false);
  assert.equal(mut((s) => { s.lines = []; }).ok, false);
  assert.equal(mut((s) => { s.version = 99; }).ok, false);
  assert.equal(mut((s) => { s.lines = Array(40).fill(s.lines[0]); }).ok, false);
  for (const junk of ["", "{", "[]", "null", "123", '{"format":"x"}', "x".repeat(MAX_BYTES + 1)]) assert.equal(validateScenario(junk).ok, false, junk.slice(0, 20));
  const s = mut((x) => { x.lines[0].__proto__ = { polluted: 1 }; x.lines[0].extra = "<script>"; x.name = "<img src=x onerror=alert(1)>"; });
  assert.ok(s.ok); assert.equal(s.scenario.lines[0].extra, undefined); assert.ok(!/[<>]/.test(s.scenario.name)); assert.equal({}.polluted, undefined);
  const c = validateScenario({ ...good, commands: [{ train: "S1", cmd: "hold", at: 100, args: { cp: "UNI.union", evil: "x" } }, { train: "S1", cmd: "rm -rf", at: 1 }] });
  assert.equal(c.ok, false);
});

test("a scenario exported from a running world applies back to it without restarting anything", async () => {
  const w = await makeNet({}); runFor(w, 120);
  const tr = [...w.trains.values()].find((t) => t.set), id = tr.id;
  assert.ok(w.scheduleCommand(id, "hold", {}, { mode: "in", minutes: 30 }).ok);
  const sc = exportScenario(w, { name: "morning", view: { mode: "overhead", quality: "low", focus: "UNI.union" } });
  assert.equal(sc.commands.length, 1); assert.equal(sc.lines.length, DEFAULT_LINES.length);
  const json = JSON.stringify(sc); assert.ok(json.length < MAX_BYTES);
  const edited = JSON.parse(json); edited.lines.find((l) => l.id === "go-lakeshore-east").mode = "frequency"; edited.lines.find((l) => l.id === "go-lakeshore-east").periods = [{ name: "all day", from: "06:00", to: "18:00", headwayMin: 60 }];
  const t0 = w.t, ids = [...w.trains.keys()].join();
  const r = applyScenario(w, edited); assert.ok(r.ok, JSON.stringify(r)); assert.ok(r.planned > 0); assert.equal(r.view.mode, "overhead");
  assert.equal(w.t, t0, "the clock was not touched"); assert.ok([...w.trains.keys()].join().startsWith(ids.split(",")[0]));
  assert.ok(w.ops.queue.filter((e) => e.state === "pending").length >= 1, "the waiting command is queued again");
  assert.equal(applyScenario(w, { ...edited, version: 9 }).ok, false);
  runFor(w, 60); assert.equal(w.nfleet.audit().ok, true);
});

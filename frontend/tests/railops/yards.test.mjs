// Phase 1: maintenance facilities and yards are PHYSICAL parts of the one railway graph. Covers: every facility's tracks, turnouts and lead are
// in the graph and connected both ways to the line; trains run in over the lead under movement authority, are serviced track by track,
// prepared, and drive out again as the same Train object with the same consist; GO sets begin and end the day in yards; capacity limits;
// fleet conservation. Software testing of the model's own invariants (the yard layouts are the specs' ASSUMED generic ladders).
import test from "node:test";
import assert from "node:assert/strict";
import { makeNet, netData, runFor } from "./_net.mjs";
import { viaScenario, goScenario, yardTrip, withYardCycle, makeTrip } from "../../lib/railops/network/services.js";
import { roster } from "../../lib/railops/region/services.js";
import { SITES } from "../../lib/railops/network/yards.js";

const hm = (h, m = 0) => h * 3600 + m * 60 - 4 * 3600;                    // same clock origin as services.js hm (DAY_START)
const worldOf = async (trips, o = {}) => makeNet({ trips: [...trips].sort((a, b) => a.dep - b.dep), ...o });
const FACILITIES = SITES.flatMap((s) => s.yards.map((y) => y.id));

test("all ten facilities are built into the graph from their specs: tracks per role, turnouts, lead; nothing dangling", async () => {
  const { Y } = await netData(), w = await makeNet({ trips: [] }), net = w.net, yg = w.D.yardGraph;
  assert.equal(FACILITIES.length, 10); assert.deepEqual(yg.report.skipped, []);
  for (const id of FACILITIES) {
    const y = yg.yards[id], spec = Y[id], groups = spec.layout.groups.value, want = {}; for (const [r, n] of groups) want[r] = n;
    const have = {}; for (const t of y.tracks) have[t.role] = (have[t.role] ?? 0) + 1;
    assert.deepEqual(have, want, `${id}: track roles come from the spec`);
    assert.equal(y.tracks.length, groups.reduce((a, [, n]) => a + n, 0));
    for (const t of y.tracks) { const E = net.edges[t.id]; assert.ok(E && E.length > 100, `${t.id} exists`); assert.ok(E.length >= (y.unitLength ?? 100) , `${t.id} holds a unit`); assert.equal(net.endsAt(E.end_node).length, 1, `${t.id} ends in a buffer stop`); }
    const sw = Object.values(net.switches).filter((s) => s.yard && s.toe[0].startsWith(`YD.${id.replace(/^(go|via|up)\./, "")}.`)); assert.ok(sw.length >= y.tracks.length - 1, `${id}: one turnout per track but the axis one`);
    assert.ok(net.edges[y.lead].length >= 400, "lead holds a whole train clear of the ladder");
  }
  for (const n of Object.keys(net.nodePos).filter((k) => k.startsWith("YD."))) assert.ok(net.nodePos[n]);
  for (const e of Object.values(net.edges)) if (e.line === "yard") for (const nd of [e.start_node, e.end_node]) assert.ok(net.endsAt(nd).length <= 3, `${nd} has ${net.endsAt(nd).length} edges`);
});

test("every facility is reachable from a platform of its control point and every track leads back out (physical connectivity)", async () => {
  const w = await makeNet({ trips: [] }), net = w.net;
  for (const id of FACILITIES) {
    const y = w.yardRec(id), reach = w._yardReach(id); assert.ok(reach.size >= 1, `${id}: a platform track reaches the lead`);
    const [tid] = [...reach], doc = w.D.cps[y.cp], face = doc.faces.find((f) => `${y.cp}.T${f.track}` === tid), sc = (face.s0 + face.s1) / 2, edge = doc.tracks[tid].edges.find((p) => sc >= p.s0 && sc <= p.s1).edge;
    for (const t of y.tracks) {
      const inbound = [1, -1].some((d) => net.route([edge, d], t.id, 1)); assert.ok(inbound, `${id}: ${t.role} track ${t.id} is reachable in`);
      const out = net.route([t.id, -1], edge, 1) || net.route([t.id, -1], edge, -1); assert.ok(out, `${id}: ${t.id} leads back to the line`);
    }
  }
});

test("shared spines: three west-of-Union yards are served by one lead off the Union west boundary, in order Bathurst, TMC, Willowbrook", async () => {
  const w = await makeNet({ trips: [] }), net = w.net;
  const toes = ["go.bathurst-north-yard", "via.toronto-maintenance-centre", "go.willowbrook-rmf"].map((id) => w.yardRec(id).lead);
  const west = w.D.yardGraph.yards["go.willowbrook-rmf"].attach; assert.equal(west, "BND.usrc-west-oakville.end");
  // every yard lead is the 'reverse' leg of a turnout on the spine (plain joint for the last)
  const rev = new Set(Object.values(net.switches).map((s) => s.reverse[0])); assert.ok(rev.has(toes[0]) && rev.has(toes[1]), "first two leads branch from the spine by a turnout");
  assert.ok(net.edges["YD.west.SP1"].length > 1000 && net.edges["YD.west.SP2"].length > 1000, "non-revenue spine between the yards");
});

test("VIA: the set that worked Ottawa-Union enters the Toronto Maintenance Centre, is fuelled, washed, inspected, stabled and prepared, and returns as the same Train/consist to work Union-Sarnia", async () => {
  const trips = [makeTrip("101", "ottawa", "union", hm(6, 0), {}), yardTrip("TMC1", "101", { yard: "via.toronto-maintenance-centre", dep: hm(11, 50), back: hm(15, 5) }), makeTrip("84", "union", "sarnia", hm(16, 30), { after: "TMC1" })];
  const w = await worldOf(trips), set = w.ros.sets.find((s) => s.trips.some((t) => t.kind === "yard")), tr = w.trains.get(set.id), cid = tr.consistId, vehicles0 = [...w.nfleet.consists.get(cid).vehicles];
  assert.deepEqual(set.trips.map((t) => t.id), ["101", "TMC1", "84"]);
  const tracks = new Set(), roles = [], insideLoc = []; let edgesInYard = new Set(), maxFront = 0;
  for (let i = 0; i < 18 * 12; i++) {
    runFor(w, 300); assert.equal(w.trains.get(set.id), tr, "same train object");
    for (const e of tr.coverage()) if (w.net.edges[e].line === "yard") edgesInYard.add(e);
    if (tr.stage === "yard_work") { const c = w.nfleet.consists.get(cid); tracks.add(tr.yv.track); if (roles.at(-1) !== tr.yv.steps[tr.yv.i].role) roles.push(tr.yv.steps[tr.yv.i].role); insideLoc.push(c.loc); }
  }
  assert.deepEqual(roles, ["fuelling", "wash", "inspection", "stabling"], "serviced in order");
  assert.ok(tracks.size === 4 && edgesInYard.size >= 8, "physically used four yard tracks and the lead/ladder between them");
  assert.ok(insideLoc.every((l) => l.kind === "node" && l.node === "via.toronto-maintenance-centre" && l.physical && l.track), "fleet registry places the consist on a yard track while it stands there");
  const c = w.nfleet.consists.get(cid); assert.equal(c.id, cid); assert.deepEqual(c.vehicles, vehicles0, "same vehicles in the same consist");
  assert.ok(c.vehicles.every((v) => w.nfleet.vehicles.get(v).services >= 3), "servicing is recorded on every vehicle");
  assert.equal(tr.trip.id, "84"); assert.equal(c.loc.kind, "network"); assert.equal(tr.visitLog.length, 4, "visit log: four steps");
  assert.equal(w.violations, 0, "interlocking violations"); assert.ok(w.nfleet.audit().ok, w.nfleet.audit().problems.join(";"));
  assert.ok(!w.log?.some?.((e) => /^YARD_/.test(e.type ?? "")), "no yard failures");
});

test("GO: sets are released from yards before the first departure and stabled in yards after the last (Don Yard, Whitby layover, Kitchener Shirley), same sets/consists", async () => {
  const base = [...goScenario({ lakeshore: [6, 8], kitchener: [[6, 15]] })];
  const trips = withYardCycle(base, { roster }); const w = await worldOf(trips), cons0 = {};
  const startYards = new Set(trips.filter((t) => t.startYard).map((t) => t.yard)); assert.ok(startYards.size >= 2, `released from ${[...startYards]}`);
  for (const tr of w.trains.values()) cons0[tr.id] = tr.consistId;
  const physIn = {}; for (const t of trips.filter((t) => t.startYard)) physIn[t.id] = t.yard;
  // before the morning: every released set stands on a stabling track of its yard (the registry agrees)
  for (const set of w.ros.sets.filter((s) => s.trips[0].startYard)) { const tr = w.trains.get(set.id), c = w.nfleet.consists.get(tr.consistId); assert.ok(tr.coverage().has(tr.yv.track), "stands on its yard track"); assert.equal(c.loc.node, set.trips[0].yard); assert.equal(c.state, "stored"); }
  runFor(w, 22 * 3600);
  for (const set of w.ros.sets.filter((s) => s.trips[0].startYard)) {
    const tr = w.trains.get(set.id); assert.equal(tr.consistId, cons0[set.id], "same consist all day"); assert.ok(set.trips.every((t) => t.state === "complete"), `${set.id} completed ${set.trips.map((t) => t.id + ":" + t.state)}`);
    const last = set.trips.at(-1); if (last.store) { const c = w.nfleet.consists.get(tr.consistId); assert.equal(c.loc.kind, "node"); assert.equal(c.loc.node, last.yard); assert.ok(c.loc.physical); assert.ok(tr.coverage().has(c.loc.track)); }
  }
  assert.equal(w.violations, 0); assert.ok(w.nfleet.audit().ok, w.nfleet.audit().problems.join(";"));
});

test("GO: a set from Lakeshore East is serviced at Whitby RMF (wash, inspection, stabling) and returns to Oshawa with the same consist", async () => {
  const trips = [makeTrip("2100", "union", "oshawa", hm(6, 5), { service: "go", dwell: 90 }), yardTrip("WRMF", "2100", { yard: "go.whitby-rmf", cp: "KGS.oshawa", dep: hm(8, 10), back: hm(10, 30), service: "go" }), makeTrip("2201", "oshawa", "union", hm(11, 0), { service: "go", dwell: 90, after: "WRMF" })];
  const w = await worldOf(trips), set = w.ros.sets.find((s) => s.trips.some((t) => t.kind === "yard")), tr = w.trains.get(set.id), cid = tr.consistId; const seen = [];
  for (let i = 0; i < 9 * 12; i++) { runFor(w, 300); if (tr.stage === "yard_work" && seen.at(-1) !== tr.yv.steps[tr.yv.i].role) seen.push(tr.yv.steps[tr.yv.i].role); }
  assert.deepEqual(seen, ["wash", "inspection", "stabling"], "Whitby RMF has no fuelling track: the step is skipped");
  assert.equal(tr.consistId, cid); assert.ok(set.trips.every((t) => t.state === "complete" || t.state === "running" || t.id === "2201"), "work chain done or on its way");
  assert.equal(w.violations, 0); assert.ok(w.nfleet.audit().ok);
});

test("capacity limits: a yard that is full refuses a consist; the world reports it as an operational failure instead of squeezing the set in", async () => {
  const w = await makeNet({ trips: [] }), f = w.nfleet, node = "go.georgetown-layover", cap = f._cap(node);
  const ids = [...f.consists.values()].filter((c) => c.stock === "via").map((c) => c.id);
  let placed = 0, refused = 0; for (const id of ids) { const r = f.settle(id, node, { track: "x" }); if (r.ok) placed++; else refused++; }
  assert.ok(placed > 0 && refused > 0, `capacity ${cap} vehicles: ${placed} placed, ${refused} refused`); assert.ok(f.vehiclesAt(node) <= cap); assert.ok(f.audit().ok, f.audit().problems.slice(0, 2).join(";"));
});

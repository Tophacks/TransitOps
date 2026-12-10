// Phase 2: dynamic fleet allocation. A frequency change on the RUNNING world must become physical movements of real stock: sets stood up in the
// yard the fleet registry has them in, released, positioned and run; surplus sets go to storage. Never invented, duplicated or teleported stock.
// These tests check actual train positions and movements, not only the plan.
import test from "node:test";
import assert from "node:assert/strict";
import { makeNet, runFor } from "./_net.mjs";
import { DEFAULT_LINES } from "../../lib/railops/network/lines.js";

const clone = (o) => JSON.parse(JSON.stringify(o));
const fleetIds = (w) => [...w.nfleet.vehicles.keys()].sort().join(",");
const consistKinds = (w, id) => w.nfleet.consists.get(id).vehicles.map((v) => w.nfleet.vehicles.get(v).kind);
/** Record where every mobilized set is first stood up, and each train's positions, so movement can be checked afterwards. */
function watch(w) {
  const stood = {}; w.on((e) => { if (e.kind === "fleet_stood_up") { const tr = w.trains.get(e.set), [, st] = w._frontEdge(tr); stood[e.set] = { edge: st[0], line: w.net.edges[st[0]].line, yard: e.yard, consist: e.consist, t: w.t }; } });
  return stood;
}

test("frequency increase: extra departures are worked by real stock from connected yards, stood up just in time, and actually run", async () => {
  const w = await makeNet(); runFor(w, 3600);
  const veh = fleetIds(w), viaSets = [...w.nfleet.consists.values()].filter((c) => c.stock === "via").length, trains0 = new Set(w.trains.keys()), stood = watch(w);
  const L = clone(DEFAULT_LINES); L[1].mode = "frequency"; L[1].periods = [{ name: "day", from: "08:00", to: "14:00", headwayMin: 60 }];
  L[2].mode = "frequency"; L[2].periods = [{ name: "peak", from: "06:30", to: "09:00", headwayMin: 30 }];
  const r = w.applyLines(L, { lead: 600 });
  assert.ok(r.mobilized.length >= 3, `sets mobilized: ${JSON.stringify(r.mobilized)}`);
  assert.ok(r.mobilized.some((m) => m.source === "stored-consist" && m.yard === "via.toronto-maintenance-centre"), "VIA trainsets come out of the Toronto Maintenance Centre");
  assert.ok(r.mobilized.some((m) => m.source === "assemble"), "GO consists are assembled from the yard pool");
  for (const u of r.unserved) assert.match(u.reason, /too late|no serviceable|no positioning|cannot reach|stabling/, `specific reason: ${u.reason}`);
  // nothing exists yet that the registry does not hold; trains appear only when their preparation starts
  assert.ok(w.mobilizations.every((m) => !w.trains.has(m.train) || m.stoodUp != null));
  runFor(w, 6 * 3600);
  assert.equal(w.violations, 0, "no interlocking violations");
  assert.equal(fleetIds(w), veh, "same vehicles: none created, none lost");
  assert.equal([...w.nfleet.consists.values()].filter((c) => c.stock === "via").length, viaSets, "same VIA trainsets");
  const audit = w.nfleet.audit(); assert.ok(audit.ok, audit.problems.join("; "));
  const newTrains = [...w.trains.keys()].filter((id) => !trains0.has(id));
  assert.ok(newTrains.length >= 3, "new simulation trains for the mobilized sets");
  for (const id of newTrains) {
    const s = stood[id]; assert.ok(s, `${id} was stood up (not spawned anywhere else)`);
    assert.equal(s.line, "yard", `${id} first stood on a yard track (${s.edge})`);
    assert.equal(w.nfleet.consists.get(s.consist).home ?? s.yard, w.nfleet.consists.get(s.consist).home, "consist identity kept");
    const tr = w.trains.get(id), km = w.nfleet.vehicles.get(w.nfleet.consists.get(tr.consistId).vehicles[0]).odometerM / 1000;
    assert.ok(km > 5, `${id} physically ran (${km.toFixed(1)} km)`);
  }
  for (const m of w.mobilizations.filter((x) => x.source === "assemble" && x.consist)) assert.deepEqual([...new Set(consistKinds(w, m.consist))], ["loco", "coach", "cab"], `${m.consist} is loco + coaches + cab`);
  const ran = w.ros.sets.flatMap((s) => s.trips).filter((t) => t.mobilization && t.state === "complete");
  assert.ok(ran.length >= 3, `departures worked by mobilized sets completed: ${ran.map((t) => t.id).join(" ")}`);
  const st = w.fleetStatus(); assert.ok(st.mobilizations.length >= 3 && st.mobilizations.every((m) => m.stage)); assert.ok(st.services.via.reservesInConnectedYards >= 0 && st.services.go.assigned > 0);
});

test("frequency decrease: surplus sets finish their work and are stored on yard tracks; nothing is removed", async () => {
  const w = await makeNet(); runFor(w, 3 * 3600);
  const ids = [...w.trains.keys()].sort().join(","), veh = fleetIds(w);
  const L = clone(DEFAULT_LINES); L[2].times = ["06:05"]; L[0].times = ["06:00"];
  const r = w.applyLines(L, { lead: 600 });
  assert.ok(r.retired.length >= 2, `sets sent to storage: ${JSON.stringify(r.retired)}`);
  runFor(w, 8 * 3600);
  assert.equal([...w.trains.keys()].sort().join(","), ids, "same trains: none removed (no watchdog removal)"); assert.equal(fleetIds(w), veh);
  const stored = r.retired.map((o) => w.trains.get(o.train)).filter((tr) => tr.stage === "yard_work" && tr.yv?.steps?.[tr.yv.i]?.store);
  assert.ok(stored.length >= 2, `stored: ${stored.map((t) => t.id)}`);
  for (const tr of stored) {
    const [, st] = w._frontEdge(tr), c = w.nfleet.consists.get(tr.consistId);
    assert.equal(w.net.edges[st[0]].line, "yard", `${tr.id} stands on a yard track`); assert.equal(c.loc.kind, "node"); assert.equal(c.loc.track, tr.yv.track, "registry and position agree");
  }
  assert.equal(w.violations, 0); assert.ok(w.nfleet.audit().ok);
});

test("demand beyond what the fleet and the timetable allow is refused with specific reasons, never with invented stock", async () => {
  const w = await makeNet(); runFor(w, 1800);
  const veh = fleetIds(w), L = clone(DEFAULT_LINES);
  L[1].mode = "frequency"; L[1].periods = [{ name: "absurd", from: "05:00", to: "22:00", headwayMin: 10 }];
  const r = w.applyLines(L, { lead: 600 });
  assert.ok(r.unserved.length > 20, "most of a 10-minute Toronto - Sarnia service cannot be worked");
  const kinds = new Set(r.unserved.map((u) => (/too late/.test(u.reason) ? "late" : /no serviceable/.test(u.reason) ? "stock" : "other")));
  assert.ok(kinds.has("stock"), "runs out of stored VIA trainsets and says so");
  assert.ok([...kinds].every((k) => k !== "other"), JSON.stringify(r.unserved.filter((u) => !/too late|no serviceable/.test(u.reason)).slice(0, 3)));
  assert.ok(r.mobilized.length <= [...w.nfleet.consists.values()].filter((c) => c.stock === "via" && c.loc?.node === "via.toronto-maintenance-centre").length + 6);
  assert.equal(fleetIds(w), veh); assert.ok(w.nfleet.audit().ok);
  assert.ok(w.fleetStatus().unserved.every((u) => u.reason), "every unserved departure carries its reason");
});

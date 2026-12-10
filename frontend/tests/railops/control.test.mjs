// Phase 4 (engine side): navigation directories and operational commands on the one running world: nothing here restarts or teleports anything.
import test from "node:test";
import assert from "node:assert/strict";
import { makeNet, runFor } from "./_net.mjs";
import { viaScenario } from "../../lib/railops/network/services.js";
import { searchPlaces, neighbourStation, stationsOf, facilitiesOf } from "../../lib/railops/network/control.js";

const world = (o = {}) => makeNet({ trips: viaScenario({ through: false, days: 1, ...o }) });

test("station directory: search by name/prefix/operator, previous and next station along the line, facilities listed", async () => {
  const w = await makeNet({ trips: [] }), pl = w.placesFn();
  assert.ok(searchPlaces(pl, "kingst")[0].name === "Kingston"); assert.ok(searchPlaces(pl, "union")[0].id.includes("UNI"));
  assert.ok(searchPlaces(pl, "tmc").length + searchPlaces(pl, "toronto maint").length >= 1);
  assert.equal(searchPlaces(pl, "zzzz").length, 0);
  assert.ok(stationsOf(pl).length >= 20); assert.ok(facilitiesOf(pl).length >= 10);
  const order = stationsOf(pl), i = order.findIndex((p) => p.id === "KGS.kingston");
  assert.equal(neighbourStation(pl, "KGS.kingston", 1).id, order[i + 1].id); assert.equal(neighbourStation(pl, "KGS.kingston", -1).id, order[i - 1].id);
  assert.equal(neighbourStation(pl, order[0].id, -1), null);
});

test("hold departure keeps a train at its stop until released; release lets it go", async () => {
  const w = await world(); runFor(w, 3.6 * 3600);
  const tr = [...w.trains.values()].find((t) => t.stage === "line_stop") ?? (runFor(w, 1800), [...w.trains.values()].find((t) => t.stage === "line_stop"));
  assert.ok(tr, "a train is at a stop");
  assert.ok(w.holdDeparture(tr.id, true, "test").ok); const st = tr.stopCp;
  runFor(w, 900); assert.equal(tr.stopCp, st, "still at the stop"); assert.ok(["line_stop", "line_depart"].includes(tr.stage) && tr.stage !== "moving");
  assert.equal(w.requestRoute(tr.id).ok, false);
  w.holdDeparture(tr.id, false); runFor(w, 900); assert.ok(tr.stopCp !== st || tr.stage === "moving" || tr.moving || tr.phase === "moving", "released train departs");
});

test("send to maintenance: a set on a through working is routed into the TMC, serviced, and carries on as the same train / consist", async () => {
  const w = await world(); runFor(w, 2.2 * 3600);
  const tr = [...w.trains.values()].find((t) => t.trip && t.trip.kind !== "yard" && t.set && t.consistId && t.trip.dest === "UNI.union");
  assert.ok(tr, "an Union-bound set"); const id = tr.id, cid = tr.consistId, nTrips = tr.set.trips.length;
  const r = w.sendToMaintenance(id, "via.toronto-maintenance-centre"); assert.ok(r.ok, r.reason); assert.ok(tr.set.trips.length > nTrips);
  let visited = false; const roles = new Set();
  for (let i = 0; i < 16 * 3600 / 30 && !visited; i++) { runFor(w, 30); const yv = tr.yv; if (yv?.log?.length) for (const l of yv.log) roles.add(l.role); if (roles.has("inspection")) visited = true; }
  assert.ok(visited, `serviced (roles ${[...roles]})`); assert.equal(w.trains.get(id), tr); assert.equal(tr.consistId, cid);
  assert.equal(w.violations, 0); assert.ok(w.fleetReport().audit.ok ?? true);
});

test("commands refuse with reasons: wrong stock, unknown facility, unknown train", async () => {
  const w = await world(); runFor(w, 600);
  const tr = [...w.trains.values()][0];
  assert.equal(w.sendToMaintenance(tr.id, "go.don-yard").ok, false);
  assert.match(w.sendToMaintenance(tr.id, "nowhere").reason, /unknown/);
  assert.equal(w.holdDeparture("nope").ok, false); assert.equal(w.requestRoute("nope").ok, false);
});

import assert from "node:assert/strict";
import { test } from "node:test";
import { DEFAULT_LINES, planAll } from "../../lib/railops/network/lines.js";
import { yardTrip } from "../../lib/railops/network/services.js";
import { deadhead } from "../../lib/railops/network/control.js";
import { BRANDS, patternOf, serviceLabel, stopsAhead, cpName } from "../../lib/railops/network/labels.js";

const trips = planAll(DEFAULT_LINES), by = (id) => trips.find((t) => t.id === id), L = (t, ctx = {}) => serviceLabel(t, { trips, ...ctx });

test("GO labels read as line code — destination, express marked", () => {
  const out = L(by("G2.2300")), back = L(by("G2.2400"));
  assert.equal(out.primary, "KI — Kitchener Express");                  // the default Kitchener line skips Guelph
  assert.equal(out.pattern, "express"); assert.equal(out.code, "KI"); assert.equal(out.color, BRANDS.KI.color);
  assert.equal(back.primary, "KI — Union Station Express");   // the return also skips Guelph
  assert.equal(L({ ...by("G2.2400"), stops: by("G2.2400").stops.filter(() => true) }).code, "KI");
  assert.equal(L(by("G1.2100")).primary, "LE — Oshawa"); assert.equal(L(by("G1.2200")).primary, "LE — Union Station");
  assert.equal(L(by("G1.2100")).pattern, "all-stop");
});

test("VIA labels use train numbers and 'Toronto'/'Ottawa' destinations; only the Sarnia trips are marked hypothetical", () => {
  const toOttawa = trips.filter((t) => t.service === "via" && t.origin === "UNI.union" && t.dest === "OTT").sort((a, b) => a.dep - b.dep).map((t) => L(t).primary);
  assert.deepEqual(toOttawa, ["VIA 48 — Ottawa", "VIA 50 — Ottawa", "VIA 52 — Ottawa"]);   // three Toronto -> Ottawa departures in the default plan, in order
  const toToronto = trips.filter((t) => t.service === "via" && t.origin === "OTT").map((t) => L(t));
  assert.equal(toToronto[0].primary, "VIA 41 — Toronto");
  assert.ok(toToronto.every((l) => !l.hypothetical), "Toronto-Ottawa is a real VIA service");
  assert.match(L(by("V2.80")).hypotheticalWhy, /assumed/);
  const v84 = L(by("V2.280")); assert.equal(v84.primary, "VIA 84 — Toronto"); assert.ok(!v84.hypothetical);
});

test("non-revenue moves get descriptive labels and keep internal ids reachable", () => {
  const y = yardTrip("M1", null, { yard: "via.toronto-maintenance-centre", cp: "UNI.union", dep: 0, back: 3600 });
  assert.equal(L(y).primary, "Maintenance — TMC");
  const store = yardTrip("Z1", null, { yard: "go.willowbrook", cp: "UNI.union", dep: 0, back: 3600, store: true, service: "go" });
  assert.equal(L(store).primary, "Returning to Willowbrook");
  const start = yardTrip("Y1", null, { yard: "go.don-yard", cp: "UNI.union", dep: 0, back: 600, startYard: true, service: "go" });
  const next = by("G2.2300"), train = { set: { trips: [start, next] }, tripIdx: 0 };
  assert.equal(L(start, { train }).primary, "Staging for KI — Kitchener Express");
  const pos = deadhead("P1", "KGS.oshawa", "UNI.union", 0, "go");
  assert.equal(L(pos).primary, "Positioning to Union Station");
  assert.equal(L(pos).revenue, false); assert.equal(L(pos).ids.trip, "P1");
});

test("stopping pattern: next stop, remaining calls and estimated times follow the delay", () => {
  const trip = by("G2.2300"), train = { trip, stopIdx: 0, stage: "line_run", lateS: 300 };
  const a = stopsAhead(train);
  assert.equal(a.next.name, "Malton"); assert.equal(a.lateMin, 5);
  assert.equal(a.remaining.at(-1).name, "Kitchener"); assert.ok(a.remaining.at(-1).terminus);
  assert.ok(!a.remaining.some((r) => r.name === "Guelph"), "express skips Guelph");
  assert.equal(a.next.eta - a.next.sched, 300);
  assert.deepEqual(patternOf(trip).skipped, ["guelph"]);
  assert.equal(cpName("UNI.union"), "Union Station");
});

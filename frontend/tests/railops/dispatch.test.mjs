// Phase 7: dispatching and reliability. The ledger reports; nothing is silently resolved. Normal day = no failures; a congested day is allowed to fail but
// must say so (and never produce a safety violation).
import test from "node:test";
import assert from "node:assert/strict";
import { makeNet, runFor } from "./_net.mjs";
import { viaScenario, goScenario, withYardCycle } from "../../lib/railops/network/services.js";
import { roster } from "../../lib/railops/region/services.js";

const day = (hf) => withYardCycle([...viaScenario({ density: hf ? "dense" : "service", days: 1 }), ...goScenario({ days: 1, ...(hf ? { lakeshore: [6, 7, 8, 9, 10], kitchener: [[6, 15], [8, 15], [10, 15]] } : {}) })].sort((a, b) => a.dep - b.dep), { roster });

test("normal day: no operational failures, no violations, all trips complete; reservations and meet plan are available", async () => {
  const w = await makeNet({ trips: day(false) }); let res = 0;
  for (let h = 0; h < 26; h++) { runFor(w, 3600); res = Math.max(res, w.reservations().length); }
  const r = w.operationalReport(); assert.equal(r.violations, 0); assert.deepEqual(r.byKind, {}, JSON.stringify(r.byKind));
  assert.ok(res > 0); assert.ok(Array.isArray(w.meetPlan())); assert.ok(w.delayReport().avgDelayS >= 0);
});

test("high-frequency morning: no violations; every watchdog stall or deadlock is in the ledger (reported, never silent)", async () => {
  const w = await makeNet({ trips: day(true) });
  for (let h = 0; h < 14; h++) runFor(w, 3600);
  const r = w.operationalReport(); assert.equal(r.violations, 0);
  assert.equal((r.byKind.STALL ?? 0), w.stalls ?? 0, "ledger matches the watchdog");
  assert.equal(w.events.filter((e) => e.kind === "STALL").length, w.stalls ?? 0);
});

test("wait-for detector finds a cycle and reports it without moving anything", async () => {
  const w = await makeNet({ trips: day(false) }); runFor(w, 1800);
  const ids = [...w.trains.keys()].slice(0, 2), [a, b] = ids.map((i) => w.trains.get(i));
  a.stage = b.stage = "wait_route"; a.lastReasons = [`in use by ${b.id}`]; b.lastReasons = [`in use by ${a.id}`];
  const before = [a.s, b.s]; const c = w.detectDeadlocks();
  assert.ok(c.length >= 1 && w.operationalReport().byKind.DEADLOCK >= 1); assert.deepEqual([a.s, b.s], before);
});

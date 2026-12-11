// Benchmark harness: identical scenario + seed under a given controller; returns comparable metrics. Deterministic.
import { makeNet, runFor } from "./_net.mjs";
import { viaScenario, goScenario, withYardCycle } from "../../lib/railops/network/services.js";
import { roster } from "../../lib/railops/region/services.js";
export const scenarioTrips = (kind) => {
  const hf = kind === "hf";
  const via = viaScenario({ density: hf ? "dense" : "service", through: false, days: 1 });
  const go = goScenario({ days: 1, ...(hf ? { lakeshore: [6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18], kitchener: [[6, 15], [8, 15], [10, 15], [14, 15], [16, 15], [17, 45]] } : {}) });
  return withYardCycle([...via, ...go].sort((a, b) => a.dep - b.dep), { roster });
};
export async function runScenario({ controller = "tms-1", mode = "autonomous", kind = "normal", hours = 26, seed = 7, setup = null } = {}) {
  const w = await makeNet({ trips: scenarioTrips(kind), seed, tmsController: controller, tmsMode: mode }); setup?.(w);
  const t0 = Date.now(); for (let h = 0; h < hours; h++) runFor(w, 3600); const wall = Date.now() - t0;
  const trips = w.trips.filter((t) => t.kind !== "yard"), done = trips.filter((t) => t.state === "complete"), r = w.operationalReport(), ev = w.events;
  const delays = [...w.trains.values()].map((t) => Math.max(0, t.lateS ?? 0)), pax = (x) => x.stops.reduce((a, s) => a + (s.board ?? 0), 0);
  return { controller, mode, kind, hours, completed: done.length, planned: trips.length, avgDelayS: w.stats.arrivals ? Math.round(w.stats.delaySum / w.stats.arrivals) : 0, maxDelayS: Math.round(Math.max(0, ...delays)),
    paxDelayMin: Math.round(w.tms.log.rows("service").reduce((a, r) => a + Math.max(0, r.delay_s) * (r.pax || 0), 0) / 60), serviceRows: w.tms.log.rows("service").length, missed: r.missed.length, stalls: w.stalls ?? 0, deadlocks: r.byKind.DEADLOCK ?? 0, failures: r.total, violations: w.violations,
    meets: w.stats.holdsForMeet, holds: w.tms.stats.holds, decisions: w.tms.decisions.length, planCpuMs: Math.round(w.tms.stats.cpuMs), maxTickMs: +w.tms.stats.maxCpuMs.toFixed(1), wallS: +(wall / 1000).toFixed(1), fleet: w.trains.size, w };
}

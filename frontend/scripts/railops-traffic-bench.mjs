// Reactive vs autonomous traffic management under identical conditions.
//   node --no-warnings scripts/railops-traffic-bench.mjs [scenario ...] [--hours N] [--out dir]
// Prints a comparison table and writes <out>/<scenario>.<controller>.json (+ CSV streams) when --out is given.
import { mkdirSync, writeFileSync } from "node:fs";
import { makeNet } from "../tests/railops/_net.mjs";
import { SCENARIOS, runScenario } from "../lib/railops/traffic/scenarios.js";
const a = process.argv.slice(2), opt = (k) => { const i = a.indexOf(k); return i >= 0 ? a.splice(i, 2)[1] : null; };
const hours = opt("--hours"), out = opt("--out"), names = a.length ? a : ["normal", "dense", "failures"];
if (out) mkdirSync(out, { recursive: true });
const rows = [];
for (const n of names) for (const c of ["reactive", "autonomous"]) {
  const r = await runScenario(n, c, (trips) => makeNet({ trips }), { hours: hours ? Number(hours) : null });
  rows.push(r.metrics);
  if (out) { writeFileSync(`${out}/${n}.${c}.json`, JSON.stringify({ metrics: r.metrics, ...r.recorder.toJSON() })); for (const s of ["service", "conflict", "decision"]) writeFileSync(`${out}/${n}.${c}.${s}.csv`, r.recorder.toCSV(s)); }
  console.log(JSON.stringify(r.metrics));
}
console.table(rows.map((m) => ({ scenario: m.scenario, ctl: m.controller, done: `${m.completed}/${m.revenueTrips}`, missed: m.missedDepartures, viol: m.violations, stalls: m.stalls, deadlocks: m.deadlocks, delayS: m.meanDelayS, viaS: m.delayByService?.via, goS: m.delayByService?.go, waitMin: m.conflictWaitMin, util: m.fleetUtilization, fleetOk: m.conservation.ok, wallS: m.wallS })));

// Compare traffic-management controllers on identical scenarios (same seed, timetable, infrastructure).
//   node scripts/railops-benchmark.mjs [normal|hf] [hours] > docs/…   (prints a JSON table; only measured numbers are reported)
import { runScenario } from "../tests/railops/_bench.mjs";
const kind = process.argv[2] ?? "normal", hours = +(process.argv[3] ?? 26), rows = [];
for (const controller of ["reactive", "tms-1"]) { const { w, ...m } = await runScenario({ controller, kind, hours }); rows.push(m); }
console.log(JSON.stringify({ kind, hours, seed: 7, rows }, null, 1));

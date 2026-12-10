// Simulation and streaming benchmarks (headless, node). `node scripts/railops-bench.mjs`
import { performance } from "node:perf_hooks";
import { getRA, nodeIO } from "../tests/railops/_ra.mjs";
import { loadCorridorData } from "../lib/railops/region/data.js";
import { RegionWorld } from "../lib/railops/region/world.js";
import { SpatialIndex } from "../lib/railops/region/spatial.js";
const RA = await getRA(); let t = performance.now(); const D = await loadCorridorData(nodeIO, RA); console.log(`data load           ${(performance.now() - t).toFixed(0)} ms`);
t = performance.now(); const w = new RegionWorld({ RA, D }); console.log(`world build         ${(performance.now() - t).toFixed(0)} ms  (${Object.keys(w.net.edges).length} edges, ${Object.keys(w.net.switches).length} switches)`);
t = performance.now(); const idx = new SpatialIndex(w.net); console.log(`spatial index       ${(performance.now() - t).toFixed(0)} ms  (${idx.samples} samples, ${idx.tiles.size} tiles)`);
const stepCost = (label, sec) => { const t0 = performance.now(); const n = sec * 10; for (let i = 0; i < n; i++) w.substep(); const ms = performance.now() - t0, active = [...w.trains.values()].filter((x) => x.phase !== "gone").length; console.log(`sim ${label.padEnd(14)} ${(ms / n).toFixed(3)} ms/substep, ${(ms / sec).toFixed(2)} ms per sim-second, ${active} trains`); };
stepCost("04:00-05:00", 3600); stepCost("05:00-09:00", 4 * 3600); stepCost("09:00-13:00", 4 * 3600);
const per = 0.1, budget = 16.7; console.log(`\nAt x1 a frame needs ~${(per * 1000 / 60).toFixed(2)} substeps; at x32 about ${(32 / 60 * 10).toFixed(1)} substeps/frame.`);

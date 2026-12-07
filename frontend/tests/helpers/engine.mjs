import { RailOpsEngine } from "../../lib/railops/engine.ts";
import { buildScenario } from "../../lib/railops/scenarios/via-toronto-kitchener.ts";
import { loadBundle } from "./upstream.mjs";

const bundle = await loadBundle();
export { bundle };
export function make(id, opts) { return new RailOpsEngine(buildScenario(id), bundle, opts); }
export function run(id, seconds, opts) { const e = make(id, opts); e.advanceTo(seconds); return e; }

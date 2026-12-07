// The timetable is DERIVED: scheduled running time = free-run time on the pinned upstream physics + an assumed pad.
// If an upstream upgrade changes free-run times materially this test says so (and the PLAN constants need review).
import test from "node:test";
import assert from "node:assert/strict";
import { run } from "./helpers/engine.mjs";
import { PLAN } from "../lib/railops/scenarios/via-toronto-kitchener.ts";

test("[software] scheduled running times are achievable and carry a 3-12% pad over the free-run time", () => {
  const e = run("single-train", 3 * 3600);
  const [u, g, k] = e.stopRecords;
  const free1 = (g.actArr - u.actDep) / 60, free2 = (k.actArr - g.actDep) / 60;
  for (const [free, plan, name] of [[free1, PLAN.toGuelphMin, "Toronto-Guelph"], [free2, PLAN.guelphToKitchenerMin, "Guelph-Kitchener"]]) {
    const pad = plan / free - 1;
    assert.ok(pad > 0.03 && pad < 0.12, `${name}: free ${free.toFixed(1)} min, plan ${plan} min, pad ${(pad * 100).toFixed(1)}%`);
  }
});

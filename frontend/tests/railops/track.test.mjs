// Phase 2: permanent track infrastructure. The intentional second main Ottawa – Smiths Falls is real graph (sections, block pieces, a trailing
// turnout, copied signals), flagged as an upgrade and kept apart from sourced configuration; opposing trains pass without a meet hold.
import test from "node:test";
import assert from "node:assert/strict";
import { makeNet } from "./_net.mjs";

test("second main is built as flagged graph: sections, block pieces, merge turnout, signals", async () => {
  const w = await makeNet({ trips: [] }), net = w.net, S = w.D.second;
  assert.ok(S.sections.length >= 30 && S.blocks.length >= 10, `sections ${S.sections.length} blocks ${S.blocks.length}`);
  for (const id of [...S.sections, ...S.blocks]) { const e = net.edges[id]; assert.ok(e, id); assert.equal(e.second, true); assert.equal(e.upgrade, "intentional"); assert.equal(e.trackNo, 2); assert.ok(e.length > 0); }
  assert.ok(Object.values(net.edges).some((e) => e.doubled), "primary edges marked doubled");
  const sw = net.switches["B32.E1"]; assert.ok(sw, "merge turnout"); assert.ok(sw.reverse && sw.normal && sw.toe);
  assert.ok(w.signals.filter((s) => s.upgrade || String(s.id).endsWith(".2")).length >= 20, "block signals copied to the second main");
});

test("both mains connect Smiths Falls to the Ottawa approach (nothing dangling)", async () => {
  const w = await makeNet({ trips: [] }), net = w.net;
  for (const id of w.D.second.sections) { const e = net.edges[id]; assert.ok(net.endsAt(e.start_node).length >= 1 && net.endsAt(e.end_node).length >= 1, id); }
  const ends = new Set(w.D.second.sections.map((i) => net.edges[i].end_node)); assert.ok(ends.size > 20);
});

test("through service uses the second main: trains occupy it, no violations", async () => {
  const { viaScenario } = await import("../../lib/railops/network/services.js");
  const { runFor } = await import("./_net.mjs");
  const w = await makeNet({ trips: viaScenario({ through: true, days: 1 }) }), used = new Set(), prim = new Set();
  for (let i = 0; i < 14 * 12; i++) { runFor(w, 300); for (const tr of w.trains.values()) for (const e of tr.coverage()) { const E = w.net.edges[e]; if (E?.second) used.add(tr.id); else if (E?.doubled) prim.add(tr.id); } }
  assert.ok(used.size >= 2, `trains on second main: ${[...used]}`); assert.ok(prim.size >= 2, "primary still used");
  assert.equal(w.violations?.length ?? 0, 0);
});

test("track-configuration doc generator runs and separates upgrade from sourced", async () => {
  const { execFileSync } = await import("node:child_process");
  execFileSync("node", ["--no-warnings", "scripts/railops-track-config.mjs"], { stdio: "pipe" });
  const fs = await import("node:fs"); const t = fs.readFileSync(new URL("../../../docs/railops-track-configuration.md", import.meta.url), "utf8");
  assert.match(t, /INTENTIONAL UPGRADE/); assert.match(t, /SOURCED/); assert.match(t, /ASSUMED/);
});

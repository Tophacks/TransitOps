// Sourced Kitchener-line corrections (Metrolinx infrastructure as built) applied through the overlay export: the corrected graph is what
// the simulation runs on, the pinned RailwayAssets export is untouched, and nothing planned is presented as existing.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { netData, makeNet } from "./_net.mjs";
import { nodeIO } from "./_ra.mjs";
import { NET_FILE } from "../../lib/railops/network/build.js";

test("the corrected export carries the sourced corrections and their provenance; planned work is not modelled", async () => {
  const { N } = await netData(), W = Object.fromEntries(N.windows.map((w) => [w.id, w]));
  assert.ok(N.overlay?.applied?.length === 3, "overlay provenance in the export");
  assert.equal(W["SAR.guelph"].tracks, 2, "Guelph Central: second track and platform");
  assert.match(W["SAR.breslau"].status, /^SOURCED/); assert.ok(W["SAR.breslau"].x1 - W["SAR.breslau"].x0 > 2600, "Breslau loop window covers the 2.6 km passing track");
  const sar = N.lines.find((l) => l.code === "SAR"); assert.equal(sar.main_tracks[0].count, 3); assert.equal(sar.main_tracks[0].status, "sourced");
  const unionMalton = new Set(N.edges.filter((e) => e.section === "UNI.union~SAR.malton").map((e) => e.track)); assert.deepEqual([...unionMalton].sort(), [1, 2, 3], "three mains Union - Malton");
  assert.ok(!W["SAR.acton"], "Acton passing track is planned, not modelled");
  for (const c of N.overlay.applied) assert.ok(c.sources.length && c.sources.every((u) => /^https:\/\//.test(u)), `${c.id} cites its sources`);
  // the vendored pinned export is unchanged (still the original two mains, one track at Guelph)
  const pinned = JSON.parse(readFileSync(new URL(`../../public/railops/ra/${NET_FILE}`, import.meta.url), "utf8"));
  assert.equal(pinned.windows.find((w) => w.id === "SAR.guelph").tracks, 1); assert.ok(!pinned.overlay);
  assert.ok(nodeIO);
});

test("the simulation runs on the corrected graph: Guelph and Breslau are passing places, Union - Malton has three main tracks", async () => {
  const w = await makeNet({ trips: [] });
  assert.ok(w.cps["SAR.guelph"].passing, "Guelph can hold a meet now");
  assert.equal(w.cps["SAR.guelph"].platformTracks?.length ?? w.cps["SAR.guelph"].window?.tracks, 2);
  const t3 = Object.values(w.net.edges).filter((e) => e.section === "UNI.union~SAR.malton" && e.trackNo === 3);
  assert.ok(t3.length > 0 && t3.every((e) => e.length > 0), "third main exists as real graph edges");
  assert.ok(!w.stretchList.some((s) => s.edges.some((e) => w.net.edges[e]?.section === "UNI.union~SAR.malton")), "a multi-track section is not a single-track stretch");
});

test("a train held at its own destination never runs on past it: on a platform it terminates there, otherwise it waits", async () => {
  const w = await makeNet({ trips: [] }), info = w.cps["SAR.kitchener"], plat = info.platformTracks[0], other = info.tracks.find((t) => !info.platformTracks.includes(t));
  const edgeOf = (tid) => Object.keys(w.net.edges).find((e) => e.startsWith(`${tid}.`) && w.net.edges[e].cp === "SAR.kitchener");
  const trip = { id: "T", origin: "UNI.union", dest: "SAR.kitchener", stops: [{ cp: "UNI.union" }, { cp: "SAR.kitchener" }], state: "running" };
  const mk = (tid) => ({ id: "X", label: "X", stage: "line_hold", phase: "standing", trip, stopIdx: 0, want: { type: "cpberth", purpose: "hold", cp: "SAR.kitchener", track: tid }, _edge: edgeOf(tid) });
  w._frontEdge = (tr) => [null, [tr._edge, -1]];
  const a = mk(plat); assert.ok(a._edge);
  assert.equal(w._planLeg(a), null); assert.equal(a.stage, "line_stop", "held on a platform of its destination: that is the terminal stop"); assert.equal(a.terminal, true);
  if (other) {
    w._trackFree = (t) => t === other;                     // every platform taken
    const b = mk(other); assert.ok(b._edge);
    assert.equal(w._planLeg(b), null, "keeps waiting at its destination instead of planning onward");
    assert.match(b.holdWhy, /its destination/);
  }
});

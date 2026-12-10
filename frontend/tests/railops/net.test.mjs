// Ottawa - Sarnia persistent corridor simulation: data provenance, safety, persistence of trains / crews / passengers through Toronto
// Union, exact snapshot resume, incidents. The upstream-derived part uses the vendored RailwayAssets files (nothing mocked).
import test from "node:test";
import assert from "node:assert/strict";
import { nodeIO } from "./_ra.mjs";
import { corridorFromIO, buildCorridor, PATTERNS, DIAGRAMS, legTimetable, HUB, UPSTREAM, ASSUMED } from "../../lib/railops/net/corridor.js";
import { CorridorSim } from "../../lib/railops/net/sim.js";
import { RNG } from "../../lib/railops/net/rng.js";
import { serialize, deserialize, save, load, openRun, clear, KEY } from "../../lib/railops/net/persist.js";

const C = await corridorFromIO(nodeIO);
const mem = () => { const m = new Map(); return { getItem: (k) => m.get(k) ?? null, setItem: (k, v) => m.set(k, v), removeItem: (k) => m.delete(k), m }; };
const fresh = (seed = 7) => CorridorSim.create(C, { seed, start: 4 * 3600 });

test("corridor: Ottawa to Sarnia is one chained line; only Ottawa - Brockville comes from RailwayAssets and the rest is labelled assumed", () => {
  const ids = C.nodes.map((n) => n.id);
  assert.equal(ids[0], "OTT"); assert.equal(ids.at(-1), "SRN"); assert.ok(ids.includes("BRK") && ids.includes(HUB));
  assert.deepEqual(ids, [...C.nodes].sort((a, b) => a.km - b.km).map((n) => n.id));
  const up = C.nodes.filter((n) => n.status === UPSTREAM).map((n) => n.id);
  assert.deepEqual(up, ["OTT", "FF", "L2", "L1", "SF", "L0", "BRK"]);
  assert.ok(C.nodes.filter((n) => n.status === ASSUMED).length >= 20);
  // upstream chainage: CP windows are 109.6 / 94.9 / ... km from Brockville, so Ottawa - Brockville is ~108 km (alignment says ~111 km edge to edge)
  assert.ok(Math.abs(C.byId.BRK.km - 107.98) < 0.1, C.byId.BRK.km);
  assert.ok(Math.abs(C.byId.FF.km - 14.79) < 0.05);
  assert.ok(C.length > 700 && C.length < 900, C.length);
  const real = C.sections.filter((s) => s.status === UPSTREAM);
  assert.equal(real.length, 6); assert.ok(real.every((s) => s.tracks === 1));
  assert.equal(C.sections.find((s) => s.id === "OTT-FF").cap, C.speeds.section_kmh["FF-OTT"]);        // timetable-fitted caps from section_speeds.json
  assert.equal(C.sections.find((s) => s.id === "L0-BRK").cap, C.speeds.section_kmh["BRK-SF"]);
  // Union sits between a western and an eastern section, with single-move throats on both sides
  const u = C.byId[HUB]; assert.ok(u.km > C.byId.BRK.km && u.km < C.byId.SRN.km);
  assert.equal(C.sections.filter((s) => s.id.includes("UNION")).every((s) => s.tracks === 1 && s.cap === 25), true);
  assert.equal(u.berths, 6);
});

test("timetables: the through service runs Ottawa - Brockville - Union - Sarnia in one leg with a 20 minute Union stop", () => {
  const v = DIAGRAMS.find((d) => d.id === "V1");
  const tt = legTimetable(C, v, 0, 0), names = tt.map((x) => x.n);
  assert.deepEqual(names, PATTERNS.VIA_THRU);
  const u = tt.find((x) => x.n === HUB); assert.equal(u.dep - u.arr, 20 * 60);
  const h = tt.at(-1).arr / 3600; assert.ok(h > 7 && h < 10, `Ottawa - Sarnia ${h.toFixed(2)} h`);
  assert.deepEqual(legTimetable(C, v, 1, 0).map((x) => x.n), [...PATTERNS.VIA_THRU].reverse());
});

test("three days: no collision, no opposing move on single track, no berth overflow, nobody stuck, crews respect hours of service", () => {
  const sim = fresh(); let lastDeps = 0;
  for (let h = 0; h < 72; h++) {
    sim.advance(3600, 1);
    const s = sim.summary();
    assert.deepEqual(s.violations, { collision: 0, opposing: 0, hos: 0, overflow: 0 }, `${s.clock} ${JSON.stringify(s.violations)}`);
    if (h % 6 === 5) { const d = sim.s.stats.departures; assert.ok(d > lastDeps + 10, `trains stopped moving by ${s.clock}`); lastDeps = d; }
  }
  const worst = Math.max(...sim.s.trains.map((t) => t.delay));
  assert.ok(worst < 40 * 60, `worst current delay ${worst} s`);
  assert.ok(sim.s.stats.delivered > 5000, `delivered ${sim.s.stats.delivered}`);
  assert.ok(sim.summary().meanArrivalLateMin < 5);
  for (const c of sim.s.crews) if (c.status === "duty") assert.equal(sim.train(c.trainId).crew, c.id);          // a crew is on exactly one train
  for (const t of sim.s.trains) if (t.crew) assert.equal(sim.s.crews.find((c) => c.id === t.crew).trainId, t.id);
});

test("persistence through Union: one trainset, tracked from Ottawa to Sarnia, keeps its identity, changes crew at Union and keeps its through passengers", () => {
  const sim = fresh(3);
  // pick a through trainset about to leave Ottawa
  const id = "V3"; const tr = sim.train(id);
  let guard = 0; while (!(tr.dir === 1 && tr.sched[0]?.n === "OTT" && tr.stop === 0 && tr.state === "dwell" && sim.t >= tr.readyAt) && guard++ < 86400 * 2) sim.advance(30, 1);
  const visited = [], crews = [], loads = {};
  visited.push("OTT"); crews.push(tr.crew); loads.OTT = { ...tr.pax };
  let beforeUnion = null, afterUnion = null; guard = 0;
  while (guard++ < 40000) {
    sim.advance(10, 1);
    if ((tr.state === "dwell" || tr.state === "layover") && tr.v === 0) {
      const n = tr.sched[tr.stop].n;
      if (visited.at(-1) !== n) { visited.push(n); crews.push(tr.crew); loads[n] = { ...tr.pax }; }
      if (n === HUB && !beforeUnion) beforeUnion = { crew: tr.crew, pax: { ...tr.pax } };
      if (n === "KIT" && !afterUnion) afterUnion = { crew: tr.crew, pax: { ...tr.pax } };
    }
    if (tr.stop === tr.sched.length - 1 && tr.state === "layover") break;
  }
  assert.deepEqual(visited, PATTERNS.VIA_THRU, "same trainset served every stop Ottawa -> Sarnia");
  assert.equal(tr.id, id); assert.equal(tr.berth, "SRN");
  // crew: eastern district before Union, western after, never the same crew; both crews exist in the staff list
  const cr = (x) => sim.s.crews.find((c) => c.id === x);
  assert.equal(cr(crews[0]).district, "EAST"); assert.equal(cr(crews.at(-2)).district, "WEST");   // the crew is released at the terminal, so check the last stop before it
  assert.notEqual(beforeUnion.crew, afterUnion.crew);
  assert.ok(sim.s.log.some((l) => l.kind === "union" && l.text.includes(`${id} crew change at Toronto Union`)));
  // passengers: some boarded east of Union for west-of-Union stops stay on the train through Union (no forced transfer)
  const west = ["KIT", "STR", "LON", "SRN"];
  const carried = west.reduce((a, d) => a + (beforeUnion.pax[d] ?? 0), 0), stayed = west.reduce((a, d) => a + (afterUnion.pax[d] ?? 0), 0);
  assert.ok(carried > 0, "passengers bound beyond Union were on board at Union");
  assert.ok(stayed >= carried * 0.5, `${stayed} of ${carried} through passengers still on board after Union`);
});

test("Union is the shared hub: east and west services use its six platforms, passengers transfer between them, platforms never double-booked", () => {
  const sim = fresh(11); let sawEast = false, sawWest = false, maxBusy = 0;
  for (let i = 0; i < 48 * 60; i++) {
    sim.advance(60, 1);
    const hub = sim.hub(), busy = hub.platforms.filter((p) => p.train); maxBusy = Math.max(maxBusy, busy.length);
    const ids = busy.map((p) => p.train); assert.equal(new Set(ids).size, ids.length);
    assert.ok(sim.s.berths[HUB].length <= 6);
    for (const p of busy) { if (/^(GE|V)/.test(p.train) && sim.train(p.train).dir === 1) sawEast = true; if (/^(GK|V)/.test(p.train) && sim.train(p.train).dir === -1) sawWest = true; }
  }
  assert.ok(sawEast && sawWest && maxBusy >= 2, `maxBusy ${maxBusy}`);
  assert.ok(sim.s.stats.transfers > 200, `transfers ${sim.s.stats.transfers}`);
  // services from both sides called: GO Lakeshore East, GO Kitchener and VIA through trains
  const callers = new Set(sim.s.log.filter((l) => l.kind === "union").map((l) => l.text.split(" ")[0]));
  assert.ok([...callers].some((x) => x.startsWith("GE")) && [...callers].some((x) => x.startsWith("GK")) && [...callers].some((x) => x.startsWith("V")), [...callers].join());
});

test("snapshot / restore resumes exactly: restored and uninterrupted runs stay identical (trains, staff, passengers, locks, log)", () => {
  const a = fresh(5); a.advance(3 * 3600, 1);
  const text = serialize(a);
  const b = deserialize(C, text); assert.ok(b);
  a.advance(5 * 3600, 1); b.advance(5 * 3600, 1);
  assert.deepEqual(b.snapshot(), a.snapshot());
  assert.ok(a.s.trains.length === 12 && a.s.crews.length === 48);
});

test("persistence layer: save / load / open run, rejects other corridors and corrupt data", () => {
  const st = mem(), sim = fresh(2); sim.advance(1800, 1);
  save(st, sim); assert.ok(st.m.has(KEY));
  const r = openRun(st, C); assert.equal(r.resumed, true); assert.equal(r.sim.clock(), sim.clock()); assert.deepEqual(r.sim.snapshot(), sim.snapshot());
  const other = buildCorridor({ ...Object.fromEntries(["OTT", "FF", "L2", "L1", "SF", "L0", "BRK"].map((k) => [k, { s0: 1000, length: 600 }])) }, {});
  assert.equal(deserialize(other, st.getItem(KEY)), null);
  st.setItem(KEY, "{nope"); assert.equal(openRun(st, C, { seed: 1 }).resumed, false);
  clear(st); assert.equal(st.getItem(KEY), null);
  assert.equal(new RNG(9).next(), new RNG(9).next());
});

test("incidents: a closed single-track section holds trains without a conflict and the line recovers; restrictions slow trains; crew shortages hold departures", () => {
  const sim = fresh(4); sim.advance(2 * 3600, 1);
  sim.closeSection("SF-L0", 90, "track closed");
  let held = false;
  for (let i = 0; i < 6 * 60; i++) { sim.advance(60, 1); if (sim.s.trains.some((t) => /SF-L0 closed/.test(t.reason))) held = true; }
  assert.ok(held, "a train waited for the closure");
  assert.deepEqual(sim.summary().violations, { collision: 0, opposing: 0, hos: 0, overflow: 0 });
  assert.ok(sim.s.log.some((l) => l.text.startsWith("Cleared:")));
  // restriction
  const a = fresh(4), b = fresh(4); a.restrictSection("OTT-FF", 20, 600);
  a.advance(8 * 3600, 1); b.advance(8 * 3600, 1);
  assert.ok(a.s.stats.lateSum > b.s.stats.lateSum, "restriction increased lateness");
  // crew sickness at Ottawa: all EAST/OTT crews out -> a departure waits for a crew
  const c = fresh(9); for (const cr of c.s.crews.filter((x) => x.district === "EAST" && x.base === "OTT")) c.crewSick(cr.id);
  c.advance(10 * 3600, 1);
  assert.ok(c.s.stats.crewWaits > 0 || c.s.log.some((l) => /no rested/.test(l.text)));
  assert.equal(c.summary().violations.collision, 0);
  // failure of a trainset holds it and the ones behind it
  const f = fresh(6); f.advance(3600, 1); f.failTrain("GE1", 40); f.advance(3600, 1);
  assert.ok(f.train("GE1").failedUntil > 0); assert.equal(f.summary().violations.collision, 0);
});

test("detail windows: trains inside a detailed control point window are listed for hand-over to the Ottawa world / infrastructure gallery", () => {
  const sim = fresh(8);
  const w = sim.detailWindows(2);
  for (const k of ["OTT", "FF", "SF", "BRK", HUB]) assert.ok(k in w, k);
  assert.ok(Object.values(w).some((x) => x.length > 0));
  for (const n of C.nodes.filter((n) => n.cp || n.id === HUB)) assert.ok(typeof n.env === "string", n.id);
});

test("fuzzed incidents (closures, restrictions, failures, sick crews) over 6 days never break safety and the line always recovers", () => {
  for (const seed of [1, 2, 3]) {
    const sim = fresh(seed), r = new RNG(seed * 99);
    for (let h = 0; h < 24 * 6; h++) {
      if (h % 7 === 3) { const sec = C.sections[r.int(C.sections.length)], k = r.int(3); if (k === 0) sim.closeSection(sec.id, 20 + r.int(60)); else if (k === 1) sim.restrictSection(sec.id, 40, 120); else sim.failTrain(r.pick(sim.s.trains).id, 15 + r.int(40)); }
      if (h % 31 === 5) sim.crewSick(r.pick(sim.s.crews).id);
      sim.advance(3600);
    }
    sim.advance(6 * 3600);                       // let it settle with no new incidents
    const s = sim.summary();
    assert.deepEqual(s.violations, { collision: 0, opposing: 0, hos: 0, overflow: 0 }, `seed ${seed}`);
    assert.ok(sim.s.stats.departures > 5000, `seed ${seed} departures ${sim.s.stats.departures}`);
    assert.ok(Math.max(...sim.s.trains.map((t) => t.delay)) < 4 * 3600, `seed ${seed} still delayed`);
  }
});

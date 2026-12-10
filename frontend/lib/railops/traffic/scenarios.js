// Reproducible validation scenarios and the reactive-vs-autonomous comparison. Every run is fully determined by (scenario, controller, seed,
// hours): same inputs give the same metrics (wall-clock figures aside). Scenarios build trips from the network scenario generators.
import { viaScenario, goScenario, withYardCycle } from "../network/services.js";
import { roster } from "../region/services.js";
import { installTraffic } from "./install.js";
import { attachCommands } from "./commands.js";
import { Recorder } from "./recorder.js";
import { conservation } from "./fleetplan.js";

export const SCENARIOS = {
  normal:   { hours: 26, desc: "assumed normal service day: VIA + GO",                       build: () => day({ density: "service" }) },
  dense:    { hours: 26, desc: "increased frequencies: 6+4 VIA pairs, GO Lakeshore hourly, 3 Kitchener pairs", build: () => day({ density: "dense", go: { lakeshore: [6, 7, 8, 9, 10], kitchener: [[6, 15], [8, 15], [10, 15]] } }) },
  failures: { hours: 26, desc: "dense day with equipment failures: held departures and a set sent to maintenance", build: () => day({ density: "dense", go: { lakeshore: [6, 7, 8, 9, 10], kitchener: [[6, 15], [8, 15], [10, 15]] } }), faults: [{ t: 7 * 3600, kind: "hold", mins: 45 }, { t: 9 * 3600, kind: "hold", mins: 30 }, { t: 11 * 3600, kind: "maintenance" }] },
  multiday: { hours: 74, desc: "three consecutive service days",                              build: () => day({ density: "service", days: 3 }) },
};
function day({ density, go = {}, days = 1 }) {
  return withYardCycle([...viaScenario({ density, days }), ...goScenario({ days, ...go })].sort((a, b) => a.dep - b.dep), { roster });
}
/** Run one scenario under one controller. `makeWorld(trips)` builds the (Net)World; kept as an argument so tests/scripts own the data loading. */
export async function runScenario(name, controller, makeWorld, { hours = null, seed = 1, record = true, options = {} } = {}) {
  const sc = SCENARIOS[name]; if (!sc) throw new Error(`unknown scenario ${name}`);
  const trips = sc.build(), H = hours ?? sc.hours, w = await makeWorld(trips, seed);
  const rec = record ? new Recorder(w, { scenario: name, seed, controller, version: controller === "autonomous" ? "tm-1.0.0" : null }) : null;
  attachCommands(w); if (controller === "autonomous") installTraffic(w, { recorder: rec, ...options });
  { const o = w._enterLineStop; if (o) { w._tmDelay = { via: [0, 0], go: [0, 0] }; w._enterLineStop = function (tr, g) { const r = o.call(this, tr, g); if (tr.trip && !tr.trip.kind && tr.lateS != null) { const d = w._tmDelay[tr.trip.service === "go" ? "go" : "via"]; d[0] += Math.max(0, tr.lateS); d[1]++; } return r; }; } }
  const faults = [...(sc.faults ?? [])]; let movingS = 0, liveS = 0, waitS = 0; const t0 = performance.now(), dt = 60, steps = Math.round(dt / w.dt);
  for (let t = 0; t < H * 3600; t += dt) {
    for (let i = 0; i < steps; i++) w.substep();
    for (const tr of w.trains.values()) if (tr.phase !== "gone" && !["stabled", "yard_work"].includes(tr.stage) && tr.trip?.state === "running") { liveS += dt; if (tr.moving) movingS += dt; }
    for (const tr of w.trains.values()) if (tr.phase !== "gone" && !tr.moving && tr.trip?.state === "running" && ["wait_route", "line_hold"].includes(tr.stage)) waitS += dt;
    while (faults.length && w.t >= faults[0].t) inject(w, faults.shift());
  }
  const arrOrig = w._enterLineStop; const r = w.operationalReport(), complete = trips.filter((x) => x.state === "complete" && !x.kind).length, rev = trips.filter((x) => !x.kind).length, st = w.stats ?? {};
  const m = { scenario: name, controller, seed, hours: H, revenueTrips: rev, completed: complete, missedDepartures: r.missed.length, violations: w.violations,
    stalls: r.byKind.STALL ?? 0, deadlocks: r.byKind.DEADLOCK ?? 0, failuresTotal: r.total, meanDelayS: st.arrivals ? Math.round(st.delaySum / st.arrivals) : 0, arrivals: st.arrivals ?? 0,
    fleetUtilization: liveS ? +(movingS / liveS).toFixed(3) : 0, conflictWaitMin: Math.round(waitS / 60), delayByService: w._tmDelay ? Object.fromEntries(Object.entries(w._tmDelay).map(([k, v]) => [k, v[1] ? Math.round(v[0] / v[1]) : 0])) : null, conservation: conservation(w), wallS: +((performance.now() - t0) / 1000).toFixed(1) };
  if (w.tm) m.traffic = { ...w.tm.stats, planMs: Math.round(w.tm.stats.planMs), version: w.tm.version };
  return { metrics: m, world: w, recorder: rec };
}
function inject(w, f) {
  const live = [...w.trains.values()].filter((t) => t.phase !== "gone" && t.trip?.state === "running" && !t.trip.kind).sort((a, b) => (a.id < b.id ? -1 : 1));
  const tr = live[Math.floor(live.length / 2)]; if (!tr) return;
  if (f.kind === "hold") { w.holdDeparture(tr.id, true, "equipment failure"); (w._faultRel ??= []).push({ id: tr.id, at: w.t + f.mins * 60 }); w.emit("equipment_failure", { train: tr.id, mins: f.mins }); if (!w._faultHook) { w._faultHook = true; const o = w.dispatch; w.dispatch = function () { for (const x of this._faultRel) if (x.at <= this.t && !x.done) { x.done = true; this.holdDeparture(x.id, false, "repaired"); } return o.call(this); }; } }
  else if (f.kind === "maintenance") { const y = w.yardRec?.("via.toronto-maintenance-centre"); const via = live.find((t) => (t.set?.service ?? "via") === "via"); if (y && via) { w.sendToMaintenance(via.id, y.id, {}); w.emit("equipment_failure", { train: via.id, kind: "maintenance" }); } }
}
/** Identical conditions, both controllers; the comparison table plus the verdict on the hard requirements. */
export async function compare(name, makeWorld, o = {}) {
  const reactive = await runScenario(name, "reactive", makeWorld, o), auto = await runScenario(name, "autonomous", makeWorld, o);
  const a = reactive.metrics, b = auto.metrics;
  return { scenario: name, reactive: a, autonomous: b, safety: a.violations === 0 && b.violations === 0, conserved: a.conservation.ok && b.conservation.ok,
    delta: { completed: b.completed - a.completed, missed: b.missedDepartures - a.missedDepartures, meanDelayS: b.meanDelayS - a.meanDelayS, stalls: b.stalls - a.stalls, wallS: +(b.wallS - a.wallS).toFixed(1) } };
}

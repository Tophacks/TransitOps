// Ready-to-play scenarios. A preset is ONLY a starting condition: a clock time, an optional service plan (the same `lines` documents the
// Lines panel edits and `applyLines` applies, so stock is never invented) and, for one preset, the infrastructure variant. Everything
// else is the ordinary simulation: no preset moves a vehicle, edits the railway or bypasses the interlocking.
//   basis "typical"      - the pattern follows published service (VIA / GO) as far as the project models it; times are simplified
//   basis "hypothetical" - a "what if": it does not describe a service that operates
import { DEFAULT_LINES, parseHM } from "./lines.js";

const withLine = (id, patch) => (lines) => lines.map((l) => (l.id === id ? { ...l, ...patch } : l));
const freq = (from, to, headwayMin) => ({ mode: "frequency", periods: [{ name: "peak", from, to, headwayMin }], times: [] });
const pipe = (...fs) => (lines) => fs.reduce((a, f) => f(a), lines);

export const PRESETS = [
  { id: "morning", name: "Normal morning operations", basis: "typical", clock: "05:30", focus: "OTT", infra: "double-ottawa",
    blurb: "The usual early VIA departures from Ottawa and Toronto with the first GO trains. A good place to start.", plan: null },
  { id: "go-rush", name: "GO rush hour", basis: "typical", clock: "05:40", focus: "UNI.union", infra: "double-ottawa",
    blurb: "Morning peak on the Lakeshore East and Kitchener lines (simplified: real GO peak frequencies are higher).",
    plan: pipe(withLine("go-lakeshore-east", freq("06:00", "09:30", 20)), withLine("go-kitchener", freq("06:15", "09:15", 30))) },
  { id: "kitchener", name: "Kitchener service expansion", basis: "hypothetical", clock: "05:30", focus: "SAR.kitchener", infra: "double-ottawa",
    blurb: "What if the Kitchener line ran every 30 minutes all day? Watch the single-track sections and the layover yards fill up.",
    plan: withLine("go-kitchener", freq("06:00", "20:00", 30)) },
  { id: "union-congestion", name: "Union Station congestion", basis: "hypothetical", clock: "06:00", focus: "UNI.union", infra: "double-ottawa",
    blurb: "Far more VIA and GO trains than Union's platforms were planned for. See how the dispatcher queues arrivals.",
    plan: pipe(withLine("via-ott-uni", freq("06:00", "11:00", 60)), withLine("via-uni-sar", freq("06:30", "12:00", 90)), withLine("go-lakeshore-east", freq("06:00", "10:00", 15)), withLine("go-kitchener", freq("06:15", "10:15", 20))) },
  { id: "willowbrook", name: "Willowbrook train assembly and dispatch", basis: "hypothetical", clock: "04:30", focus: "YARD.go.willowbrook-rmf", infra: "double-ottawa",
    blurb: "Extra early GO departures need trains that do not exist yet: watch them being assembled in the yards and sent to Union.",
    plan: withLine("go-lakeshore-east", freq("05:00", "08:00", 30)) },
  { id: "via-shortage", name: "VIA fleet shortage", basis: "hypothetical", clock: "05:30", focus: "OTT", infra: "double-ottawa",
    blurb: "Demand for VIA trains greater than the sets VIA owns. Departures that cannot be covered are reported, never invented.",
    plan: pipe(withLine("via-ott-uni", freq("06:00", "18:00", 90)), withLine("via-uni-sar", freq("06:30", "18:00", 120))) },
  { id: "track-double", name: "Double track Ottawa – Smiths Falls", basis: "hypothetical", clock: "05:30", focus: "FF", infra: "double-ottawa",
    blurb: "A simulation upgrade: a second main between Ottawa and Smiths Falls. Compare with the single-track variant at the same frequency.",
    plan: withLine("via-ott-uni", freq("06:00", "12:00", 60)) },
  { id: "track-single", name: "Single track Ottawa – Smiths Falls", basis: "typical", clock: "05:30", focus: "FF", infra: "single",
    blurb: "The real configuration: one main track with passing sidings. Same service as the double-track variant; trains must meet and wait.",
    plan: withLine("via-ott-uni", freq("06:00", "12:00", 60)) },
];
export const presetById = (id) => PRESETS.find((p) => p.id === id) ?? null;
export const BASIS_TEXT = { typical: "Follows published service (simplified)", hypothetical: "Hypothetical: not a real service" };

/** Everything needed to start a preset: world options, the plan to apply at start and the start time in world seconds. */
export function presetSetup(id) {
  const p = presetById(id); if (!p) return null;
  const lines = p.plan ? p.plan(JSON.parse(JSON.stringify(DEFAULT_LINES))) : null;
  return { preset: p, worldOptions: { noSecondMain: p.infra === "single" }, lines, startT: Math.max(0, parseHM(p.clock)) };
}

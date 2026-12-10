// Fleet allocation view and frequency requests. The machinery is the existing one (lines -> trips -> assignTrips -> mobilize -> assembly /
// shunting in the yards, owned by the yard subsystem); this module asks it for a change and then reports honestly what happened:
//   REQUESTED  what the line plan asks for (trips of the plan)
//   FEASIBLE   what has a physical set assigned (existing set, or stock mobilized from a yard with a planned assembly), the rest is listed as unserved with a reason
//   DELIVERED  what actually ran (trip complete / running) by now
// Conservation is checked independently of the registry: the vehicle count never changes and no consist is on two trains.
import { analyseLines, outboundTimes, fmtHM, DEFAULT_LINES } from "../network/lines.js";

const revenue = (t) => !t.kind;
export function fleetAllocation(w, { now = w.t } = {}) {
  const lines = w._lines ?? DEFAULT_LINES, trips = (w.ros?.sets ?? []).flatMap((s) => s.trips.map((t) => ({ t, set: s })));
  const unserved = w.unserved ?? [], out = { t: Math.round(now), lines: [], unserved: unserved.map((u) => ({ trip: u.trip.id, line: u.trip.lineId ?? null, dep: fmtHM(u.trip.dep), reason: u.reason })), conservation: conservation(w) };
  for (const l of lines) {
    const mine = trips.filter((x) => revenue(x.t) && x.t.lineId === l.id && x.t.state !== "cancelled"), un = unserved.filter((u) => u.trip.lineId === l.id), requested = mine.length + un.length;
    const due = (x) => x.t.dep <= now, delivered = mine.filter((x) => x.t.state === "complete").length, departed = mine.filter((x) => due(x) && ["running", "complete"].includes(x.t.state)).length;
    const dueTotal = mine.filter(due).length + un.filter((u) => u.trip.dep <= now).length, times = l.enabled ? outboundTimes(l) : [];
    out.lines.push({ id: l.id, code: l.code, service: l.service, enabled: !!l.enabled, requestedTrips: requested, feasibleTrips: mine.length, deliveredTrips: delivered, dueTrips: dueTotal, departedOfDue: departed, missed: un.filter((u) => u.trip.dep <= now).length, unserved: un.length,
      requestedHeadwayMin: times.length > 1 ? Math.round(Math.min(...times.slice(1).map((x, i) => (x - times[i]) / 60))) : null, sets: new Set(mine.map((x) => x.set.id)).size, mobilized: mine.filter((x) => x.t.mobilization).length });
  }
  return out;
}
/** Independent conservation check: vehicle count constant, every consist on at most one train, every live train's consist registered once. */
export function conservation(w) {
  const f = w.nfleet; if (!f) return { ok: true, note: "no registry" };
  const problems = [], a = f.audit?.(); if (a && !a.ok) problems.push(...a.problems);
  const seen = new Map(); for (const t of w.trains.values()) { if (t.phase === "gone" || !t.consistId) continue; if (seen.has(t.consistId)) problems.push(`consist ${t.consistId} is on ${seen.get(t.consistId)} and ${t.id}`); seen.set(t.consistId, t.id); if (!f.consists.has(t.consistId)) problems.push(`train ${t.id} runs unregistered consist ${t.consistId}`); }
  w._vehicles0 ??= f.vehicles.size; if (f.vehicles.size !== w._vehicles0) problems.push(`vehicle count changed ${w._vehicles0} -> ${f.vehicles.size}`);
  return { ok: problems.length === 0, vehicles: f.vehicles.size, consists: f.consists.size, onTrains: seen.size, problems: problems.slice(0, 10) };
}
/**
 * Ask for a different frequency of one line (`patch`: {times | periods | mode | enabled | turnaroundMin ...}). The running world keeps every train
 * where it is; extra sets are mobilized from yards (assembly, preparation, staging, dispatch happen in the yard engine) or the departures are
 * reported as unserved with the reason. Returns requested / feasible / delivered-so-far and the mobilization plan.
 */
export function requestFrequency(w, lineId, patch, o = {}) {
  const cur = w._lines ?? DEFAULT_LINES;
  const line = cur.find((l) => l.id === lineId); if (!line) return { ok: false, reason: `unknown line ${lineId}` };
  const next = cur.map((l) => (l.id === lineId ? { ...l, ...patch } : l)), before = fleetAllocation(w).lines.find((l) => l.id === lineId);
  const need = analyseLines(next, { world: w });
  const r = w.applyLines(next, o); if (!r.ok) return { ok: false, reason: r.reason ?? "refused" };
  const after = fleetAllocation(w).lines.find((l) => l.id === lineId), unserved = after.requestedTrips - after.feasibleTrips;
  return { ok: true, before, after, requestedTrips: after.requestedTrips, feasibleTrips: after.feasibleTrips, unservedTrips: unserved, mobilized: r.mobilized, retired: r.retired, unserved: r.unserved.filter((u) => u.line === lineId), analysis: need.services?.[line.service] ?? null,
    explanation: unserved ? `${unserved} of ${after.requestedTrips} requested departures have no set: ${[...new Set(r.unserved.filter((u) => u.line === lineId).map((u) => u.reason))].slice(0, 2).join("; ")}` : `all ${after.requestedTrips} requested departures are covered (${r.mobilized.length} set(s) mobilized from yards)` };
}

// The network map's data, read from the running simulation (never from an animation): where every train is on the Ottawa - Sarnia axis, what
// is occupied, where trains are waiting, the predicted conflicts, and the remaining journey of one chosen train. Pure functions over the world.
import { serviceLabel, stopsAhead, cpName, stageText } from "./labels.js";

/** The main line as a coarse polyline with cumulative distance, plus bounds (for fitting a map). */
export function lineGeometry(world) {
  const poly = world.net.line; if (!poly?.pts?.length) return null;
  const step = Math.max(1, Math.floor(poly.pts.length / 1800)), pts = [];
  for (let i = 0; i < poly.pts.length; i += step) pts.push(poly.pts[i]); if (pts.at(-1) !== poly.pts.at(-1)) pts.push(poly.pts.at(-1));
  const cum = [0]; for (let i = 1; i < pts.length; i++) cum.push(cum[i - 1] + Math.hypot(pts[i].x - pts[i - 1].x, pts[i].y - pts[i - 1].y));
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity; for (const p of pts) { x0 = Math.min(x0, p.x); y0 = Math.min(y0, p.y); x1 = Math.max(x1, p.x); y1 = Math.max(y1, p.y); }
  return { pts, cum, total: cum.at(-1), bounds: { x0, y0, x1, y1 } };
}
/** Nearest point of the line to (x, y): { s: metres along the line, d: distance off it, x, y }. */
export function project(g, x, y) {
  let best = { d: Infinity, s: 0, x: 0, y: 0 };
  for (let i = 0; i < g.pts.length - 1; i++) {
    const a = g.pts[i], b = g.pts[i + 1], vx = b.x - a.x, vy = b.y - a.y, L2 = vx * vx + vy * vy || 1e-9;
    const f = Math.max(0, Math.min(1, ((x - a.x) * vx + (y - a.y) * vy) / L2)), px = a.x + vx * f, py = a.y + vy * f, d = Math.hypot(x - px, y - py);
    if (d < best.d) best = { d, s: g.cum[i] + Math.sqrt(L2) * f, x: px, y: py };
  }
  return best;
}
/** The line's points between two distances (for drawing an occupied or planned stretch). */
export function stretch(g, s0, s1) {
  const lo = Math.min(s0, s1), hi = Math.max(s0, s1), out = [];
  for (let i = 0; i < g.pts.length; i++) if (g.cum[i] >= lo && g.cum[i] <= hi) out.push(g.pts[i]);
  const at = (s) => { let i = 0; while (i < g.cum.length - 2 && g.cum[i + 1] < s) i++; const f = (s - g.cum[i]) / ((g.cum[i + 1] - g.cum[i]) || 1); return { x: g.pts[i].x + (g.pts[i + 1].x - g.pts[i].x) * f, y: g.pts[i].y + (g.pts[i + 1].y - g.pts[i].y) * f }; };
  return [at(lo), ...out, at(hi)];
}

const WAITING = new Set(["wait_route", "line_hold", "wait_assign"]);
/** Everything the map draws, for the current state. `filter`: { operator: "all"|"via"|"go", line: "all"|lineId, q: text }, `selected`: train id. */
export function mapState(rt, g, { filter = {}, selected = null } = {}) {
  const w = rt.world, f = { operator: "all", line: "all", q: "", ...filter }, q = String(f.q ?? "").trim().toLowerCase();
  const places = rt.places.filter((p) => p.x != null && ["station", "hub", "yard", "boundary"].includes(p.kind)).map((p) => ({ ...p, ...(() => { const r = project(g, p.x, p.y); return { s: r.s, mx: r.d < 3000 ? r.x : p.x, my: r.d < 3000 ? r.y : p.y }; })(), waiting: 0, present: 0 }));
  const trains = [], occupied = [];
  for (const tr of w.trains.values()) {
    if (tr.phase === "gone") continue;
    const poses = tr.carPosesAt?.(1) ?? [], a = poses[0], b = poses.at(-1); if (!a) continue;
    const lab = serviceLabel(tr.trip, { train: tr, trips: w.trips }), operator = tr.set?.service ?? tr.trip?.service ?? "via", mid = poses[Math.floor(poses.length / 2)];
    const pm = project(g, mid.x, mid.y), pa = project(g, a.x, a.y), pb = project(g, b.x, b.y), stopped = !tr.moving && Math.abs(tr.v ?? 0) < 0.3, late = Math.round((tr.lateS ?? 0) / 60);
    const waiting = WAITING.has(tr.stage) && stopped, line = tr.trip?.lineId ?? null;
    const row = { id: tr.id, label: tr.label, primary: lab.primary, secondary: lab.secondary, color: lab.color ?? "#9fb3c8", operator, line, x: pm.x, y: pm.y, px: mid.x, py: mid.y, s: pm.s, off: pm.d, kmh: Math.round(tr.speedKmh?.() ?? 0), stage: tr.stage, status: tr.holdDep ? "Held" : stageText(tr.stage), late, stopped, waiting, held: !!tr.holdDep, revenue: !!lab.revenue };
    const hay = `${row.primary} ${row.secondary} ${row.label} ${operator} ${row.status}`.toLowerCase();
    row.match = (f.operator === "all" || f.operator === operator) && (f.line === "all" || f.line === line) && (!q || hay.includes(q));
    trains.push(row); occupied.push({ train: tr.id, s0: Math.min(pa.s, pb.s), s1: Math.max(pa.s, pb.s), x: pm.x, y: pm.y, match: row.match });
    for (const p of places) if (Math.hypot(p.x - mid.x, p.y - mid.y) < (p.kind === "yard" ? 170 : 300)) { p.present++; if (waiting) p.waiting++; }
  }
  const conflicts = (w.tms?.forecast?.conflicts ?? []).slice(0, 12).map((c) => { const p = places.find((x) => x.cp === c.resource || x.id === c.resource || String(c.resource ?? "").includes(x.cp ?? "\0")); return { id: c.id, kind: c.kind, detail: c.detail, x: p?.mx ?? null, y: p?.my ?? null }; });
  let journey = null;
  const tr = selected ? w.trains.get(selected) : null;
  if (tr && tr.phase !== "gone") {
    const me = trains.find((t) => t.id === tr.id), ahead = stopsAhead(tr, { t: w.t }), stops = ahead.remaining.map((r) => { const p = places.find((x) => x.cp === r.cp && x.kind !== "yard"); return p ? { name: r.name, eta: r.etaClock, s: p.s, x: p.mx, y: p.my } : null; }).filter(Boolean);
    if (me && stops.length) journey = { train: tr.id, from: me.s, to: stops.at(-1).s, stops, dest: cpName(tr.trip?.dest) };
  }
  const lines = (w._lines ?? []).map((l) => ({ id: l.id, code: l.code, name: l.name, color: l.color, service: l.service }));
  const t = (hay, p) => `${p.name} ${p.kind} ${p.cp ?? ""}`.toLowerCase().includes(hay);
  return { trains, places: places.map((p) => ({ ...p, match: !q || t(q, p) })), occupied, conflicts, journey, lines, waitingCount: trains.filter((x) => x.waiting).length, shown: trains.filter((x) => x.match).length };
}

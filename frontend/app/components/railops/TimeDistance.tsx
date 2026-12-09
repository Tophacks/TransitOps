"use client";
import { useMemo } from "react";
import type { RailOpsEngine } from "../../../lib/railops/engine.ts";
import { findMeets } from "../../../lib/railops/meets.ts";
import { forecastMeets } from "../../../lib/railops/scenarios/corridor-meets.ts";

const COLORS = ["#75e0bd", "#8ecbf0", "#e8c274", "#d79af0", "#f0a77a", "#9ae08e"];

/** Time-distance ("string line") diagram: dashed = timetable, solid = actual. Doubles as the network-wide delay view. */
export default function TimeDistance({ engine, tick }: { engine: RailOpsEngine | null; tick: number }) {
  const W = 760, H = 300, L = 92, R = 12, T = 12, B = 26;
  const data = useMemo(() => {
    if (!engine) return null;
    const sc = engine.scenario, len = engine.network.length;
    // no timetable: show from the start to a little past now (whole hours), so the first trips are not a sliver
    const dur = sc.sandbox ? Math.min(sc.durationS, Math.max(2 * 3600, Math.ceil((engine.t + 1800) / 3600) * 3600)) : sc.durationS;
    const x = (t: number) => L + (t / dur) * (W - L - R);
    const y = (s: number) => T + (s / len) * (H - T - B);
    const sched = sc.services.map((svc, i) => {
      const pts: string[] = [];
      svc.stops.forEach((st) => {
        const c = engine.network.stations.get(st.stationId)!.chainageM;
        if (st.arr !== null) pts.push(`${x(st.arr)},${y(c)}`);
        if (st.dep !== null) pts.push(`${x(st.dep)},${y(c)}`);
      });
      return { id: svc.id, color: COLORS[sc.trainsets.findIndex((t) => t.id === svc.trainsetId) % COLORS.length], d: pts.join(" ") };
    });
    const actual = [...engine.trace].map(([id, tr], i) => ({ id, color: COLORS[i % COLORS.length], d: tr.map((p) => `${x(p.t).toFixed(1)},${y(p.s).toFixed(1)}`).join(" ") }));
    const now = x(engine.t);
    const hours: number[] = []; for (let h = 0; h * 3600 <= dur; h++) hours.push(h);
    const stations = sc.network.stations.map((s) => ({ id: s.id, name: s.name, y: y(s.chainageM) }));
    const tsr = engine.network.activeTsrs().map((z) => ({ id: z.id, y0: y(z.s0), y1: y(z.s1) }));
    // where opposing trains cross: forecast (hollow, default run) and actual so far (filled); passing sidings as bands
    const forecast = forecastMeets(sc.id).map((m) => ({ key: `f${m.t}${m.a}`, x: x(m.t), y: y(m.s), title: `${m.clock} ${m.a} × ${m.b} at ${m.place} (forecast)` }));
    const seen = forecast.length || sc.sandbox ? findMeets(engine).map((m) => ({ key: `m${m.t}${m.a}`, x: x(m.t), y: y(m.s), title: `${m.clock} ${m.a} × ${m.b} at ${m.place}` })) : [];
    const sidings = engine.network.blocks.filter((b) => b.tracks === 2 && b.kind === "loop").map((b) => ({ id: b.id, y0: y(b.s0), y1: y(b.s1) }));
    return { sched, actual, now, hours, x, stations, tsr, clock0: sc.clockStart, forecast, seen, sidings };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [engine, tick]);
  if (!data) return null;
  return (
    <svg className="roChart" viewBox={`0 0 ${W} ${H}`} role="img" aria-label="Time-distance diagram of scheduled and actual train movements">
      {data.tsr.map((z) => <rect key={z.id} x={L} y={z.y0} width={W - L - R} height={Math.max(2, z.y1 - z.y0)} fill="#f0a77a" opacity="0.12" />)}
      {data.sidings.map((b) => (<g key={b.id}><rect x={L} y={b.y0} width={W - L - R} height={Math.max(2, b.y1 - b.y0)} fill="#8ecbf0" opacity="0.08" /><text x={L - 6} y={(b.y0 + b.y1) / 2 + 3} textAnchor="end" fill="#5f7686" fontSize="9">siding {b.id}</text></g>))}
      {data.stations.map((s) => (<g key={s.id}><line x1={L} x2={W - R} y1={s.y} y2={s.y} stroke="#233340" /><text x={L - 6} y={s.y + 4} textAnchor="end" fill="#8ea0ac" fontSize="11">{s.name}</text></g>))}
      {data.hours.map((h) => (<g key={h}><line x1={data.x(h * 3600)} x2={data.x(h * 3600)} y1={T} y2={H - B} stroke="#16232e" /><text x={data.x(h * 3600)} y={H - 8} textAnchor="middle" fill="#8ea0ac" fontSize="10">{String(Math.floor(data.clock0 / 3600 + h) % 24).padStart(2, "0")}:{String(Math.round((data.clock0 % 3600) / 60)).padStart(2, "0")}</text></g>))}
      {data.sched.map((s) => <polyline key={`s${s.id}`} points={s.d} fill="none" stroke={s.color} strokeWidth="1.2" strokeDasharray="4 3" opacity="0.7" />)}
      {data.actual.map((a) => <polyline key={`a${a.id}`} points={a.d} fill="none" stroke={a.color} strokeWidth="2" />)}
      {data.forecast.map((m) => <circle key={m.key} cx={m.x} cy={m.y} r="5" fill="none" stroke="#ff8a5c" strokeWidth="1.5"><title>{m.title}</title></circle>)}
      {data.seen.map((m) => <circle key={m.key} cx={m.x} cy={m.y} r="3" fill="#ff8a5c"><title>{m.title}</title></circle>)}
      <line x1={data.now} x2={data.now} y1={T} y2={H - B} stroke="#edf4f7" strokeWidth="1" opacity="0.5" />
    </svg>
  );
}

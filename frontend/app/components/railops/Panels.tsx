"use client";
import { corridorLock } from "../../../lib/railops/upstream/corridorBundle.ts";
import { useMemo, useState } from "react";
import { fmtClock, type EngineSnapshot, type RailOpsEngine, type TrainSnapshot } from "../../../lib/railops/engine.ts";
import { computeAnalytics } from "../../../lib/railops/analytics.ts";
import { CAPABILITIES, capabilitySummary } from "../../../lib/railops/upstream/capabilities.ts";
import type { DispatchCommand } from "../../../lib/railops/core/types.ts";
import { getUpstreamBundle } from "../../../lib/railops/upstream/browserBundle.ts";

const kmh = (v: number) => Math.round(v * 3.6);
const mmss = (s: number) => `${s < 0 ? "-" : ""}${Math.floor(Math.abs(s) / 60)}:${String(Math.round(Math.abs(s) % 60)).padStart(2, "0")}`;

export function DelayBadge({ s }: { s: number | null }) {
  if (s === null) return <span className="roBadge">—</span>;
  const cls = s <= 60 ? "ok" : s <= 300 ? "warn" : "bad";
  return <span className={`roBadge ${cls}`}>{s <= 60 ? "on time" : `+${Math.round(s / 60)} min`}</span>;
}

export function ScheduleBoard({ engine, snap, station, tick }: { engine: RailOpsEngine | null; snap: EngineSnapshot | null; station: string | null; tick: number }) {
  const rows = useMemo(() => {
    if (!engine || !snap) return [];
    const out: { key: string; svc: string; label: string; station: string; plat: string; sa: number | null; sd: number | null; aa: number | null; ad: number | null; done: boolean }[] = [];
    for (const s of engine.scenario.services) for (const st of s.stops) {
      if (station && st.stationId !== station) continue;
      const rec = engine.stopRecords.find((r) => r.serviceId === s.id && r.stationId === st.stationId);
      out.push({ key: `${s.id}${st.stationId}`, svc: s.id, label: s.label, station: engine.network.stations.get(st.stationId)!.name, plat: rec?.platformId ?? st.platformId ?? "—",
        sa: st.arr, sd: st.dep, aa: rec?.actArr ?? null, ad: rec?.actDep ?? null, done: rec?.actDep != null || (st.dep === null && rec?.actArr != null) });
    }
    return out.sort((a, b) => (a.sa ?? a.sd ?? 0) - (b.sa ?? b.sd ?? 0));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [engine, snap, station, tick]);
  const c0 = engine?.scenario.clockStart ?? 0;
  const t = (x: number | null) => (x === null ? "—" : fmtClock(c0 + x).slice(0, 5));
  return (
    <div className="roTableWrap">
      <table className="roTable">
        <thead><tr><th>Service</th>{!station && <th>Station</th>}<th>Plat.</th><th>Arr (sched)</th><th>Arr (actual)</th><th>Dep (sched)</th><th>Dep (actual)</th><th>Delay</th></tr></thead>
        <tbody>
          {rows.map((r) => {
            const d = r.aa !== null && r.sa !== null ? r.aa - r.sa : r.ad !== null && r.sd !== null ? r.ad - r.sd : null;
            return (<tr key={r.key} className={r.done ? "done" : ""}><td>{r.svc}</td>{!station && <td>{r.station}</td>}<td>{r.plat}</td><td>{t(r.sa)}</td><td>{r.aa !== null ? fmtClock(c0 + r.aa).slice(0, 8) : "—"}</td><td>{t(r.sd)}</td><td>{r.ad !== null ? fmtClock(c0 + r.ad).slice(0, 8) : "—"}</td><td><DelayBadge s={d} /></td></tr>);
          })}
        </tbody>
      </table>
    </div>
  );
}

const STATE_LABEL: Record<string, string> = { scheduled: "Scheduled", boarding: "Boarding", waiting: "Waiting", running: "Running", braking_for_stop: "Braking for stop", waiting_authority: "Held by signalling", dwelling: "Dwelling at station", failed: "Failed / stopped", arrived: "Terminated" };

export function TrainPanel({ engine, train, onCommand }: { engine: RailOpsEngine | null; train: TrainSnapshot | null; onCommand: (c: DispatchCommand) => string }) {
  const bundle = getUpstreamBundle();
  const [msg, setMsg] = useState("");
  if (!engine || !train) return <p className="roMuted">Select a train on the map, the occupancy strip or the chart legend.</p>;
  const next = train.nextStationId ? engine.network.stations.get(train.nextStationId) : null;
  const act = (c: DispatchCommand) => setMsg(onCommand(c));
  return (
    <div className="roTrain">
      <h3>{train.label}</h3>
      <dl className="roDl">
        <div><dt>State</dt><dd>{STATE_LABEL[train.state] ?? train.state}{train.manualHold ? " (dispatcher hold)" : ""}</dd></div>
        <div><dt>Speed</dt><dd>{kmh(train.speedMps)} km/h <span className="roMuted">allowed {train.vEnvelopeMps !== null ? kmh(train.vEnvelopeMps) : "—"} · {train.binding ?? "—"}</span></dd></div>
        <div><dt>Direction</dt><dd>{dirLabel(engine, train.dir)}</dd></div>
        <div><dt>Next stop</dt><dd>{next ? next.name : "—"}{train.platformId ? ` · platform ${train.platformId}` : ""}</dd></div>
        <div><dt>Delay</dt><dd><DelayBadge s={train.delayS} /></dd></div>
        <div><dt>Position</dt><dd>km {(train.noseS / 1000).toFixed(2)} · {train.distanceKm.toFixed(1)} km this run</dd></div>
        <div><dt>Controls</dt><dd>throttle {Math.round(train.throttle * 100)}% · brake {Math.round(train.brake * 100)}% · traction {Math.round(train.tractionKN)} kN</dd></div>
        <div><dt>Passengers</dt><dd>{train.onboard} / {train.seats} seats</dd></div>
        <div><dt>Fuel (this run)</dt><dd>{train.fuelL.toFixed(0)} L</dd></div>
        {train.holdReason && <div><dt>Waiting for</dt><dd className="roWarnText">{train.holdReason}</dd></div>}
      </dl>
      <h4>Consist <span className="roMuted">{bundle.consist.name}</span></h4>
      <table className="roTable compact">
        <thead><tr><th>#</th><th>Vehicle</th><th>Length</th><th>Mass</th></tr></thead>
        <tbody>{bundle.consist.vehicles.map((v, i) => (<tr key={i}><td>{i + 1}</td><td>{v.label}{v.reversed ? " (reversed)" : ""}</td><td>{v.length.toFixed(1)} m</td><td>{(v.mass / 1000).toFixed(1)} t</td></tr>))}</tbody>
        <tfoot><tr><td></td><td>Total</td><td>{bundle.consist.length.toFixed(1)} m</td><td>{(bundle.consist.mass / 1000).toFixed(0)} t</td></tr></tfoot>
      </table>
      <h4>Dispatch</h4>
      <div className="roBtns wrap">
        {train.manualHold
          ? <button type="button" onClick={() => act({ type: "release", trainId: train.id })}>Release</button>
          : <button type="button" onClick={() => act({ type: "hold", trainId: train.id })}>Hold at station</button>}
        <button type="button" onClick={() => act({ type: "delay", trainId: train.id, seconds: 300 })}>Delay +5 min</button>
        <button type="button" onClick={() => act({ type: "priority", trainId: train.id, priority: train.priority + 1 })}>Priority ↑ ({train.priority})</button>
        <button type="button" onClick={() => act({ type: "priority", trainId: train.id, priority: Math.max(0, train.priority - 1) })}>Priority ↓</button>
      </div>
      {next && (
        <label className="roInline">Platform at {next.name}
          <select defaultValue="" onChange={(e) => e.target.value && act({ type: "platform", trainId: train.id, platformId: e.target.value })}>
            <option value="">auto</option>{next.platforms.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
          </select>
        </label>
      )}
      {msg && <p className="roMuted" role="status">{msg}</p>}
    </div>
  );
}

export function RestrictionPanel({ engine, snap, onCommand }: { engine: RailOpsEngine | null; snap: EngineSnapshot | null; onCommand: (c: DispatchCommand) => string }) {
  const [from, setFrom] = useState(40), [to, setTo] = useState(50), [lim, setLim] = useState(40);
  const max = engine ? Math.floor(engine.network.length / 1000) : 99;
  return (
    <div>
      <div className="roInline wrapRow">
        <label>From km <input type="number" min={0} max={max} value={from} onChange={(e) => setFrom(Number(e.target.value))} /></label>
        <label>To km <input type="number" min={0} max={max} value={to} onChange={(e) => setTo(Number(e.target.value))} /></label>
        <label>Limit km/h <input type="number" min={10} max={120} step={5} value={lim} onChange={(e) => setLim(Number(e.target.value))} /></label>
        <button type="button" disabled={to <= from} onClick={() => onCommand({ type: "tsr", s0: from * 1000, s1: to * 1000, limitMps: lim / 3.6, label: "dispatcher" })}>Impose restriction</button>
      </div>
      <ul className="roList">
        {(snap?.tsrs ?? []).map((z) => (<li key={z.id}><span>{z.id}: {kmh(z.limitMps)} km/h, km {(z.s0 / 1000).toFixed(1)}–{(z.s1 / 1000).toFixed(1)} <span className="roMuted">({z.label})</span></span> <button type="button" onClick={() => onCommand({ type: "clear_tsr", id: z.id })}>Lift</button></li>))}
        {!snap?.tsrs.length && <li className="roMuted">No active restrictions.</li>}
      </ul>
    </div>
  );
}

export function EventLog({ engine, tick }: { engine: RailOpsEngine | null; tick: number }) {
  const [filter, setFilter] = useState("all");
  const c0 = engine?.scenario.clockStart ?? 0;
  const evs = useMemo(() => {
    if (!engine) return [];
    const all = engine.events.filter((e) => filter === "all" || (filter === "problems" ? ["conflict", "disruption", "dispatch", "platform"].includes(e.kind) : e.kind === filter));
    return all.slice(-120).reverse();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [engine, tick, filter]);
  return (
    <div>
      <div className="roBtns" role="group" aria-label="Event filter">
        {["all", "problems", "arrival", "departure"].map((f) => <button key={f} type="button" aria-pressed={filter === f} onClick={() => setFilter(f)}>{f}</button>)}
      </div>
      <ul className="roLog" aria-label="Operational event log">
        {evs.map((e, i) => (<li key={i} className={`k-${e.kind}`}><time>{fmtClock(c0 + e.t)}</time><b>{e.kind}</b><span>{e.message}</span></li>))}
        {!evs.length && <li className="roMuted">No events yet. Press Play.</li>}
      </ul>
    </div>
  );
}

export function MetricsPanel({ engine, tick }: { engine: RailOpsEngine | null; tick: number }) {
  const a = useMemo(() => (engine ? computeAnalytics(engine) : null), [engine, tick]); // eslint-disable-line react-hooks/exhaustive-deps
  if (!a) return null;
  const tile = (k: string, v: string, sub?: string) => (<div className="roTile" key={k}><span>{k}</span><strong>{v}</strong>{sub && <em>{sub}</em>}</div>);
  return (
    <div>
      <div className="roTiles">
        {tile("On-time arrivals", a.onTimePct === null ? "—" : `${a.onTimePct.toFixed(0)}%`, `within 5 min (assumed), n=${a.arrivals}`)}
        {tile("Mean arrival delay", a.meanArrivalDelayS === null ? "—" : mmss(a.meanArrivalDelayS), `max ${mmss(a.maxArrivalDelayS)}`)}
        {tile("Signalling holds", `${a.holdCount}`, `${mmss(a.totalHoldS)} total`)}
        {tile("Mean station dwell", a.meanDwellS === null ? "—" : mmss(a.meanDwellS))}
        {tile("Passengers boarded", `${a.passengersBoarded}`, `${a.passengerDelayMin.toFixed(0)} pax·min arrival delay`)}
        {tile("Fuel", `${a.fuelL.toFixed(0)} L`, a.fuelPerKm ? `${a.fuelPerKm.toFixed(1)} L/km · ${a.distanceKm.toFixed(0)} km` : "")}
        {tile("Traction energy", `${a.tractionMJ.toFixed(0)} MJ`, "at the wheels (upstream physics)")}
        {tile("Mean block use", `${a.meanBlockUtilisationPct.toFixed(1)}%`, "occupied time share")}
      </div>
      {a.delayCauses.length > 0 && <p className="roMuted">Departure delays &gt; 1 min by limiting factor: {a.delayCauses.map((c) => `${c.cause} ×${c.count}`).join(", ")}</p>}
      <p className="roMuted small">Model outputs on assumed parameters. Not VIA Rail performance data.</p>
    </div>
  );
}

function dirLabel(engine: RailOpsEngine | null, dir: number): string {
  const l = engine?.scenario.dirLabels;
  if (l) return dir > 0 ? l.out : l.in;
  return dir > 0 ? "Outbound (towards Kitchener)" : "Inbound (towards Toronto)";
}

export function UpstreamPanel({ engine }: { engine: RailOpsEngine | null }) {
  const b = getUpstreamBundle();
  const sum = capabilitySummary();
  return (
    <div>
      <dl className="roDl">
        <div><dt>RailwayAssets</dt><dd>{b.lock.upstream.version ?? "?"} @ <code>{b.lock.upstream.commit.slice(0, 12)}</code></dd></div>
        <div><dt>Pinned commit</dt><dd className="roMuted">{b.lock.upstream.subject} ({b.lock.upstream.commit_date.slice(0, 10)})</dd></div>
        <div><dt>Imported</dt><dd>{b.lock.files.length} files, verified by SHA-256 (CI)</dd></div>
        {engine?.scenario.id.startsWith("corridor-") && (<>
          <div><dt>Corridor data</dt><dd>RailwayAssets @ <code>{corridorLock.upstream.commit.slice(0, 12)}</code>, {corridorLock.files.length} files (separate pin)</dd></div>
          <div><dt>Corridor branch</dt><dd className="roMuted">{corridorLock.upstream.branch_note ?? ""} · {corridorLock.upstream.subject.slice(0, 80)}</dd></div>
        </>)}
        <div><dt>Physics</dt><dd>Upstream browser L1 port, unmodified · dt {engine?.dt ?? 0.1} s</dd></div>
        <div><dt>Braking (measured)</dt><dd>{engine ? `${engine.cal.aServiceMax.toFixed(2)} m/s² service, ${engine.cal.tLag.toFixed(1)} s lag` : "—"}</dd></div>
      </dl>
      <p className="roMuted">{sum.INTEGRATED} integrated · {sum.PARTIAL} partial · {sum.PLACEHOLDER} placeholder · {sum.NOT_USED} not used</p>
      <table className="roTable compact">
        <thead><tr><th>Capability</th><th>Status</th><th>Req.</th></tr></thead>
        <tbody>{CAPABILITIES.map((c) => (<tr key={c.id} title={`${c.upstream} — ${c.transitops}`}><td>{c.title}</td><td><span className={`roBadge ${c.status === "INTEGRATED" ? "ok" : c.status === "PARTIAL" || c.status === "NOT_USED" ? "warn" : "bad"}`}>{c.status.toLowerCase().replace("_", " ")}</span></td><td>{c.requirement ?? ""}</td></tr>))}</tbody>
      </table>
      {engine && (<>
        <h4>Scenario assumptions</h4>
        <ul className="roList">{Object.entries(engine.scenario.assumptions).map(([k, a]) => (<li key={k}><span><b>{k}</b>: {String(a.value)} <span className="roMuted">[{a.provenance}] {a.note}</span></span></li>))}</ul>
      </>)}
    </div>
  );
}

"use client";
/* eslint-disable @typescript-eslint/no-explicit-any */
import { Fragment, useEffect, useMemo, useState } from "react";

const TABS: [string, string, string][] = [
  ["stations", "🚉", "Stations"], ["trains", "🚆", "Trains"], ["lines", "🛤", "Lines"], ["tms", "🧭", "Traffic management"], ["dispatch", "🚦", "Dispatching"],
  ["infra", "🏗", "Infrastructure"], ["yards", "🔧", "Maintenance & yards"], ["settings", "⚙", "Settings"], ["analytics", "📊", "Analytics"],
];
const VIEWS = ["free", "overhead", "platform", "cab"];

/** Small retractable panels: an icon strip (always there) and one 280 px pane for the chosen tab. Everything here is a client of the one simulation. */
export default function SidePanels({ world, rt, view, follow, setFollow, say, mute, setMute, auto, setAuto }: any) {
  const [tab, setTab] = useState<string | null>(null);
  const [q, setQ] = useState("");
  const [sel, setSel] = useState<string[]>([]);
  const [facility, setFacility] = useState("");
  const [lines, setLines] = useState<any[] | null>(null);
  const [lib, setLib] = useState<any>(null);
  const [mode, setMode] = useState("free");
  const [out, setOut] = useState("");
  const [sh, setSh] = useState({ yard: "go.don-yard", kind: "assemble", consist: "", coaches: 9 });
  useEffect(() => { (async () => { setLib({ ctl: await import("../../lib/railops/network/control.js"), ln: await import("../../lib/railops/network/lines.js") }); })(); }, []);
  const places = rt.places as any[];
  const stations = useMemo(() => (lib ? lib.ctl.searchPlaces(lib.ctl.stationsOf(places), q) : []), [lib, places, q]);
  const yards = useMemo(() => (lib ? lib.ctl.facilitiesOf(places) : []), [lib, places]);
  useEffect(() => { if (lib && !lines) setLines(JSON.parse(JSON.stringify(world._lines ?? lib.ln.DEFAULT_LINES))); }, [lib, lines, world]);
  if (!lib) return null;
  const go = (p: any) => { rt.setFocus("place", p.id); view.goTo(p); setFollow(null); };
  const toggle = (id: string) => setSel((s) => (s.includes(id) ? s.filter((x) => x !== id) : [...s, id]));
  const each = (fn: (id: string) => any, label: string) => { const r = sel.map((id) => ({ id, r: fn(id) })), bad = r.filter((x) => x.r && x.r.ok === false); setOut(bad.length ? bad.map((b) => `${world.trains.get(b.id)?.label}: ${b.r.reason}`).join(" · ") : `${label}: ${r.length} train${r.length === 1 ? "" : "s"}`); say(bad.length ? "Some commands were refused" : label); };
  const trains = tab === "trains" || tab === "yards" ? world.trainDirectory() : [];
  const analysis = tab === "lines" || tab === "analytics" ? lib.ln.analyseLines(lines ?? lib.ln.DEFAULT_LINES, { world }) : null;
  const rep = tab === "dispatch" || tab === "analytics" ? world.operationalReport() : null;
  const tms = tab === "tms" ? world.tmsReport() : null, svc = tab === "tms" ? world.tms.serviceLevels() : null;
  const save = (name: string, mime: string, body: string) => { const a = document.createElement("a"); a.href = URL.createObjectURL(new Blob([body], { type: mime })); a.download = name; a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 2000); };
  const sc = (l: any) => lines!.map((x) => (x.id === l.id ? l : x));

  return (
    <div className="roSide" aria-label="RailOps panels">
      <nav className="roStrip" aria-label="Panels">
        {TABS.map(([id, ic, name]) => <button key={id} className={tab === id ? "on" : ""} title={name} aria-label={name} aria-pressed={tab === id} onClick={() => setTab(tab === id ? null : id)}>{ic}{id === "dispatch" && rep?.total ? <span className="dot">{rep.total}</span> : null}</button>)}
      </nav>
      {tab && (
        <section className="roPane" aria-label={TABS.find((t) => t[0] === tab)![2]}>
          <h3><span>{TABS.find((t) => t[0] === tab)![2]}</span><button className="roBtn sm" onClick={() => setTab(null)} aria-label="Retract panel">‹</button></h3>

          {tab === "stations" && <>
            <input type="search" placeholder="Search stations…" value={q} onChange={(e) => setQ(e.target.value)} aria-label="Search stations" />
            <div className="row"><button className="roBtn sm" onClick={() => { const cur = rt.focus?.id; const n = lib.ctl.neighbourStation(places, cur, -1); if (n) go(n); }}>◀ Previous</button><button className="roBtn sm" onClick={() => { const n = lib.ctl.neighbourStation(places, rt.focus?.id, 1); if (n) go(n); }}>Next ▶</button></div>
            <ul>{stations.map((p: any) => <li key={p.id}><span className="grow"><b>{p.name}</b><small>{p.kind}{p.id === rt.focus?.id ? " · here" : ""}</small></span><button className="roBtn sm" onClick={() => go(p)}>Go</button></li>)}</ul>
          </>}

          {tab === "trains" && <>
            <div className="row">{VIEWS.map((v) => <button key={v} className={`roBtn sm ${mode === v ? "primary" : ""}`} onClick={() => { setMode(v); view.setViewMode(v); }}>{v}</button>)}</div>
            <ul>{trains.map((t: any) => <li key={t.id}><input type="checkbox" checked={sel.includes(t.id)} onChange={() => toggle(t.id)} aria-label={`Select ${t.label}`} /><span className="grow"><b>{t.label}</b> {t.held ? "⏸" : ""}<small>{t.place ?? t.stage} · {t.kmh} km/h{t.lateMin > 1 ? ` · +${t.lateMin} min` : ""}{t.consist ? ` · ${t.consist}` : ""}</small></span><button className="roBtn sm" onClick={() => { view.follow(t.id); setFollow(t.id); rt.setFocus("train", t.id); }}>{follow === t.id ? "●" : "Follow"}</button></li>)}</ul>
            <h4>Selected ({sel.length})</h4>
            <div className="row">
              <button className="roBtn sm" disabled={!sel.length} onClick={() => each((id) => world.holdDeparture(id, true, "held by control"), "Departure held")}>Hold</button>
              <button className="roBtn sm" disabled={!sel.length} onClick={() => each((id) => world.holdDeparture(id, false), "Released")}>Release</button>
              <button className="roBtn sm" disabled={!sel.length} onClick={() => each((id) => world.requestRoute(id), "Route requested")}>Request route</button>
            </div>
            <select value={facility} onChange={(e) => setFacility(e.target.value)} aria-label="Maintenance facility"><option value="">Send to maintenance…</option>{yards.map((y: any) => <option key={y.id} value={y.yard}>{y.name}</option>)}</select>
            <div className="row"><button className="roBtn sm" disabled={!sel.length || !facility} onClick={() => each((id) => world.sendToMaintenance(id, facility), "Booked into maintenance")}>Send</button><button className="roBtn sm" onClick={() => setSel([])}>Clear</button></div>
            {(world.unserved ?? []).length > 0 && <><h4>Unserved departures</h4><select aria-label="Assign service" onChange={(e) => { if (!e.target.value || sel.length !== 1) { setOut("Select one train, then pick a departure"); return; } const r = world.assignService(sel[0], e.target.value); setOut(r.ok ? "Service assigned" : r.reason); }}><option value="">Assign selected train to…</option>{world.unserved.slice(0, 40).map((u: any) => <option key={u.trip.id} value={u.trip.id}>{u.trip.id} · {lib.ln.fmtHM(u.trip.dep)}</option>)}</select></>}
            {out && <p className="sub">{out}</p>}
          </>}

          {tab === "lines" && lines && analysis && <>
            {lines.map((l: any) => { const a = analysis.lines.find((x: any) => x.id === l.id)!; return (
              <div key={l.id} style={{ borderBottom: "1px solid #1a2531", paddingBottom: 8 }}>
                <label><input type="checkbox" checked={l.enabled} onChange={(e) => setLines(sc({ ...l, enabled: e.target.checked }))} /> <i className="sw" style={{ background: l.color }} /><b>{l.name}</b></label>
                <small style={{ display: "block", color: "#8fa2b6" }}>{a.stops.length} stops · {a.trips} trips · {a.firstDep ?? "—"}–{a.lastDep ?? "—"} · round trip {a.roundTripMin} min</small>
                <div className="row"><label>Headway (min)<input type="number" min={10} max={600} step={5} value={l.mode === "frequency" ? l.periods[0].headwayMin : ""} placeholder="timetable" onChange={(e) => { const h = +e.target.value; if (h >= 10) setLines(sc({ ...l, mode: "frequency", periods: [{ name: "all day", from: l.times[0], to: l.times.at(-1) > l.times[0] ? "20:00" : l.times[0], headwayMin: h }] })); }} /></label>
                  <label>Turnaround (min)<input type="number" min={5} max={90} value={l.turnaroundMin} onChange={(e) => setLines(sc({ ...l, turnaroundMin: +e.target.value }))} /></label></div>
                <div className="row"><button className={`roBtn sm ${l.pattern === "express" ? "primary" : ""}`} onClick={() => { const ex = l.pattern !== "express"; const keys = lib.ln.lineStops({ ...l, skip: [] }).slice(1, -1).map((s: any) => s.key); setLines(sc({ ...l, pattern: ex ? "express" : "all-stop", skip: ex ? keys.filter((_: any, i: number) => i % 2 === 0) : [] })); }}>{l.pattern === "express" ? "Express" : "All-stop"}</button></div>
                <small>Min fleet at peak {a.minFleetPeak} · {a.peakSeatsPerHourEachWay} seats/h each way · {a.basis}</small>
              </div>); })}
            <h4>Plan check</h4>
            <dl className="kv"><dt>VIA sets needed</dt><dd>{analysis.services.via.setsNeeded}</dd><dt>GO sets needed</dt><dd>{analysis.services.go.setsNeeded}</dd><dt>Sets in the world</dt><dd>{world.ros.sets.length}</dd><dt>Conflicts</dt><dd className={analysis.conflicts.length ? "bad" : "ok"}>{analysis.conflicts.length}</dd></dl>
            {analysis.conflicts.slice(0, 4).map((c: any, i: number) => <small key={i} className="bad" style={{ display: "block" }}>{c.kind} {c.cp ?? c.stretch} {c.at}: {c.trips.join(", ")}</small>)}
            <div className="row"><button className="roBtn sm primary" onClick={() => { const r = world.applyLines(lines); setOut(`${r.planned} departures planned, ${r.unserved.length} without a set (no stock is created)`); say("Service plan applied"); }}>Apply to running service</button><button className="roBtn sm" onClick={() => setLines(JSON.parse(JSON.stringify(lib.ln.DEFAULT_LINES)))}>Reset</button></div>
            {out && <p className="sub">{out}</p>}
            {world.missedDepartures().length > 0 && <p className="bad">Missed departures: {world.missedDepartures().length}</p>}
          </>}

          {tab === "tms" && tms && <>
            <div className="row">{["manual", "assisted", "autonomous"].map((m) => <button key={m} className={`roBtn sm ${tms.mode === m ? "primary" : ""}`} onClick={() => { world.tms.setMode(m); setOut(`Control mode: ${m}`); }}>{m}</button>)}</div>
            <p className="note">Controller {tms.controller} v{tms.version} · forecast {tms.horizonMin} min · {tms.reservations} planning reservations (the interlocking still decides what is safe).</p>
            <h4>Forecast</h4>
            <ul><li><span className="grow"><b>{tms.predicted}</b> predicted conflicts · <b>{tms.avoided}</b> avoided · <b>{tms.resolved}</b> resolved</span></li>
              {world.tms.forecast.conflicts.slice(0, 6).map((c: any) => <li key={c.id}><span className="grow"><b>{c.kind}</b> {c.resource}<small>{c.detail}</small></span></li>)}</ul>
            {tms.pending.length > 0 && <><h4>Recommendations</h4><ul>{tms.pending.map((p: any) => <li key={p.id}><span className="grow"><b>{p.text}</b><small>{p.conflict}</small></span><button className="roBtn sm" onClick={() => world.tms.approve(p.id)}>Approve</button><button className="roBtn sm" onClick={() => world.tms.dismiss(p.id)}>Dismiss</button></li>)}</ul></>}
            <h4>Service levels (requested / feasible / delivered)</h4>
            <ul>{svc!.map((l: any) => <li key={l.line}><span className="grow"><b>{l.code}</b> {l.enabled ? "" : "(off) "}{l.requested} / {l.feasible} / {l.delivered}<small>{l.constraint ?? "no constraint identified"}</small></span></li>)}</ul>
            <h4>Holds in force ({tms.holds.length})</h4>
            <ul>{tms.holds.map((h: any) => <li key={h.train}><span className="grow"><b>{h.train}</b> until {h.until}<small>{h.conflict}</small></span></li>)}</ul>
            <h4>Decisions</h4>
            <ul>{tms.decisions.slice(0, 8).map((d: any) => <li key={d.id}><span className="grow"><b>{d.action}</b> {d.train ?? ""} · {d.status}<small>{d.explain}</small></span></li>)}</ul>
            {tms.incidents.length > 0 && <><h4>Deadlock incidents</h4><ul>{tms.incidents.map((i: any) => <li key={i.id}><span className="grow"><b>{i.trains.join(" ⇄ ")}</b> · {i.status}<small>{i.selected ?? "escalated"}</small></span></li>)}</ul></>}
            <div className="row"><button className="roBtn sm" onClick={() => save("railops-oplog.json", "application/json", JSON.stringify(world.tmsExport()))}>Export JSON</button><button className="roBtn sm" onClick={() => save("railops-decisions.csv", "text/csv", world.tmsExport("decisions"))}>Decisions CSV</button><button className="roBtn sm" onClick={() => save("railops-trajectories.csv", "text/csv", world.tmsExport("trajectory"))}>Trajectories CSV</button></div>
          </>}

          {tab === "dispatch" && rep && <>
            <dl className="kv"><dt>Operational failures</dt><dd className={rep.total ? "bad" : "ok"}>{rep.total}</dd><dt>Safety violations</dt><dd className={rep.violations ? "bad" : "ok"}>{rep.violations}</dd><dt>Holds for meets</dt><dd>{world.stats.holdsForMeet}</dd><dt>Average delay</dt><dd>{world.delayReport().avgDelayS} s</dd></dl>
            {Object.entries(rep.byKind).map(([k, n]: any) => <small key={k} className="bad" style={{ display: "block" }}>{k}: {n}</small>)}
            <h4>Reservations</h4><ul>{world.reservations().slice(0, 14).map((r: any, i: number) => <li key={i}><span className="grow"><b>{r.kind}</b><small>{String(r.where).replace(/^[A-Z]+\./, "")} · {r.label ?? (r.trains ?? []).join(", ")}</small></span></li>)}</ul>
            <h4>Planned meets</h4><ul>{world.meetPlan().slice(0, 8).map((m: any, i: number) => <li key={i}><span className="grow"><b>{m.stretch}</b><small>{m.at} · {m.trips.join(" × ")}</small></span></li>)}</ul>
            <h4>Late trains</h4><ul>{world.delayReport().late.map((d: any) => <li key={d.train}><span className="grow"><b>{d.label}</b><small>+{d.lateMin} min</small></span></li>)}</ul>
            <h4>Ledger</h4>{rep.failures.slice(-8).reverse().map((f: any, i: number) => <small key={i} style={{ display: "block" }}>{f.kind} {f.train ?? ""} {f.detail}</small>)}
          </>}

          {tab === "infra" && <>
            <dl className="kv"><dt>Edges</dt><dd>{Object.keys(world.net.edges).length}</dd><dt>Turnouts</dt><dd>{Object.keys(world.net.switches).length}</dd><dt>Signals</dt><dd>{world.signals.length}</dd><dt>Stations (permanent)</dt><dd>{Object.keys(world.D.stationEnv.stations).length}</dd><dt>Passing places</dt><dd>{world.passing.length}</dd><dt>Single-track stretches</dt><dd>{world.stretchList.length}</dd><dt>Second main (upgrade)</dt><dd>{world.D.second.sections.length} sections</dd></dl>
            <small>Track configuration: sourced / assumed / intentional upgrade — see docs/railops-track-configuration.md. The second main Ottawa–Smiths Falls is an intentional simulation upgrade.</small>
            <h4>Go to</h4><div className="row">{["OTT", "SF", "UNI.union", "KGS.kingston", "SAR.kitchener", "SAR.sarnia"].map((id) => { const p = places.find((x) => x.id === id); return p ? <button key={id} className="roBtn sm" onClick={() => go(p)}>{p.name}</button> : null; })}</div>
          </>}

          {tab === "yards" && <>
            <ul>{yards.map((y: any) => { const f = world.nfleet; const n = f ? f.vehiclesAt(y.yard) : 0; return <li key={y.id}><span className="grow"><b>{y.name}</b><small>{y.operator} · {y.tracks} tracks · {n} vehicles{y.layout ? ` · ${y.layout}` : ""}</small></span><button className="roBtn sm" onClick={() => go(y)}>Go</button></li>; })}</ul>
            <h4>Shunting</h4>
            <div className="row"><select value={sh.yard} onChange={(e) => setSh({ ...sh, yard: e.target.value })} aria-label="Shunting yard">{yards.map((y: any) => <option key={y.id} value={y.yard}>{y.name}</option>)}</select></div>
            <div className="row"><select value={sh.kind} onChange={(e) => setSh({ ...sh, kind: e.target.value })} aria-label="Shunting request">{["assemble", "disassemble", "stage", "store", "maintenance", "turnaround", "retrieve", "reposition"].map((k) => <option key={k} value={k}>{k}</option>)}</select>
              {sh.kind === "assemble" ? <input type="number" min={2} max={12} value={sh.coaches} onChange={(e) => setSh({ ...sh, coaches: +e.target.value })} aria-label="Coaches" /> : <input type="text" placeholder="Consist id" value={sh.consist} onChange={(e) => setSh({ ...sh, consist: e.target.value })} aria-label="Consist" />}</div>
            <div className="row"><button className="roBtn sm primary" onClick={() => { const r = world.shuntRequest({ kind: sh.kind, yard: sh.yard, consist: sh.consist || undefined, coaches: sh.coaches }); setOut(r.ok ? `Queued ${r.job.id}: ${r.job.steps} steps` : `Refused: ${r.reason}`); }}>Request</button></div>
            <ul>{world.shuntJobs().slice(-6).reverse().map((j: any) => <li key={j.id}><span className="grow"><b>{j.id} {j.kind}</b> · {j.status} {j.steps ? `${j.step}/${j.steps}` : ""}<small>{j.reason ?? j.waiting ?? j.plan[Math.max(0, j.step - 1)] ?? ""}</small></span></li>)}</ul>
            <h4>In facilities now</h4><ul>{trains.filter((t: any) => t.stage === "yard_work").map((t: any) => <li key={t.id}><span className="grow"><b>{t.label}</b><small>{t.place} · {t.consist}</small></span></li>)}</ul>
          </>}

          {tab === "settings" && <>
            <h4>Time</h4><div className="row">{[1, 2, 4, 8].map((s) => <button key={s} className={`roBtn sm ${world.scale === s ? "primary" : ""}`} onClick={() => { world.scale = s; say(`Time ×${s}`); }}>×{s}</button>)}</div>
            <label><input type="checkbox" checked={auto} onChange={(e) => { setAuto(e.target.checked); world.setAuto(e.target.checked); }} /> Automated controller answers radio</label><br />
            <label><input type="checkbox" checked={mute} onChange={(e) => setMute(e.target.checked)} /> Mute radio</label>
            <h4>Camera</h4><div className="row">{VIEWS.map((v) => <button key={v} className={`roBtn sm ${mode === v ? "primary" : ""}`} onClick={() => { setMode(v); view.setViewMode(v); }}>{v}</button>)}</div>
          </>}

          {tab === "analytics" && analysis && rep && <>
            <dl className="kv"><dt>Arrivals</dt><dd>{world.stats.arrivals}</dd><dt>Departures</dt><dd>{world.stats.departures}</dd><dt>Yard moves</dt><dd>{world.stats.yardMoves ?? 0}</dd><dt>Failures</dt><dd className={rep.total ? "bad" : "ok"}>{rep.total}</dd>
              <dt>VIA utilisation</dt><dd>{Math.round(analysis.services.via.utilization * 100)}%</dd><dt>GO utilisation</dt><dd>{Math.round(analysis.services.go.utilization * 100)}%</dd>
              <dt>Fleet audit</dt><dd className={world.fleetReport().audit.ok === false ? "bad" : "ok"}>{world.fleetReport().audit.ok === false ? "problem" : "ok"}</dd></dl>
            <h4>Fleet</h4><dl className="kv">{Object.entries(world.fleetReport().inventory?.totals ?? world.fleetReport().inventory ?? {}).slice(0, 8).map(([k, v]: any) => <Fragment key={k}><dt>{k}</dt><dd>{typeof v === "object" ? JSON.stringify(v).slice(0, 24) : String(v)}</dd></Fragment>)}</dl>
          </>}
        </section>
      )}
    </div>
  );
}

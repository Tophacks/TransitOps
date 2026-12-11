"use client";
/* eslint-disable @typescript-eslint/no-explicit-any */
import { useMemo, useState, type KeyboardEvent } from "react";
import { COMMANDS } from "../../lib/railops/network/opscmd.js";
import { DEFAULT_LINES, fmtHM } from "../../lib/railops/network/lines.js";
import { cpName, serviceLabel, stageText, stopsAhead, yardName } from "../../lib/railops/network/labels.js";
import { callOperator, ServiceForm } from "./ControlCards";

type When = { mode: "now" | "in" | "at"; minutes: number; clock: string };
const CMD_ORDER = ["reposition", "changeLine", "turnaround", "hold", "resume", "maintenance", "storage", "shunting"] as const;

/** The passenger-facing card of one vehicle: what it is running as, where it goes next, and what the operator can order. */
export function VehicleCard({ world, tr, places, say }: { world: any; tr: any; places: any[]; say: (t: string) => void }) {
  const [cmd, setCmd] = useState<string | null>(null);
  const [when, setWhen] = useState<When>({ mode: "now", minutes: 10, clock: "" });
  const [arg, setArg] = useState<any>({});
  const [more, setMore] = useState(false);
  const [err, setErr] = useState("");
  const label = serviceLabel(tr.trip, { train: tr, trips: world.trips });
  const ahead = stopsAhead(tr, { t: world.t });
  const service = tr.set?.service ?? "via";
  const upcoming = (tr.set?.trips ?? []).slice((tr.tripIdx ?? 0) + 1).filter((t: any) => t.state !== "cancelled").slice(0, 3);
  const stations = useMemo(() => places.filter((p) => ["station", "hub", "boundary"].includes(p.kind)), [places]);
  const yards = useMemo(() => places.filter((p) => p.kind === "yard" && (service === "go") === (String(p.yard ?? "").startsWith("go.")) && p.layout !== "unverified"), [places, service]);
  const lines = ((world._lines ?? DEFAULT_LINES) as any[]).filter((l) => l.enabled && l.service === service);
  const mine = world.commandLedger({ train: tr.id, limit: 6 }).reverse() as any[];
  const status = tr.holdDep ? `Held — ${tr.holdDep}` : stageText(tr.stage);
  const kmh = Math.round(Math.abs(tr.v) * 3.6), late = ahead.lateMin;

  const args = cmd === "reposition" ? { cp: arg.cp } : cmd === "changeLine" ? { lineId: arg.lineId } : cmd === "maintenance" ? { yard: arg.yard, heavy: !!arg.heavy } : {};
  const preview = cmd ? world.previewCommand(tr.id, cmd, args) : null;
  const whenObj = when.mode === "in" ? { mode: "in", minutes: when.minutes } : when.mode === "at" ? { mode: "at", clock: when.clock } : { mode: "now" };

  const submit = () => {
    const r = world.command({ source: "gui", op: cmd, target: { train: tr.id }, args, when: whenObj });
    if (!r.ok) { setErr(r.reason ?? "Not possible"); return; }
    setErr(""); setCmd(null); say(when.mode === "now" ? `${COMMANDS[cmd as keyof typeof COMMANDS].name}: ordered` : `${COMMANDS[cmd as keyof typeof COMMANDS].name} scheduled`);
  };

  return (
    <div className="roSvc">
      <div className="roSvcHead" style={{ borderLeftColor: label.color ?? "#6b7f92" }}>
        <b>{label.primary}</b>
        <small>{label.secondary}</small>
        {label.hypothetical && label.revenue && <span className="chip warn" title={label.hypotheticalWhy}>Scenario service</span>}
        {!label.revenue && <span className="chip">No passengers</span>}
      </div>
      <p className="roStatus"><span>{status}{tr.moving ? ` · ${kmh} km/h` : ""}</span>{late > 1 && <span className="late">+{late} min</span>}</p>
      {ahead.next && (
        <div className="roNext">
          <span>Next stop</span><b>{ahead.next.name}</b><em>{ahead.next.etaClock}{late > 1 ? <small> (sched. {ahead.next.schedClock})</small> : null}</em>
        </div>
      )}
      {ahead.remaining.length > 1 && (
        <>
          <ul className="roStops" aria-label="Remaining stops">
            {(more ? ahead.remaining.slice(1) : ahead.remaining.slice(1, 4)).map((s: any) => <li key={s.i}><span>{s.name}</span><em>{s.etaClock}</em></li>)}
          </ul>
          {ahead.remaining.length > 4 && <button className="roLink" onClick={() => setMore(!more)}>{more ? "Show fewer stops" : `+${ahead.remaining.length - 4} more stops`}</button>}
        </>
      )}
      {upcoming.length > 0 && <p className="roUp"><span>Then</span> {upcoming.map((t: any) => `${serviceLabel(t, { train: tr, trips: world.trips }).primary} ${fmtHM(t.dep)}`).join(" · ")}</p>}

      <div className="roRow">
        <button className="roBtn sm" onClick={() => callOperator(`crew.${tr.id}`)}>Radio crew</button>
        {world.isReserved(tr.id) ? <button className="roBtn sm" onClick={() => { const r = world.command({ source: "gui", op: "release", args: { id: tr.id } }); setErr(r.ok ? "" : r.reason); }}>Release reservation</button>
          : <button className="roBtn sm" title="Keep this set out of autonomous re-assignment for 2 hours" onClick={() => { const r = world.command({ source: "gui", op: "reserve", args: { kind: "train", id: tr.id, hours: 2 } }); setErr(r.ok ? "" : `Unable — ${r.reason}`); if (r.ok) say("Train reserved for 2 h"); }}>Reserve</button>}
      </div>
      <details className="roAdv"><summary>Run a service with this train…</summary><ServiceForm world={world} source={{ train: tr.id }} say={say} /></details>
      <div className="roCmds" role="group" aria-label="Operational commands">
        {CMD_ORDER.map((c) => <button key={c} className={`roBtn sm ${cmd === c ? "primary" : ""}`} aria-pressed={cmd === c} onClick={() => { setCmd(cmd === c ? null : c); setErr(""); }}>{c === "resume" && tr.holdDep ? "Resume" : COMMANDS[c].name}</button>)}
      </div>

      {cmd && (
        <div className="roCmdForm">
          {cmd === "reposition" && <select aria-label="Reposition to" value={arg.cp ?? ""} onChange={(e) => setArg({ ...arg, cp: e.target.value })}><option value="">Reposition to…</option>{stations.map((p: any) => <option key={p.id} value={p.cp}>{cpName(p.cp)}</option>)}</select>}
          {cmd === "changeLine" && <select aria-label="Change to line" value={arg.lineId ?? ""} onChange={(e) => setArg({ ...arg, lineId: e.target.value })}><option value="">Change to line…</option>{lines.map((l: any) => <option key={l.id} value={l.id}>{l.code} — {l.name}</option>)}</select>}
          {cmd === "maintenance" && <>
            <select aria-label="Facility" value={arg.yard ?? ""} onChange={(e) => setArg({ ...arg, yard: e.target.value })}><option value="">Facility…</option>{yards.map((y: any) => <option key={y.id} value={y.yard}>{yardName(y.yard)}</option>)}</select>
            <label className="roCk"><input type="checkbox" checked={!!arg.heavy} onChange={(e) => setArg({ ...arg, heavy: e.target.checked })} /> Heavy maintenance</label>
          </>}
          <div className="roWhen" role="group" aria-label="When">
            {(["now", "in", "at"] as const).map((m) => <button key={m} className={`roBtn sm ${when.mode === m ? "primary" : ""}`} onClick={() => setWhen({ ...when, mode: m })}>{m === "now" ? "Now" : m === "in" ? "In…" : "At…"}</button>)}
            {when.mode === "in" && <label className="roCk"><input type="number" min={0} max={1440} value={when.minutes} onChange={(e) => setWhen({ ...when, minutes: +e.target.value })} aria-label="Minutes from now" /> min</label>}
            {when.mode === "at" && <input type="time" value={when.clock} onChange={(e) => setWhen({ ...when, clock: e.target.value })} aria-label="Clock time" />}
          </div>
          {preview && (preview.ok
            ? <ol className="roPrev" aria-label="Movement plan">{preview.steps.map((s: any, i: number) => <li key={i}>{s.clock && <b>{s.clock}</b>} {s.text}{s.arriveClock ? <em> → {s.arriveClock}</em> : null}</li>)}</ol>
            : <p className="roNote">{preview.reason}</p>)}
          {err && <p className="roNote">{err}</p>}
          <div className="roRow"><button className="roBtn sm primary" disabled={!preview?.ok || (when.mode === "at" && !when.clock)} onClick={submit}>{when.mode === "now" ? "Do it now" : "Schedule"}</button><button className="roBtn sm" onClick={() => setCmd(null)}>Cancel</button></div>
        </div>
      )}

      {mine.length > 0 && (
        <ul className="roProg" aria-label="Your commands">
          {mine.map((e: any) => { const p = e.state === "done" ? world.commandProgress(e) : null; return (
            <li key={e.id} className={`${e.state} ${e.stage}`}>
              <span><b>{COMMANDS[e.cmd as keyof typeof COMMANDS]?.name ?? world.commandName(e)}</b> <span className={`stage ${e.stage}`} title={e.detail}>{e.label}</span>{e.state === "pending" && e.at > world.t ? <small> · {fmtHM(e.at)}</small> : null}{e.source === "radio" ? <small> · radio</small> : null}</span>
              {e.state === "pending" && <button className="roBtn sm" onClick={() => { world.cancelCommand(e.id); say("Command cancelled"); }}>Cancel</button>}
              {(e.stage === "refused" || e.detail) && <small className={e.stage === "refused" ? "bad" : ""}>{e.detail}</small>}
              {p && p.total > 0 && <span className="bar"><i style={{ width: `${Math.round(p.fraction * 100)}%` }} /></span>}
              {p && p.rows.map((r: any) => <small key={r.id}>{r.clock} {r.text} · {r.state}</small>)}
            </li>); })}
        </ul>
      )}

      <details className="roAdv">
        <summary>Technical details</summary>
        <dl className="roKv">
          <dt>Train id</dt><dd>{tr.id}</dd><dt>Trip</dt><dd>{tr.trip?.id ?? "—"}</dd><dt>Roster set</dt><dd>{tr.set?.id ?? "—"}</dd><dt>Consist</dt><dd>{tr.consistId ?? "—"}</dd><dt>Trainset</dt><dd>{tr.trainset ?? "—"}</dd><dt>Stage</dt><dd>{tr.stage}</dd>
        </dl>
      </details>
    </div>
  );
}

const focusYard = (d: any) => window.dispatchEvent(new CustomEvent("railops:focusyard", { detail: d }));
const pct = (n: number, d: number) => `${Math.max(0, Math.min(100, Math.round((n / Math.max(1, d)) * 100)))}%`;

/** The cab of a shunting move: the player's throttle and brake. The leg's route, speed limit and end of authority are still enforced by the
 *  simulation (the controller is clamped), and the move still waits for the interlocking before it may start each leg. */
function ShuntCab({ world, yardId, m, say }: { world: any; yardId: string; m: any; say: (t: string) => void }) {
  const c = m.cab; if (!c) return null;
  const send = (op: string, a: any = {}) => { const r = world.requestYardOperation(yardId, op, { move: m.id, ...a }); if (!r.ok) say(r.reason ?? "Refused"); };
  const th = c.lever?.throttle ?? 0, br = c.lever?.brake ?? 0;
  const key = (e: KeyboardEvent) => {
    if (!c.driven) return;
    if (e.key === "ArrowUp") { e.preventDefault(); send("lever", { throttle: Math.min(1, th + 0.25), brake: 0 }); }
    else if (e.key === "ArrowDown") { e.preventDefault(); send("lever", { throttle: Math.max(0, th - 0.25), brake: 0 }); }
    else if (e.key === " ") { e.preventDefault(); send("lever", { throttle: 0, brake: 1 }); }
  };
  if (!c.driven) return <div className="roRow"><button className="roBtn sm" onClick={() => { send("drive"); say(`Driving ${c.shunter}`); }}>Drive this move</button></div>;
  return (
    <div className="roCab" tabIndex={0} onKeyDown={key} aria-label={`Cab of ${c.shunter}`}>
      <div className="gauge"><b>{c.kmh.toFixed(1)}</b><small>km/h of {c.limitKmh.toFixed(0)}</small><span className="bar"><i style={{ width: pct(c.kmh, c.limitKmh) }} /></span></div>
      <dl className="roKv"><dt>Locomotive</dt><dd>{c.type}</dd><dt>Leg</dt><dd>{c.leg} ({c.i + 1}/{c.legs})</dd><dt>To end of authority</dt><dd>{c.toGo.toFixed(1)} m</dd><dt>Tow</dt><dd>{c.tonnes ? `${c.tonnes.toFixed(0)} t` : "light"}</dd></dl>
      {c.waiting && <p className="roNote">Waiting for the interlocking{c.wait ? `: ${c.wait}` : ""}. The locomotive cannot move until the route is granted.</p>}
      {c.clamped && !c.waiting && <p className="roNote warn">The simulation is holding the controller: speed limit or end of authority.</p>}
      {c.couple && <p className="roNote">This leg couples: approach under {COUPLE_KMH} km/h.</p>}
      <div className="roRow" role="group" aria-label="Throttle">
        {[0, 0.25, 0.5, 1].map((n) => <button key={n} className={`roBtn sm ${th === n && !br ? "primary" : ""}`} aria-pressed={th === n && !br} onClick={() => send("lever", { throttle: n, brake: 0 })}>{n === 0 ? "Idle" : `${n * 100}%`}</button>)}
        <button className={`roBtn sm danger ${br ? "primary" : ""}`} aria-pressed={!!br} onClick={() => send("lever", { throttle: 0, brake: 1 })}>Brake</button>
      </div>
      <div className="roRow"><button className="roBtn sm" onClick={() => { send("handback"); say(`${c.shunter} handed back to the automatic driver`); }}>Hand back to automatic</button><small className="hint">Arrow up/down: throttle · Space: brake</small></div>
    </div>
  );
}
const COUPLE_KMH = 3.6;

/** A yard or maintenance facility: stock, tracks, work in progress and requests. Everything shown is read from the registries the shunting subsystem owns. */
export function YardCard({ world, yardId, say }: { world: any; yardId: string; say: (t: string) => void }) {
  const [coaches, setCoaches] = useState(9);
  const [readyIn, setReadyIn] = useState(90);
  const [mv, setMv] = useState<any>({});
  const [out, setOut] = useState("");
  const v = world.yardView(yardId);
  if (!v) return <p className="sub">Unknown facility.</p>;
  const go = v.operator === "GO Transit" || yardId.startsWith("go.");
  const wholeConsists = v.consists.filter((c: any) => c.track && !c.train);
  const run = (op: string, a: any, ok: string) => { const r = world.command({ source: "gui", op, target: { yard: yardId }, args: a }); setOut(r.ok ? `${ok}${r.result?.late ? " (will be late)" : ""}` : `Unable — ${r.reason ?? "refused"}`); if (r.ok) say(ok); };
  return (
    <div className="roYard">
      <h4>{yardName(yardId)} <small>{v.operator} · {v.cp ? cpName(v.cp) : ""}</small></h4>
      <dl className="roKv">
        <dt>Locomotives loose</dt><dd>{v.loose.loco}</dd><dt>Coaches loose</dt><dd>{v.loose.coach}</dd><dt>Cab cars loose</dt><dd>{v.loose.cab}</dd>
        <dt>Consists</dt><dd>{v.consists.length}</dd><dt>Staged trains</dt><dd>{v.staged.length}</dd>
      </dl>

      <h5>Tracks</h5>
      <ul className="roTracks">{v.tracks.map((t: any) => (
        <li key={t.id} title={`${t.role} · ${Math.round(t.length)} m`}><span><button className="roLink" aria-label={`Look at track ${t.n}`} onClick={() => focusYard({ track: t.id })}>{t.n}</button><small>{t.role}</small></span><span className="bar"><i style={{ width: pct(t.usedM, t.length) }} /></span><em>{t.cuts.length ? t.cuts.join(", ") : `${t.free} m free`}</em></li>
      ))}</ul>

      {v.maintenance.length > 0 && <><h5>Maintenance</h5><ul className="roPlain">{v.maintenance.map((m: any) => <li key={m.train}><b>{m.label}</b> <small>{m.consist} · {m.step}</small></li>)}</ul></>}
      {(v.pending.length > 0 || v.jobs.length > 0) && <h5>In progress</h5>}
      {v.jobs.length > 0 && <ul className="roPlain">{v.jobs.map((j: any) => <li key={j.id} className={j.late ? "bad" : ""}><b>{j.kind === "assemble" ? "Assembling consist" : "Breaking up consist"}</b> <button className="roLink" onClick={() => focusYard({ consist: j.kind === "assemble" ? j.id : j.consist ?? j.id.replace(/\.D$/, "") })}>Follow</button> <small>{j.id} · stage {j.phase}{j.late ? " · running late" : ""}{j.reasons?.length ? ` · ${j.reasons[0]}` : ""}</small></li>)}</ul>}
      {v.pending.length > 0 && <ul className="roPlain">{v.pending.map((m: any) => <li key={m.id}><b>{m.consist}</b> <button className="roLink" onClick={() => focusYard({ consist: m.consist })}>Follow</button> {m.from} → {m.to} <small>{m.leg} ({m.i + 1}/{m.legs}){m.wait ? ` · waiting: ${m.wait}` : ""}</small><span className="bar"><i style={{ width: pct(m.i, m.legs) }} /></span><ShuntCab world={world} yardId={yardId} m={m} say={say} /></li>)}</ul>}
      {v.upcoming.length > 0 && <><h5>Upcoming departures</h5><ul className="roPlain">{v.upcoming.map((u: any) => <li key={u.trip}><b>{u.clock}</b> {u.label}</li>)}</ul></>}

      <h5>Requests</h5>
      {go && (
        <div className="roRow">
          <label className="roCk">Coaches <input type="number" min={1} max={12} value={coaches} onChange={(e) => setCoaches(+e.target.value)} aria-label="Coaches" /></label>
          <label className="roCk">ready in <input type="number" min={10} max={600} value={readyIn} onChange={(e) => setReadyIn(+e.target.value)} aria-label="Minutes until needed" /> min</label>
          <button className="roBtn sm primary" onClick={() => run("assemble", { coaches, readyBy: world.t + readyIn * 60 }, "Consist assembly requested")}>Assemble consist</button>
        </div>
      )}
      {go && wholeConsists.length > 0 && <div className="roRow"><select aria-label="Consist" value={mv.consist ?? ""} onChange={(e) => setMv({ ...mv, consist: e.target.value })}><option value="">Consist…</option>{wholeConsists.map((c: any) => <option key={c.id} value={c.id}>{c.id} · {c.cars} cars · track {String(c.track).match(/T\d+/)?.[0]}</option>)}</select>
        <button className="roBtn sm" disabled={!mv.consist} onClick={() => run("disassemble", { consist: mv.consist }, "Disassembly requested")}>Disassemble</button></div>}
      {wholeConsists.length > 0 && <div className="roRow"><select aria-label="Move consist" value={mv.m ?? ""} onChange={(e) => setMv({ ...mv, m: e.target.value })}><option value="">Move / stage consist…</option>{wholeConsists.map((c: any) => <option key={c.id} value={c.id}>{c.id}</option>)}</select>
        <select aria-label="To track" value={mv.to ?? ""} onChange={(e) => setMv({ ...mv, to: e.target.value })}><option value="">to track…</option>{v.tracks.filter((t: any) => t.role === "stabling").map((t: any) => <option key={t.id} value={t.id}>{t.n} ({t.free} m free)</option>)}</select>
        <label className="roCk"><input type="checkbox" checked={!!mv.drive} onChange={(e) => setMv({ ...mv, drive: e.target.checked })} /> I'll drive</label>
        <button className="roBtn sm" disabled={!mv.m || !mv.to} onClick={() => run("move", { consist: mv.m, toTrack: mv.to, driven: !!mv.drive }, mv.drive ? "Shunting move planned: take the controls below" : "Shunting move requested")}>Request move</button></div>}
      {wholeConsists.length > 0 && (
        <details className="roAdv"><summary>Reserve and run a consist…</summary>
          <div className="roRow"><select aria-label="Consist to reserve or run" value={mv.r ?? ""} onChange={(e) => setMv({ ...mv, r: e.target.value })}><option value="">Consist…</option>{wholeConsists.map((c: any) => <option key={c.id} value={c.id}>{c.id} · {c.cars} cars · track {c.track}</option>)}</select>
            {mv.r && (world.isReserved(mv.r) ? <button className="roBtn sm" onClick={() => { const b = world.bookings().find((x: any) => x.ids.includes(mv.r)); const r = world.command({ source: "gui", op: "release", args: { id: b.id } }); setOut(r.ok ? "Returned to autonomous fleet management." : r.reason); }}>Release</button> : <button className="roBtn sm" onClick={() => { const r = world.command({ source: "gui", op: "reserve", args: { kind: "consist", id: mv.r, hours: 4 } }); setOut(r.ok ? "Reserved for 4 h." : `Unable — ${r.reason}`); }}>Reserve 4 h</button>)}</div>
          {mv.r && <ServiceForm world={world} source={{ consist: mv.r }} say={say} />}
        </details>
      )}
      {out && <p className="roNote">{out}</p>}
      <div className="row"><button className="roBtn sm" onClick={() => callOperator(`yard.${yardId}`)}>Call yard operator</button>{v.shunters[0] && <button className="roBtn sm" onClick={() => window.dispatchEvent(new CustomEvent("railops:focusyard", { detail: { shunter: v.shunters[0].id } }))}>Follow shunter</button>}</div>
      <details className="roAdv"><summary>Technical details</summary>
        <dl className="roKv"><dt>Facility id</dt><dd>{yardId}</dd><dt>Basis</dt><dd>{v.status}</dd><dt>Switchers</dt><dd>{v.shunters.length ? v.shunters.map((s: any) => `${s.id} (${s.state})`).join(", ") : "stationed on first request"}</dd></dl>
        {v.done.map((j: any) => <small key={j.id} style={{ display: "block" }}>{j.id}: {j.state}{j.reasons?.length ? ` — ${j.reasons[0]}` : ""}</small>)}
      </details>
    </div>
  );
}

/** Compact network overview: the corridor as one strip, stations as ticks, live trains as coloured dots. Clicking a station goes there. */
export function Overview({ world, onGo, onTrain }: { world: any; onGo: (cpId: string) => void; onTrain: (id: string) => void }) {
  const o = world.networkOverview();
  const hi = Math.max(1, ...o.stations.map((s: any) => s.idx));
  const x = (i: number) => `${(Math.min(i, hi) / hi) * 100}%`;
  return (
    <div className="roOverview" aria-label="Network overview">
      <div className="strip">
        {o.stations.map((s: any) => <button key={s.id} className="tick" style={{ left: x(s.idx) }} title={cpName(s.id)} aria-label={`Go to ${cpName(s.id)}`} onClick={() => onGo(s.id)} />)}
        {o.trains.map((t: any) => <button key={t.id} className={`dot ${t.held ? "held" : ""}`} style={{ left: x(t.idx), background: t.color }} title={t.label} aria-label={`Follow ${t.label}`} onClick={() => onTrain(t.id)} />)}
      </div>
      <div className="ends"><span>{o.stations.length ? cpName(o.stations.reduce((a: any, b: any) => (b.idx < a.idx ? b : a)).id) : ""}</span><span>{o.stations.length ? cpName(o.stations.reduce((a: any, b: any) => (b.idx > a.idx ? b : a)).id) : ""}</span></div>
    </div>
  );
}

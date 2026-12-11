"use client";
/* eslint-disable @typescript-eslint/no-explicit-any */
import { useState } from "react";
import { cpName, yardName } from "../../lib/railops/network/labels.js";
import { DEFAULT_LINES } from "../../lib/railops/network/lines.js";

export const callOperator = (channel: string) => window.dispatchEvent(new CustomEvent("railops:radio", { detail: { channel } }));

const Stage = ({ e }: { e: any }) => <span className={`stage ${e.stage}`} title={e.detail}>{e.label}{e.detail ? ` · ${e.detail}` : ""}</span>;

/** A station controller's board: platforms, arrivals, departures, staged equipment, upcoming services, pending requests and restrictions. Requests use the same `world.command` as the radio. */
export function StationCard({ world, cp, say, onFollow }: { world: any; cp: string; say: (t: string) => void; onFollow: (id: string) => void }) {
  const v = world.stationView(cp);
  const [out, setOut] = useState("");
  if (!v) return <p className="sub">Unknown station.</p>;
  const act = (train: string, op: string, ok: string) => { const r = world.command({ source: "gui", op, target: { train } }); setOut(r.ok ? ok : `Unable — ${r.reason}`); if (r.ok) say(ok); };
  const row = (x: any, extra?: any) => (
    <li key={x.train}><button className="roLink" onClick={() => onFollow(x.train)}>{x.label}</button>{x.eta ? <em>{x.eta}</em> : x.dep ? <em>{x.dep}</em> : null}{x.held && <small className="bad">held</small>}
      {extra}</li>
  );
  const btns = (x: any) => <span className="roMini">{x.held ? <button className="roBtn sm" onClick={() => act(x.train, "resume", "Departure released")}>Release</button> : <button className="roBtn sm" onClick={() => act(x.train, "hold", "Departure held")}>Hold</button>}<button className="roBtn sm" onClick={() => act(x.train, "turnaround", "Turnaround requested")}>Turn around</button></span>;
  return (
    <div className="roStn">
      <h4>{v.name} <small>{v.free}/{v.platforms.length} platform tracks free</small></h4>
      <div className="row"><button className="roBtn sm" onClick={() => callOperator(`stn.${cp}`)}>Call controller</button></div>
      <h5>Platforms</h5>
      <ul className="roPlain">{v.platforms.map((p: any) => <li key={p.track}><b>Track {p.n}</b> {p.train ? <><button className="roLink" onClick={() => onFollow(p.train)}>{p.label}</button> <small>{p.state}</small></> : <small>free</small>}</li>)}</ul>
      {v.arriving.length > 0 && <><h5>Arriving</h5><ul className="roPlain">{v.arriving.map((x: any) => row(x))}</ul></>}
      {v.departing.length > 0 && <><h5>Departing</h5><ul className="roPlain">{v.departing.map((x: any) => row(x, btns(x)))}</ul></>}
      {v.staged.length > 0 && <><h5>Staged equipment</h5><ul className="roPlain">{v.staged.map((x: any) => <li key={x.train}><button className="roLink" onClick={() => onFollow(x.train)}>{x.label}</button> <small>next: {x.next}</small>{btns(x)}</li>)}</ul></>}
      {v.upcoming.length > 0 && <><h5>Upcoming services</h5><ul className="roPlain">{v.upcoming.map((u: any) => <li key={u.trip}><b>{u.clock}</b> {u.label} <small>{u.state === "scheduled" ? "no train yet" : u.state}</small></li>)}</ul></>}
      {v.pending.length > 0 && <><h5>Pending movements</h5><ul className="roPlain">{v.pending.map((e: any) => <li key={e.id}>{e.name} <Stage e={e} /></li>)}</ul></>}
      <h5>Restrictions</h5>{v.restrictions.length ? <ul className="roPlain">{v.restrictions.map((r: string) => <li key={r}>{r}</li>)}</ul> : <p className="sub">None.</p>}
      {out && <p className="roNote">{out}</p>}
    </div>
  );
}

/** Equipment reservations: what is held, for how long, what it costs autonomous service, and how to release it. */
export function BookingsPanel({ world, say }: { world: any; say: (t: string) => void }) {
  const [kind, setKind] = useState("consist");
  const [id, setId] = useState("");
  const [hours, setHours] = useState(2);
  const [out, setOut] = useState("");
  const list = world.bookings() as any[], impact = world.bookingImpact();
  const f = world.nfleet;
  const options: [string, string][] =
    kind === "consist" ? [...f.consists.values()].filter((c: any) => !c.trainId && c.loc?.kind === "node" && !world.isReserved(c.id)).map((c: any) => [c.id, `${c.id} · ${c.vehicles.length} vehicles · ${yardName(c.loc.node)}`])
    : kind === "train" ? world.trainDirectory().filter((t: any) => !world.isReserved(t.id)).map((t: any) => [t.id, `${t.label} · ${t.place ?? t.stage}`])
    : kind === "vehicle" ? [...f.vehicles.values()].filter((v: any) => !v.consist && v.loc?.kind === "node" && v.condition === "serviceable" && !world.isReserved(v.id)).slice(0, 60).map((v: any) => [v.id, `${v.id} · ${v.kind} · ${yardName(v.loc.node)}`])
    : Object.values(world.D.yardGraph?.yards ?? {}).flatMap((y: any) => y.tracks.filter((t: any) => t.role === "stabling" && !world._yardBlocked(t.id, null) && !world._bookedTracks.has(t.id)).map((t: any) => [t.id, `${yardName(y.id)} track ${(t.id.match(/T\d+/) ?? [t.id])[0]}`] as [string, string])).slice(0, 80);
  const reserve = () => { const r = world.command({ source: "gui", op: "reserve", args: { kind, id, hours } }); setOut(r.ok ? "Reserved. Autonomous planning will not use it until released or expired." : `Unable — ${r.reason}`); if (r.ok) { setId(""); say("Equipment reserved"); } };
  return (
    <div className="roBook">
      {list.length === 0 && <p className="sub">Nothing is reserved: the railway is managing all equipment itself.</p>}
      <ul className="roPlain">{list.map((b: any) => (
        <li key={b.id}><b>{b.label}</b> <small>{b.purpose} · until {b.untilClock} ({b.leftMin} min)</small>
          <span className="roMini"><button className="roBtn sm" onClick={() => { const r = world.command({ source: "gui", op: "release", args: { id: b.id } }); setOut(r.ok ? "Returned to autonomous fleet management." : r.reason); }}>Release</button></span></li>))}</ul>
      {impact.rows.length > 0 && <><h5>Effect on service</h5><ul className="roPlain">{impact.rows.map((r: any, i: number) => <li key={i}>{r.text}</li>)}</ul></>}
      {impact.unservedBecauseReserved.length > 0 && <ul className="roPlain">{impact.unservedBecauseReserved.slice(0, 3).map((r: string) => <li key={r} className="bad">{r}</li>)}</ul>}
      <h5>Reserve</h5>
      <div className="roRow"><select aria-label="What to reserve" value={kind} onChange={(e) => { setKind(e.target.value); setId(""); }}><option value="consist">Consist</option><option value="train">Train</option><option value="vehicle">Single vehicle</option><option value="track">Yard track</option></select>
        <label className="roCk"><input type="number" min={0.25} max={8} step={0.25} value={hours} onChange={(e) => setHours(+e.target.value)} aria-label="Hours" /> h</label></div>
      <div className="roRow"><select aria-label="Item" value={id} onChange={(e) => setId(e.target.value)}><option value="">Choose…</option>{options.map(([v, n]) => <option key={v} value={v}>{n}</option>)}</select><button className="roBtn sm primary" disabled={!id} onClick={reserve}>Reserve</button></div>
      {out && <p className="roNote">{out}</p>}
      <small className="sub">A reservation always ends (at most 8 h). Reserved equipment is never used by autonomous planning; nothing else changes.</small>
    </div>
  );
}
export { cpName };

/** Put specific equipment to work on a chosen line, independently of the autonomous timetable (see lib/railops/network/custom.js). */
export function ServiceForm({ world, source, say }: { world: any; source: { consist?: string; train?: string }; say: (t: string) => void }) {
  const lines = ((world._lines ?? DEFAULT_LINES) as any[]);
  const stock = source.consist ? world.nfleet.consists.get(source.consist)?.stock : (world.trains.get(source.train!)?.set?.service ?? "via");
  const ok = lines.filter((l) => (l.service === "go") === (stock === "go"));
  const [lineId, setLine] = useState("");
  const [mode, setMode] = useState<"now" | "at">("now");
  const [clock, setClock] = useState("");
  const [hold, setHold] = useState(true);
  const [rev, setRev] = useState(false);
  const [out, setOut] = useState("");
  const req = { ...source, lineId, hold, reverse: rev };
  const when = mode === "now" ? { mode: "now" } : { mode: "at", clock };
  const pv = lineId ? world.previewService({ ...req, when }) : null;
  const go = () => { const r = world.command({ source: "gui", op: "service", args: req, when }); setOut(r.ok ? "Service commissioned." : `Unable — ${r.reason}${r.alternatives?.length ? ` ${r.alternatives[0]}` : ""}`); if (r.ok) say("Service commissioned"); };
  return (
    <div className="roCmdForm">
      <select aria-label="Line to run" value={lineId} onChange={(e) => setLine(e.target.value)}><option value="">Run on line…</option>{ok.map((l) => <option key={l.id} value={l.id}>{l.name}</option>)}</select>
      <div className="roWhen" role="group" aria-label="Departure"><button className={`roBtn sm ${mode === "now" ? "primary" : ""}`} onClick={() => setMode("now")}>Earliest</button><button className={`roBtn sm ${mode === "at" ? "primary" : ""}`} onClick={() => setMode("at")}>At…</button>{mode === "at" && <input type="time" value={clock} onChange={(e) => setClock(e.target.value)} aria-label="Departure time" />}</div>
      <label className="roCk"><input type="checkbox" checked={hold} onChange={(e) => setHold(e.target.checked)} /> Hold until I authorize departure</label>
      <label className="roCk"><input type="checkbox" checked={rev} onChange={(e) => setRev(e.target.checked)} /> Reverse direction</label>
      {pv && (pv.ok ? <ol className="roPrev" aria-label="Movement plan">{pv.steps.map((x: any, i: number) => <li key={i}><b>{x.clock}</b> {x.text}{x.arriveClock ? <em> → {x.arriveClock}</em> : null}</li>)}</ol> : <p className="roNote">{pv.reason}</p>)}
      <div className="roRow"><button className="roBtn sm primary" disabled={!pv?.ok || (mode === "at" && !clock)} onClick={go}>Commission service</button></div>
      {out && <p className="roNote">{out}</p>}
    </div>
  );
}

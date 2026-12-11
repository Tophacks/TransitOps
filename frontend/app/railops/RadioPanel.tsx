"use client";
/* eslint-disable @typescript-eslint/no-explicit-any */
import { useEffect, useRef, useState } from "react";
import { cpName } from "../../lib/railops/network/labels.js";

const KINDS: [string, string][] = [["all", "All"], ["control", "Control"], ["dispatcher", "Dispatch"], ["station", "Stations"], ["yard", "Yards"], ["maintenance", "Maintenance"], ["crew", "Crews"]];
const TAG: Record<string, string> = { control: "NC", dispatcher: "DX", station: "ST", yard: "YD", maintenance: "MX", crew: "TR" };

/** Text radio. Every operator has its own channel; replies come from the simulation (see lib/railops/network/radio.js). Voice can later feed `radioSend` unchanged. */
export default function RadioPanel({ world, view, channel, setChannel, setFollow, places }: { world: any; view: any; channel: string | null; setChannel: (c: string | null) => void; setFollow: (id: string | null) => void; places: any[] }) {
  const [q, setQ] = useState("");
  const [kind, setKind] = useState("all");
  const [text, setText] = useState("");
  const [coaches, setCoaches] = useState(9);
  const [dest, setDest] = useState("");
  const end = useRef<HTMLLIElement>(null);
  const dir: any[] = world.radioDirectory(q);
  const shown = dir.filter((d) => kind === "all" || d.kind === kind || (kind === "yard" && d.kind === "maintenance" && false));
  const cur = channel ? world.radioDirectory().find((d: any) => d.id === channel) : null;
  const hist: any[] = channel ? world.radioHistory(channel) : [];
  useEffect(() => { if (channel) world.radioMarkRead(channel); end.current?.scrollIntoView?.({ block: "end" }); }, [channel, hist.length, world]);
  const send = (t: string) => { if (!channel || !t.trim()) return; world.radioSend(channel, t.trim()); setText(""); };
  const stations = places.filter((p) => ["station", "hub", "boundary"].includes(p.kind));

  const goThere = () => {
    if (!cur) return;
    if (cur.train) { view.follow(cur.train); setFollow(cur.train); return; }
    const p = cur.yard ? places.find((x: any) => x.yard === cur.yard) : cur.cp ? places.find((x: any) => x.cp === cur.cp && x.kind !== "yard") : null;
    if (p) { view.goTo(p); setFollow(null); }
  };

  if (!cur) return (
    <>
      <input type="search" placeholder="Call: station, yard, train, dispatcher…" value={q} onChange={(e) => setQ(e.target.value)} aria-label="Search communications directory" />
      <div className="roChips" role="group" aria-label="Directory filter">{KINDS.map(([k, n]) => <button key={k} className={`roBtn sm ${kind === k ? "primary" : ""}`} onClick={() => setKind(k)}>{n}</button>)}</div>
      <ul className="roDir" aria-label="Communications directory">
        {shown.slice(0, 40).map((d) => { const u = world.radioUnread(d.id), last = world.radioHistory(d.id).at(-1); return (
          <li key={d.id}><button className="roDirBtn" onClick={() => setChannel(d.id)}><i className={`tag ${d.kind}`}>{TAG[d.kind]}</i><span className="grow"><b>{d.name}</b><small>{last ? last.text.slice(0, 48) : d.sub}</small></span>{u > 0 && <span className="dot">{u}</span>}</button></li>); })}
        {shown.length === 0 && <li className="roEmpty">Nobody matches “{q}”.</li>}
        {shown.length > 40 && <li className="roEmpty">{shown.length - 40} more — type to narrow the list.</li>}
      </ul>
    </>
  );

  const quick: [string, string][] = cur.kind === "crew" ? [["Status", "status"], ["Hold", "hold"], ["Release", "release"], ["Prepare to depart", "prepare for departure"], ["Turn around", "turn around"], ["To maintenance", "send to maintenance"]]
    : cur.kind === "station" ? [["Platforms", "platform availability"], ["Status", "status"]]
    : cur.kind === "yard" || cur.kind === "maintenance" ? [["Status", "status"]] : [["Status", "status"]];
  return (
    <div className="roChan">
      <div className="roChanHead"><button className="roBtn sm" onClick={() => setChannel(null)} aria-label="Back to directory">‹</button><span className="grow"><b>{cur.name}</b><small>{cur.sub}</small></span><button className="roBtn sm" onClick={goThere} title="Look at it in the 3D view">Go there</button></div>
      <ul className="roLog" aria-label={`Messages with ${cur.name}`}>
        {hist.length === 0 && <li className="roEmpty">Channel open. Ask for status, or type a request.</li>}
        {hist.slice(-30).map((m: any) => { const st = m.cmd ? world.radioCommandStage(m.cmd) : null; return (
          <li key={m.id} className={`m ${m.dir} ${m.status ?? ""}`}><p>{m.text}</p>{st && <span className={`stage ${st.stage}`} title={st.detail}>{st.label}{st.detail ? ` · ${st.detail}` : ""}</span>}</li>); })}
        <li ref={end} aria-hidden="true" />
      </ul>
      <div className="roChips">{quick.map(([n, t]) => <button key={n} className="roBtn sm" onClick={() => send(t)}>{n}</button>)}</div>
      {(cur.kind === "yard" || cur.kind === "maintenance") && /go\./.test(cur.yard ?? "") && (
        <div className="roRow"><label className="roCk">Coaches <input type="number" min={1} max={12} value={coaches} onChange={(e) => setCoaches(+e.target.value)} aria-label="Coaches" /></label><button className="roBtn sm primary" onClick={() => send(`assemble ${coaches} coaches`)}>Assemble</button></div>
      )}
      {cur.kind === "crew" && (
        <div className="roRow"><select aria-label="Reposition to" value={dest} onChange={(e) => setDest(e.target.value)}><option value="">Reposition to…</option>{stations.map((p: any) => <option key={p.id} value={p.cp}>{cpName(p.cp)}</option>)}</select><button className="roBtn sm" disabled={!dest} onClick={() => { send(`reposition to ${cpName(dest)}`); setDest(""); }}>Send</button></div>
      )}
      <form className="roRow" onSubmit={(e) => { e.preventDefault(); send(text); }}>
        <input value={text} onChange={(e) => setText(e.target.value)} placeholder="Type a request…" aria-label="Message" maxLength={240} />
        <button className="roBtn sm primary" type="submit" disabled={!text.trim()}>Send</button>
      </form>
    </div>
  );
}

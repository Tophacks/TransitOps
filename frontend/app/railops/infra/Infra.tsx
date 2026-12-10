"use client";
/* eslint-disable @typescript-eslint/no-explicit-any */
import Link from "next/link";
import { useCallback, useEffect, useRef, useState } from "react";
import "../railops.css";
import "./infra.css";

const ASPECTS: [string, string][] = [["red", "Stop"], ["yellow", "Approach"], ["green", "Clear"]];

export default function Infra() {
  const host = useRef<HTMLDivElement>(null);
  const gal = useRef<any>(null);
  const [status, setStatus] = useState<"loading" | "ready" | "error">("loading");
  const [error, setError] = useState("");
  const [envs, setEnvs] = useState<any[]>([]);
  const [cur, setCur] = useState<string>("");
  const [state, setState] = useState<any>(null);
  const [sel, setSel] = useState<any>(null);
  const [busy, setBusy] = useState(false);
  const [bestFit, setBestFit] = useState(false);
  const [turnouts, setTurnouts] = useState("glb");
  const [faces, setFaces] = useState(false);
  const [doors, setDoors] = useState(0);
  const pin = useRef<any>(null);

  const open = useCallback(async (id: string, o: any = {}) => {
    const g = gal.current; if (!g) return;
    setBusy(true); setCur(id); setSel(null);
    try { await g.show(id, o); setState(g.state()); } catch (e: any) { setError(String(e?.stack ?? e)); } finally { setBusy(false); }
  }, []);

  useEffect(() => {
    let dead = false, g: any = null;
    (async () => {
      try {
        const { InfraGallery } = await import("../../../lib/railops/infra/gallery.js");
        g = new InfraGallery(host.current!, { onSelect: (s: any) => setSel(s), onChange: (s: any) => setState(s) });
        await g.init(); if (dead) { g.dispose(); return; }
        gal.current = g; if (process.env.NODE_ENV !== "production" || new URLSearchParams(window.location.search).get("debug") === "1") (window as any).__infra = g; pin.current = g.reg.pin;
        setEnvs(g.environments()); setStatus("ready");
        const q = new URLSearchParams(location.search).get("env");
        await open(q || "cp:FF");
      } catch (e: any) { setError(String(e?.stack ?? e)); setStatus("error"); }
    })();
    return () => { dead = true; g?.dispose(); delete (window as any).__infra; };
  }, [open]);

  const groups = envs.reduce((m: Record<string, any[]>, e) => ((m[e.group] ??= []).push(e), m), {});
  const env = gal.current?.env;
  const isTurnout = sel?.kind === "turnout", isSignal = sel?.kind === "signal", isVehicle = sel?.kind === "vehicle";
  const sw = isTurnout ? state?.switches?.[sel.switch] : null;
  const faceIds: string[] = env?.routes?.faces?.map((f: any) => f.id) ?? [];

  return (
    <div className="infStage" ref={host}>
      <Link className="roBrand" href="/railops" title="Back to RailOps">T</Link>
      {status === "loading" && <div className="infLoad">Loading RailwayAssets registry…</div>}
      {status === "error" && <div className="infLoad"><pre className="roErr" style={{ whiteSpace: "pre-wrap" }}>{error}</pre></div>}
      {status === "ready" && (
        <aside className="infSide" aria-label="Environments">
          <h1>Infrastructure</h1>
          <p className="pin"><Link href="/railops/network" style={{ color: "var(--accent)" }}>Ottawa – Union – Sarnia network →</Link></p>
          <p className="pin">RailwayAssets {pin.current?.branch}@{pin.current?.commit?.slice(0, 7)} · generic, illustrative models</p>
          {Object.entries(groups).map(([g, list]) => (
            <section key={g}>
              <h3>{g}</h3>
              {list.map((e: any) => (
                <button key={e.id} className={`env${cur === e.id ? " on" : ""}`} onClick={() => open(e.id)} data-env={e.id}>
                  <span title={e.honesty}>{e.label}</span><span className={`tier ${e.tier}`}>{e.tier}</span>
                </button>
              ))}
            </section>
          ))}
          <h3>Options</h3>
          <div className="infOpts">
            <label><input type="checkbox" checked={bestFit} onChange={(e) => { setBestFit(e.target.checked); open(cur, { bestFit: e.target.checked }); }} /> Best-fit station placement (curved track)</label>
            <label>Turnouts <select value={turnouts} onChange={(e) => { setTurnouts(e.target.value); open(cur, { turnouts: e.target.value }); }}><option value="glb">upstream model where it fits</option><option value="procedural">procedural only</option></select></label>
            <label><input type="checkbox" checked={faces} onChange={(e) => { setFaces(e.target.checked); gal.current?.setFaces(e.target.checked); }} /> Platform-face overlay</label>
          </div>
          {faceIds.length > 0 && (
            <>
              <h3>Rolling stock at a platform face</h3>
              <div className="row" style={{ display: "flex", flexWrap: "wrap", gap: 6 }}>
                {faceIds.slice(0, 4).map((f) => (
                  <span key={f} style={{ display: "inline-flex", gap: 4 }}>
                    <button className="act" onClick={async () => { await gal.current.placeConsist("via-rail.venture-standard-6", f); setState(gal.current.state()); }}>VIA {f}</button>
                    <button className="act" onClick={async () => { await gal.current.placeConsist("go-transit.mp40-10-bilevel", f); setState(gal.current.state()); }}>GO {f}</button>
                  </span>
                ))}
                <button className="act" onClick={() => { gal.current.removeConsists(); setState(gal.current.state()); }}>Clear</button>
              </div>
              <label style={{ display: "flex", gap: 8, marginTop: 8, color: "var(--muted)" }}>Doors <input type="range" min={0} max={1} step={0.05} value={doors} onChange={(e) => { const p = Number(e.target.value); setDoors(p); gal.current.setDoors(p); }} /></label>
            </>
          )}
        </aside>
      )}
      {busy && <div className="roHint" style={{ animation: "none" }}>Loading…</div>}
      {state && (
        <aside className="infPanel" data-testid="panel">
          {sel ? (
            <>
              <h2>{sel.signal ?? sel.switch ?? sel.assetId}</h2>
              <p><span className={`tier ${sel.tier}`}>{sel.tier}</span> {sel.label}</p>
              <dl>
                <dt>asset</dt><dd>{sel.assetId}</dd><dt>kind</dt><dd>{sel.kind}</dd>
                {sel.part && <><dt>part</dt><dd>{sel.part}</dd></>}
                {sel.node && <><dt>node</dt><dd>{sel.node}</dd></>}
                {sel.lod !== undefined && <><dt>LOD</dt><dd>{JSON.stringify(sel.lod)}</dd></>}
                {sel.placement && <><dt>placement</dt><dd>{sel.placement} (deck-to-track residual {Number(sel.residual_m).toFixed(2)} m)</dd></>}
                {sel.hand && <><dt>hand</dt><dd>{sel.hand}</dd></>}
                {sel.doors_status && <><dt>doors</dt><dd>{sel.doors_status}</dd></>}
                <dt>visual</dt><dd>{sel.visual}</dd>
              </dl>
              {isTurnout && sw && (
                <div className="row">
                  <span className="tier">{sw.position}{sw.model ? " · upstream model" : " · procedural"}</span>
                  <button onClick={() => gal.current.setSwitch(sel.switch, sw.position === "normal" ? "reverse" : "normal")}>Throw to {sw.position === "normal" ? "reverse" : "normal"}</button>
                </div>
              )}
              {isSignal && <div className="row">{ASPECTS.map(([k, l]) => <button key={k} onClick={() => gal.current.setAspect(sel.signal, k)}>{l}</button>)}</div>}
              {isVehicle && <p>Car {sel.car}: {sel.label}</p>}
            </>
          ) : (
            <>
              <h2>{state.info?.name ?? cur}</h2>
              <p>Click any station part, turnout, signal, vehicle or equipment piece.</p>
              {state.info?.placement && <dl><dt>station</dt><dd>{state.info.station}</dd><dt>placement</dt><dd>{state.info.placement.mode}, residual {Number(state.info.placement.residual_m).toFixed(2)} m</dd></dl>}
              {state.info?.turnoutModels !== undefined && <dl><dt>turnouts</dt><dd>{state.info.turnoutModels} of {state.info.switches} use the upstream model</dd></dl>}
            </>
          )}
          {state.limits?.length > 0 && <ul className="infLimits">{state.limits.slice(0, 4).map((l: any, i: number) => <li key={i}>{l.category}: {l.why}</li>)}{state.limits.length > 4 && <li>+{state.limits.length - 4} more</li>}</ul>}
        </aside>
      )}
    </div>
  );
}

"use client";
/* eslint-disable @typescript-eslint/no-explicit-any */
import Link from "next/link";
import { Fragment, useCallback, useEffect, useRef, useState } from "react";
import "../railops.css";
import "./network.css";

const SPEEDS = [0, 1, 10, 60, 300, 1200];
const PAD = 70, ROW = 150;
const fmtMin = (s: number) => `${Math.round(s / 60)} min`;
const hm = (t: number) => { const h = Math.floor((t % 86400) / 3600), m = Math.floor((t % 3600) / 60); return `${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}`; };

export default function Network() {
  const sim = useRef<any>(null), C = useRef<any>(null), mods = useRef<any>(null), box = useRef<HTMLDivElement>(null);
  const [status, setStatus] = useState<"loading" | "ready" | "error">("loading");
  const [error, setError] = useState(""), [resumed, setResumed] = useState(false);
  const [speed, setSpeed] = useState(60), [pxkm, setPxkm] = useState(7);
  const [, setTick] = useState(0);
  const [sel, setSel] = useState<{ kind: "train" | "node"; id: string } | null>(null);
  const [follow, setFollow] = useState(false);
  const speedRef = useRef(60); speedRef.current = speed;
  const followRef = useRef<{ on: boolean; id: string | null }>({ on: false, id: null });
  followRef.current = { on: follow, id: sel?.kind === "train" ? sel.id : null };

  const persist = useCallback(() => { try { if (sim.current && mods.current) mods.current.persist.save(window.localStorage, sim.current); } catch { /* storage full or unavailable */ } }, []);

  useEffect(() => {
    let dead = false, raf = 0, last = 0, ui = 0, saved = 0;
    (async () => {
      try {
        const [corr, simM, per, raM] = await Promise.all([import("../../../lib/railops/net/corridor.js"), import("../../../lib/railops/net/sim.js"), import("../../../lib/railops/net/persist.js"), import("../../../lib/railops/ra.js")]);
        const corridor = await corr.corridorFromIO(raM.browserIO());
        if (dead) return;
        C.current = corridor; mods.current = { corr, simM, persist: per };
        const run = per.openRun(window.localStorage, corridor, { seed: 1, start: 6 * 3600 });
        sim.current = run.sim; setResumed(run.resumed);
        (window as any).__net = { sim: run.sim, C: corridor, mods: mods.current, save: () => persist(), setSpeed: (v: number) => setSpeed(v), reset: () => { per.clear(window.localStorage); sim.current = simM.CorridorSim.create(corridor, { seed: 1, start: 6 * 3600 }); (window as any).__net.sim = sim.current; setSel(null); } };
        setStatus("ready");
        const loop = (now: number) => {
          raf = requestAnimationFrame(loop);
          const dtReal = Math.min(0.25, (now - (last || now)) / 1000); last = now;
          const sp = speedRef.current;
          if (sp > 0) sim.current.advance(dtReal * sp);
          if (now - ui > 120) { ui = now; setTick((x) => (x + 1) % 1e9); if (followRef.current.on && followRef.current.id && box.current) { const t = sim.current.train(followRef.current.id); box.current.scrollLeft = PAD + t.km * pxRef.current - box.current.clientWidth / 2; } }
          if (now - saved > 15000) { saved = now; persist(); }
        };
        raf = requestAnimationFrame(loop);
      } catch (e: any) { setError(String(e?.stack ?? e)); setStatus("error"); }
    })();
    const onHide = () => persist();
    window.addEventListener("beforeunload", onHide); document.addEventListener("visibilitychange", onHide);
    return () => { dead = true; cancelAnimationFrame(raf); onHide(); window.removeEventListener("beforeunload", onHide); document.removeEventListener("visibilitychange", onHide); };
  }, [persist]);
  const pxRef = useRef(7); pxRef.current = pxkm;

  if (status === "loading") return <div className="netLoad">Loading the Ottawa – Sarnia line…</div>;
  if (status === "error") return <div className="netLoad"><div className="roErr">{error}</div></div>;

  const s = sim.current, c = C.current, st = s.s, sum = s.summary();
  const W = PAD * 2 + c.length * pxkm, X = (km: number) => PAD + km * pxkm, Y0 = ROW;
  const selTrain = sel?.kind === "train" ? st.trains.find((t: any) => t.id === sel.id) : null;
  const selNode = sel?.kind === "node" ? c.byId[sel.id] : null;

  const trainColor = (t: any) => (t.state === "failed" ? "#f07878" : t.delay > 900 ? "#e8c274" : t.kind === "VIA" ? "#5db7ff" : "#75e0bd");
  const goTo = (id: string) => { const n = c.byId[id]; if (box.current && n) box.current.scrollTo({ left: PAD + n.km * pxkm - box.current.clientWidth / 2, behavior: "smooth" }); };
  const control = (fn: () => void) => () => { fn(); setTick((x) => x + 1); };
  const ex = () => { const blob = new Blob([mods.current.persist.serialize(s)], { type: "application/json" }); const a = document.createElement("a"); a.href = URL.createObjectURL(blob); a.download = `railops-ottawa-sarnia-${s.clock().replace(/[: ]/g, "")}.json`; a.click(); };
  const imp = (f: File) => f.text().then((t) => { const r = mods.current.persist.deserialize(c, t); if (r) { sim.current = r; (window as any).__net.sim = r; setSel(null); } });

  return (
    <div className="netStage" data-testid="net">
      <Link className="roBrand" href="/railops" title="Back to RailOps">T</Link>
      <div className="netBar">
        <h1>Ottawa → Toronto Union → Sarnia</h1>
        <span className="clock" data-testid="clock">{s.clock()}</span>
        <span className="seg">{SPEEDS.map((v) => <button key={v} className={speed === v ? "on" : ""} onClick={() => setSpeed(v)}>{v === 0 ? "Pause" : `×${v}`}</button>)}</span>
        <span className="seg">{[["OTT", "Ottawa"], ["UNION", "Union"], ["SRN", "Sarnia"]].map(([id, name]) => <button key={id} onClick={() => goTo(id)}>{name}</button>)}</span>
        <span className="seg"><button onClick={() => setPxkm((v) => Math.max(1.5, v / 1.5))}>−</button><button onClick={() => setPxkm((v) => Math.min(40, v * 1.5))}>+</button></span>
        <span className="seg">
          <button onClick={control(persist)} title="Runs are also saved automatically every 15 s and when you leave">Save</button>
          <button onClick={ex}>Export</button>
          <label style={{ display: "inline-flex" }}><input type="file" accept="application/json" hidden onChange={(e) => e.target.files?.[0] && imp(e.target.files[0])} /><button onClick={(e) => (e.currentTarget.previousSibling as HTMLInputElement).click()}>Import</button></label>
          <button onClick={() => (window as any).__net.reset()}>New run</button>
        </span>
        <span className="netChips">
          <span title="resumed from the saved run">{resumed ? "resumed" : "new"} run</span>
          <span>trains <b>{sum.moving}</b>/{sum.trains} moving</span>
          <span className={sum.late ? "bad" : ""}>late <b>{sum.late}</b></span>
          <span>on board <b>{sum.onboard}</b></span>
          <span>waiting <b>{sum.waiting}</b></span>
          <span>delivered <b>{sum.delivered}</b></span>
          <span>crews <b>{sum.crewsOnDuty}</b>/{sum.crewsTotal}</span>
          <span className={sum.incidents ? "bad" : ""}>incidents <b>{sum.incidents}</b></span>
          <span className={Object.values(sum.violations).some((v: any) => v) ? "bad" : ""} title="collision / opposing move / berth overflow / hours of service">safety flags <b>{Object.values(sum.violations).reduce((a: number, b: any) => a + b, 0) as number}</b></span>
        </span>
      </div>

      <div className="netMain">
        <div className="netScroll" ref={box} data-testid="scroll">
          <svg width={W} height={Y0 * 2 + 20} role="img" aria-label="Ottawa to Sarnia line diagram" data-testid="diagram">
            {c.sections.map((sec: any) => {
              const x1 = X(sec.a), x2 = X(sec.b), up = sec.status === "upstream", col = up ? "#75e0bd" : "#8da0ad", dash = up ? undefined : "6 4";
              const blocked = st.incidents.some((i: any) => !i.over && i.kind === "closure" && i.sec === sec.i), lim = st.incidents.some((i: any) => !i.over && i.kind === "restrict" && i.sec === sec.i);
              return <g key={sec.id}>
                <line x1={x1} x2={x2} y1={Y0 - (sec.tracks === 2 ? 3 : 0)} y2={Y0 - (sec.tracks === 2 ? 3 : 0)} stroke={blocked ? "#f07878" : lim ? "#e8c274" : col} strokeWidth={sec.tracks === 2 ? 2 : 3} strokeDasharray={dash} />
                {sec.tracks === 2 && <line x1={x1} x2={x2} y1={Y0 + 3} y2={Y0 + 3} stroke={blocked ? "#f07878" : lim ? "#e8c274" : col} strokeWidth={2} strokeDasharray={dash} />}
              </g>;
            })}
            {c.nodes.map((n: any, i: number) => {
              const x = X(n.km), isSel = sel?.kind === "node" && sel.id === n.id, hub = n.kind === "hub", w = sim.current.waitingAt(n.id);
              const show = n.kind !== "junction" && (pxkm > 4 || n.kind === "hub" || n.kind === "terminal" || n.weight >= 50 || n.cp);
              return <g key={n.id} className={`stn ${isSel ? "sel" : ""}`} data-node={n.id} onClick={() => { setSel({ kind: "node", id: n.id }); goTo(n.id); }}>
                {n.kind !== "junction" && <circle cx={x} cy={Y0} r={14} fill="transparent" stroke="none" />}
                {n.kind !== "junction" && <circle cx={x} cy={Y0} r={hub ? 9 : n.kind === "loop" ? 3.5 : 5.5} fill={n.kind === "loop" ? "#0b141c" : hub ? "#e8c274" : "#e7f2f7"} stroke={n.status === "upstream" ? "#75e0bd" : "#8da0ad"} strokeWidth={2} />}
                {show && <text className={`lbl ${hub || n.kind === "terminal" ? "big" : ""}`} transform={`translate(${x + 3},${Y0 + 18 + (i % 2) * 0}) rotate(55)`}>{n.name}{w > 0 ? ` · ${w}` : ""}</text>}
                {hub && <text className="lbl big" x={x} y={Y0 - 118} textAnchor="middle">TORONTO UNION</text>}
              </g>;
            })}
            {st.trains.map((t: any, k: number) => {
              const x = X(t.km), up = t.dir > 0, len = Math.max(14, (t.len / 1000) * pxkm), y = up ? Y0 - 20 - (k % 3) * 0 : Y0 + 8 - 2, sl = sel?.kind === "train" && sel.id === t.id;
              return <g key={t.id} className={`train ${sl ? "sel" : ""}`} data-train={t.id} onClick={() => setSel({ kind: "train", id: t.id })} transform={`translate(${x},${y - (up ? 0 : -12)})`}>
                <rect x={-len / 2} y={-7} width={len} height={14} rx={3} fill={trainColor(t)} opacity={t.berth && t.v < 0.5 ? 0.75 : 1} />
                <text x={0} y={-11} textAnchor="middle" style={{ fontSize: 10.5, fontWeight: 700 }}>{t.id}{t.delay > 300 ? ` +${Math.round(t.delay / 60)}` : ""}</text>
              </g>;
            })}
          </svg>
        </div>

        {(selTrain || selNode) && <div className="netPanel" data-testid="panel">
          <button className="x" onClick={() => setSel(null)} aria-label="Close">×</button>
          {selTrain && <TrainPanel s={s} t={selTrain} c={c} follow={follow} setFollow={setFollow} act={control} />}
          {selNode && <NodePanel s={s} n={selNode} c={c} sel={setSel} />}
        </div>}
      </div>

      <div className="netLog">
        <ol data-testid="log">{st.log.slice(-40).reverse().map((l: any, i: number) => <li key={i} className={l.kind}><b>{hm(l.t)}</b>{l.text}</li>)}</ol>
        <div className="netLegend">
          <i /> Ottawa – Brockville: RailwayAssets data (alignment, CP windows, fitted speeds)<br />
          <i className="as" /> Brockville – Union – Sarnia: <b>assumed</b> (no upstream geometry, track layout or timetable)<br />
          Blue VIA · green GO · amber late · red failed. Above the line: toward Sarnia; below: toward Ottawa.
        </div>
      </div>
    </div>
  );
}

function TrainPanel({ s, t, c, follow, setFollow, act }: any) {
  const crew = s.crewOf(t), next = t.sched[t.stop + (t.state === "dwell" || t.state === "layover" ? 0 : 1)];
  const load = s.loadOf(t), top = Object.entries(t.pax).sort((a: any, b: any) => b[1] - a[1]).slice(0, 5);
  const stock = t.kind === "VIA" ? "VIA Venture 6-car set" : "GO MP40 + bilevel set";
  return <>
    <h2>{t.id} · {stock}</h2>
    <p>{t.state === "layover" ? `Layover at ${c.byId[t.berth]?.name} until ${hm(t.readyAt)}` : t.state === "dwell" ? `Stopped at ${c.byId[t.sched[t.stop].n].name}${t.platform ? ` (platform ${t.platform})` : ""}` : `${t.dir > 0 ? "Toward Sarnia" : "Toward Ottawa"} · ${Math.round(t.v * 3.6)} km/h · km ${t.km.toFixed(1)}`}{t.reason ? ` — ${t.reason}` : ""}</p>
    <dl>
      <dt>Delay</dt><dd>{t.delay > 60 ? fmtMin(t.delay) : "on time"}</dd>
      <dt>Next</dt><dd>{next ? `${c.byId[next.n].name} ${hm(next.arr)}` : "—"}</dd>
      <dt>Passengers</dt><dd data-testid="load">{load} / {t.cap}{top.length ? ` (${top.map(([d, n]: any) => `${n}→${d}`).join(", ")})` : ""}</dd>
      <dt>Crew</dt><dd data-testid="crew">{crew ? `${crew.engineer} / ${crew.conductor} · ${crew.district}, on duty ${(Math.max(0, s.t - crew.dutyStart) / 3600).toFixed(1)} h` : "no crew assigned"}</dd>
      {t.attendants > 0 && <><dt>On board</dt><dd>{t.attendants} service attendants</dd></>}
    </dl>
    <h3>Timetable (this leg)</h3>
    <table><tbody>{t.sched.map((r: any, i: number) => <tr key={r.n + i} className={i === t.stop ? "cur" : ""}><td>{c.byId[r.n].name}</td><td>{hm(r.arr)}</td><td>{i < t.sched.length - 1 ? hm(r.dep) : ""}</td></tr>)}</tbody></table>
    <div className="row">
      <button onClick={() => setFollow(!follow)}>{follow ? "Stop following" : "Follow"}</button>
      <button onClick={act(() => s.holdTrain(t.id, 10))}>Hold 10 min</button>
      <button onClick={act(() => s.failTrain(t.id, 30))}>Fail 30 min</button>
    </div>
  </>;
}

function NodePanel({ s, n, c, sel }: any) {
  const w = s.s.waiting[n.id] ?? {}, total = s.waitingAt(n.id), top = Object.entries(w).sort((a: any, b: any) => b[1] - a[1]).slice(0, 6);
  const staff = s.stationStaff(n.id), berths = s.berthed(n.id), hub = n.kind === "hub" ? s.hub() : null;
  const crews = s.s.crews.filter((x: any) => x.at === n.id && x.status !== "duty");
  const secs = c.sections.filter((x: any) => x.from === n.id || x.to === n.id);
  return <>
    <h2>{n.name} <span className={`tag ${n.status === "upstream" ? "up" : "as"}`}>{n.status === "upstream" ? "RailwayAssets data" : "assumed"}</span></h2>
    <p>km {n.km.toFixed(1)} from Ottawa · {n.kind}{n.berths ? ` · ${n.berths} berths${n.perDir ? " per direction" : ""}` : ""}</p>
    <dl>
      {n.weight > 0 && <><dt>Waiting</dt><dd data-testid="waiting">{total}{top.length ? ` (${top.map(([d, k]: any) => `${k}→${d}`).join(", ")})` : ""}</dd></>}
      <dt>Trains here</dt><dd>{berths.length ? berths.join(", ") : "none"}</dd>
      {staff.filter((x: any) => x.count).map((x: any) => <Fragment key={x.role}><dt>{x.role}</dt><dd>{x.count} on duty</dd></Fragment>)}
      {crews.length > 0 && <><dt>Crews here</dt><dd data-testid="crews-here">{["EAST", "WEST", "GO-E", "GO-K"].map((d) => { const xs = crews.filter((x: any) => x.district === d); return xs.length ? `${d}: ${xs.filter((x: any) => x.restUntil <= s.t && x.status !== "sick").length} ready, ${xs.filter((x: any) => x.restUntil > s.t || x.status === "sick").length} resting` : null; }).filter(Boolean).join(" · ")}</dd></>}
      <dt>Track</dt><dd>{secs.map((x: any) => `${x.id}: ${x.tracks === 2 ? "double" : "single"}, ${Math.round(x.cap)} km/h`).join("; ")}</dd>
    </dl>
    {hub && <>
      <h3>Union platforms</h3>
      <table data-testid="hub"><tbody>{hub.platforms.map((p: any) => <tr key={p.platform}><td>{p.platform}</td><td>{p.train ?? "free"}</td><td>{p.train ? `${p.state}${p.until ? ` → ${hm(p.until)}` : ""}` : ""}</td><td>{p.train ? `${p.pax} pax` : ""}</td></tr>)}</tbody></table>
      <p>East throat: {hub.eastThroat.join(", ") || "clear"} · West throat: {hub.westThroat.join(", ") || "clear"} · {s.s.stats.transfers} passengers have changed trains here.</p>
    </>}
    <div className="row">
      {n.env && <a href={`/railops/infra?env=${encodeURIComponent(n.env)}`}><button>Open detailed environment</button></a>}
      {n.id === "OTT" && <a href="/railops"><button>Ottawa yard (3D, live)</button></a>}
    </div>
    {!n.env && <p>No RailwayAssets station model exists for this stop yet, so there is no detailed environment.</p>}
  </>;
}

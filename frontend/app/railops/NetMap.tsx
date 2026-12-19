"use client";
/* eslint-disable @typescript-eslint/no-explicit-any */
import { useEffect, useMemo, useRef, useState } from "react";
import dynamic from "next/dynamic";
import { lineGeometry, mapState, stretch, project } from "../../lib/railops/network/mapdata.js";
import { buildGeoLine } from "../../lib/railops/geo/contract.js";
const CityMap = dynamic(() => import("./CityMap"), { ssr: false });
const GeoMap = dynamic(() => import("./GeoMap"), { ssr: false });

const OP: Record<string, string> = { via: "#4aa3ff", go: "#43c07a" };
type Cam = { cx: number; cy: number; k: number };

/** Retractable map of the whole corridor drawn from simulation state: trains, stations and yards, occupied track, waiting trains, predicted conflicts and the
 *  selected train's remaining journey. Click a train or place to take the camera there; drag to pan, wheel to zoom. */
export default function NetMap({ rt, view, selected, onTrain, onPlace, onClose, tick, say }: any) {
  const cv = useRef<HTMLCanvasElement>(null), box = useRef<HTMLDivElement>(null);
  const g = useMemo(() => lineGeometry(rt.world), [rt]);
  const cam = useRef<Cam | null>(null), drag = useRef<any>(null), last = useRef<any>(null);
  const [filter, setFilter] = useState({ operator: "all", line: "all", q: "" });
  const [big, setBig] = useState(false);
  const [mode, setMode] = useState<"geo" | "schematic" | "city">("geo");
  const geo = useMemo(() => { try { const ps = rt.places.filter((p: any) => p.x != null).map((p: any) => ({ ...p, s: project(g, p.x, p.y).s })); return g && rt.world.N ? buildGeoLine(g, ps, rt.world.N) : null; } catch { return null; } }, [rt, g]);
  const cityOn = mode === "city" && !!geo;
  const geoOn = mode === "geo" && !!geo;
  const [list, setList] = useState<any[]>([]);
  const st = useMemo(() => (g ? mapState(rt, g, { filter, selected }) : null), [rt, g, filter, selected, tick]);   // eslint-disable-line react-hooks/exhaustive-deps
  last.current = st;

  const fit = () => { if (!g || !cv.current || cv.current.hidden) return; const b = g.bounds, W = cv.current.clientWidth, H = cv.current.clientHeight, k = Math.min(W / (b.x1 - b.x0), H / (b.y1 - b.y0)) * 0.92; cam.current = { cx: (b.x0 + b.x1) / 2, cy: (b.y0 + b.y1) / 2, k }; };
  const toS = (x: number, y: number, W: number, H: number) => { const c = cam.current!; return [W / 2 + (x - c.cx) * c.k, H / 2 - (y - c.cy) * c.k]; };
  const toW = (sx: number, sy: number, W: number, H: number) => { const c = cam.current!; return [c.cx + (sx - W / 2) / c.k, c.cy - (sy - H / 2) / c.k]; };

  useEffect(() => {                                                                                  // draw
    const el = cv.current, s = last.current; if (!el || el.hidden || !g || !s) return;
    const dpr = Math.min(2, window.devicePixelRatio || 1), W = el.clientWidth, H = el.clientHeight; if (el.width !== W * dpr) { el.width = W * dpr; el.height = H * dpr; }
    if (!cam.current) fit(); const ctx = el.getContext("2d")!; ctx.setTransform(dpr, 0, 0, dpr, 0, 0); ctx.clearRect(0, 0, W, H);
    const P = (x: number, y: number) => toS(x, y, W, H), path = (pts: any[]) => { ctx.beginPath(); pts.forEach((p, i) => { const [x, y] = P(p.x, p.y); i ? ctx.lineTo(x, y) : ctx.moveTo(x, y); }); };
    ctx.lineJoin = "round"; ctx.lineCap = "round"; ctx.strokeStyle = "#31465a"; ctx.lineWidth = 3; path(g.pts); ctx.stroke();
    const zoomed = cam.current!.k > (W / (g.bounds.x1 - g.bounds.x0)) * 2.2;
    for (const o of s.occupied) { ctx.strokeStyle = o.match ? "#ffe08a" : "#5b6572"; ctx.lineWidth = 6; path(stretch(g, o.s0 - 150, o.s1 + 150)); ctx.stroke(); }
    if (s.journey) { ctx.strokeStyle = "#7fd0ff"; ctx.lineWidth = 3; ctx.setLineDash([7, 5]); path(stretch(g, s.journey.from, s.journey.to)); ctx.stroke(); ctx.setLineDash([]); for (const p of s.journey.stops) { const [x, y] = P(p.x, p.y); ctx.fillStyle = "#7fd0ff"; ctx.beginPath(); ctx.arc(x, y, 4.5, 0, 7); ctx.fill(); if (zoomed || p === s.journey.stops.at(-1)) { ctx.fillStyle = "#cfeaff"; ctx.font = "11px system-ui"; ctx.fillText(`${p.name} ${p.eta ?? ""}`, x + 7, y - 6); } } }
    for (const p of s.places) {
      const [x, y] = P(p.mx, p.my), yard = p.kind === "yard", r = p.kind === "hub" ? 5.5 : yard ? 4 : 3.5; if (!p.match) ctx.globalAlpha = 0.25;
      ctx.fillStyle = yard ? "#c58a3e" : p.kind === "boundary" ? "#7a8794" : "#e8eef5"; ctx.strokeStyle = p.waiting >= 2 ? "#ff6b5e" : p.waiting === 1 ? "#ffb23e" : "#0b141c"; ctx.lineWidth = p.waiting ? 2.5 : 1.5;
      ctx.beginPath(); if (yard) ctx.rect(x - r, y - r, r * 2, r * 2); else ctx.arc(x, y, r, 0, 7); ctx.fill(); ctx.stroke();
      if ((zoomed || p.kind === "hub" || (filter.q && p.match)) && !(yard && !zoomed)) { ctx.fillStyle = "#cfd8e3"; ctx.font = "11px system-ui"; ctx.fillText(p.name.replace(" Station", ""), x + 7, y + 4); } ctx.globalAlpha = 1;
    }
    for (const c of s.conflicts) if (c.x != null) { const [x, y] = P(c.x, c.y); ctx.fillStyle = "#ff8b80"; ctx.font = "bold 13px system-ui"; ctx.fillText("⚠", x - 6, y - 8); }
    for (const t of s.trains) {
      const [x, y] = P(t.x, t.y), sel = t.id === selected; ctx.globalAlpha = t.match ? 1 : 0.22;
      if (sel) { ctx.strokeStyle = "#fff"; ctx.lineWidth = 2; ctx.beginPath(); ctx.arc(x, y, 9, 0, 7); ctx.stroke(); }
      ctx.fillStyle = t.waiting ? "#ff6b5e" : t.held ? "#ffb23e" : OP[t.operator] ?? "#9fb3c8"; ctx.strokeStyle = "#07101a"; ctx.lineWidth = 1.5; ctx.beginPath(); ctx.arc(x, y, t.stopped ? 4 : 5, 0, 7); ctx.fill(); ctx.stroke();
      if ((sel || zoomed) && t.match) { ctx.fillStyle = "#fff"; ctx.font = "11px system-ui"; ctx.fillText(t.primary, x + 8, y - 7); } ctx.globalAlpha = 1;
    }
  });

  const hit = (e: React.PointerEvent | React.MouseEvent) => {
    const el = cv.current!, r = el.getBoundingClientRect(), sx = e.clientX - r.left, sy = e.clientY - r.top, W = r.width, H = r.height, s = last.current; let best: any = null, bd = 14;
    for (const t of s.trains) { const [x, y] = toS(t.x, t.y, W, H), d = Math.hypot(x - sx, y - sy); if (d < bd) { best = { kind: "train", t }; bd = d; } }
    if (!best) for (const p of s.places) { const [x, y] = toS(p.mx, p.my, W, H), d = Math.hypot(x - sx, y - sy); if (d < bd + 2) { best = { kind: "place", p }; bd = d; } }
    return { best, at: toW(sx, sy, W, H) };
  };
  const nearestOnLine = (x: number, y: number) => { let bd = Infinity, b = g.pts[0]; for (const p of g.pts) { const d = Math.hypot(p.x - x, p.y - y); if (d < bd) { bd = d; b = p; } } return b; };
  const onClick = (e: any) => {
    if (drag.current?.moved) return; const { best, at } = hit(e);
    if (best?.kind === "train") { onTrain(best.t.id); return; }
    if (best?.kind === "place") { onPlace(best.p); return; }
    const p = nearestOnLine(at[0], at[1]); view.goTo({ x: p.x, y: p.y, heading: 0 }, { dist: 120 }); say?.("Moving the camera there");
  };
  const search = (q: string) => {
    setFilter((f) => ({ ...f, q })); const n = q.trim().toLowerCase(); if (!n) { setList([]); return; }
    const s = last.current; setList([...s.trains.filter((t: any) => `${t.primary} ${t.secondary} ${t.label}`.toLowerCase().includes(n)).slice(0, 5).map((t: any) => ({ k: "t", id: t.id, name: t.primary, sub: t.secondary })), ...s.places.filter((p: any) => p.name.toLowerCase().includes(n)).slice(0, 5).map((p: any) => ({ k: "p", id: p.id, name: p.name, sub: p.kind, p }))]);
  };
  const pick = (r: any) => { setList([]); if (r.k === "t") onTrain(r.id); else { onPlace(r.p); const el = cv.current; if (el) { cam.current = { cx: r.p.mx, cy: r.p.my, k: (cam.current?.k ?? 0.003) * 3 }; } } };
  if (!g || !st) return null;
  return (
    <section className={`roMap ${big ? "big" : ""} ${cityOn ? "city" : ""}`} aria-label="Network map">
      <header>
        <strong>Network map</strong><small>{st.trains.length} trains{st.waitingCount ? ` · ${st.waitingCount} waiting` : ""}{st.conflicts.length ? ` · ${st.conflicts.length} conflicts predicted` : ""}</small>
        <span className="grow" /><div className="roSeg" role="group" aria-label="Map view"><button className={`roBtn sm ${geoOn ? "primary" : ""}`} aria-pressed={geoOn} onClick={() => setMode("geo")} disabled={!geo}>Geographic</button><button className={`roBtn sm ${cityOn ? "primary" : ""}`} aria-pressed={cityOn} onClick={() => { setMode("city"); setBig(true); }} disabled={!geo}>3D City</button><button className={`roBtn sm ${!geoOn && !cityOn ? "primary" : ""}`} aria-pressed={!geoOn && !cityOn} onClick={() => setMode("schematic")}>Schematic</button></div><button className="roBtn sm" onClick={() => setBig(!big)} aria-label={big ? "Smaller map" : "Larger map"}>{big ? "▭" : "⛶"}</button><button className="roBtn sm" onClick={() => { fit(); window.dispatchEvent(new Event("railops-map-fit")); setFilter({ operator: "all", line: "all", q: "" }); setList([]); }} title="Fit the whole corridor">Fit</button><button className="roBtn sm" onClick={onClose} aria-label="Close map">✕</button>
      </header>
      <div className="roMapTools">
        <input type="search" placeholder="Find a train, station or yard…" value={filter.q} onChange={(e) => search(e.target.value)} onKeyDown={(e) => { if (e.key === "Enter" && list[0]) pick(list[0]); }} aria-label="Search the map" />
        <div className="roSeg" role="group" aria-label="Operator">{[["all", "All"], ["via", "VIA"], ["go", "GO"]].map(([k, n]) => <button key={k} className={`roBtn sm ${filter.operator === k ? "primary" : ""}`} onClick={() => setFilter({ ...filter, operator: k })}>{n}</button>)}</div>
        {st.lines.length > 0 && <select value={filter.line} onChange={(e) => setFilter({ ...filter, line: e.target.value })} aria-label="Service"><option value="all">All services</option>{st.lines.map((l: any) => <option key={l.id} value={l.id}>{l.code} {l.name}</option>)}</select>}
      </div>
      {list.length > 0 && <ul className="roMapRes">{list.map((r) => <li key={r.k + r.id}><button onClick={() => pick(r)}><b>{r.name}</b><small>{r.sub}</small></button></li>)}</ul>}
      <div ref={box} className="roMapBox">
        {geoOn && <GeoMap st={st} geo={geo} selected={selected} onTrain={onTrain} onPlace={onPlace} onFailure={() => say?.("Base map unavailable - trains and line are still shown")} />}
        {cityOn && <CityMap st={st} geo={geo} selected={selected} onTrain={onTrain} onPlace={onPlace} onBack={() => setMode("geo")} />}
        <canvas ref={cv} hidden={geoOn || cityOn} role="img" aria-label="Map of trains, stations and yards between Ottawa and Sarnia"
          onPointerDown={(e) => { (e.target as Element).setPointerCapture?.(e.pointerId); drag.current = { x: e.clientX, y: e.clientY, moved: false }; }}
          onPointerMove={(e) => { const d = drag.current; if (!d || !cam.current) return; const dx = e.clientX - d.x, dy = e.clientY - d.y; if (Math.hypot(dx, dy) > 4) d.moved = true; if (d.moved) { cam.current.cx -= dx / cam.current.k; cam.current.cy += dy / cam.current.k; d.x = e.clientX; d.y = e.clientY; setList((l) => [...l]); } }}
          onPointerUp={() => { setTimeout(() => { drag.current = null; }, 0); }} onClick={onClick}
          onWheel={(e) => { const c = cam.current!, r = cv.current!.getBoundingClientRect(), [wx, wy] = toW(e.clientX - r.left, e.clientY - r.top, r.width, r.height), f = e.deltaY < 0 ? 1.25 : 0.8; c.k = Math.max(0.0004, Math.min(0.2, c.k * f)); const [nx, ny] = toW(e.clientX - r.left, e.clientY - r.top, r.width, r.height); c.cx += wx - nx; c.cy += wy - ny; setList((l) => [...l]); }} />
      </div>
      <footer><i style={{ background: OP.via }} />VIA <i style={{ background: OP.go }} />GO <i style={{ background: "#ffb23e" }} />held <i style={{ background: "#ff6b5e" }} />waiting <i style={{ background: "#ffe08a" }} />occupied track <i style={{ background: "#7fd0ff" }} />selected journey</footer>
    </section>
  );
}

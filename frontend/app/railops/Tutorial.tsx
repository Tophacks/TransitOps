"use client";
/* eslint-disable @typescript-eslint/no-explicit-any */
import { useEffect, useRef, useState } from "react";
import { callOperator } from "./ControlCards";

type Step = { id: string; title: string; body: string; help?: [string, () => void]; done: () => boolean };
export const TOUR_KEY = "railops.tour.v1";

/** Optional, skippable tour. Each step completes when you actually do the thing (detected from the simulation and the camera), or can be skipped. */
export default function Tutorial({ rt, view, world, onClose, openTab, say }: any) {
  const [i, setI] = useState(0);
  const flags = useRef<any>({ lines: 0, radio: false, yard: false, menu: false });
  const base = useRef<any>(null);
  useEffect(() => {                                                                  // detect actions without changing them
    const f = flags.current, c = world.command, rs = world.radioSend;
    f.lines0 = (world._journal ?? []).filter((e: any) => e.k === "lines").length;
    world.command = function (req: any) { const r = c.call(this, req); if (r?.ok && ["assemble", "disassemble", "move", "handover", "return", "service"].includes(req?.op)) f.yard = true; return r; };
    world.radioSend = function (...a: any[]) { const r = rs.apply(this, a); if (r?.ok) f.radio = true; return r; };
    const m = () => { f.menu = true; }; window.addEventListener("railops:menu", m);
    return () => { world.command = c; world.radioSend = rs; window.removeEventListener("railops:menu", m); };
  }, [world]);
  const cam = () => ({ p: view.camera.position.clone(), t: view.controls.target.clone() });
  const steps: Step[] = [
    { id: "look", title: "Look around", body: "Drag with the left button to look around, scroll to zoom, right-drag to pan. W A S D move the camera, Q and E lower and raise it.", done: () => { const b = (base.current ??= cam()), n = cam(); return n.p.distanceTo(b.p) > 25 || n.t.distanceTo(b.t) > 25; } },
    { id: "select", title: "Select a train", body: "Click any train. A card shows what it is, where it is going and whether it is on time. Can’t see one?", help: ["Take me to a train", () => { const t = rt.trainSummary().filter((x: any) => x.kmh > 20).sort((a: any, b: any) => b.pax - a.pax)[0] ?? rt.trainSummary()[0]; if (t) { view.follow(t.id); view.select({ kind: "car", train: t.id, car: 0 }); } }], done: () => view.sel?.kind === "car" },
    { id: "follow", title: "Follow it", body: "Press F to ride along with the selected train, or press F again to let go. Moving the camera yourself also lets go.", done: () => !!view.following },
    { id: "menu", title: "Ask for actions", body: "Right-click (or press and hold on a touch screen) on a train, platform, station or signal to open its operations menu. Try it on the train.", done: () => flags.current.menu },
    { id: "freq", title: "Change a service", body: "Open the Lines panel on the left and change a headway (minutes between trains) or a line’s times, then press Apply. New trains are planned from the stock that exists.", help: ["Open Lines", () => openTab("lines")], done: () => (world._journal ?? []).filter((e: any) => e.k === "lines").length > flags.current.lines0 },
    { id: "radio", title: "Talk to an operator", body: "Open the Radio panel, choose Network Control, a station or a yard, and type a request such as “status” or “hold the next departure”.", help: ["Open the radio", () => callOperator("control")], done: () => flags.current.radio },
    { id: "yard", title: "Assemble and dispatch a train", body: "Ask a yard operator for a train, or use the Yards panel: pick a yard, assemble a consist, then send it out for a service. The railway’s own rules still apply.", help: ["Contact a GO yard", () => { const y = (rt.places as any[]).find((p) => p.kind === "yard" && String(p.yard ?? "").startsWith("go.")); callOperator(y ? `yard.${y.yard}` : "control"); }], done: () => flags.current.yard },
  ];
  const s = steps[i];
  useEffect(() => { if (!s) return; base.current = null; const id = window.setInterval(() => { if (s.done()) { say(`Done: ${s.title}`); setI((n) => n + 1); } }, 400); return () => window.clearInterval(id); }, [i]);   // eslint-disable-line react-hooks/exhaustive-deps
  const finish = () => { try { localStorage.setItem(TOUR_KEY, "done"); } catch { /* storage unavailable */ } onClose(); };
  if (!s) return (
    <aside className="roTour" role="dialog" aria-label="Tour finished"><b>That’s the basics.</b><p>Press <kbd>?</kbd> for the controls any time, <kbd>M</kbd> for the map, and open Scenarios to try a different situation.</p><div className="roRow"><button className="roBtn primary sm" onClick={finish}>Start exploring</button></div></aside>
  );
  return (
    <aside className="roTour" role="dialog" aria-label={`Tour step ${i + 1} of ${steps.length}`}>
      <small>Tour · {i + 1} / {steps.length}</small><b>{s.title}</b><p>{s.body}</p>
      <div className="roRow">{s.help && <button className="roBtn sm primary" onClick={s.help[1]}>{s.help[0]}</button>}<button className="roBtn sm" onClick={() => setI(i + 1)}>Skip step</button><button className="roBtn sm" onClick={finish}>End tour</button></div>
    </aside>
  );
}

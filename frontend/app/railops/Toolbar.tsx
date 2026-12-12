"use client";
/* eslint-disable @typescript-eslint/no-explicit-any */
import { useState } from "react";
import { SPEEDS } from "../../lib/railops/region/runtime.js";
import { CAMERA_VIEWS, VIEW_LABEL, KEYS, POINTER_HELP } from "../../lib/railops/view/controls.js";
import { fmtClock } from "../../lib/railops/network/labels.js";
import { QUALITY, DEFAULT_QUALITY, qualityById, COUNTDOWN, AUTO_STOP, estimateBytes, fmtBytes, fmtDuration } from "../../lib/railops/view/capture.js";

/** Compact, retractable bar: clock, pause / resume, playback speed, camera views, and the three overlays. Everything here acts on the one simulation clock. */
export default function Toolbar({ rt, view, mapOpen, onMap, onScenarios, onHelp, onCinema, say, viewMode, setViewMode }: any) {
  const [open, setOpen] = useState(true);
  const w = rt.world, paused = rt.paused, speed = rt.speed, max = rt.maxSpeed, lim = rt.speedLimited;
  const setSpeed = (s: number) => { const r = rt.setSpeed(s); if (!r.ok) say(r.reason); };
  const pickView = (v: string) => { const r = view.setViewMode(v); if (r && r.ok === false) say(r.reason); else setViewMode(v); };
  return (
    <div className={`roBar ${open ? "open" : ""}`} role="toolbar" aria-label="Simulation and camera controls">
      <button className="roBarClock" onClick={() => setOpen(!open)} aria-expanded={open} title={open ? "Retract the toolbar" : "Open the toolbar"}>
        <b>{fmtClock(w.t)}</b><span>{paused ? "Paused" : `×${speed}`}</span><i aria-hidden>{open ? "▾" : "▴"}</i>
      </button>
      {open && (
        <>
          <button className={`roBtn sm ${paused ? "primary" : ""}`} onClick={() => { rt.togglePause(); }} aria-pressed={paused} title="Pause or resume (Space)">{paused ? "▶ Resume" : "⏸ Pause"}</button>
          <div className="roSeg" role="group" aria-label="Simulation speed">
            {SPEEDS.map((s: number) => <button key={s} className={`roBtn sm ${!paused && speed === s ? "primary" : ""}`} disabled={s > max} title={s > max ? `This device cannot run ×${s} accurately right now` : `Run at ×${s} (+ / − change speed)`} onClick={() => setSpeed(s)}>{s}×</button>)}
          </div>
          <div className="roSeg" role="group" aria-label="Camera view">
            {CAMERA_VIEWS.map((v: string) => <button key={v} className={`roBtn sm ${viewMode === v ? "primary" : ""}`} onClick={() => pickView(v)} title={`${VIEW_LABEL[v]} camera (V cycles)`}>{VIEW_LABEL[v]}</button>)}
            <button className="roBtn sm" onClick={() => { view.resetCamera(); setViewMode("free"); }} title="Reset the camera if you are lost (R)">Reset</button>
          </div>
          <button className={`roBtn sm ${mapOpen ? "primary" : ""}`} onClick={onMap} aria-pressed={mapOpen} title="Network map (M)">Map</button>
          <button className="roBtn sm" onClick={onScenarios} title="Ready-to-play scenarios, save and restore">Scenarios</button>
          <button className="roBtn sm" onClick={onCinema} title="Cinematic camera, lighting, screenshots and recording">Capture</button>
          <button className="roBtn sm" onClick={onHelp} aria-label="Controls reference" title="Controls reference (?)">?</button>
          {lim && <span className="roBarNote" role="status">Limited to ×{rt.maxSpeed} on this device to stay accurate</span>}
        </>
      )}
    </div>
  );
}

export function ControlsRef({ onClose, onTour }: any) {
  return (
    <div className="roModal" role="dialog" aria-label="Controls reference" onClick={onClose}>
      <div className="roCard" onClick={(e) => e.stopPropagation()}>
        <header><strong>Controls</strong><button className="roBtn sm" onClick={onClose} aria-label="Close">✕</button></header>
        <h4>Mouse and touch</h4>
        <dl className="roKeysList">{POINTER_HELP.map(([k, d]: string[]) => <div key={k}><dt>{k}</dt><dd>{d}</dd></div>)}</dl>
        <h4>Keyboard</h4>
        <dl className="roKeysList">{KEYS.map((k: any) => <div key={k.action}><dt><kbd>{k.keys.trim()}</kbd></dt><dd>{k.text}</dd></div>)}</dl>
        <p className="sub">Shortcuts are switched off while you type in the radio or any search box.</p>
        <div className="roRow"><button className="roBtn primary" onClick={onTour}>Take the 1-minute tour</button><button className="roBtn" onClick={onClose}>Close</button></div>
      </div>
    </div>
  );
}

const TODS: [string, string][] = [["day", "Day"], ["sim", "Follow the clock"], ["19", "Dusk"], ["23", "Night"]];
/** Cinematic and recording: hides the interface, runs automatic shots, field of view, lighting, screenshots and clips. */
export function CinemaPanel({ view, rt, say, onClose, onHideUi, active, setActive, cap }: any) {
  const [fov, setFov] = useState(Math.round(view.camera.fov));
  const [tod, setTod] = useState(String(view.tod));
  const [q, setQ] = useState(DEFAULT_QUALITY); const [cd, setCd] = useState(3); const [auto, setAuto] = useState(180);
  const qd = qualityById(q); const secs = auto > 0 ? auto : 60;
  const start = () => { const r = view.setViewMode("cinematic"); if (r?.ok === false) say(r.reason); else { setActive(true); onHideUi(true); say("Cinematic camera on. Move the mouse or press Esc to take over; H shows the interface."); } };
  const stop = () => { view.stopCinematic(); setActive(false); onHideUi(false); };
  const shot = () => { const url = view.screenshot(); if (!url) { say("The picture is not available right now"); return; } const a = document.createElement("a"); a.href = url; a.download = `railops-${fmtClock(rt.world.t).replace(":", "")}.png`; a.click(); say("Screenshot saved"); };
  const toggleRec = () => {
    if (cap.busy) { cap.stop(); return; }
    const r: any = cap.begin({ quality: q, countdown: cd, maxSeconds: auto });
    if (!r.ok) { say(r.reason); return; }
    if (cd > 0) onHideUi(true);
    say(cd > 0 ? "Recording starts after the countdown. The red pill always shows the recording; use its Stop button to finish." : "Recording. The red pill shows progress; use its Stop button to finish.");
  };
  return (
    <section className="roDrawer" aria-label="Cinematic and recording">
      <header><strong>Cinematic and capture</strong><button className="roBtn sm" onClick={onClose} aria-label="Close">✕</button></header>
      <div className="roRow">{!active ? <button className="roBtn primary" onClick={start}>Start automatic camera</button> : <button className="roBtn" onClick={stop}>Stop automatic camera</button>}<button className="roBtn" onClick={() => onHideUi(true)} title="Press H to bring it back">Hide interface</button></div>
      <label className="roField">Field of view <b>{fov}°</b><input type="range" min={25} max={85} value={fov} onChange={(e) => { setFov(+e.target.value); view.setFov(+e.target.value); }} /></label>
      <div className="roField">Lighting<div className="roSeg">{TODS.map(([k, n]) => <button key={k} className={`roBtn sm ${tod === k ? "primary" : ""}`} onClick={() => { setTod(k); view.setTimeOfDay(k === "day" || k === "sim" ? k : +k); }}>{n}</button>)}</div></div>
      <div className="roRow"><button className="roBtn" onClick={shot}>Screenshot</button><button className={`roBtn ${cap.busy ? "danger" : ""}`} onClick={toggleRec}>{cap.busy ? "■ Stop recording" : "● Record clip"}</button></div>
      <div className="roRow">
        <label className="roField">Quality<select value={q} onChange={(e) => setQ(e.target.value)} disabled={cap.busy}>{QUALITY.map((x: any) => <option key={x.id} value={x.id}>{x.label}: {x.fps} fps, {x.note}</option>)}</select></label>
        <label className="roField">Countdown<select value={cd} onChange={(e) => setCd(+e.target.value)} disabled={cap.busy}>{COUNTDOWN.map(([v, n]: any) => <option key={v} value={v}>{n}</option>)}</select></label>
        <label className="roField">Stop after<select value={auto} onChange={(e) => setAuto(+e.target.value)} disabled={cap.busy}>{AUTO_STOP.map(([v, n]: any) => <option key={v} value={v}>{n}</option>)}</select></label>
      </div>
      <p className="sub">About {fmtBytes(estimateBytes(qd.bitsPerSecond, secs))} for {auto > 0 ? fmtDuration(auto) : "a minute"} at {qd.label}. Recordings never run past 30 minutes.</p>
      <p className="sub">Shots follow moving trains, then visit stations and yards. Recording saves a video of the 3D view without the interface (WebM, or MP4 where the browser only supports that). While filming, a red pill stays on screen with a Stop button.</p>
    </section>
  );
}

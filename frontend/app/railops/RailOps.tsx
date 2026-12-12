"use client";
/* eslint-disable @typescript-eslint/no-explicit-any */
import Link from "next/link";
import { useCallback, useEffect, useRef, useState } from "react";
import "./railops.css";
import SidePanels from "./SidePanels";
import { VehicleCard } from "./ServiceCards";
import Toolbar, { ControlsRef, CinemaPanel } from "./Toolbar";
import ContextMenu from "./ContextMenu";
import NetMap from "./NetMap";
import Scenarios, { sharedFromHash } from "./Scenarios";
import Tutorial, { TOUR_KEY } from "./Tutorial";
import { callOperator } from "./ControlCards";
import { menuFor } from "../../lib/railops/view/ctxmenu.js";
import { CAMERA_VIEWS } from "../../lib/railops/view/controls.js";
import { useCapture, RecPill } from "./Capture";
import { presetById, BASIS_TEXT } from "../../lib/railops/network/presets.js";

const STAGE: Record<string, string> = {
  approach: "approaching Ottawa", wait_assign: "holding for a platform", wait_route: "waiting for a route", moving: "under way",
  at_stop: "at platform", wait_depart: "ready to depart", turning: "changing ends", stabled: "stabled", gone: "departed",
};
const EQUIP: [string, string][] = [["departure_board", "Departure board"], ["platform_display", "Platform display"], ["staff_post", "Staff post"], ["wayfinding_sign", "Sign"], ["pa_speaker", "PA speaker"]];
const EQUIP_NAME: Record<string, string> = Object.fromEntries(EQUIP);
const ROLE_LABEL: Record<string, string> = { operator: "Train operator", station: "Station staff", platform: "Platform attendant", maintenance: "Maintenance", yard: "Yard operator", control: "Control" };

export default function RailOps() {
  const host = useRef<HTMLDivElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);
  const viewRef = useRef<any>(null);
  const worldRef = useRef<any>(null);
  const rtRef = useRef<any>(null);
  const [where, setWhere] = useState(false);
  const audio = useRef<AudioContext | null>(null);
  const muted = useRef(false);
  const [status, setStatus] = useState<"loading" | "ready" | "error">("loading");
  const [error, setError] = useState("");
  const [sel, setSel] = useState<any>(null);
  const [, setTick] = useState(0);
  const [note, setNote] = useState("");
  const [toast, setToast] = useState("");
  const [follow, setFollow] = useState<string | null>(null);
  const [moving, setMoving] = useState<string | null>(null);        // equipment id being moved
  const [commsOpen, setCommsOpen] = useState(false);
  const [msgs, setMsgs] = useState<any[]>([]);
  const [auto, setAuto] = useState(true);
  const [mute, setMute] = useState(false);
  const [hint, setHint] = useState(true);
  const [rtState, setRtState] = useState<any>(null);                  // the simulation this view draws; replaced when a scenario is launched or a checkpoint restored
  const [loadMsg, setLoadMsg] = useState<{ text: string; pct: number } | null>(null);
  const [menu, setMenu] = useState<any>(null);
  const [mapOpen, setMapOpen] = useState(false);
  const [helpOpen, setHelpOpen] = useState(false);
  const [scenOpen, setScenOpen] = useState(false);
  const [cinemaOpen, setCinemaOpen] = useState(false);
  const [cinemaOn, setCinemaOn] = useState(false);
  const [hidden, setHidden] = useState(false);
  const [tour, setTour] = useState(false);
  const [welcome, setWelcome] = useState(false);
  const [viewMode, setViewMode] = useState("free");
  const [shared, setShared] = useState<any>(null);
  const cmdRef = useRef<(a: any, e?: any) => void>(() => {});
  const selRef = useRef<any>(null); selRef.current = sel;
  const movingRef = useRef<string | null>(null); movingRef.current = moving;

  // a selection starts docked at the top right; the view moves the card next to the object while the object is on screen
  useEffect(() => { if (sel && panelRef.current) { panelRef.current.hidden = false; panelRef.current.style.transform = `translate(${Math.max(10, window.innerWidth - 314)}px, 52px)`; } }, [sel]);

  const say = useCallback((t: string) => { setToast(t); window.setTimeout(() => setToast((x) => (x === t ? "" : x)), 2200); }, []);

  // ------------------------------------------------------------------ start
  // stage 1: the simulation (a page-lifetime singleton for the default session; a launched scenario or restored checkpoint replaces it)
  useEffect(() => {
    let dead = false;
    (async () => {
      try {
        const [{ browserIO }, { getNetRuntime }] = await Promise.all([import("../../lib/railops/ra.js"), import("../../lib/railops/network/runtime.js")]);
        const rt = await getNetRuntime(browserIO()); if (!dead) setRtState(rt);
      } catch (e: any) { console.error(e); if (!dead) { setError(String(e?.message ?? e)); setStatus("error"); } }
    })();
    try { if (!localStorage.getItem(TOUR_KEY)) setWelcome(true); } catch { /* storage unavailable */ }
    const sh = sharedFromHash(); if (sh) { setShared(sh); setScenOpen(true); }
    return () => { dead = true; };
  }, []);

  // stage 2: the 3D view of that simulation
  useEffect(() => {
    if (!rtState) return;
    let dead = false, view: any = null, off: (() => void) | null = null, timer = 0;
    (async () => {
      try {
        const { RegionView } = await import("../../lib/railops/view/regionview.js");
        const rt = rtState, world = rt.world; worldRef.current = world; rtRef.current = rt;
        view = new RegionView(host.current!, rt, {
          onHealth: (h: any) => { if (h?.message) say(h.message); },
          onCommand: (a: any, e: any) => cmdRef.current(a, e),
          onContext: (t: any, at: any) => {
            window.dispatchEvent(new CustomEvent("railops:menu"));
            const m = menuFor(world, rt, t); setMenu({ ...m, x: at.x, y: at.y });
          },
          onSelect: (s: any) => {
            setMenu(null);
            if (movingRef.current && s && (s.kind === "platform")) {                       // finishing a move
              const id = world.moveEquipment(movingRef.current, s.u, s.v); setMoving(null); say(id ? "Equipment moved" : "Could not move"); view.clearSelection(); return;
            }
            setMoving(null); setNote(""); setSel(s); setHint(false);
          },
          onAnchor: (s: any, a: any) => {
            const el = panelRef.current; if (!el) return;
            el.hidden = false;
            const w = el.offsetWidth, h = el.offsetHeight, vw = window.innerWidth, vh = window.innerHeight;
            if (!a.visible || s.kind === "car" || vw < 700) { el.style.transform = `translate(${Math.max(10, vw - w - 14)}px, 52px)`; return; }          // off-screen (selected from a list) or a long train: dock the card instead of covering the object
            let x = a.x + 18, y = a.y - 26; if (x + w > vw - 10) x = a.x - w - 18;
            x = Math.max(10, Math.min(vw - w - 10, x)); y = Math.max(52, Math.min(vh - h - 10, y));
            el.style.transform = `translate(${x}px, ${y}px)`;
          },
        });
        viewRef.current = view;
        await view.init();
        if (dead) { view.dispose(); return; }
        if (debugEnabled()) (window as any).__railops = { world, view, rt };      // test / debugging handle: not exposed in production unless ?debug=1
        setMsgs([...world.comms.messages].reverse().slice(0, 60));
        off = world.comms.on((m: any) => {
          setMsgs([...world.comms.messages].reverse().slice(0, 60));
          if (!m.outgoing && m.unread && m.status !== "answered") radio(m);
        });
        const f = rt.focus?.kind === "place" ? rt.places.find((p: any) => p.id === rt.focus.id) : null; if (rt.preset && f) view.goTo(f, { instant: true, dist: 110 });
        setSel(null); setFollow(null); setStatus("ready"); setLoadMsg(null);
        timer = window.setInterval(() => setTick((n) => n + 1), 300);
      } catch (e: any) { console.error(e); if (!dead) { setError(String(e?.message ?? e)); setStatus("error"); } }
    })();
    return () => { dead = true; off?.(); window.clearInterval(timer); view?.dispose(); viewRef.current = null; delete (window as any).__railops; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [rtState]);

  /** Start a ready-to-play scenario or restore a checkpoint as a NEW simulation (progress shown; a refused checkpoint changes nothing). */
  const launch = useCallback(async (opts: { preset?: string; checkpoint?: any }) => {
    setScenOpen(false); setMenu(null); setLoadMsg({ text: opts.checkpoint ? "Rebuilding the saved scenario…" : "Preparing the scenario…", pct: 0 });
    try {
      const [{ browserIO }, { createNetRuntime }] = await Promise.all([import("../../lib/railops/ra.js"), import("../../lib/railops/network/runtime.js")]);
      const r = await createNetRuntime(browserIO(), { preset: opts.preset ?? null, checkpoint: opts.checkpoint ?? null, onProgress: (p: number) => setLoadMsg({ text: opts.checkpoint ? "Rebuilding the saved scenario…" : "Preparing the scenario…", pct: p }) });
      if (!r.ok) { setLoadMsg(null); say(`Not restored: ${r.reason}`); return; }
      if (opts.checkpoint?.view?.focus) r.rt.focus = { kind: "place", id: opts.checkpoint.view.focus };
      else if (opts.preset) r.rt.focus = { kind: "place", id: presetById(opts.preset)?.focus ?? "OTT" };
      setStatus("loading"); setRtState(r.rt); setMapOpen(false);
      if (window.location.hash.startsWith("#cp=")) history.replaceState(null, "", window.location.pathname);
    } catch (e: any) { console.error(e); setLoadMsg(null); say(`Could not start: ${String(e?.message ?? e)}`); }
  }, [say]);

  // audible radio alert (WebAudio; unlocked by the first pointer/key gesture)
  useEffect(() => {
    const unlock = () => { if (!audio.current) { const C = window.AudioContext || (window as any).webkitAudioContext; if (C) audio.current = new C(); } audio.current?.resume?.(); };
    window.addEventListener("pointerdown", unlock); window.addEventListener("keydown", unlock);
    return () => { window.removeEventListener("pointerdown", unlock); window.removeEventListener("keydown", unlock); };
  }, []);
  useEffect(() => { muted.current = mute; }, [mute]);
  function radio(m: any) {
    const ctx = audio.current; if (!ctx || muted.current || ctx.state !== "running") return;
    const t0 = ctx.currentTime, tones = m.urgent ? [[1040, 0], [780, 0.13], [1040, 0.26]] : [[820, 0], [620, 0.12]];
    for (const [f, d] of tones) {
      const o = ctx.createOscillator(), g = ctx.createGain(); o.type = "square"; o.frequency.value = f; o.connect(g); g.connect(ctx.destination);
      g.gain.setValueAtTime(0.0001, t0 + d); g.gain.exponentialRampToValueAtTime(0.035, t0 + d + 0.01); g.gain.exponentialRampToValueAtTime(0.0001, t0 + d + 0.1); o.start(t0 + d); o.stop(t0 + d + 0.12);
    }
    const n = ctx.createBufferSource(), b = ctx.createBuffer(1, ctx.sampleRate * 0.06, ctx.sampleRate), d = b.getChannelData(0); for (let i = 0; i < d.length; i++) d[i] = (Math.random() * 2 - 1) * (1 - i / d.length);
    n.buffer = b; const g = ctx.createGain(); g.gain.value = 0.02; n.connect(g); g.connect(ctx.destination); n.start(t0 + tones[tones.length - 1][1] + 0.12);
  }

  // keyboard and mouse actions arrive from the view as commands (see lib/railops/view/controls.js: one table, never while typing)
  cmdRef.current = (a: any) => {
    const v = viewRef.current, rt = rtRef.current, w = worldRef.current; if (!v || !rt || !w) return;
    switch (a.action) {
      case "follow": { const r = v.toggleFollowSelected(); if (!r.ok) say(r.reason); else setFollow(v.following); break; }
      case "map": setMapOpen((x) => !x); break;
      case "pause": say(rt.togglePause() ? "Paused" : "Running"); break;
      case "speed": { const r = rt.stepSpeed(a.dir); say(r.ok ? `Speed ×${rt.speed}` : r.reason); break; }
      case "hide": setHidden((x) => !x); break;
      case "reset": v.resetCamera(); setViewMode("free"); setFollow(null); say("Camera reset"); break;
      case "view": { const next = CAMERA_VIEWS[(CAMERA_VIEWS.indexOf(viewMode) + 1) % CAMERA_VIEWS.length]; const r = v.setViewMode(next); if (r?.ok === false) say(r.reason); else setViewMode(next); break; }
      case "goto": setWhere((x) => !x); break;
      case "help": setHelpOpen((x) => !x); break;
      case "cinemaStopped": setCinemaOn(false); setHidden(false); setViewMode("free"); break;
      case "escape":
        if (menu) setMenu(null); else if (helpOpen || scenOpen || where) { setHelpOpen(false); setScenOpen(false); setWhere(false); }
        else if (cinemaOn) { v.stopCinematic(); }
        else if (hidden) setHidden(false); else if (v.sel) v.clearSelection(); else if (mapOpen) setMapOpen(false); else if (cinemaOpen) setCinemaOpen(false);
        break;
    }
  };

  const world = worldRef.current, view = viewRef.current;
  const cap = useCapture(view, say, () => ({ scenario: rtRef.current?.preset ?? "", simClock: rtRef.current ? fmtClock(rtRef.current.world.t) : "" }));
  const res = (r: any, ok?: string) => { if (r && r.ok === false) setNote(r.reason ?? "Not possible right now."); else { setNote(""); if (ok) say(ok); } };
  const unread = msgs.filter((m) => m.unread && !m.outgoing && m.status !== "answered").length;
  const openReq = msgs.filter((m) => m.status === "open").length;

  function openComms() {
    const next = !commsOpen; setCommsOpen(next);
    if (next && world) { for (const m of world.comms.messages) m.unread = false; setMsgs([...world.comms.messages].reverse().slice(0, 60)); }
  }

  // ------------------------------------------------------------------ the contextual panel
  function Panel() {
    if (!sel || !world) return null;
    if (sel.kind === "car") return CarPanel();
    if (sel.kind === "signal") return SignalPanel();
    if (sel.kind === "switch") return SwitchPanel();
    if (sel.kind === "staff") return StaffPanel();
    if (sel.kind === "equipment") return EquipmentPanel();
    if (sel.kind === "track") return TrackPanel();
    if (sel.kind === "platform") return PlatformPanel();
    if (sel.kind === "place") return PlacePanel();
    return null;
  }

  function CarPanel() {
    const tr = world.trains.get(sel.train); if (!tr || tr.phase === "gone") return <div className="roPanel"><p className="sub">This train has left Ottawa.</p></div>;
    const car = tr.cars[sel.car], info = world.carInfo(sel.train, sel.car);
    const isEndCab = sel.car === 0 || sel.car === tr.cars.length - 1;
    const kind = car.kind === "loco" ? "Locomotive" : car.kind === "cab" ? "Cab car" : `Coach ${sel.car}`;
    const where = tr.stage === "at_stop" || tr.stage === "wait_depart" ? `at platform ${tr.stopTrack}` : tr.stage === "stabled" ? (tr.stopTrack ? `stabled on track ${tr.stopTrack}` : "stabled") : STAGE[tr.stage] ?? tr.stage;
    const v = world.visits.get(tr.id), vs = v && !v.done ? v.stats() : null, kmh = Math.round(Math.abs(tr.v) * 3.6);
    const standing = !tr.moving;
    const fts = tr.trainset ? world.fleet.get(tr.trainset) : null, fveh = fts ? world.fleet.vehicle(fts.vehicles[sel.car]) : null;
    const fleetInfo = fts && fveh ? { ts: fts, veh: fveh, state: String(fts.state).replace(/_/g, " "), working: fts.assignment ? world.fleet.assignments.get(fts.assignment)?.trainNumber : null } : null;
    return (
      <>
        <VehicleCard world={world} tr={tr} places={rtRef.current?.places ?? []} say={say} />
        <div className="roRow"><button className="roBtn sm" onClick={() => { if (follow === tr.id) { view.unfollow(); setFollow(null); } else { view.follow(tr.id); setFollow(tr.id); } }}>{follow === tr.id ? "Free camera" : "Follow train"}</button></div>
        <details className="roAdv"><summary>This car and its doors</summary>
        <header><h2>{tr.label} · {kind}</h2></header>
        <p className="sub">{where}{tr.moving ? ` · ${kmh} km/h` : ""}{tr.stage === "wait_route" && tr.lastReasons?.length ? " · held by interlocking" : ""}</p>
        <div className="roRow">
          <button className="roBtn sm" onClick={() => { if (follow === tr.id) { view.unfollow(); setFollow(null); } else { view.follow(tr.id); setFollow(tr.id); } }}>{follow === tr.id ? "Free camera" : "Follow train"}</button>
        </div>
        {fleetInfo && <dl className="roKv"><dt>Trainset</dt><dd>{fleetInfo.ts.id} · {fleetInfo.state}</dd><dt>Vehicle</dt><dd>{fleetInfo.veh.id}</dd><dt>Working</dt><dd>{fleetInfo.working ?? "none"}</dd><dt>Distance run</dt><dd>{(fleetInfo.veh.odometerM / 1000).toFixed(1)} km</dd>{fleetInfo.veh.fuelKg != null && <><dt>Fuel</dt><dd>{Math.round(fleetInfo.veh.fuelKg)} kg</dd></>}</dl>}
        {car.hasDoors && (
          <>
            <dl className="roKv"><dt>Doors</dt><dd>{info.door}</dd>
              {info.atPlatform && <><dt>Boarded here</dt><dd>{info.boarded}</dd><dt>Waiting at doors</dt><dd>{info.waiting}</dd><dt>Alighting</dt><dd>{info.alighting}</dd></>}
            </dl>
            <div className="roRow">
              <button className="roBtn sm" onClick={() => res(world.setTrainDoors(tr.id, info.door !== "open" && info.door !== "opening"), info.door === "open" ? "Closing doors" : "Opening doors")}>{info.door === "open" || info.door === "opening" ? "Close doors" : "Open doors"}</button>
              <button className="roBtn sm" onClick={() => res(world.toggleCarLock(tr.id, sel.car))}>{info.locked ? "Unlock this car" : "Lock this car"}</button>
            </div>
          </>
        )}
        {vs && <dl className="roKv"><dt>Boarding</dt><dd>{vs.boarded}/{vs.planned} boarded{vs.missed ? ` · ${vs.missed} missed` : ""}</dd><dt>Alighting</dt><dd>{vs.alighted}/{vs.alightPlanned}</dd></dl>}
        <div className="roRow">
          {["at_stop", "wait_depart", "stabled"].includes(tr.stage) && <button className="roBtn sm" onClick={() => res(world.commandDepart(tr.id), tr.stage === "stabled" ? "Sent out" : "Clearing to depart")}>{tr.stage === "stabled" ? "Send out" : "Clear to depart"}</button>}
          {standing && isEndCab && <button className="roBtn sm" onClick={() => res(world.commandChangeEnds(tr.id), "Changing ends")}>Change ends</button>}
        </div>
        {note && <p className="roNote">{note}</p>}
        </details>
      </>
    );
  }

  function SignalPanel() {
    const sg = world.signalById(sel.id), held = world.heldSignals.has(sel.id);
    const a = held ? 0 : world.aspectOf(sg), name = ["Stop", "Restricting", "Approach", "Advance approach", "Clear"][a] ?? "";
    return (
      <>
        <header><h2>Signal {sg.label.replace(" (home)", "")}</h2><span className={`chip ${a === 0 ? "bad" : a === 4 ? "on" : "warn"}`}>{name}</span></header>
        <p className="sub">{sg.kind === "mast" ? "Home signal for the station approach." : sg.track <= 5 ? `Starter for platform ${sg.track}.` : `Yard exit, track ${sg.track}.`}{held ? " Held at danger." : ""}</p>
        <div className="roRow"><button className="roBtn sm primary" onClick={() => { world.holdSignal(sel.id, !held); say(held ? "Signal released" : "Signal held at danger"); }}>{held ? "Release signal" : "Hold at danger"}</button></div>
      </>
    );
  }

  function SwitchPanel() {
    const sw = world.net.switches[sel.node], name = sel.node.replace("OTT.", ""), act = Object.values(world.il.active).find((r: any) => sel.node in r.positions) as any;
    return (
      <>
        <header><h2>Turnout {name}</h2><span className={`chip ${sw.blocked ? "bad" : "on"}`}>{sw.blocked ? "Out of service" : sw.position}</span></header>
        <p className="sub">{act ? "Locked by a route set for a train." : sw.blocked ? `Tagged out: ${sw.blocked}.` : "Free to move."}</p>
        <div className="roRow">
          <button className="roBtn sm primary" onClick={() => res(world.throwSwitch(sel.node, sw.position === "normal" ? "reverse" : "normal"), "Turnout thrown")}>Throw to {sw.position === "normal" ? "reverse" : "normal"}</button>
          <button className="roBtn sm" onClick={() => res(world.inspectSwitch(sel.node), "Technician dispatched")}>Send inspection</button>
          <button className="roBtn sm" onClick={() => { world.tagSwitch(sel.node, sw.blocked ? null : "tagged out by control"); }}>{sw.blocked ? "Return to service" : "Tag out"}</button>
        </div>
        {note && <p className="roNote">{note}</p>}
      </>
    );
  }

  function StaffPanel() {
    const s = world.staff.find((x: any) => x.id === sel.id); if (!s) return null;
    return (
      <>
        <header><h2>{s.name}</h2><span className="chip">{ROLE_LABEL[s.role] ?? s.role}</span></header>
        <p className="sub">{s.task === "idle" ? "On station." : s.task}</p>
        <div className="roRow"><button className="roBtn sm" onClick={() => view.flyTo(view.actors.staffAnchor(s.id), 18)}>Look at</button></div>
      </>
    );
  }

  function EquipmentPanel() {
    const e = world.equipment.find((x: any) => x.id === sel.id); if (!e) return null;
    return (
      <>
        <header><h2>{EQUIP_NAME[e.kind] ?? e.kind}</h2><span className="chip">{e.user ? "Placed by you" : "Station"}</span></header>
        <p className="sub">Click a platform to move it there.</p>
        <div className="roRow">
          <button className="roBtn sm" onClick={() => { setMoving(e.id); setNote(""); say("Click a platform to place it"); view.sel = null; }}>Move</button>
          <button className="roBtn sm danger" onClick={() => { world.removeEquipment(e.id); view.clearSelection(); say("Removed"); }}>Remove</button>
        </div>
      </>
    );
  }

  function TrackPanel() {
    const tn = typeof sel.track === "string" ? Number((sel.track.match(/T(\d)/) ?? [])[1] ?? 0) : 0;
    const st = tn >= 1 && tn <= 5 ? world.trackStatus(tn) : null;
    const spawn = (facing: number) => { const r = world.spawnVenture({ track: tn, u: sel.u, facing }); if (!r.ok) setNote(r.reason); else { setNote(""); say(`${r.train.label} placed on track ${tn}`); view.select({ kind: "car", train: r.train.id, car: facing > 0 ? 0 : 5 }); } };
    return (
      <>
        <header><h2>{tn ? `Track ${tn}` : "Approach line"}</h2>{st && <span className={`chip ${st.kind === "free" ? "on" : "warn"}`}>{st.kind === "free" ? "free" : st.kind === "double" ? "double berth free" : "occupied"}</span>}</header>
        <p className="sub">{tn ? "Place a Venture set here, centred on the point you clicked." : "Main line towards Fallowfield. Trains arrive and depart here."}</p>
        {tn > 0 && <div className="roRow"><button className="roBtn sm primary" onClick={() => spawn(1)}>Place set → east</button><button className="roBtn sm primary" onClick={() => spawn(-1)}>Place set ← west</button></div>}
        {note && <p className="roNote">{note}</p>}
      </>
    );
  }

  function PlatformPanel() {
    return (
      <>
        <header><h2>Platform {sel.id}</h2></header>
        <p className="sub">Add equipment at this spot.</p>
        <div className="roRow">{EQUIP.map(([k, l]) => <button key={k} className="roBtn sm" onClick={() => { world.placeEquipment({ kind: k, u: sel.u, v: sel.v }); say(`${l} placed`); view.clearSelection(); }}>{l}</button>)}</div>
      </>
    );
  }

  function PlacePanel() {
    const rt = rtRef.current, m = menuFor(world, rt, sel), api = { view, say, callOperator, setFollow };
    return (
      <>
        <header><h2>{sel.place.name}</h2><span className="chip">{sel.place.kind === "yard" ? "Yard" : "Station"}</span></header>
        <div className="roRow">{m.items.filter((i: any) => i.run).map((i: any) => <button key={i.id} className="roBtn sm" onClick={() => i.run(api)}>{i.label}</button>)}</div>
        {m.items.filter((i: any) => i.info).map((i: any) => <details key={i.id} className="roAdv" open><summary>{i.label}</summary>{i.info().map((l: string, k: number) => <p key={k} className="sub">{l}</p>)}</details>)}
        <p className="roKeys">Right-click for the operations menu.</p>
      </>
    );
  }

  const preset = rtRef.current?.preset ? presetById(rtRef.current.preset) : null;
  // ------------------------------------------------------------------ render
  return (
    <div className={`roStage ${hidden ? "roHide" : ""} ${mapOpen ? "mapOpen" : ""}`} role="application" aria-label="RailOps 3D railway environment">
      <RecPill stats={cap.stats} onStop={cap.stop} />
      <div ref={host} style={{ position: "absolute", inset: 0 }} />
      <Link href="/" className="roBrand" aria-label="Back to TransitOps" title="Back to TransitOps">T</Link>
      {(status === "loading" || loadMsg) && !error && <div className="roLoad"><div><strong>RailOps</strong><span>{loadMsg ? loadMsg.text : "Loading the Ottawa – Toronto Union – Sarnia network…"}</span>{loadMsg && loadMsg.pct > 0 ? <span className="bar"><i style={{ width: `${Math.round(loadMsg.pct * 100)}%`, animation: "none" }} /></span> : <span className="bar"><i /></span>}</div></div>}
      {status === "error" && <div className="roLoad"><div className="roErr"><strong>RailOps could not start</strong><span>{error}</span><Link className="roBtn" href="/">Back to TransitOps</Link></div></div>}
      {status === "ready" && (
        <>
          <div className={`roComms ${msgs.length ? "has" : ""} ${openReq ? "urgent" : ""}`}>
            <button className="roCommsBar" onClick={openComms} aria-expanded={commsOpen} aria-controls="roCommsBody">
              <i /> {commsOpen ? "Radio" : unread ? `Radio · ${unread} new${openReq ? ` · ${openReq} need a reply` : ""}` : "Radio"}
            </button>
            {commsOpen && (
              <div className="roCommsBody" id="roCommsBody">
                <div className="roCommsHead">
                  <label><input type="checkbox" checked={auto} onChange={(e) => { setAuto(e.target.checked); world.setAuto(e.target.checked); }} /> Automated controller answers if I don&apos;t</label>
                  <label><input type="checkbox" checked={mute} onChange={(e) => setMute(e.target.checked)} /> Mute</label>
                </div>
                <ul className="roCommsList">
                  {msgs.length === 0 && <li className="roEmpty">Quiet on the radio.</li>}
                  {msgs.map((m) => (
                    <li key={m.id} className={`roMsg ${m.status === "open" ? "open" : ""} ${m.outgoing ? "out" : ""}`}>
                      <div className="who"><span>{m.outgoing ? "Control" : `${m.from}`}{m.where ? ` · ${m.where}` : ""}</span><span>{fmtClock(m.t)}</span></div>
                      {m.trainId && !m.outgoing && <button className="roBtn sm" onClick={() => { view.follow(m.trainId); setFollow(m.trainId); }}>Go there</button>}
                      <p>{m.text}</p>
                      {m.status === "open" && <div className="opts">{m.options.map((o: any) => <button key={o.id} className="roBtn sm primary" title={o.hint} onClick={() => { world.comms.answer(m.id, o.id, "controller"); setMsgs([...world.comms.messages].reverse().slice(0, 60)); }}>{o.label}{o.hint ? ` · ${o.hint}` : ""}</button>)}</div>}
                      {(m.status === "answered" || m.status === "auto") && <div className="ans">{m.status === "auto" ? "Answered automatically" : "You replied"}: {m.answer}</div>}
                    </li>
                  ))}
                </ul>
              </div>
            )}
          </div>
          <SidePanels world={world} rt={rtRef.current} view={view} follow={follow} setFollow={setFollow} say={say} mute={mute} setMute={setMute} auto={auto} setAuto={setAuto} />
          {where && rtRef.current && (
            <div className="roWhere" role="dialog" aria-label="Go to">
              <header><strong>Go to</strong><span className="clk">{fmtClock(world.t)}</span></header>
              <ul>
                {rtRef.current.places.map((p: any) => <li key={p.id}><button className="roBtn sm" onClick={() => { rtRef.current.setFocus("place", p.id); view.goTo(p); setFollow(null); setWhere(false); }}>{p.name}<em>{p.kind}</em></button></li>)}
                {rtRef.current.corridors.corridors.filter((c: any) => c.status !== "active").map((c: any) => <li key={c.id}><button className="roBtn sm" disabled title={c.source.note}>{c.name}<em>awaiting data</em></button></li>)}
              </ul>
              <ul className="trains">
                {rtRef.current.trainSummary().map((t: any) => <li key={t.id}><button className="roBtn sm" onClick={() => { view.follow(t.id); setFollow(t.id); rtRef.current.setFocus("train", t.id); setWhere(false); }}>{t.label}<em>{t.place ?? t.stage} · {t.kmh} km/h</em></button></li>)}
              </ul>
            </div>
          )}
          {follow && !where && <div className="roFollow"><span>Following {world.trains.get(follow)?.label}{(() => { const t = rtRef.current?.trainSummary().find((x: any) => x.id === follow); return t?.place ? ` · ${t.place}` : ""; })()}</span><button className="roBtn sm" onClick={() => { view.unfollow(); setFollow(null); }}>Stop</button></div>}
          {sel && <div className="roPanel" ref={panelRef} role="dialog" aria-label="Selected object">{Panel()}</div>}
          {hint && !sel && !tour && !welcome && <div className="roHint">Click a train · right-click for actions · scroll to zoom · F follows · ? shows all controls</div>}
          {preset && preset.basis === "hypothetical" && <div className="roBadge" title="This scenario is a what-if, not a service that operates.">{BASIS_TEXT.hypothetical}: {preset.name}</div>}
          <Toolbar rt={rtRef.current} view={view} mapOpen={mapOpen} onMap={() => setMapOpen((x) => !x)} onScenarios={() => setScenOpen(true)} onHelp={() => setHelpOpen(true)} onCinema={() => setCinemaOpen((x) => !x)} say={say} viewMode={viewMode} setViewMode={setViewMode} />
          {mapOpen && <NetMap rt={rtRef.current} view={view} tick={sel} selected={sel?.kind === "car" ? sel.train : follow} say={say} onClose={() => setMapOpen(false)}
            onTrain={(id: string) => { view.follow(id); setFollow(id); view.select({ kind: "car", train: id, car: 0 }); rtRef.current.setFocus("train", id); }}
            onPlace={(p: any) => { view.goTo(p, { dist: 100 }); rtRef.current.setFocus("place", p.id); setFollow(null); }} />}
          {cinemaOpen && <CinemaPanel view={view} rt={rtRef.current} say={say} cap={cap} active={cinemaOn} setActive={setCinemaOn} onHideUi={setHidden} onClose={() => setCinemaOpen(false)} />}
          {menu && <ContextMenu menu={menu} api={{ view, say, callOperator, setFollow }} onClose={() => setMenu(null)} />}
          {helpOpen && <ControlsRef onClose={() => setHelpOpen(false)} onTour={() => { setHelpOpen(false); setTour(true); }} />}
          {scenOpen && <Scenarios rt={rtRef.current} shared={shared} say={say} onClose={() => setScenOpen(false)} onLaunch={(id: string) => launch({ preset: id })} onRestore={(cp: any) => launch({ checkpoint: cp })} />}
          {tour && <Tutorial rt={rtRef.current} view={view} world={world} say={say} onClose={() => setTour(false)} openTab={(tab: string) => window.dispatchEvent(new CustomEvent("railops:tab", { detail: { tab } }))} />}
          {welcome && !tour && !scenOpen && (
            <div className="roWelcome" role="dialog" aria-label="Welcome">
              <b>Welcome to RailOps</b><p>A live, working railway from Ottawa to Toronto and Sarnia. Click a train to see where it is going, right-click for what you can ask it to do, and scroll to zoom.</p>
              <div className="roRow"><button className="roBtn primary" onClick={() => { setWelcome(false); setTour(true); }}>Take the 1-minute tour</button><button className="roBtn" onClick={() => { setWelcome(false); setScenOpen(true); }}>Pick a scenario</button><button className="roBtn" onClick={() => { setWelcome(false); try { localStorage.setItem(TOUR_KEY, "skipped"); } catch { /* storage unavailable */ } }}>Just explore</button></div>
            </div>
          )}
          {hidden && <div className="roShow">Interface hidden · press H to show</div>}
          {moving && <div className="roHint" style={{ animation: "none" }}>Click a platform to place the equipment</div>}
          {toast && <div className="roToast" role="status">{toast}</div>}
        </>
      )}
    </div>
  );
}

/** The `window.__railops` debugging handle exists in development, or in production only when the URL carries `?debug=1`. */
function debugEnabled() { return process.env.NODE_ENV !== "production" || new URLSearchParams(window.location.search).get("debug") === "1"; }
function fmtClock(t: number) { const s = Math.floor(t + 4 * 3600) % 86400; return `${String(Math.floor(s / 3600)).padStart(2, "0")}:${String(Math.floor((s % 3600) / 60)).padStart(2, "0")}`; }
function fmt(t: number) { const m = Math.floor(t / 60), s = Math.floor(t % 60); return `${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`; }

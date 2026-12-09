"use client";
import dynamic from "next/dynamic";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import PlatformNav from "../components/PlatformNav";
import ControlBar from "../components/railops/ControlBar";
import OccupancyStrip from "../components/railops/OccupancyStrip";
import TimeDistance from "../components/railops/TimeDistance";
import { DelayBadge, EventLog, MetricsPanel, RestrictionPanel, UpstreamPanel } from "../components/railops/Panels";
import type { RailOpsMapApi } from "../components/railops/RailOpsMap";
import { useRailOps } from "../../lib/railops/useRailOps";
import { fmtClock, type RailOpsEngine, type TrainSnapshot } from "../../lib/railops/engine.ts";
import { findMeets } from "../../lib/railops/meets.ts";
import { corridorPlaceNames } from "../../lib/railops/scenarios/via-brockville-ottawa.ts";
import { getCorridorData } from "../../lib/railops/upstream/corridorBundle.ts";
import type { DispatchCommand } from "../../lib/railops/core/types.ts";
import { ALL_SCENARIO_IDS, DEFAULT_SCENARIO, VISIBLE_SCENARIOS, type AnyScenarioId } from "../../lib/railops/scenarios/index.ts";

// maplibre-gl and three.js touch the DOM/WebGL: load client-side only.
const RailOpsMap = dynamic(() => import("../components/railops/RailOpsMap"), { ssr: false, loading: () => <div className="roMapWrap roOneMap roLoading">Loading map…</div> });
const CabView = dynamic(() => import("../components/railops/CabView"), { ssr: false });

const STATE: Record<string, string> = { scheduled: "Not on the line yet", boarding: "Boarding", waiting: "Waiting", running: "Running", braking_for_stop: "Braking for a stop", waiting_authority: "Waiting at a signal", dwelling: "Stopped at a station", failed: "Failed", arrived: "Arrived · waiting for orders" };
const kmh = (v: number) => Math.round(v * 3.6);

export default function RailOpsPage() {
  const ro = useRailOps(DEFAULT_SCENARIO);
  const { engine, snap, tick } = ro;
  const [selTrain, setSelTrain] = useState<string | null>(null);
  const [selStation, setSelStation] = useState<string | null>(null);
  const [following, setFollowing] = useState<string | null>(null);
  const [cabFor, setCabFor] = useState<string | null>(null);
  const [crossing, setCrossing] = useState<Record<string, string>>({});
  const [msg, setMsg] = useState("");
  const mapApi = useRef<RailOpsMapApi | null>(null);

  useEffect(() => {
    const sc = new URLSearchParams(window.location.search).get("scenario");
    if (sc && (ALL_SCENARIO_IDS as string[]).concat(VISIBLE_SCENARIOS).includes(sc)) ro.setScenarioId(sc as AnyScenarioId);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  useEffect(() => { setSelTrain(null); setSelStation(null); setFollowing(null); setCabFor(null); }, [engine]);

  const train = useMemo(() => snap?.trains.find((t) => t.id === selTrain) ?? null, [snap, selTrain]);
  const sandbox = Boolean(engine?.scenario.sandbox);
  const stations = engine ? [...engine.network.stations.values()].sort((a, b) => a.chainageM - b.chainageM) : [];
  const names = useMemo(() => { try { return corridorPlaceNames(getCorridorData()); } catch { return {}; } }, []);
  // meets that have happened in this run (from the engine's traces), refreshed every few seconds of wall time
  const meetTick = Math.floor(tick / 30);
  const meets = useMemo(() => (engine ? findMeets(engine, names) : []), [engine, meetTick, names]); // eslint-disable-line react-hooks/exhaustive-deps

  const command = useCallback((c: DispatchCommand) => {
    const r = ro.command(c);
    const ok = r === "ok" || /^D\d+$/.test(r) || /^TSR-/.test(r);
    setMsg(ok ? "" : r);
    if (ok && (c.type === "dispatch" || c.type === "send") && !ro.playing) ro.setPlaying(true);
    return r;
  }, [ro]);
  // picking a train from a list flies to it and keeps it in view (it may be moving at 60x)
  const selectTrain = (id: string | null, fly = false) => { setSelTrain(id); if (id) setSelStation(null); if (id && fly) { setFollowing(id); mapApi.current?.flyToTrain(id); } };
  const selectStation = (id: string | null, fly = false) => { setSelStation(id); if (id) setSelTrain(null); if (id && fly) mapApi.current?.flyToStation(id); };
  const closeCab = useCallback(() => setCabFor(null), []);

  return (
    <main className="shell railops">
      <header className="topbar"><PlatformNav current="railops" context="RailOps · railway operations" /></header>
      <p className="roBanner" role="note">
        <strong>Experimental.</strong> {engine?.scenario.notice ?? ""} <a href="#assumptions">Assumptions and upstream versions</a>
      </p>
      {ro.error && <p className="roError" role="alert">Simulation could not start: {ro.error}</p>}

      <ControlBar
        clockS={snap?.clockS ?? 0} t={snap?.t ?? 0} playing={ro.playing} speed={ro.speed} achieved={ro.achieved} scenarioId={ro.scenarioId}
        finished={Boolean(engine?.finished)} showScenario={!VISIBLE_SCENARIOS.includes(ro.scenarioId)}
        onPlay={() => ro.setPlaying(!ro.playing)} onRestart={ro.restart} onSpeed={ro.setSpeed} onScenario={ro.setScenarioId} onStep={ro.stepBy}
      />

      <section className="roStage" aria-label="Map">
        <RailOpsMap engine={engine} snap={snap} selectedTrain={selTrain} selectedStation={selStation} following={following} paused3d={Boolean(cabFor)}
          onSelectTrain={(id) => selectTrain(id)} onSelectStation={(id) => selectStation(id)} onStopFollow={() => setFollowing(null)}
          onCrossing={setCrossing} apiRef={mapApi}>
          <div className="roCard">
            {train && engine ? <TrainCard engine={engine} train={train} following={following === train.id} stations={stations} onCommand={command}
                onFollow={(on) => { setFollowing(on ? train.id : null); if (on) mapApi.current?.flyToTrain(train.id); }}
                onCab={() => setCabFor(train.id)} onClose={() => setSelTrain(null)} />
              : selStation && engine ? <StationCard engine={engine} id={selStation} snapTrains={snap?.trains ?? []} stations={stations} onCommand={command}
                onZoom={() => mapApi.current?.flyToStation(selStation)} onPickTrain={(id) => selectTrain(id, true)} onClose={() => setSelStation(null)} />
              : sandbox && engine ? <DispatchCard engine={engine} stations={stations} onCommand={command} />
              : <p className="small roMuted">Click a train or a station on the map.</p>}
            {msg && <p className="small roWarnText" role="status">{msg}</p>}
          </div>
          <button type="button" className="roMapBtn" onClick={() => { setFollowing(null); mapApi.current?.overview(); }}>Whole line</button>
          {cabFor && <CabView engine={engine} world={mapApi.current?.world() ?? null} trainId={cabFor} onClose={closeCab} />}
        </RailOpsMap>
        <OccupancyStrip snap={snap} length={engine?.network.length ?? 1} onSelectTrain={(id) => selectTrain(id, true)} />
      </section>

      <section className="roSection">
        <h2>Trains on the line <span className="roMuted small">({snap?.trains.length ?? 0})</span></h2>
        {!snap?.trains.length && <p className="roMuted">{sandbox ? "No trains yet. Send one with the card on the map, or click a station." : "No train has entered yet. Press play."}</p>}
        <ul className="roRows">
          {snap?.trains.map((t) => (
            <li key={t.id} className={t.id === selTrain ? "sel" : ""}>
              <button type="button" className="roRowBtn" onClick={() => selectTrain(t.id, true)}>
                <b>{t.label}</b>
                <span>{STATE[t.state] ?? t.state} · {kmh(t.speedMps)} km/h{t.nextStationId ? ` · next ${engine?.network.stations.get(t.nextStationId)?.name}` : ""}</span>
                {t.holdReason && <span className="roWarnText">waiting: {t.holdReason}</span>}
              </button>
            </li>
          ))}
        </ul>
      </section>

      <section className="roSection">
        <h2>Where trains cross</h2>
        <p className="roMuted small">The line is single track. Trains going opposite ways can only pass at a siding or a two-track station; one waits there while the other goes by. Click a place to see it on the map.</p>
        {Object.keys(crossing).length > 0 && (
          <ul className="roRows">{Object.entries(crossing).map(([k, v]) => (
            <li key={k} className="now"><button type="button" className="roRowBtn" onClick={() => mapApi.current?.flyToPlace(k)}><b>Crossing now · {names[k] ?? engine?.network.stations.get(k)?.name ?? k}</b><span>{v}</span></button></li>
          ))}</ul>
        )}
        {meets.length > 0 ? (
          <ul className="roRows">{[...meets].reverse().map((m) => (
            <li key={`${m.t}${m.a}${m.b}`}><button type="button" className="roRowBtn" onClick={() => mapApi.current?.flyToPlace(m.blockId)}><b>{m.clock} · {m.place}</b><span>{m.a} × {m.b}</span></button></li>
          ))}</ul>
        ) : <p className="roMuted small">{sandbox ? "No trains have crossed yet. Send one train from each end of the line to see one wait for the other." : "None yet."}</p>}
      </section>

      <section className="roSection">
        <h2>Time and distance</h2>
        <TimeDistance engine={engine} tick={tick} />
        <p className="roMuted small">Each line is a train: across is time, up is distance along the line. Horizontal lines are stations, blue bands are passing sidings, orange circles are where two trains crossed.</p>
      </section>

      <section className="roSection">
        <h2>What happened</h2>
        <EventLog engine={engine} tick={tick} />
      </section>

      <section className="roSection">
        <h2>Speed restrictions</h2>
        <RestrictionPanel engine={engine} snap={snap} onCommand={command} />
      </section>

      <section className="roSection">
        <h2>Performance</h2>
        <MetricsPanel engine={engine} tick={tick} />
      </section>

      <section className="roSection" id="assumptions">
        <details>
          <summary><h2>Assumptions and upstream versions</h2></summary>
          <UpstreamPanel engine={engine} />
        </details>
      </section>
    </main>
  );
}

function TrainCard({ engine, train, following, stations, onCommand, onFollow, onCab, onClose }: {
  engine: RailOpsEngine; train: TrainSnapshot; following: boolean; stations: { id: string; name: string }[];
  onCommand: (c: DispatchCommand) => string; onFollow: (on: boolean) => void; onCab: () => void; onClose: () => void;
}) {
  const next = train.nextStationId ? engine.network.stations.get(train.nextStationId) : null;
  const here = train.atStationId ? engine.network.stations.get(train.atStationId) : null;
  const arrived = train.state === "arrived";
  const [to, setTo] = useState("");
  const [express, setExpress] = useState(false);
  const dest = to || stations.find((s) => s.id !== train.atStationId)?.id || "";
  return (
    <div>
      <div className="roCardHead"><h3>{train.label}</h3><button type="button" className="linkBtn" onClick={onClose} aria-label="Close">✕</button></div>
      <p className="small">{STATE[train.state] ?? train.state}{train.manualHold ? " (held by you)" : ""} · {kmh(train.speedMps)} km/h
        {here ? ` · at ${here.name}` : next ? ` · next ${next.name}` : ""}{train.delayS !== null && <> · <DelayBadge s={train.delayS} /></>}</p>
      {train.holdReason && <p className="small roWarnText">Waiting: {train.holdReason}</p>}
      <p className="small roMuted">{train.onboard} passengers · {train.lengthM.toFixed(0)} m, {train.massT.toFixed(0)} t · priority {train.priority}</p>
      <div className="roBtns wrap">
        <button type="button" aria-pressed={following} onClick={() => onFollow(!following)}>{following ? "Following" : "Follow"}</button>
        <button type="button" onClick={onCab}>Cab view</button>
        {!arrived && (train.manualHold
          ? <button type="button" onClick={() => onCommand({ type: "release", trainId: train.id })}>Let it go</button>
          : <button type="button" onClick={() => onCommand({ type: "hold", trainId: train.id })} title="Keeps the train at its current or next station">Hold</button>)}
        {!arrived && <button type="button" onClick={() => onCommand({ type: "priority", trainId: train.id, priority: train.priority + 1 })} title="Higher priority trains get the line first at sidings">Give priority</button>}
      </div>
      {!arrived && next && next.platforms.length > 1 && !train.platformLocked && (
        <label className="roInline small">Platform at {next.name}
          <select value="" onChange={(e) => e.target.value && onCommand({ type: "platform", trainId: train.id, platformId: e.target.value })}>
            <option value="">{train.platformNext ? `${train.platformNext} (current)` : "auto"}</option>{next.platforms.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
          </select>
        </label>
      )}
      {arrived && engine.scenario.sandbox && (
        <div className="roForm">
          <label className="small">Send to <select value={dest} onChange={(e) => setTo(e.target.value)}>{stations.filter((s) => s.id !== train.atStationId).map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}</select></label>
          <label className="small"><input type="checkbox" checked={express} onChange={(e) => setExpress(e.target.checked)} /> Express</label>
          <div className="roBtns">
            <button type="button" className="roPrimary" disabled={!dest} onClick={() => onCommand({ type: "send", trainId: train.id, to: dest, stops: express ? "express" : "all" })}>Send</button>
            <button type="button" onClick={() => { onCommand({ type: "remove", trainId: train.id }); onClose(); }}>Take off the line</button>
          </div>
        </div>
      )}
    </div>
  );
}

function StationCard({ engine, id, snapTrains, stations, onCommand, onZoom, onPickTrain, onClose }: {
  engine: RailOpsEngine; id: string; snapTrains: TrainSnapshot[]; stations: { id: string; name: string }[];
  onCommand: (c: DispatchCommand) => string; onZoom: () => void; onPickTrain: (id: string) => void; onClose: () => void;
}) {
  const st = engine.network.stations.get(id)!;
  const here = snapTrains.filter((t) => t.atStationId === id);
  const coming = snapTrains.filter((t) => t.nextStationId === id && t.atStationId !== id);
  return (
    <div>
      <div className="roCardHead"><h3>{st.name}</h3><button type="button" className="linkBtn" onClick={onClose} aria-label="Close">✕</button></div>
      <p className="small roMuted">{st.platforms.length} platform track{st.platforms.length === 1 ? "" : "s"}</p>
      <p className="small"><b>Here:</b> {here.length ? here.map((t) => <button key={t.id} type="button" className="linkBtn" onClick={() => onPickTrain(t.id)}>{t.serviceId}</button>) : "none"}</p>
      <p className="small"><b>On the way:</b> {coming.length ? coming.map((t) => <button key={t.id} type="button" className="linkBtn" onClick={() => onPickTrain(t.id)}>{t.serviceId}</button>) : "none"}</p>
      <div className="roBtns wrap"><button type="button" onClick={onZoom}>Zoom to station</button></div>
      {engine.scenario.sandbox && <DispatchCard engine={engine} stations={stations} onCommand={onCommand} from={id} />}
    </div>
  );
}

function DispatchCard({ engine, stations, onCommand, from: fixedFrom }: { engine: RailOpsEngine; stations: { id: string; name: string }[]; onCommand: (c: DispatchCommand) => string; from?: string }) {
  const [from, setFrom] = useState(fixedFrom ?? stations[0]?.id ?? "");
  const [to, setTo] = useState(stations[stations.length - 1]?.id ?? "");
  const [express, setExpress] = useState(false);
  const f = fixedFrom ?? from;
  const t = to === f ? stations.find((s) => s.id !== f)?.id ?? "" : to;
  const ends = [stations[0]?.id, stations[stations.length - 1]?.id];
  return (
    <div className="roForm">
      {!fixedFrom && <h3>Send a train</h3>}
      {fixedFrom ? <p className="small"><b>New train from {engine.network.stations.get(fixedFrom)?.name}</b></p>
        : <label className="small">From <select value={f} onChange={(e) => setFrom(e.target.value)}>{stations.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}</select></label>}
      <label className="small">To <select value={t} onChange={(e) => setTo(e.target.value)}>{stations.filter((s) => s.id !== f).map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}</select></label>
      <label className="small"><input type="checkbox" checked={express} onChange={(e) => setExpress(e.target.checked)} /> Express (no stops on the way)</label>
      <div className="roBtns wrap">
        <button type="button" className="roPrimary" disabled={!t} onClick={() => onCommand({ type: "dispatch", from: f, to: t, stops: express ? "express" : "all" })}>Send</button>
        {!fixedFrom && ends[0] && ends[1] && <button type="button" title="One train from each end: they have to cross at a siding" onClick={() => { onCommand({ type: "dispatch", from: ends[0]!, to: ends[1]! }); onCommand({ type: "dispatch", from: ends[1]!, to: ends[0]! }); }}>One from each end</button>}
      </div>
      {!fixedFrom && <p className="small roMuted">Trains leave once boarded and get signals from the simulation. Clock {fmtClock(engine.scenario.clockStart + engine.t)}.</p>}
    </div>
  );
}

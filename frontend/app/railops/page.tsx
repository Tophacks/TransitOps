"use client";
import dynamic from "next/dynamic";
import { useEffect, useMemo, useState } from "react";
import PlatformNav from "../components/PlatformNav";
import ControlBar from "../components/railops/ControlBar";
import OccupancyStrip from "../components/railops/OccupancyStrip";
import TimeDistance from "../components/railops/TimeDistance";
import { EventLog, MetricsPanel, RestrictionPanel, ScheduleBoard, TrainPanel, UpstreamPanel } from "../components/railops/Panels";
import { useRailOps } from "../../lib/railops/useRailOps";
import { OPERATORS } from "../../lib/railops/operators/index.ts";
import { ALL_SCENARIO_IDS, type AnyScenarioId } from "../../lib/railops/scenarios/index.ts";

// maplibre-gl and three.js touch the DOM/WebGL: load client-side only.
const RailMap = dynamic(() => import("../components/railops/RailMap"), { ssr: false, loading: () => <div className="roMapWrap roLoading">Loading map…</div> });
const CorridorScene = dynamic(() => import("../components/railops/CorridorScene"), { ssr: false, loading: () => <div className="roLoading">Loading the corridor…</div> });
const UnionScene = dynamic(() => import("../components/railops/UnionScene"), { ssr: false, loading: () => <div className="roLoading">Loading Union Station…</div> });
const Inspector3D = dynamic(() => import("../components/railops/Inspector3D"), { ssr: false, loading: () => <div className="roLoading">Loading 3D inspector…</div> });

type SideTab = "train" | "dispatch" | "metrics";
type BottomTab = "chart" | "schedule" | "events" | "union" | "corridor" | "inspector" | "upstream";

export default function RailOpsPage() {
  const ro = useRailOps("two-train-meet");
  const { engine, snap, tick } = ro;
  const [selTrain, setSelTrain] = useState<string | null>(null);
  const [selStation, setSelStation] = useState<string | null>(null);
  const [side, setSide] = useState<SideTab>("train");
  const [bottom, setBottom] = useState<BottomTab>("chart");

  useEffect(() => {
    const q = new URLSearchParams(window.location.search);
    if (q.get("panel") === "upstream") setBottom("upstream");
    const sc = q.get("scenario");
    if (sc === "union-terminal") { ro.setScenarioId("union-terminal"); ro.setSpeed(5); setBottom("union"); }
    else if (sc === "brockville-ottawa") ro.setScenarioId("corridor-2026-12-09");
    else if (sc && (ALL_SCENARIO_IDS as string[]).includes(sc)) ro.setScenarioId(sc as AnyScenarioId);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  const trainId = selTrain ?? snap?.trains[0]?.id ?? null;
  const train = useMemo(() => snap?.trains.find((t) => t.id === trainId) ?? null, [snap, trainId]);
  const via = OPERATORS[0];
  const hasUnion = Boolean(engine?.network.stations.has("union"));
  const isCorridor = Boolean(engine?.scenario.id.startsWith("corridor-"));
  useEffect(() => { if ((!hasUnion && bottom === "union") || (!isCorridor && bottom === "corridor")) setBottom("chart"); }, [hasUnion, isCorridor, bottom]);

  return (
    <main className="shell railops">
      <header className="topbar"><PlatformNav current="railops" context="RailOps · railway operations" /></header>
      <div className="roBanner" role="note">
        <strong>Experimental.</strong>{" "}
        {engine?.scenario.notice ?? <>{via.name}: Toronto Union – Guelph – Kitchener with <em>assumed</em> track layout, speeds, timetable and demand.
        Not VIA Rail operations.</>} Train physics and rolling stock come from the pinned RailwayAssets import.
        <button type="button" className="linkBtn" onClick={() => setBottom("upstream")}>Assumptions and upstream versions</button>
      </div>
      {ro.error && <p className="roError" role="alert">Simulation could not start: {ro.error}</p>}

      <ControlBar
        clockS={snap?.clockS ?? 0} t={snap?.t ?? 0} playing={ro.playing} speed={ro.speed} achieved={ro.achieved} scenarioId={ro.scenarioId}
        finished={Boolean(engine?.finished)}
        onPlay={() => ro.setPlaying(!ro.playing)} onRestart={ro.restart} onSpeed={ro.setSpeed} onScenario={ro.setScenarioId} onStep={ro.stepBy}
      />
      <p className="roMuted small roScenarioBlurb">{engine?.scenario.description}</p>

      <section className="roMain">
        <div className="roLeft">
          <RailMap engine={engine} snap={snap} tick={tick} selectedTrain={trainId} selectedStation={selStation} onSelectTrain={(id) => { setSelTrain(id); setSide("train"); }} onSelectStation={(id) => { setSelStation(id); setBottom("schedule"); }} />
          <OccupancyStrip snap={snap} length={engine?.network.length ?? 1} onSelectTrain={(id) => { setSelTrain(id); setSide("train"); }} />
          <div className="roChips" role="group" aria-label="Trains">
            {snap?.trains.map((t) => (<button key={t.id} type="button" aria-pressed={t.id === trainId} onClick={() => { setSelTrain(t.id); setSide("train"); }}>{t.serviceId} <span className="roMuted">{Math.round(t.speedMps * 3.6)} km/h</span></button>))}
          </div>
        </div>
        <aside className="roSide">
          <div className="roTabs" role="tablist" aria-label="Side panel">
            {(["train", "dispatch", "metrics"] as SideTab[]).map((k) => (<button key={k} role="tab" aria-selected={side === k} onClick={() => setSide(k)}>{{ train: "Train", dispatch: "Dispatch", metrics: "Performance" }[k]}</button>))}
          </div>
          <div className="roTabBody" role="tabpanel">
            {side === "train" && <TrainPanel engine={engine} train={train} onCommand={ro.command} />}
            {side === "dispatch" && (<>
              <h4>Speed restrictions</h4>
              <RestrictionPanel engine={engine} snap={snap} onCommand={ro.command} />
              <p className="roMuted small">Per-train controls (hold, delay, priority, platform) are in the Train tab.</p>
            </>)}
            {side === "metrics" && <MetricsPanel engine={engine} tick={tick} />}
          </div>
        </aside>
      </section>

      <section className="roBottom">
        <div className="roTabs" role="tablist" aria-label="Detail views">
          {(["chart", "schedule", "events", "union", "corridor", "inspector", "upstream"] as BottomTab[]).filter((k) => (k !== "union" || hasUnion) && (k !== "corridor" || isCorridor)).map((k) => (
            <button key={k} role="tab" aria-selected={bottom === k} onClick={() => setBottom(k)}>{{ chart: "Time–distance", schedule: "Schedule board", events: "Event log", union: "Union Station", corridor: "Corridor 3D", inspector: "3D inspector", upstream: "Upstream & assumptions" }[k]}</button>
          ))}
          {bottom === "schedule" && selStation && <button type="button" className="linkBtn" onClick={() => setSelStation(null)}>Showing {engine?.network.stations.get(selStation)?.name} · show all</button>}
        </div>
        <div className="roTabBody wide" role="tabpanel">
          {bottom === "chart" && (<><TimeDistance engine={engine} tick={tick} /><p className="roMuted small">Dashed: timetable. Solid: actual. Horizontal lines: stations; blue bands: passing sidings; orange band: active speed restriction. Orange circles: where opposing trains cross (hollow = forecast, filled = happened).</p></>)}
          {bottom === "schedule" && <ScheduleBoard engine={engine} snap={snap} station={selStation} tick={tick} />}
          {bottom === "events" && <EventLog engine={engine} tick={tick} />}
          {bottom === "corridor" && <CorridorScene engine={engine} playing={ro.playing} speed={ro.speed} onStep={ro.stepBy} onWatch={() => { ro.setSpeed(5); ro.setPlaying(true); }} />}
          {bottom === "union" && <UnionScene engine={engine} onCommand={ro.command} playing={ro.playing} speed={ro.speed} />}
          {bottom === "inspector" && <Inspector3D speedMps={train?.speedMps ?? 0} label={train?.label ?? null} />}
          {bottom === "upstream" && <UpstreamPanel engine={engine} />}
        </div>
      </section>
    </main>
  );
}

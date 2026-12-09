"use client";
import { fmtClock } from "../../../lib/railops/engine.ts";
import { RAILOPS_SPEEDS } from "../../../lib/railops/useRailOps.ts";
import { SCENARIO_GROUPS, type AnyScenarioId as ScenarioId } from "../../../lib/railops/scenarios/index.ts";

interface Props {
  clockS: number; t: number; playing: boolean; speed: number; achieved: number; scenarioId: ScenarioId; finished: boolean;
  /** Show the scenario picker (hidden while only one scenario is offered). */
  showScenario?: boolean;
  onPlay: () => void; onRestart: () => void; onSpeed: (s: number) => void; onScenario: (s: ScenarioId) => void; onStep: (s: number) => void;
}

export default function ControlBar(p: Props) {
  const lagging = p.playing && p.achieved > 0 && p.achieved < p.speed * 0.9;
  return (
    <section className="roControls" aria-label="Simulation controls">
      <div className="roClock" aria-live="off">
        <span className="roClockTime">{fmtClock(p.clockS)}</span>
        <span className="roClockSub">T+{Math.floor(p.t / 60)} min · simulation clock</span>
      </div>
      <div className="roBtns" role="group" aria-label="Playback">
        <button type="button" className="roPrimary" onClick={p.onPlay} disabled={p.finished}>{p.playing ? "Pause" : p.t > 0 ? "Resume" : "Play"}</button>
        <button type="button" onClick={p.onRestart}>Restart</button>
      </div>
      <label className="roScenario">Speed
        <select value={p.speed} onChange={(e) => p.onSpeed(Number(e.target.value))}>
          {RAILOPS_SPEEDS.map((s) => <option key={s} value={s}>{s}× {s === 1 ? "(real time)" : ""}</option>)}
        </select>
      </label>
      <span className={`roAchieved ${lagging ? "warn" : ""}`} title="Simulated seconds per wall-clock second actually achieved (the upstream physics runs in your browser)">
        {p.playing ? `${p.achieved.toFixed(0)}× achieved` : "paused"}{lagging ? " · limited by CPU" : ""}
      </span>
      {p.showScenario && <label className="roScenario">Scenario
        <select value={p.scenarioId} onChange={(e) => p.onScenario(e.target.value as ScenarioId)}>
          {SCENARIO_GROUPS.map((g) => (<optgroup key={g.line} label={g.line}>{g.items.map((s) => <option key={s.id} value={s.id}>{s.title}</option>)}</optgroup>))}
        </select>
      </label>}
    </section>
  );
}

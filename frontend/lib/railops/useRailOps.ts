"use client";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { RailOpsEngine, type EngineSnapshot } from "./engine.ts";
import { buildAnyScenario as buildScenario, type AnyScenarioId as ScenarioId } from "./scenarios/index.ts";
import { getUpstreamBundle } from "./upstream/browserBundle.ts";
import { calibrateBraking, type BrakingCalibration } from "./model/driver.ts";
import type { DispatchCommand } from "./core/types.ts";

export const RAILOPS_SPEEDS = [1, 5, 15, 60, 120, 300] as const;
const FRAME_BUDGET_MS = 10;          // max wall time spent simulating per animation frame
const UI_PERIOD_MS = 100;            // React snapshot refresh period

let calibration: BrakingCalibration | null = null;
function cal() { return (calibration ??= calibrateBraking(getUpstreamBundle())); }

export function useRailOps(initial: ScenarioId) {
  const [scenarioId, setScenarioId] = useState<ScenarioId>(initial);
  const [playing, setPlaying] = useState(false);
  const [speed, setSpeed] = useState<number>(60);
  const [tick, setTick] = useState(0);
  const [snap, setSnap] = useState<EngineSnapshot | null>(null);
  const [achieved, setAchieved] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const engineRef = useRef<RailOpsEngine | null>(null);
  const playRef = useRef(playing), speedRef = useRef(speed);
  playRef.current = playing; speedRef.current = speed;

  const build = useCallback((id: ScenarioId) => {
    try {
      const sc = buildScenario(id);
      engineRef.current = new RailOpsEngine(sc, getUpstreamBundle(), { calibration: cal() });
      if (sc.startAtS) engineRef.current.advanceTo(sc.startAtS);
      setSnap(engineRef.current.snapshot()); setError(null); setTick((n) => n + 1);
    } catch (e) { setError(e instanceof Error ? e.message : String(e)); }
  }, []);

  useEffect(() => { build(scenarioId); setPlaying(false); }, [scenarioId, build]);

  useEffect(() => {
    let raf = 0, last = performance.now(), lastUi = 0, simAtLast = 0, wallAtLast = last;
    const loop = (now: number) => {
      raf = requestAnimationFrame(loop);
      const e = engineRef.current;
      if (!e) return;
      const wallDt = Math.min(0.25, (now - last) / 1000);
      last = now;
      if (playRef.current && !e.finished) {
        const target = e.t + wallDt * speedRef.current;
        const t0 = performance.now();
        while (e.t < target && performance.now() - t0 < FRAME_BUDGET_MS && !e.finished) e.advanceTo(Math.min(target, e.t + 5));
        if (e.finished) setPlaying(false);
      }
      if (now - lastUi >= UI_PERIOD_MS) {
        lastUi = now;
        setSnap(e.snapshot()); setTick((n) => n + 1);
        const dw = (now - wallAtLast) / 1000;
        if (dw >= 1) { setAchieved((e.t - simAtLast) / dw); simAtLast = e.t; wallAtLast = now; }
      }
    };
    raf = requestAnimationFrame(loop);
    return () => cancelAnimationFrame(raf);
  }, []);

  const restart = useCallback(() => { setPlaying(false); build(scenarioId); }, [build, scenarioId]);
  const command = useCallback((cmd: DispatchCommand) => {
    const r = engineRef.current?.command(cmd) ?? "no engine";
    if (engineRef.current) { setSnap(engineRef.current.snapshot()); setTick((n) => n + 1); }
    return r;
  }, []);
  const stepBy = useCallback((s: number) => { const e = engineRef.current; if (!e) return; e.advanceTo(e.t + s); setSnap(e.snapshot()); setTick((n) => n + 1); }, []);

  return useMemo(() => ({
    engine: engineRef.current, snap, tick, scenarioId, setScenarioId, playing, setPlaying, speed, setSpeed, restart, command, stepBy, achieved, error,
  }), [snap, tick, scenarioId, playing, speed, restart, command, stepBy, achieved, error]);
}

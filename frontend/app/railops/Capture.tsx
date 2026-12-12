"use client";
// Recording controller hook and the always-visible recording pill. The pill is rendered outside every `.roHide` rule so a person
// filming with the interface hidden can still see that a clip is running and stop it.
import { useCallback, useEffect, useRef, useState } from "react";
import { Recorder, fmtBytes, fmtDuration, fileName } from "../../lib/railops/view/capture.js";

export type CapStats = { state: "idle" | "countdown" | "recording"; count: number; seconds: number; bytes: number; maxSeconds: number };
const IDLE: CapStats = { state: "idle", count: 0, seconds: 0, bytes: 0, maxSeconds: 0 };

export function useCapture(view: any, say: (s: string) => void, labels: () => { scenario: string; simClock: string }) {
  const [stats, setStats] = useState<CapStats>(IDLE);
  const rec = useRef<any>(null);
  const lab = useRef(labels); lab.current = labels;
  const sayRef = useRef(say); sayRef.current = say;
  const save = useCallback((blob: Blob, ext: string) => {
    const l = lab.current(); const a = document.createElement("a");
    a.href = URL.createObjectURL(blob); a.download = fileName({ kind: "clip", scenario: l.scenario, simClock: l.simClock, ext }); a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 4000);
  }, []);
  const begin = useCallback((o: { quality: string; countdown: number; maxSeconds: number }) => {
    if (!view) return { ok: false, reason: "the 3D view is not ready" };
    const r = (rec.current = new Recorder({ view }));
    return r.begin({
      ...o,
      onTick: (s: CapStats) => setStats({ ...s }),
      onDone: (d: any) => {
        setStats(IDLE);
        if (d.error) sayRef.current(d.error);
        else { save(d.blob, d.ext); sayRef.current(`Clip saved (${fmtDuration(d.seconds)}, ${fmtBytes(d.bytes)})${d.auto ? ", stopped at the time limit" : ""}`); }
      },
    });
  }, [view, save]);
  const stop = useCallback(() => { const r = rec.current; if (!r) return; if (r.state === "countdown") r.cancelCountdown(); else r.stop(false); }, []);
  // Leaving the page must not leave the encoder running.
  useEffect(() => () => { const r = rec.current; if (r?.state === "recording") r.stop(false); else r?.cancelCountdown?.(); }, []);
  return { stats, begin, stop, busy: stats.state !== "idle" };
}

export function RecPill({ stats, onStop }: { stats: CapStats; onStop: () => void }) {
  if (stats.state === "idle") return null;
  const cd = stats.state === "countdown";
  return (
    <div className={`roRec ${cd ? "countdown" : ""}`} role="status" aria-live="polite">
      {cd ? <span className="roRecCount" aria-label={`Recording starts in ${stats.count}`}>{stats.count}</span> : <span className="roRecDot" aria-hidden="true" />}
      <span>{cd ? "Recording starts…" : `REC ${fmtDuration(stats.seconds)}${stats.maxSeconds && stats.maxSeconds < 1800 ? ` / ${fmtDuration(stats.maxSeconds)}` : ""} · ${fmtBytes(stats.bytes)}`}</span>
      <button className="roBtn sm danger" onClick={onStop} aria-label={cd ? "Cancel recording" : "Stop recording and save"}>{cd ? "Cancel" : "■ Stop"}</button>
    </div>
  );
}

"use client";

import { useEffect, useRef, useState } from "react";
import { TrainL1JS } from "../../lib/railops/upstream/physics_l1";
import consist from "../../lib/railops/upstream/via-rail.venture-standard-6.json";

import { route } from "../../lib/railops/terminalRoute";
import dynamic from "next/dynamic";

const TrainView = dynamic(() => import("./TrainView"), { ssr: false });

const stepSeconds = 0.1;
const target = 1000;
const visibleMetres = 1500;

function newTrain() {
  return new TrainL1JS(consist, { dt: stepSeconds });
}

function read(train: TrainL1JS) {
  return { seconds: train.t, metres: train.position, kmh: train.velocity * 3.6 };
}

export default function DrivingDesk() {
  const train = useRef<TrainL1JS | null>(null);
  if (train.current === null) train.current = newTrain();
  const [state, setState] = useState(() => read(train.current!));
  const [running, setRunning] = useState(false);
  const [power, setPower] = useState(0);
  const [brake, setBrake] = useState(0);

  useEffect(() => {
    if (!running) return;
    const model = train.current!;
    // Fixed physics steps. Delay in a background tab slows the exercise.
    const timer = window.setInterval(() => {
      model.step();
      if (model.position >= route.length) {
        window.clearInterval(timer);
        setRunning(false);
      }
      setState(read(model));
    }, stepSeconds * 1000);
    return () => window.clearInterval(timer);
  }, [running]);

  function reset() {
    setRunning(false);
    train.current = newTrain();
    setState(read(train.current));
    setPower(0);
    setBrake(0);
  }

  const remaining = target - state.metres;
  // Start with the entire train visible, then follow its leading end past the marker.
  const viewStart = Math.max(-200, state.metres - visibleMetres * 0.8);
  const percent = (metres: number) => (metres - viewStart) / visibleMetres * 100;
  return <section className="railDesk" aria-label="Driving controls">
    <TrainView metres={state.metres} />
    <div className="railInstruments">
      <dl>{[
        ["Speed", state.kmh.toFixed(1) + " km/h"],
        ["Position", state.metres.toFixed(1) + " m"],
        [remaining >= 0 ? "To marker" : "Past marker", Math.abs(remaining).toFixed(1) + " m"],
        ["Elapsed", state.seconds.toFixed(1) + " s"],
      ].map(([label, value]) => <div key={label}><dt>{label}</dt><dd>{value}</dd></div>)}</dl>
      <div className="railTrack" role="img" aria-label={`Train at ${state.metres.toFixed(1)} metres on the test track`}>
        {percent(target) >= 0 && <span className="railMarker" style={{ left: percent(target) + "%" }}>1 km</span>}
        {consist.vehicles.map(vehicle => <span key={vehicle.label} className="railCar" style={{
          left: percent(state.metres + vehicle.centre - vehicle.length / 2) + "%",
          width: vehicle.length / visibleMetres * 100 + "%",
        }} />)}
      </div>
      <label>Throttle · {power}%<input type="range" min="0" max="100" value={power} onChange={e => {
        const value = Number(e.target.value);
        train.current!.setThrottle(value / 100);
        setPower(value);
      }} /></label>
      <label>Service brake · {brake}%<input type="range" min="0" max="100" value={brake} onChange={e => {
        const value = Number(e.target.value);
        train.current!.setBrake(value / 100);
        setBrake(value);
      }} /></label>
      <div className="railActions"><button disabled={state.metres >= route.length} onClick={() => setRunning(!running)}>{running ? "Pause" : state.seconds ? "Resume" : "Start"}</button>
        <button onClick={reset}>Reset exercise</button></div>
      {state.metres >= route.length && <p role="status">End of platform track reached. Reset to drive again.</p>}
    </div>
  </section>;
}

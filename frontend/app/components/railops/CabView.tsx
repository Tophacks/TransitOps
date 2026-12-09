"use client";
// Driver's view of one train, drawn over the map from the same 3D corridor world (sky, fog and fields added while open).
import { useEffect, useRef, useState } from "react";
import type { RailOpsEngine } from "../../../lib/railops/engine.ts";
import type { CorridorWorld } from "./corridorWorld.ts";

interface Props { engine: RailOpsEngine | null; world: CorridorWorld | null; trainId: string; onClose: () => void }

export default function CabView({ engine, world, trainId, onClose }: Props) {
  const host = useRef<HTMLDivElement>(null);
  const live = useRef({ engine, trainId }); live.current = { engine, trainId };
  const [info, setInfo] = useState("");

  useEffect(() => {
    if (!world) return;
    let raf = 0, disposed = false, cleanup = () => {};
    (async () => {
      const THREE = await import("three");
      const el = host.current; if (!el || disposed) return;
      const renderer = new THREE.WebGLRenderer({ antialias: true });
      renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
      renderer.toneMapping = THREE.AgXToneMapping;
      el.appendChild(renderer.domElement);
      const camera = new THREE.PerspectiveCamera(55, 1, 0.3, 300000);
      const resize = () => { const w = el.clientWidth, h = el.clientHeight; if (!w || !h) return; renderer.setSize(w, h); camera.aspect = w / h; camera.updateProjectionMatrix(); };
      const ro = new ResizeObserver(resize); ro.observe(el); resize();
      let lastInfo = 0;
      const frame = (now: number) => {
        raf = requestAnimationFrame(frame);
        const e = live.current.engine; if (!e) return;
        const snap = e.snapshot();
        world.update(snap, now, null);
        const pose = world.cabPose(live.current.trainId);
        if (!pose) { setInfo("This train has left the line."); return; }
        camera.position.copy(pose.eye); camera.lookAt(pose.look);
        world.setEnvironment(true, camera);
        world.updateLod(camera.position);
        renderer.render(world.scene, camera);
        if (now - lastInfo > 250) {
          lastInfo = now;
          const t = snap.trains.find((x) => x.id === live.current.trainId);
          if (t) setInfo(`${t.label} · ${Math.round(t.speedMps * 3.6)} km/h${t.nextStationId ? ` · next ${e.network.stations.get(t.nextStationId)?.name}` : ""}${t.holdReason ? ` · ${t.holdReason}` : ""}`);
        }
      };
      raf = requestAnimationFrame(frame);
      cleanup = () => { cancelAnimationFrame(raf); ro.disconnect(); world.setEnvironment(false); renderer.dispose(); renderer.domElement.remove(); };
    })();
    const key = (ev: KeyboardEvent) => { if (ev.key === "Escape") onClose(); };
    window.addEventListener("keydown", key);
    return () => { disposed = true; cleanup(); window.removeEventListener("keydown", key); };
  }, [world, onClose]);

  return (
    <div className="roCab" role="dialog" aria-label="Cab view">
      <div ref={host} className="roCabCanvas" />
      <div className="roCabBar">
        <span>{world ? info : "The 3D corridor is still loading…"}</span>
        <button type="button" className="roPrimary" onClick={onClose}>Back to map</button>
      </div>
    </div>
  );
}

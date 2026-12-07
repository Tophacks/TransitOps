"use client";
import { useEffect, useRef, useState } from "react";
import { getUpstreamBundle, glbUrl } from "../../../lib/railops/upstream/browserBundle.ts";
import { Track, vehiclePose, drawStations } from "../../../vendor/railwayassets/track.js";

// 3D rolling-stock inspector. Rolling stock, livery data and track alignment come from the pinned RailwayAssets import.
// PLACEHOLDERS (identified on screen): the ballasted-track cross-section (UR-04) and the platform (UR-06).
const GAUGE = 1.435;
const S_START = 200;

interface Props { speedMps: number; label: string | null }

export default function Inspector3D({ speedMps, label }: Props) {
  const host = useRef<HTMLDivElement>(null);
  const speedRef = useRef(speedMps);
  const [demoKmh, setDemoKmh] = useState(0);
  speedRef.current = demoKmh > 0 ? demoKmh / 3.6 : speedMps;
  const [lod, setLod] = useState<0 | 1 | 2>(1);
  const [trackKey, setTrackKey] = useState<"oval600" | "straight">("oval600");
  const [livery, setLivery] = useState("via-rail-venture-2022-inspired");
  const [follow, setFollow] = useState(true);
  const followRef = useRef(follow); followRef.current = follow;
  const [status, setStatus] = useState("Loading rolling stock…");
  const [stats, setStats] = useState<string[]>([]);

  useEffect(() => {
    let disposed = false;
    let cleanup = () => {};
    (async () => {
      const THREE = await import("three");
      const { OrbitControls } = await import("three/examples/jsm/controls/OrbitControls.js");
      const { GLTFLoader } = await import("three/examples/jsm/loaders/GLTFLoader.js");
      const { RoomEnvironment } = await import("three/examples/jsm/environments/RoomEnvironment.js");
      const el = host.current; if (!el || disposed) return;
      const bundle = getUpstreamBundle();
      const data = bundle.consist;

      const renderer = new THREE.WebGLRenderer({ antialias: true });
      renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
      renderer.toneMapping = THREE.AgXToneMapping;
      renderer.shadowMap.enabled = true;
      el.appendChild(renderer.domElement);
      const scene = new THREE.Scene();
      scene.background = new THREE.Color(0xc9d3dc); scene.fog = new THREE.Fog(0xc9d3dc, 120, 600);
      const pmrem = new THREE.PMREMGenerator(renderer);
      scene.environment = pmrem.fromScene(new RoomEnvironment(), 0.04).texture;
      const sun = new THREE.DirectionalLight(0xffffff, 2.2); sun.castShadow = true; sun.shadow.mapSize.set(2048, 2048);
      Object.assign(sun.shadow.camera, { left: -170, right: 170, top: 170, bottom: -170, near: 1, far: 300 });
      scene.add(sun, sun.target, new THREE.HemisphereLight(0xdfe8f0, 0x4a4a40, 0.6));
      const camera = new THREE.PerspectiveCamera(35, 1, 0.1, 2000);
      const controls = new OrbitControls(camera, renderer.domElement);
      controls.enableDamping = true;
      const ground = new THREE.Mesh(new THREE.PlaneGeometry(12000, 12000), new THREE.MeshStandardMaterial({ color: 0x55603f, roughness: 1 }));
      ground.rotation.x = -Math.PI / 2; ground.position.y = -0.8; ground.receiveShadow = true; scene.add(ground);
      const W3 = (x: number, y: number, h = 0) => new THREE.Vector3(x, h, -y);

      // ---- track: upstream alignment, PLACEHOLDER cross-section
      const track = new Track(bundle.tracks.tracks[trackKey]);
      const trackGroup = new THREE.Group(); scene.add(trackGroup);
      const stations = drawStations(track);
      const sweep = (section: [number, number][], mat: import("three").Material) => {
        const pos: number[] = [], idx: number[] = [], m = section.length;
        for (const s of stations) {
          const p = track.at(s), nx = -Math.sin(p.heading), ny = Math.cos(p.heading);
          for (const [l, h] of section) pos.push(p.x + nx * l, h, -(p.y + ny * l));
        }
        for (let i = 0; i < stations.length - 1; i++) for (let j = 0; j < m - 1; j++) { const a = i * m + j, b = a + 1, c = a + m, d = c + 1; idx.push(a, c, b, b, c, d); }
        const g = new THREE.BufferGeometry(); g.setAttribute("position", new THREE.Float32BufferAttribute(pos, 3)); g.setIndex(idx); g.computeVertexNormals();
        const mesh = new THREE.Mesh(g, mat); mesh.receiveShadow = true; return mesh;
      };
      const railMat = new THREE.MeshStandardMaterial({ color: 0x6b5a4c, metalness: 0.6, roughness: 0.6, side: THREE.DoubleSide });
      for (const sg of [1, -1]) { const c = sg * (GAUGE / 2 + 0.035); trackGroup.add(sweep([[c + 0.035, -0.17], [c + 0.035, 0], [c - 0.035, 0], [c - 0.035, -0.17]], railMat)); }
      trackGroup.add(sweep([[2.6, -0.82], [1.55, -0.42], [-1.55, -0.42], [-2.6, -0.82]], new THREE.MeshStandardMaterial({ color: 0x5c5955, roughness: 1 })));
      const nTies = Math.min(9000, Math.floor(track.length / 0.61));
      const ties = new THREE.InstancedMesh(new THREE.BoxGeometry(0.28, 0.23, 2.59), new THREE.MeshStandardMaterial({ color: 0x8d8a84, roughness: 0.9 }), nTies);
      { const mtx = new THREE.Matrix4(), q = new THREE.Quaternion(), one = new THREE.Vector3(1, 1, 1), up = new THREE.Vector3(0, 1, 0);
        for (let i = 0; i < nTies; i++) { const p = track.at(i * 0.61); ties.setMatrixAt(i, mtx.compose(W3(p.x, p.y, -0.3), q.setFromAxisAngle(up, p.heading), one)); } }
      ties.receiveShadow = true; trackGroup.add(ties);
      // PLACEHOLDER platform (UR-06): an assumed 250 m x 4 m x 1.0 m box beside the track start. Not an upstream asset.
      { const pf = new THREE.Mesh(new THREE.BoxGeometry(250, 1.0, 4), new THREE.MeshStandardMaterial({ color: 0x9aa0a6, roughness: 0.9 }));
        const p = track.at(S_START - 75), nx = -Math.sin(p.heading), ny = Math.cos(p.heading);
        pf.position.copy(W3(p.x + nx * -3.7 + Math.cos(p.heading) * 0, p.y + ny * -3.7, -0.3)); pf.rotation.y = p.heading; pf.castShadow = true; pf.receiveShadow = true; scene.add(pf); }

      // ---- rolling stock from the pinned GLBs
      const loader = new GLTFLoader();
      const specs = [...new Set(data.vehicles.map((v) => v.spec))];
      const scenes: Record<string, import("three").Object3D> = {};
      try {
        await Promise.all(specs.map(async (id) => { scenes[id] = (await loader.loadAsync(glbUrl(id, lod))).scene; }));
      } catch (e) { setStatus(`Could not load rolling stock: ${e instanceof Error ? e.message : e}`); return; }
      if (disposed) return;
      const trainGroup = new THREE.Group(); scene.add(trainGroup);
      const roleMaterials = new Map<string, Set<import("three").Material>>();
      const wheels: { node: import("three").Object3D; r: number; sgn: number }[] = [];
      const placed: { v: (typeof data.vehicles)[number]; veh: import("three").Object3D; tc: number; bogies: Record<string, { node: import("three").Object3D; y0: number }> }[] = [];
      for (const v of data.vehicles) {
        const veh = scenes[v.spec].clone(true);
        const md = bundle.metadata[v.spec];
        const sk = Object.fromEntries((md.sockets as { id: string; position: number[] }[]).map((k) => [k.id, k.position]));
        const bogies: Record<string, { node: import("three").Object3D; y0: number }> = {};
        veh.traverse((o) => { const b = /_bogie_([AB])$/.exec(o.name); if (b) bogies[b[1]] = { node: o, y0: o.rotation.y }; });
        placed.push({ v, veh, tc: sk.bogie_A_pivot[0] - sk.bogie_B_pivot[0], bogies });
        const r = (md.components as { kind: string; rolling_radius: number }[]).find((c) => c.kind === "wheelset_pivot")!.rolling_radius;
        veh.traverse((o) => {
          const mesh = o as import("three").Mesh;
          if (mesh.isMesh) {
            mesh.castShadow = true; mesh.receiveShadow = true;
            for (const m of (Array.isArray(mesh.material) ? mesh.material : [mesh.material])) { if (!roleMaterials.has(m.name)) roleMaterials.set(m.name, new Set()); roleMaterials.get(m.name)!.add(m); }
          }
          if (/_axle\d$/.test(o.name)) wheels.push({ node: o, r, sgn: v.reversed ? -1 : 1 });
        });
        trainGroup.add(veh);
      }
      // livery: same role/finish scheme as upstream's viewer (finishes.json + livery roles)
      const liv = bundle.liveries[livery], fin = bundle.finishes;
      for (const [role, mats] of roleMaterials) {
        const f = fin.finishes[liv?.roles?.[role] || fin.default_role_finish[role]];
        if (!f) continue;
        for (const m of mats) {
          const mm = m as import("three").MeshPhysicalMaterial;
          mm.color = new THREE.Color().setRGB(f.color[0], f.color[1], f.color[2], THREE.LinearSRGBColorSpace);
          mm.metalness = f.metallic ?? 0; mm.roughness = f.roughness ?? 0.5;
          if ("clearcoat" in mm) { mm.clearcoat = f.coat ?? 0; mm.clearcoatRoughness = f.coat_roughness ?? 0.1; }
          mm.needsUpdate = true;
        }
      }
      const tri = specs.map((id) => { const m = bundle.metadata[id]; const L = m.lods.find((x: { level: number }) => x.level === lod); return `${m.name.split(" - ")[0]}: ${L.triangles.toLocaleString()} triangles · ${m.status}`; });
      setStats(tri); setStatus("");

      let sFront = S_START;
      let lastLead: import("three").Vector3 | null = null;
      const place = (jump: boolean) => {
        for (const { v, veh, tc, bogies } of placed) {
          const p = vehiclePose(track, sFront + v.centre, tc);
          veh.position.copy(W3(p.x, p.y));
          veh.rotation.y = p.yaw + (v.reversed ? Math.PI : 0);
          if (bogies.A) bogies.A.node.rotation.y = bogies.A.y0 + p.bogieYaw[v.reversed ? 1 : 0];
          if (bogies.B) bogies.B.node.rotation.y = bogies.B.y0 + p.bogieYaw[v.reversed ? 0 : 1];
        }
        const lead = placed[0].veh.position.clone();
        if (!jump && lastLead && followRef.current) { const d = lead.clone().sub(lastLead); camera.position.add(d); controls.target.add(d); }
        else if (jump) {
          const h = track.at(sFront).heading;
          controls.target.copy(lead).add(new THREE.Vector3(-45 * Math.cos(h), 2, 45 * Math.sin(h)));
          camera.position.copy(lead).add(new THREE.Vector3(-30 * Math.cos(h) + 26 * Math.sin(h), 9, 30 * Math.sin(h) + 26 * Math.cos(h)));
        }
        sun.target.position.copy(lead); sun.position.copy(lead).add(new THREE.Vector3(60, 80, 40));
        lastLead = lead;
      };
      place(true);

      const resize = () => { const w = el.clientWidth, h = el.clientHeight; if (!w || !h) return; renderer.setSize(w, h); camera.aspect = w / h; camera.updateProjectionMatrix(); };
      const ro = new ResizeObserver(resize); ro.observe(el); resize();
      let raf = 0, last = performance.now();
      const frame = (now: number) => {
        raf = requestAnimationFrame(frame);
        const dt = Math.min(0.1, (now - last) / 1000); last = now;
        const v = speedRef.current;
        if (v > 0.01) {
          const ds = v * dt;
          sFront += ds;
          if (trackKey === "straight" && sFront > track.length - 200) sFront = S_START;
          for (const w of wheels) w.node.rotateZ(-w.sgn * ds / w.r);
          place(false);
        }
        controls.update(); renderer.render(scene, camera);
      };
      raf = requestAnimationFrame(frame);
      cleanup = () => {
        cancelAnimationFrame(raf); ro.disconnect(); controls.dispose();
        scene.traverse((o) => { const m = o as import("three").Mesh; if (m.isMesh) { m.geometry?.dispose(); } });
        renderer.dispose(); pmrem.dispose(); renderer.domElement.remove();
      };
    })();
    return () => { disposed = true; cleanup(); };
  }, [lod, trackKey, livery]);

  return (
    <div className="roInspector">
      <div className="roBtns wrap" role="group" aria-label="Inspector options">
        <label>Detail <select value={lod} onChange={(e) => setLod(Number(e.target.value) as 0 | 1 | 2)}><option value={0}>LOD0 (full)</option><option value={1}>LOD1</option><option value={2}>LOD2 (light)</option></select></label>
        <label>Track <select value={trackKey} onChange={(e) => setTrackKey(e.target.value as "oval600" | "straight")}><option value="oval600">R 600 m oval</option><option value="straight">Straight</option></select></label>
        <label>Livery <select value={livery} onChange={(e) => setLivery(e.target.value)}><option value="via-rail-venture-2022-inspired">VIA-inspired (colours only)</option><option value="generic-unbranded">Generic unbranded</option></select></label>
        <label>Preview speed <input type="range" min={0} max={160} step={5} value={demoKmh} onChange={(e) => setDemoKmh(Number(e.target.value))} aria-label="Preview speed override" /> {demoKmh > 0 ? `${demoKmh} km/h (manual)` : "live train"}</label>
        <label className="roCheck"><input type="checkbox" checked={follow} onChange={(e) => setFollow(e.target.checked)} /> Camera follows</label>
      </div>
      <div className="roInspectorView" aria-label="3D view of the consist; drag to orbit, scroll to zoom">
        <div ref={host} className="roInspectorCanvas" />
        {status && <div className="roOverlay">{status}</div>}
      </div>
      <p className="roMuted small">
        {label ? `Wheels and travel follow ${label}'s live speed (unless Preview speed is set).` : "Select a train, or drag Preview speed, to run the consist along the track."} Rolling stock: RailwayAssets (approved visual baseline, reconstructed from public data, unbranded).
        {" "}<b>Placeholders:</b> track cross-section (UR-04) and platform box (UR-06).
      </p>
      {stats.length > 0 && <ul className="roList small">{stats.map((s) => <li key={s}>{s}</li>)}</ul>}
    </div>
  );
}

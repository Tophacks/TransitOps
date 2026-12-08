"use client";
// Toronto Union terminal scene: the real RailOps engine drives real RailwayAssets rolling stock through a PLACEHOLDER
// terminal (platforms, throat, doors). Nothing here is simulated separately: positions, platform assignment, dwell and
// door timing are read from the engine every frame. Placeholders (all TransitOps-owned, not upstream assets):
//   - platforms, canopy and throat geometry (UR-06, UR-09); the track is positioned with upstream's Track/vehiclePose
//   - passenger doors (UR-13): upstream models have no door parts, so slim panels are overlaid on the body
import { useEffect, useRef, useState } from "react";
import type { Group, Object3D, Material, Mesh } from "three";
import type { RailOpsEngine } from "../../../lib/railops/engine.ts";
import type { DispatchCommand } from "../../../lib/railops/core/types.ts";
import { getUpstreamBundle, glbUrl } from "../../../lib/railops/upstream/browserBundle.ts";
import { Track, vehiclePose } from "../../../vendor/railwayassets/track.js";

const GAUGE = 1.435;
const X0 = -250, X_END = 1250;              // route extent in the local frame (x east, metres)
const PLATFORM_X = 125;                     // platforms span +-125 m about the station centre (assumed 250 m)
// PLACEHOLDER terminal layout (assumed, not Union's real track plan): six platform tracks in pairs around three island
// platforms, fed by two approach leads. Odd tracks have their platform to the south, even tracks to the north.
const PITCH = 10.4;                         // track centres either side of an island platform
const PAIR_GAP = 4.6;                       // track centres between two pairs (no platform between)
const PLATFORM_IDS = ["1", "2", "3", "4", "5", "6"];
const TRACK_Y: Record<string, number> = {};
PLATFORM_IDS.forEach((p, i) => { TRACK_Y[p] = -(Math.floor(i / 2) * (PITCH + PAIR_GAP) + (i % 2) * PITCH); });
const ISLANDS = [0, 1, 2].map((k) => (TRACK_Y[String(2 * k + 1)] + TRACK_Y[String(2 * k + 2)]) / 2);
const LEAD_Y = { north: (TRACK_Y["2"] + TRACK_Y["3"]) / 2, south: (TRACK_Y["4"] + TRACK_Y["5"]) / 2 };
const leadFor = (p: string) => (Number(p) <= 3 ? LEAD_Y.north : LEAD_Y.south);
const platformSouth = (p: string) => Number(p) % 2 === 1;
const R_THROAT = 400, T0 = 175;             // S-curve radius and its start (assumed)
const sCurve = (d: number) => { const th = Math.acos(1 - Math.abs(d) / (2 * R_THROAT)); return { arc: R_THROAT * th, dx: 2 * R_THROAT * Math.sin(th) }; };
const PLAT_TOP = 1.25;                      // platform height above rail head: ASSUMED level boarding with the upstream door floor (1.296 m)
// Door position comes from the upstream asset metadata (sockets door_left / door_right: one door per side at the
// No. 2 end, floor height 1.296 m) and width from the upstream vehicle spec (geometry.side_door_width = 0.864 m,
// manufacturer verified). Door height and the opening animation are ASSUMED: upstream has no door parts (UR-13).
const DOOR_W = 0.864, DOOR_H = 1.95, DOOR_OPEN_S = 3.0;

interface Seg { kind: "straight" | "arc"; s0: number; length: number; k0: number; k1: number; x0: number; y0: number; h0: number }

function buildRoute(platform: string) {
  const y0 = TRACK_Y[platform];
  const els: Seg[] = [];
  let s = 0, x = X0, y = y0, h = 0;
  const add = (kind: "straight" | "arc", length: number, k: number) => {
    els.push({ kind, s0: s, length, k0: k, k1: k, x0: x, y0: y, h0: h });
    if (k === 0) { x += length * Math.cos(h); y += length * Math.sin(h); }
    else { x += (Math.sin(h + k * length) - Math.sin(h)) / k; y -= (Math.cos(h + k * length) - Math.cos(h)) / k; h += k * length; }
    s += length;
  };
  add("straight", T0 - X0, 0);
  const shift = leadFor(platform) - y0;
  const { arc } = sCurve(shift);
  const k = (shift < 0 ? -1 : 1) / R_THROAT; add("arc", arc, k); add("arc", arc, -k);
  add("straight", X_END - X0 - s, 0);
  return new Track({ name: `Union route ${platform}`, length: s, closed: false, elements: els });
}

export interface UnionSceneProps { engine: RailOpsEngine | null; onCommand: (cmd: DispatchCommand) => string; playing: boolean; speed: number }
interface InfoRow { id: string; label: string; state: string; kmh: number; platform: string | null; locked: boolean; doors: boolean; inbound: boolean; onboard: number; distM: number | null }

export default function UnionScene({ engine, onCommand, playing, speed }: UnionSceneProps) {
  const host = useRef<HTMLDivElement>(null);
  const engineRef = useRef(engine); engineRef.current = engine;
  const [status, setStatus] = useState("Loading rolling stock…");
  const [rows, setRows] = useState<InfoRow[]>([]);
  const [occupancy, setOccupancy] = useState<Record<string, string | null>>({});
  const [msg, setMsg] = useState("");
  const viewRef = useRef<(v: "overview" | "platforms" | "throat" | "level" | "door") => void>(() => {});
  const lastJson = useRef("");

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
      scene.background = new THREE.Color(0xb7c4d0); scene.fog = new THREE.Fog(0xb7c4d0, 250, 1500);
      const pmrem = new THREE.PMREMGenerator(renderer);
      scene.environment = pmrem.fromScene(new RoomEnvironment(), 0.04).texture;
      const sun = new THREE.DirectionalLight(0xffffff, 2.0); sun.castShadow = true; sun.shadow.mapSize.set(2048, 2048);
      Object.assign(sun.shadow.camera, { left: -200, right: 200, top: 120, bottom: -120, near: 1, far: 500 });
      sun.position.set(120, 160, 120); sun.target.position.set(60, 0, 10);
      scene.add(sun, sun.target, new THREE.HemisphereLight(0xdfe8f0, 0x4a4a40, 0.6));
      const camera = new THREE.PerspectiveCamera(38, 1, 0.5, 4000);
      const controls = new OrbitControls(camera, renderer.domElement);
      controls.enableDamping = true; controls.maxPolarAngle = Math.PI * 0.49;
      const W3 = (x: number, y: number, h = 0) => new THREE.Vector3(x, h, -y);
      const setView = (v: "overview" | "platforms" | "throat" | "level") => {
        const V = { overview: [[190, 55, 115], [20, 0, 20]], platforms: [[-85, 11, 30], [30, 1.5, 6]], throat: [[560, 80, 160], [330, 0, 20]], level: [[-45, 2.6, 4.6], [-5, 2.0, 1.2]] }[v];
        camera.position.set(...(V[0] as [number, number, number])); controls.target.set(...(V[1] as [number, number, number]));
      };
      setView("overview");

      const ground = new THREE.Mesh(new THREE.PlaneGeometry(6000, 6000), new THREE.MeshStandardMaterial({ color: 0x59634a, roughness: 1 }));
      ground.rotation.x = -Math.PI / 2; ground.position.y = -0.82; ground.receiveShadow = true; scene.add(ground);

      // ---- terminal: upstream Track geometry, PLACEHOLDER cross-section / platforms / canopy
      const routes: Record<string, InstanceType<typeof Track>> = {};
      for (const p of PLATFORM_IDS) routes[p] = buildRoute(p);
      const railMat = new THREE.MeshStandardMaterial({ color: 0x6b5a4c, metalness: 0.6, roughness: 0.6, side: THREE.DoubleSide });
      const ballastMat = new THREE.MeshStandardMaterial({ color: 0x5c5955, roughness: 1 });
      const tieMat = new THREE.MeshStandardMaterial({ color: 0x8d8a84, roughness: 0.9 });
      const addTrack = (track: InstanceType<typeof Track>, c0: number, c1: number) => {
        const chs: number[] = []; for (let c = c0; c < c1; c += 4) chs.push(c); chs.push(c1);
        const sweep = (section: [number, number][], mat: Material) => {
          const pos: number[] = [], idx: number[] = [], m = section.length;
          for (const c of chs) { const p = track.at(c), nx = -Math.sin(p.heading), ny = Math.cos(p.heading); for (const [l, h] of section) pos.push(p.x + nx * l, h, -(p.y + ny * l)); }
          for (let i = 0; i < chs.length - 1; i++) for (let j = 0; j < m - 1; j++) { const a = i * m + j, b = a + 1, c = a + m, d = c + 1; idx.push(a, c, b, b, c, d); }
          const g = new THREE.BufferGeometry(); g.setAttribute("position", new THREE.Float32BufferAttribute(pos, 3)); g.setIndex(idx); g.computeVertexNormals();
          const mesh = new THREE.Mesh(g, mat); mesh.receiveShadow = true; return mesh;
        };
        for (const sg of [1, -1]) { const c = sg * (GAUGE / 2 + 0.035); scene.add(sweep([[c + 0.035, -0.17], [c + 0.035, 0], [c - 0.035, 0], [c - 0.035, -0.17]], railMat)); }
        scene.add(sweep([[2.6, -0.82], [1.55, -0.42], [-1.55, -0.42], [-2.6, -0.82]], ballastMat));
        const n = Math.floor((c1 - c0) / 0.61);
        const ties = new THREE.InstancedMesh(new THREE.BoxGeometry(0.28, 0.23, 2.59), tieMat, n);
        const mtx = new THREE.Matrix4(), q = new THREE.Quaternion(), one = new THREE.Vector3(1, 1, 1), up = new THREE.Vector3(0, 1, 0);
        for (let i = 0; i < n; i++) { const p = track.at(c0 + i * 0.61); ties.setMatrixAt(i, mtx.compose(W3(p.x, p.y, -0.3), q.setFromAxisAngle(up, p.heading), one)); }
        ties.receiveShadow = true; scene.add(ties);
      };
      for (const p of PLATFORM_IDS) addTrack(routes[p], 0, T0 - X0 + 2 * sCurve(leadFor(p) - TRACK_Y[p]).arc);
      for (const ly of [LEAD_Y.north, LEAD_Y.south]) {
        const x0 = T0 + Math.min(...PLATFORM_IDS.filter((p) => leadFor(p) === ly).map((p) => sCurve(ly - TRACK_Y[p]).dx));
        addTrack(new Track({ name: "lead", length: X_END - x0, closed: false, elements: [{ kind: "straight", s0: 0, length: X_END - x0, k0: 0, k1: 0, x0, y0: ly, h0: 0 }] }), 0, X_END - x0);
      }
      // island platforms (tracks 1-2, 3-4, 5-6), canopy and labels: PLACEHOLDERS
      const platMat = new THREE.MeshStandardMaterial({ color: 0x9aa0a6, roughness: 0.9 });
      const edgeMat = new THREE.MeshStandardMaterial({ color: 0xd9c44a, roughness: 0.8 });
      const canopyMat = new THREE.MeshStandardMaterial({ color: 0x66707a, roughness: 0.7, metalness: 0.3 });
      for (const yc of ISLANDS) {
        const w = PITCH - 3.5;                                   // platform edge 1.75 m from each track centre line (assumed; car body half-width 1.63 m)
        const pf = new THREE.Mesh(new THREE.BoxGeometry(2 * PLATFORM_X, PLAT_TOP + 0.82, w), platMat);
        pf.position.copy(W3(0, yc, (PLAT_TOP - 0.82) / 2)); pf.castShadow = true; pf.receiveShadow = true; scene.add(pf);
        for (const sgn of [1, -1]) { const e = new THREE.Mesh(new THREE.BoxGeometry(2 * PLATFORM_X, 0.02, 0.5), edgeMat); e.position.copy(W3(0, yc + sgn * (w / 2 - 0.3), PLAT_TOP + 0.01)); scene.add(e); }
        const roof = new THREE.Mesh(new THREE.BoxGeometry(2 * PLATFORM_X - 20, 0.25, w - 0.4), canopyMat); roof.position.copy(W3(0, yc, 5.2)); roof.castShadow = true; scene.add(roof);
        for (const px of [-100, -50, 0, 50, 100]) { const post = new THREE.Mesh(new THREE.BoxGeometry(0.3, 4.3, 0.3), canopyMat); post.position.copy(W3(px, yc, PLAT_TOP + 2.15)); scene.add(post); }
      }
      { // concourse block at the west end (placeholder)
        const span = TRACK_Y["1"] - TRACK_Y["6"];
        const b = new THREE.Mesh(new THREE.BoxGeometry(24, 9, span + 14), new THREE.MeshStandardMaterial({ color: 0xa9a49a, roughness: 0.95 }));
        b.position.copy(W3(-PLATFORM_X - 30, (TRACK_Y["1"] + TRACK_Y["6"]) / 2, 3.7)); b.castShadow = true; b.receiveShadow = true; scene.add(b);
        const buf = new THREE.Mesh(new THREE.BoxGeometry(1.5, 1.2, 2), new THREE.MeshStandardMaterial({ color: 0xaa3b2e }));
        for (const p of PLATFORM_IDS) { const b2 = buf.clone(); b2.position.copy(W3(-PLATFORM_X - 17, TRACK_Y[p], 0.5)); scene.add(b2); }
      }
      const label = (text: string, x: number, y: number) => {
        const cv = document.createElement("canvas"); cv.width = 256; cv.height = 96;
        const g = cv.getContext("2d")!; g.fillStyle = "#12202b"; g.fillRect(0, 0, 256, 96); g.fillStyle = "#e8f1f7"; g.font = "bold 52px sans-serif"; g.textAlign = "center"; g.textBaseline = "middle"; g.fillText(text, 128, 50);
        const sp = new THREE.Sprite(new THREE.SpriteMaterial({ map: new THREE.CanvasTexture(cv) })); sp.scale.set(10, 3.75, 1); sp.position.copy(W3(x, y, 8)); scene.add(sp);
      };
      for (const p of PLATFORM_IDS) label(`Track ${p}`, -PLATFORM_X + (platformSouth(p) ? 12 : 34), TRACK_Y[p]);
      // Door-position markers: floor tiles at the platform edge where each passenger door will stop (from the engine's
      // door chainages, which use the upstream door sockets). A pool of tiles is reused every frame.
      const markerTex = new Map<string, import("three").Texture>();
      const markerTexFor = (t: string) => {
        let tx = markerTex.get(t); if (tx) return tx;
        const cv = document.createElement("canvas"); cv.width = 128; cv.height = 64;
        const g = cv.getContext("2d")!; g.fillStyle = "#f2c230"; g.fillRect(0, 0, 128, 64); g.fillStyle = "#151515"; g.font = "bold 40px sans-serif"; g.textAlign = "center"; g.textBaseline = "middle"; g.fillText(t, 64, 34);
        tx = new THREE.CanvasTexture(cv); tx.colorSpace = THREE.SRGBColorSpace; markerTex.set(t, tx); return tx;
      };
      const markers: Mesh[] = [];
      const markerGeo = new THREE.PlaneGeometry(1.2, 0.6); markerGeo.rotateX(-Math.PI / 2);
      const markerAt = (i: number) => {
        while (markers.length <= i) { const m = new THREE.Mesh(markerGeo, new THREE.MeshBasicMaterial({ map: markerTexFor("?") })); m.visible = false; scene.add(m); markers.push(m); }
        return markers[i];
      };

      // ---- rolling stock prototypes (pinned GLBs) with the upstream livery roles
      const loader = new GLTFLoader();
      const specs = [...new Set(data.vehicles.map((v) => v.spec))];
      const protos: Record<string, Object3D> = {};
      try { await Promise.all(specs.map(async (id) => { protos[id] = (await loader.loadAsync(glbUrl(id, 1))).scene; })); }
      catch (e) { setStatus(`Could not load rolling stock: ${e instanceof Error ? e.message : e}`); return; }
      if (disposed) return;
      { const roleMaterials = new Map<string, Set<Material>>();
        for (const o of Object.values(protos)) o.traverse((n) => { const m = n as Mesh; if (m.isMesh) for (const mm of Array.isArray(m.material) ? m.material : [m.material]) { if (!roleMaterials.has(mm.name)) roleMaterials.set(mm.name, new Set()); roleMaterials.get(mm.name)!.add(mm); } });
        const liv = bundle.liveries["via-rail-venture-2022-inspired"], fin = bundle.finishes;
        for (const [role, mats] of roleMaterials) {
          const f = fin.finishes[liv?.roles?.[role] || fin.default_role_finish[role]]; if (!f) continue;
          for (const m of mats) { const mm = m as import("three").MeshPhysicalMaterial; mm.color = new THREE.Color().setRGB(f.color[0], f.color[1], f.color[2], THREE.LinearSRGBColorSpace); mm.metalness = f.metallic ?? 0; mm.roughness = f.roughness ?? 0.5; if ("clearcoat" in mm) { mm.clearcoat = f.coat ?? 0; mm.clearcoatRoughness = f.coat_roughness ?? 0.1; } mm.needsUpdate = true; }
        }
      }
      setStatus("");

      // ---- consists, one per trainset, built on first sight
      interface Door { leaf: Object3D; hole: Object3D; plate: Object3D; z: number; x0: number; veh: Object3D }
      interface Consist {
        group: Group; platform: string; prevNose: number | null; door: number;
        veh: { v: (typeof data.vehicles)[number]; obj: Object3D; tc: number; bogies: Record<string, { node: Object3D; y0: number }> }[];
        wheels: { node: Object3D; r: number; rev: boolean }[]; doors: Door[];
      }
      const consists = new Map<string, Consist>();
      const doorLeafMat = new THREE.MeshStandardMaterial({ color: 0xb6bcc2, roughness: 0.45, metalness: 0.2 });
      const doorHoleMat = new THREE.MeshStandardMaterial({ color: 0x14181d, roughness: 1 });
      const canvasTex = (w: number, h: number, draw: (g: CanvasRenderingContext2D) => void) => {
        const cv = document.createElement("canvas"); cv.width = w; cv.height = h; draw(cv.getContext("2d")!);
        const t = new THREE.CanvasTexture(cv); t.colorSpace = THREE.SRGBColorSpace; return t;
      };
      // Vestibule seen through the open doorway (painted: the body mesh is closed, so it cannot be cut open).
      const vestibuleMat = new THREE.MeshStandardMaterial({ roughness: 0.9, emissive: 0xffffff, emissiveIntensity: 0.06, map: canvasTex(256, 576, (g) => {
        g.fillStyle = "#16191c"; g.fillRect(0, 0, 256, 576);                                  // back wall
        g.fillStyle = "#2c3136"; g.beginPath(); g.moveTo(0, 0); g.lineTo(256, 0); g.lineTo(210, 70); g.lineTo(46, 70); g.fill();   // ceiling
        g.fillStyle = "#eef3f6"; g.fillRect(70, 22, 116, 22);                                  // ceiling light
        g.fillStyle = "#2a2f35"; g.beginPath(); g.moveTo(256, 0); g.lineTo(256, 576); g.lineTo(210, 520); g.lineTo(210, 70); g.fill(); // side wall
        g.fillStyle = "#23272c"; g.fillRect(70, 110, 120, 400);                                // inner door
        g.fillStyle = "#8fa2ad"; g.fillRect(100, 160, 60, 80);                                 // its window
        g.fillStyle = "#9aa1a7"; g.fillRect(225, 200, 8, 260);                                 // grab rail
        g.fillStyle = "#101214"; g.beginPath(); g.moveTo(0, 576); g.lineTo(256, 576); g.lineTo(210, 520); g.lineTo(46, 520); g.fill(); // floor
      }) });
      const plateMat = new THREE.MeshStandardMaterial({ roughness: 0.7, map: canvasTex(256, 64, (g) => {
        g.fillStyle = "#151515"; g.fillRect(0, 0, 256, 64); g.fillStyle = "#f2c230";
        for (let x = -64; x < 320; x += 32) { g.beginPath(); g.moveTo(x, 64); g.lineTo(x + 16, 64); g.lineTo(x + 48, 0); g.lineTo(x + 32, 0); g.fill(); }
      }) });
      const makeConsist = (id: string): Consist => {
        const group = new THREE.Group(); scene.add(group);
        const c: Consist = { group, platform: "2", prevNose: null, door: 0, veh: [], wheels: [], doors: [] };
        for (const v of data.vehicles) {
          const obj = protos[v.spec].clone(true);
          const md = bundle.metadata[v.spec];
          const sk = Object.fromEntries((md.sockets as { id: string; position: number[] }[]).map((k) => [k.id, k.position]));
          const bogies: Record<string, { node: Object3D; y0: number }> = {};
          obj.traverse((o) => { const b = /_bogie_([AB])$/.exec(o.name); if (b) bogies[b[1]] = { node: o, y0: o.rotation.y }; });
          const r = (md.components as { kind: string; rolling_radius: number }[]).find((k) => k.kind === "wheelset_pivot")!.rolling_radius;
          obj.traverse((o) => { const m = o as Mesh; if (m.isMesh) { m.castShadow = true; m.receiveShadow = true; } if (/_axle\d$/.test(o.name)) c.wheels.push({ node: o, r, rev: v.reversed }); });
          // Doors at the upstream sockets. Closed: nothing is drawn, so the model's own painted door shows.
          // Opening (placeholder, UR-13, modelled on a photo of a Venture door): a plug door — the leaf, in the body's
          // livery bands with a window, steps out and slides toward the car centre, revealing a vestibule with a
          // lit ceiling, inner door and a yellow/black threshold plate.
          const mats = new Map<string, Material>();
          obj.traverse((o) => { const m = o as Mesh; if (m.isMesh) for (const mm of Array.isArray(m.material) ? m.material : [m.material]) if (!mats.has(mm.name)) mats.set(mm.name, mm); });
          for (const sock of md.sockets as { id: string; position: number[] }[]) {
            if (sock.id !== "door_left" && sock.id !== "door_right") continue;
            const [bx, by, bz] = sock.position;              // Blender frame: x forward, y left, z up
            const x0 = bx, z = -by, yMid = bz + DOOR_H / 2;   // glTF/three frame: x forward, y up, z = -Blender y
            const out = Math.sign(z);
            const hole = new THREE.Mesh(new THREE.PlaneGeometry(DOOR_W, DOOR_H), vestibuleMat);
            hole.position.set(x0, yMid, z + out * 0.035); if (out < 0) hole.rotation.y = Math.PI; hole.visible = false; obj.add(hole);
            const plate = new THREE.Mesh(new THREE.BoxGeometry(DOOR_W, 0.03, 0.28), plateMat);
            plate.position.set(x0, bz + 0.015, z + out * 0.14); plate.visible = false; obj.add(plate);
            const leaf = new THREE.Group();
            let yTop = DOOR_H / 2;
            for (const [frac, role] of [[0.19, "accent"], [0.48, "paint_secondary"], [0.03, "accent"], [0.30, "paint_primary"]] as [number, string][]) {
              const h = frac * DOOR_H;
              const band = new THREE.Mesh(new THREE.BoxGeometry(DOOR_W, h, 0.03), mats.get(role) ?? doorLeafMat); band.position.y = yTop - h / 2; band.castShadow = true; leaf.add(band); yTop -= h;
            }
            for (const [t0, t1] of [[0.12, 0.40], [0.42, 0.57]]) {
              const h = (t1 - t0) * DOOR_H;
              const pane = new THREE.Mesh(new THREE.BoxGeometry(DOOR_W * 0.47, h, 0.035), mats.get("glass") ?? doorHoleMat); pane.position.y = DOOR_H / 2 - (t0 * DOOR_H + h / 2); leaf.add(pane);
            }
            leaf.position.set(x0, yMid, z + out * 0.05); leaf.visible = false; obj.add(leaf);
            c.doors.push({ leaf, hole, plate, z, x0, veh: obj });
          }
          group.add(obj);
          c.veh.push({ v, obj, tc: sk.bogie_A_pivot[0] - sk.bogie_B_pivot[0], bogies });
        }
        consists.set(id, c); return c;
      };

      // "Open door" view: stand on the platform a few metres from the first open doorway in view
      viewRef.current = (v) => {
        if (v !== "door") { setView(v); return; }
        for (const c of consists.values()) {
          if (!c.group.visible) continue;
          const d = c.doors.find((x) => x.hole.visible); if (!d) continue;
          const p = new THREE.Vector3(); d.hole.getWorldPosition(p);
          const n = new THREE.Vector3(0, 0, Math.sign(d.z)).applyQuaternion(d.veh.quaternion);
          const along = new THREE.Vector3().crossVectors(n, new THREE.Vector3(0, 1, 0));
          camera.position.copy(p).addScaledVector(n, 6.5).addScaledVector(along, 2.2).add(new THREE.Vector3(0, 0.4, 0));
          controls.target.copy(p); return;
        }
        setView("level");
      };
      const resize = () => { const w = el.clientWidth, h = el.clientHeight; if (!w || !h) return; renderer.setSize(w, h); camera.aspect = w / h; camera.updateProjectionMatrix(); };
      const ro = new ResizeObserver(resize); ro.observe(el); resize();

      let lastEngine: RailOpsEngine | null = null, lastUi = 0, raf = 0, last = performance.now();
      const frame = (now: number) => {
        raf = requestAnimationFrame(frame);
        const dt = Math.min(0.1, (now - last) / 1000); last = now;
        const e = engineRef.current;
        if (e !== lastEngine) { for (const c of consists.values()) scene.remove(c.group); consists.clear(); lastEngine = e; }
        if (e) {
          const union = e.network.stations.get("union");
          if (union) {
            const centreS = union.chainageM;
            const snap = e.snapshot();
            const ublk = snap.blocks.find((b) => b.kind === "station" && b.id === "UNION");
            const rowsOut: InfoRow[] = [];
            const occ: Record<string, string | null> = { "1": null, "2": null, "3": null };
            for (const p of ublk?.platforms ?? []) {
              const nm = e.scenario.trainsets.find((t) => t.id === p.trainId)?.name ?? p.trainId;
              const t2 = snap.trains.find((t) => t.id === p.trainId);
              occ[p.id] = t2 && t2.dir < 0 && t2.nextStationId === "union" ? `${nm} (inbound)` : nm;
            }
            let mi = 0;
            for (const tr of snap.trains) {
              const x = tr.noseS - centreS, xt = tr.tailS - centreS;
              { // door-position markers for a train standing at, or routed into, a Union platform (within 3 km)
                const held = ublk?.platforms.find((p) => p.trainId === tr.id)?.id;
                const inbound = tr.dir < 0 && tr.nextStationId === "union";
                const mp = held ?? (inbound ? tr.platformNext : null);
                if (mp && TRACK_Y[mp] !== undefined && (held || x < 3000)) {
                  const yEdge = TRACK_Y[mp] + (platformSouth(mp) ? -1 : 1) * 2.4;
                  for (const d of tr.doorStops) {
                    const dx = d.s - centreS;
                    if (Math.abs(dx) > PLATFORM_X) continue;
                    const m = markerAt(mi++);
                    (m.material as import("three").MeshBasicMaterial).map = markerTexFor(`Car ${d.car}`);
                    m.position.copy(W3(dx, yEdge, PLAT_TOP + 0.015)); m.visible = true;
                  }
                }
              }
              const inView = Math.min(x, xt) < X_END - 100 && Math.max(x, xt) > X0 + 40;
              if (!inView) {
                const c = consists.get(tr.id); if (c) c.group.visible = false;
                // approaching trains stay in the control list even before they are in view, so the platform can be changed early
                if (tr.dir < 0 && tr.nextStationId === "union") {
                  const hold0 = ublk?.platforms.find((p) => p.trainId === tr.id)?.id;
                  rowsOut.push({ id: tr.id, label: tr.label, state: tr.state, kmh: Math.round(tr.speedMps * 3.6), platform: hold0 ?? tr.platformNext, locked: tr.platformLocked, doors: false, inbound: true, onboard: tr.onboard, distM: Math.max(0, x - tr.dir * tr.lengthM / 2) });
                }
                continue;
              }
              const c = consists.get(tr.id) ?? makeConsist(tr.id);
              c.group.visible = true;
              // platform route: follow the dispatcher/plan until the route is set, then the held platform
              const hold = ublk?.platforms.find((p) => p.trainId === tr.id)?.id;
              if (tr.dir < 0 && tr.nextStationId === "union" && !tr.platformLocked) c.platform = hold ?? tr.platformNext ?? c.platform;
              else if (hold) c.platform = hold;
              else if (tr.dir < 0 && tr.nextStationId === "union" && tr.platformNext && c.prevNose === null) c.platform = tr.platformNext;
              const track = routes[c.platform] ?? routes["1"];
              // The consist keeps its physical order through a turnaround: after an odd number of runs the cab car leads,
              // so the locomotive is at the tail and faces backwards relative to travel.
              const face = tr.locoLeading ? tr.dir : -tr.dir;             // +1: locomotive faces increasing chainage
              const flip = face < 0;
              const chFront = (tr.locoLeading ? x : xt) - X0;
              for (const { v, obj, tc, bogies } of c.veh) {
                const p = vehiclePose(track, chFront + face * v.centre, tc);
                const rev = v.reversed !== flip;
                obj.position.copy(W3(p.x, p.y));
                obj.rotation.y = p.yaw + (flip ? Math.PI : 0) + (v.reversed ? Math.PI : 0);
                if (bogies.A) bogies.A.node.rotation.y = bogies.A.y0 + p.bogieYaw[rev ? 1 : 0];
                if (bogies.B) bogies.B.node.rotation.y = bogies.B.y0 + p.bogieYaw[rev ? 0 : 1];
              }
              // wheels turn with the distance actually travelled between frames
              if (c.prevNose !== null) {
                const ds = (tr.noseS - c.prevNose) * face;                // distance moved in the locomotive's facing direction
                if (Math.abs(ds) < 60) for (const w of c.wheels) w.node.rotateZ(-(w.rev ? -1 : 1) * ds / w.r);
              }
              c.prevNose = tr.noseS;
              // doors: the engine says when they are open (stopped at the mark, boarding/alighting); they open on the platform side only
              const target = tr.doorsOpen ? 1 : 0;
              c.door += Math.sign(target - c.door) * Math.min(Math.abs(target - c.door), dt / DOOR_OPEN_S);
              const wantNorth = !platformSouth(c.platform);
              for (const d of c.doors) {
                const a = d.veh.rotation.y, northOfPlusZ = -Math.cos(a) > 0;
                const onPlatformSide = (d.z > 0) === (wantNorth === northOfPlusZ);
                const amt = onPlatformSide ? c.door : 0;
                d.hole.visible = d.leaf.visible = d.plate.visible = amt > 0.001;
                // plug door: first 15 % of the motion steps the leaf out, the rest slides it toward the car centre
                const outStep = Math.min(1, amt / 0.15), slide = Math.max(0, (amt - 0.15) / 0.85);
                d.leaf.position.z = d.z + Math.sign(d.z) * (0.05 + 0.07 * outStep);
                d.leaf.position.x = d.x0 + Math.sign(-d.x0 || 1) * slide * DOOR_W * 0.98;
                d.plate.position.z = d.z + Math.sign(d.z) * (0.02 + 0.12 * slide);
              }
              rowsOut.push({ id: tr.id, label: tr.label, state: tr.state, kmh: Math.round(tr.speedMps * 3.6), platform: c.platform, locked: tr.platformLocked || Boolean(hold) || tr.dir > 0, doors: c.door > 0.5, inbound: tr.dir < 0 && tr.nextStationId === "union", onboard: tr.onboard, distM: tr.dir < 0 && tr.nextStationId === "union" ? Math.max(0, x - tr.dir * tr.lengthM / 2) : null });
            }
            for (let i = mi; i < markers.length; i++) markers[i].visible = false;
            if (now - lastUi > 200) {
              lastUi = now;
              const json = JSON.stringify([rowsOut, occ]);
              if (json !== lastJson.current) { lastJson.current = json; setRows(rowsOut); setOccupancy(occ); }
            }
          }
        }
        controls.update(); renderer.render(scene, camera);
      };
      raf = requestAnimationFrame(frame);
      cleanup = () => {
        cancelAnimationFrame(raf); ro.disconnect(); controls.dispose();
        scene.traverse((o) => { const m = o as Mesh; if (m.isMesh) m.geometry?.dispose(); });
        renderer.dispose(); pmrem.dispose(); renderer.domElement.remove();
      };
    })();
    return () => { disposed = true; cleanup(); };
  }, []);

  const assign = (trainId: string, platformId: string) => {
    const r = onCommand({ type: "platform", trainId, platformId });
    setMsg(r === "ok" ? `Platform ${platformId} assigned` : r);
  };

  return (
    <div className="roUnion">
      <div className="roBtns wrap" role="group" aria-label="Union Station camera">
        <button type="button" onClick={() => viewRef.current("overview")}>Overview</button>
        <button type="button" onClick={() => viewRef.current("platforms")}>Platforms</button>
        <button type="button" onClick={() => viewRef.current("throat")}>Throat</button>
        <button type="button" onClick={() => viewRef.current("level")}>Platform 1 level</button>
        <button type="button" onClick={() => viewRef.current("door")} title="Jump to an open door (when a train is boarding)">Open door</button>
        <span className="roMuted small">{playing ? `Running at ${speed}× — use 1× or 5× to watch movements naturally.` : "Paused — press play."}</span>
      </div>
      <div className="roUnionGrid">
        <div className="roInspectorView" aria-label="3D Union Station: drag to orbit, scroll to zoom">
          <div ref={host} className="roInspectorCanvas" />
          {status && <div className="roOverlay">{status}</div>}
        </div>
        <aside className="roUnionSide" aria-label="Union platform control">
          <h4>Platforms</h4>
          <ul className="roList small">{PLATFORM_IDS.map((p) => <li key={p}>Platform {p}: {occupancy[p] ?? <span className="roMuted">free</span>}</li>)}</ul>
          <h4>Trains near Union</h4>
          {rows.length === 0 && <p className="roMuted small">No train within range. Press play.</p>}
          {rows.map((r) => (
            <div key={r.id} className="roUnionTrain">
              <b>{r.label}</b> <span className="roMuted">{r.state.replace("_", " ")} · {r.kmh} km/h · {r.onboard} on board{r.distM !== null ? ` · ${(r.distM / 1000).toFixed(1)} km out` : ""}</span>
              <div className="small">Platform {r.platform ?? "?"} {r.doors ? "· doors open" : ""} {r.locked ? <span className="roMuted">· route set</span> : null}</div>
              {r.inbound && !r.locked && (
                <div className="roBtns" role="group" aria-label={`Re-assign platform for ${r.label}`}>
                  {PLATFORM_IDS.map((p) => <button key={p} type="button" aria-pressed={r.platform === p} onClick={() => assign(r.id, p)}>Platform {p}</button>)}
                </div>
              )}
            </div>
          ))}
          {msg && <p className="small" role="status">{msg}</p>}
          <p className="roMuted small">
            Switch platform before the route is set (about 450 m out). Placeholders: platforms, canopy and throat (UR-06, UR-09) and the door panels (UR-13); the rolling stock and track positioning are upstream RailwayAssets. Layout and times are assumed, not VIA&apos;s.
          </p>
        </aside>
      </div>
    </div>
  );
}

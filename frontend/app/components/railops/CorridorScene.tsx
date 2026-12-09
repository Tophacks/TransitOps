"use client";
// Brockville – Ottawa corridor in 3D. The whole line is built once and stays loaded, so every train in the engine is
// always drawn (vehicle detail drops with distance, a label keeps far trains visible). Train positions come from the
// RailOps engine every frame; nothing is simulated here.
//   - Track: every upstream corridor edge (stations, crossovers, single line), RailwayAssets corridor geometry.json.
//   - Stations: upstream station models placed with the upstream convention (corridor_demo/app.js).
//   - Which track a train uses at a two-track place is TransitOps's reading of the engine's platform choice, and its
//     sideways path between tracks is approximate (a smooth ramp, not the turnout geometry).
//   - Ground, fields and trees are ILLUSTRATIVE scenery generated from a fixed seed, not surveyed land cover.
import { useEffect, useRef, useState } from "react";
import type { Object3D, Mesh, Material, Sprite, Vector3 as V3 } from "three";
import type { RailOpsEngine, TrainSnapshot } from "../../../lib/railops/engine.ts";
import { getUpstreamBundle, glbUrl } from "../../../lib/railops/upstream/browserBundle.ts";
import { getCorridorData } from "../../../lib/railops/upstream/corridorBundle.ts";
import { buildCorridorNetwork, type CorridorCp } from "../../../lib/railops/scenarios/via-brockville-ottawa.ts";
import { forecastMeets } from "../../../lib/railops/scenarios/corridor-meets.ts";
import { fmtClock, type Meet } from "../../../lib/railops/meets.ts";

type Cp = CorridorCp & { origin: [number, number]; heading: number; lateral: number[]; frame_u0?: number;
  station?: { asset: string; glb: string; u: number; v: number; mirror: boolean } | null;
  platforms?: { id: string; kind: string; serves: number[]; u0: number; u1: number }[] };
interface Edge { kind: string; cp?: string; length: number; pts: number[] }
type CamMode = "overview" | "free" | "follow" | "cab" | "trackside";

const GAUGE = 1.435;
const TILE = 4000;                      // metres: track and tree meshes are split into tiles so off-screen tiles are culled
const CP_STATION: Record<string, string> = { BRK: "brockville", SF: "smiths-falls", FF: "fallowfield", OTT: "ottawa" };
const STATION_GLB: Record<string, string> = {
  SF: "/railwayassets/glb/stations/via-rail.smiths-falls-station-generic.lod1.glb",
  FF: "/railwayassets/glb/stations/via-rail.fallowfield-station-generic.lod1.glb",
  OTT: "/railwayassets/glb/stations/via-rail.ottawa-station-generic-rev2.lod1.glb",
};
const JUMPS: [string, string][] = [["BRK", "Brockville"], ["SF", "Smiths Falls"], ["L1", "Loop L1"], ["FF", "Fallowfield"], ["OTT", "Ottawa"]];

function mulberry32(seed: number) {
  return () => { seed |= 0; seed = (seed + 0x6d2b79f5) | 0; let t = Math.imul(seed ^ (seed >>> 15), 1 | seed); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}

export interface CorridorSceneProps { engine: RailOpsEngine | null; playing: boolean; speed: number; onStep?: (s: number) => void; onWatch?: () => void }
interface LiveMeet { a: string; b: string; blockId: string; clockS: number }
interface TrainRow { id: string; label: string; kmh: number; state: string; next: string | null; delayMin: number | null }

export default function CorridorScene({ engine, playing, speed, onStep, onWatch }: CorridorSceneProps) {
  const host = useRef<HTMLDivElement>(null);
  const engineRef = useRef(engine); engineRef.current = engine;
  const [status, setStatus] = useState("Building the corridor…");
  const [rows, setRows] = useState<TrainRow[]>([]);
  const [sel, setSel] = useState<string | null>(null);
  const [mode, setMode] = useState<CamMode>("overview");
  const [season, setSeason] = useState<"summer" | "winter">("winter");
  const [sun, setSun] = useState<"day" | "clock">("day");
  const [nowClock, setNowClock] = useState(0);
  const [crossing, setCrossing] = useState<string[]>([]);       // block ids where opposing trains are crossing now
  const [seen, setSeen] = useState<LiveMeet[]>([]);              // crossings seen in this run (live, any dispatcher input)
  const [skipping, setSkipping] = useState<string | null>(null);
  const meets = forecastMeets(engine?.scenario.id);
  const meetsRef = useRef<Meet[]>(meets); meetsRef.current = meets;
  const api = useRef<{ setMode: (m: CamMode, id?: string | null) => void; jump: (cp: string) => void; watch: (cp: string) => void; setSeason: (s: "summer" | "winter") => void; setSun: (s: "day" | "clock") => void } | null>(null);
  const selRef = useRef<string | null>(null);
  const lastJson = useRef("");

  useEffect(() => {
    let disposed = false;
    let cleanup = () => {};
    (async () => {
      const THREE = await import("three");
      const { OrbitControls } = await import("three/examples/jsm/controls/OrbitControls.js");
      const { GLTFLoader } = await import("three/examples/jsm/loaders/GLTFLoader.js");
      const el = host.current; if (!el || disposed) return;
      const data = getCorridorData();
      const g = data.geometry as unknown as { length_m: number; order: string[]; cps: Record<string, Cp>; main: number[]; edges: Record<string, Edge> };
      const { network, toLocal } = buildCorridorNetwork(data);
      const bundle = getUpstreamBundle();
      const W3 = (x: number, y: number, h = 0) => new THREE.Vector3(x, h, -y);

      // ---------- main line: upstream chainage <-> position, and RailOps chainage -> upstream chainage
      const nM = g.main.length / 2;
      const MX = new Float64Array(nM), MY = new Float64Array(nM), CUM = new Float64Array(nM);
      for (let i = 0; i < nM; i++) { MX[i] = g.main[2 * i]; MY[i] = g.main[2 * i + 1]; if (i) CUM[i] = CUM[i - 1] + Math.hypot(MX[i] - MX[i - 1], MY[i] - MY[i - 1]); }
      const LUP = CUM[nM - 1];
      const segAt = (s: number) => { let lo = 0, hi = nM - 2; while (lo < hi) { const m = (lo + hi + 1) >> 1; if (CUM[m] <= s) lo = m; else hi = m - 1; } return lo; };
      const mainAt = (s: number) => {
        const i = segAt(Math.min(Math.max(s, 0), LUP)), L = CUM[i + 1] - CUM[i] || 1;
        const tx = (MX[i + 1] - MX[i]) / L, ty = (MY[i + 1] - MY[i]) / L, f = s - CUM[i];   // extrapolates past either end
        return { x: MX[i] + tx * f, y: MY[i] + ty * f, tx, ty };
      };
      const STEP = 20, nU = Math.ceil(g.length_m / STEP) + 1;
      const LOC = new Float64Array(nU);
      for (let i = 0; i < nU; i++) LOC[i] = toLocal(Math.min(i * STEP, g.length_m));
      const toUp = (sLoc: number) => {
        let lo = 0, hi = nU - 2; while (lo < hi) { const m = (lo + hi + 1) >> 1; if (LOC[m] <= sLoc) lo = m; else hi = m - 1; }
        const d = LOC[lo + 1] - LOC[lo]; return (lo + (d > 1e-9 ? (sLoc - LOC[lo]) / d : 0)) * STEP;
      };

      // ---------- lateral profile of each track at each two-track place, measured from the upstream track edges
      interface Profile { s: number[]; lat: number[] }
      const profiles = new Map<string, { s0: number; s1: number; tracks: Map<number, Profile>; served: number[] }>();
      for (const key of g.order) {
        const cp = g.cps[key]; if (cp.tracks < 2) continue;
        const i0 = segAt(cp.s0 - 200), i1 = Math.min(nM - 2, segAt(cp.s0 + cp.length + 200));
        const tracks = new Map<number, Profile>();
        let lo = Infinity, hi = -Infinity;
        for (let k = 1; k <= cp.tracks; k++) {
          const samples: [number, number][] = [];
          for (const [name, e] of Object.entries(g.edges)) {
            if (e.kind !== "track" || !name.startsWith(`${key}.T${k}.`)) continue;
            for (let p = 0; p < e.pts.length; p += 2) {
              const px = e.pts[p], py = e.pts[p + 1];
              let best = Infinity, bs = 0, bl = 0;
              for (let i = i0; i <= i1; i++) {
                const L = CUM[i + 1] - CUM[i] || 1, tx = (MX[i + 1] - MX[i]) / L, ty = (MY[i + 1] - MY[i]) / L;
                const f = Math.min(Math.max((px - MX[i]) * tx + (py - MY[i]) * ty, 0), L);
                const qx = MX[i] + tx * f, qy = MY[i] + ty * f, d = Math.hypot(px - qx, py - qy);
                if (d < best) { best = d; bs = CUM[i] + f; bl = tx * (py - MY[i]) - ty * (px - MX[i]); }
              }
              samples.push([bs, bl]);
            }
          }
          if (!samples.length) continue;
          samples.sort((a, b) => a[0] - b[0]);
          const s: number[] = [], lat: number[] = [];
          for (const [a, b] of samples) { if (s.length && a - s[s.length - 1] < 0.5) continue; s.push(a); lat.push(b); }
          // ends: ease back onto the line the track branches from (approximate turnout: about 1 in 20)
          const end = cp.s0 + cp.length;
          if (Math.abs(lat[0]) > 0.3 && s[0] - cp.s0 > 5) { s.unshift(Math.max(cp.s0, s[0] - 20 * Math.abs(lat[0]))); lat.unshift(0); }
          const n = s.length - 1;
          if (Math.abs(lat[n]) > 0.3 && end - s[n] > 5) { s.push(Math.min(end, s[n] + 20 * Math.abs(lat[n]))); lat.push(0); }
          tracks.set(k, { s, lat }); lo = Math.min(lo, s[0]); hi = Math.max(hi, s[s.length - 1]);
        }
        const served = [...new Set((cp.platforms ?? []).flatMap((p) => p.serves))].sort((a, b) => a - b);
        profiles.set(key, { s0: lo, s1: hi, tracks, served: served.length ? served : Array.from({ length: cp.tracks }, (_, i) => i + 1) });
      }
      const latOf = (p: Profile, s: number) => {
        if (s <= p.s[0]) return p.lat[0];
        const n = p.s.length - 1; if (s >= p.s[n]) return p.lat[n];
        let lo = 0, hi = n - 1; while (lo < hi) { const m = (lo + hi + 1) >> 1; if (p.s[m] <= s) lo = m; else hi = m - 1; }
        const f = (s - p.s[lo]) / (p.s[lo + 1] - p.s[lo]); return p.lat[lo] + f * (p.lat[lo + 1] - p.lat[lo]);
      };
      /** Position on the track a train uses (track numbers per two-track place; others: the line itself). */
      const posAt = (sUp: number, onTrack?: Map<string, number>) => {
        const m = mainAt(sUp);
        if (onTrack) for (const [key, k] of onTrack) {
          const pr = profiles.get(key); if (!pr || sUp < pr.s0 || sUp > pr.s1) continue;
          const tp = pr.tracks.get(k); if (!tp) continue;
          const l = latOf(tp, sUp); return { x: m.x - m.ty * l, y: m.y + m.tx * l };
        }
        return { x: m.x, y: m.y };
      };

      // ---------- renderer, sky, light
      const renderer = new THREE.WebGLRenderer({ antialias: true, logarithmicDepthBuffer: true });
      renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
      renderer.toneMapping = THREE.AgXToneMapping;
      renderer.shadowMap.enabled = true; renderer.shadowMap.type = THREE.PCFSoftShadowMap;
      el.appendChild(renderer.domElement);
      const scene = new THREE.Scene();
      const fog = new THREE.Fog(0xc9d6e2, 2000, 30000); scene.fog = fog;
      const camera = new THREE.PerspectiveCamera(45, 1, 0.3, 400000);
      const controls = new OrbitControls(camera, renderer.domElement);
      controls.enableDamping = true; controls.maxPolarAngle = Math.PI * 0.495; controls.zoomToCursor = true;
      controls.minDistance = 3; controls.maxDistance = 160000;

      const skyGeo = new THREE.SphereGeometry(250000, 32, 16);
      const skyCol = new Float32Array(skyGeo.attributes.position.count * 3);
      skyGeo.setAttribute("color", new THREE.BufferAttribute(skyCol, 3));
      const sky = new THREE.Mesh(skyGeo, new THREE.MeshBasicMaterial({ vertexColors: true, side: THREE.BackSide, fog: false, depthWrite: false }));
      sky.renderOrder = -1; scene.add(sky);
      const paintSky = (zenith: import("three").Color, horizon: import("three").Color) => {
        const pos = skyGeo.attributes.position, c = new THREE.Color();
        for (let i = 0; i < pos.count; i++) { const h = Math.max(0, pos.getY(i) / 250000); c.copy(horizon).lerp(zenith, Math.pow(h, 0.5)); skyCol.set([c.r, c.g, c.b], i * 3); }
        skyGeo.attributes.color.needsUpdate = true;
      };
      const sunLight = new THREE.DirectionalLight(0xfff2e0, 2.4); sunLight.castShadow = true; sunLight.shadow.mapSize.set(2048, 2048);
      sunLight.shadow.bias = -0.0004; sunLight.shadow.normalBias = 0.05;
      const hemi = new THREE.HemisphereLight(0xcfe0f0, 0x4d5040, 1.0);
      scene.add(sunLight, sunLight.target, hemi);
      let sunDir = new THREE.Vector3(0.5, 0.55, 0.4).normalize();
      /** Sun direction for Ottawa (45.3 N) in early December: solar declination -22.7 deg; hour angle from the clock (solar noon about 11:57 EST). */
      const sunFromClock = (clockS: number) => {
        const lat = (45.3 * Math.PI) / 180, dec = (-22.7 * Math.PI) / 180, H = (((clockS / 3600) % 24) - 11.95) * 15 * Math.PI / 180;
        const el2 = Math.asin(Math.sin(lat) * Math.sin(dec) + Math.cos(lat) * Math.cos(dec) * Math.cos(H));
        const az = Math.atan2(Math.sin(H), Math.cos(H) * Math.sin(lat) - Math.tan(dec) * Math.cos(lat)) + Math.PI;  // from north, clockwise
        return { el: el2, az };
      };
      let sunMode: "day" | "clock" = "day", lastSunKey = "";
      const applySun = (el2: number, az: number) => {
        const key = `${el2.toFixed(3)}|${az.toFixed(2)}`; if (key === lastSunKey) return; lastSunKey = key;
        sunDir = new THREE.Vector3(Math.sin(az) * Math.cos(el2), Math.sin(el2), -Math.cos(az) * Math.cos(el2));   // x east, z south
        const day = THREE.MathUtils.smoothstep(el2, -0.12, 0.15), low = 1 - THREE.MathUtils.smoothstep(el2, 0.02, 0.35);
        sunLight.intensity = 2.6 * THREE.MathUtils.smoothstep(el2, -0.02, 0.12);
        sunLight.color.setRGB(1, 0.93 - 0.25 * low, 0.85 - 0.4 * low);
        hemi.intensity = 0.12 + 0.95 * day;
        const zen = new THREE.Color(0x070d1c).lerp(new THREE.Color(0x3f78b8), day);
        const hor = new THREE.Color(0x141b2c).lerp(new THREE.Color(0xc9d6e2), day).lerp(new THREE.Color(0xe8b48a), 0.45 * low * day);
        paintSky(zen, hor); fog.color.copy(hor);
        renderer.toneMappingExposure = 0.55 + 0.45 * day;
      };
      applySun(0.42, (200 * Math.PI) / 180);

      // ---------- ground: one large plane with an illustrative field patchwork (not land-cover data)
      let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
      for (let i = 0; i < nM; i++) { minX = Math.min(minX, MX[i]); maxX = Math.max(maxX, MX[i]); minY = Math.min(minY, MY[i]); maxY = Math.max(maxY, MY[i]); }
      const cx = (minX + maxX) / 2, cy = (minY + maxY) / 2, PAD = 160000;
      const fieldTex = (winter: boolean) => {
        const N = 1024, cv = document.createElement("canvas"); cv.width = cv.height = N;
        const c = cv.getContext("2d")!, r = mulberry32(winter ? 11 : 7);
        const summer = ["#6f8a46", "#7f9650", "#93a35a", "#b3a866", "#6a7f3f", "#a09a58", "#82904c", "#5f7a3c", "#c0b277"];
        const snow = ["#e9eef2", "#e2e8ed", "#dde4ea", "#eef2f5", "#d6dee5", "#e6ebef"];
        const pal = winter ? snow : summer;
        c.fillStyle = pal[0]; c.fillRect(0, 0, N, N);
        for (let i = 0; i < 70; i++) {
          c.save(); c.translate(r() * N, r() * N); c.rotate((r() - 0.5) * 0.5);
          const w = 80 + r() * 260, h = 60 + r() * 200;
          for (const dx of [-N, 0, N]) for (const dy of [-N, 0, N]) { c.fillStyle = pal[Math.floor(r() * pal.length)]; c.fillRect(dx - w / 2, dy - h / 2, w, h); }
          c.restore();
        }
        c.globalAlpha = winter ? 0.08 : 0.12;
        for (let i = 0; i < 9000; i++) { c.fillStyle = r() < 0.5 ? "#000" : "#fff"; c.fillRect(r() * N, r() * N, 2, 2); }
        const t = new THREE.CanvasTexture(cv); t.colorSpace = THREE.SRGBColorSpace; t.wrapS = t.wrapT = THREE.RepeatWrapping;
        t.anisotropy = renderer.capabilities.getMaxAnisotropy(); return t;
      };
      const texSummer = fieldTex(false), texWinter = fieldTex(true);
      const GW = maxX - minX + 2 * PAD, GH = maxY - minY + 2 * PAD;
      texSummer.repeat.set(GW / 1800, GH / 1800); texWinter.repeat.copy(texSummer.repeat);
      const groundMat = new THREE.MeshStandardMaterial({ map: texWinter, roughness: 1 });
      const groundGeo = new THREE.PlaneGeometry(GW, GH, 220, 220);
      { const pos = groundGeo.attributes.position, gc = new Float32Array(pos.count * 3);
        for (let i = 0; i < pos.count; i++) { const x = pos.getX(i), y = pos.getY(i);
          const n = 0.5 + 0.25 * Math.sin(x / 5300 + 1.7 * Math.sin(y / 9100)) + 0.25 * Math.sin(y / 3900 + 1.3 * Math.sin(x / 7700));
          const v = 0.8 + 0.2 * n; gc.set([v, v * (0.98 + 0.03 * n), v * (0.97 + 0.02 * n)], i * 3); }
        groundGeo.setAttribute("color", new THREE.BufferAttribute(gc, 3)); groundMat.vertexColors = true; }
      const ground = new THREE.Mesh(groundGeo, groundMat);
      ground.rotation.x = -Math.PI / 2; ground.position.copy(W3(cx, cy, -0.75)); ground.receiveShadow = true; scene.add(ground);

      // ---------- track: every upstream edge swept as ballast + sleepers (texture) + two rails, split into tiles
      const tieTex = (() => {
        const cv = document.createElement("canvas"); cv.width = 64; cv.height = 64; const c = cv.getContext("2d")!; const r = mulberry32(3);
        c.fillStyle = "#615c55"; c.fillRect(0, 0, 64, 64);
        for (let i = 0; i < 500; i++) { c.fillStyle = `rgba(${r() < 0.5 ? "30,30,30" : "210,205,195"},0.25)`; c.fillRect(r() * 64, r() * 64, 2, 2); }
        c.fillStyle = "#3b332c"; c.fillRect(0, 22, 64, 20);   // one sleeper every 0.61 m, 2.6 m long (texture spans the ballast top)
        const t = new THREE.CanvasTexture(cv); t.colorSpace = THREE.SRGBColorSpace; t.wrapS = t.wrapT = THREE.RepeatWrapping; t.anisotropy = 8; return t;
      })();
      const ballastTopMat = new THREE.MeshStandardMaterial({ map: tieTex, roughness: 1 });
      const ballastMat = new THREE.MeshStandardMaterial({ color: 0x56524c, roughness: 1 });
      const railMat = new THREE.MeshStandardMaterial({ color: 0x7c6a5c, metalness: 0.7, roughness: 0.45 });
      type Buf = { pos: number[]; uv: number[]; idx: number[] };
      const tiles = new Map<string, { top: Buf; side: Buf; rail: Buf; ox: number; oy: number }>();
      const tileOf = (x: number, y: number) => {
        const k = `${Math.floor(x / TILE)},${Math.floor(y / TILE)}`;
        let t = tiles.get(k); if (!t) { t = { top: { pos: [], uv: [], idx: [] }, side: { pos: [], uv: [], idx: [] }, rail: { pos: [], uv: [], idx: [] }, ox: (Math.floor(x / TILE) + 0.5) * TILE, oy: (Math.floor(y / TILE) + 0.5) * TILE }; tiles.set(k, t); }
        return t;
      };
      const sweep = (b: Buf, ox: number, oy: number, P: { x: number; y: number; nx: number; ny: number; d: number }[], section: [number, number][], uvScale: number) => {
        const base = b.pos.length / 3, m = section.length;
        for (const p of P) section.forEach(([l, h], j) => { b.pos.push(p.x + p.nx * l - ox, h, -(p.y + p.ny * l - oy)); b.uv.push(j / (m - 1), p.d / uvScale); });
        for (let i = 0; i < P.length - 1; i++) for (let j = 0; j < m - 1; j++) { const a = base + i * m + j, bb = a + 1, c = a + m, d = c + 1; b.idx.push(a, bb, c, bb, d, c); }
      };
      for (const e of Object.values(g.edges)) {
        // resample to <= 6 m and split where the tile changes (a few shared points keep tiles seamless)
        const pts: { x: number; y: number; d: number }[] = [];
        let d = 0;
        for (let i = 0; i + 3 < e.pts.length; i += 2) {
          const ax = e.pts[i], ay = e.pts[i + 1], bx = e.pts[i + 2], by = e.pts[i + 3], L = Math.hypot(bx - ax, by - ay), n = Math.max(1, Math.ceil(L / 6));
          for (let k = i === 0 ? 0 : 1; k <= n; k++) pts.push({ x: ax + ((bx - ax) * k) / n, y: ay + ((by - ay) * k) / n, d: d + (L * k) / n });
          d += L;
        }
        if (pts.length < 2) continue;
        const P = pts.map((p, i) => { const a = pts[Math.max(0, i - 1)], b = pts[Math.min(pts.length - 1, i + 1)], L = Math.hypot(b.x - a.x, b.y - a.y) || 1; return { ...p, nx: -(b.y - a.y) / L, ny: (b.x - a.x) / L }; });
        let start = 0;
        const flush = (endIdx: number) => {
          const run = P.slice(start, endIdx + 1); if (run.length < 2) return;
          const mid = run[run.length >> 1], t = tileOf(mid.x, mid.y);
          sweep(t.top, t.ox, t.oy, run, [[1.3, -0.2], [-1.3, -0.2]], 0.61 * 64 / 64 * 1);
          sweep(t.side, t.ox, t.oy, run, [[3.3, -0.75], [1.3, -0.2]], 4);
          sweep(t.side, t.ox, t.oy, run, [[-1.3, -0.2], [-3.3, -0.75]], 4);
          for (const sg of [1, -1]) { const c = sg * (GAUGE / 2 + 0.035); sweep(t.rail, t.ox, t.oy, run, [[c + 0.036, -0.17], [c + 0.036, 0], [c - 0.036, 0], [c - 0.036, -0.17]], 10); }
          start = endIdx;
        };
        let curT = `${Math.floor(P[0].x / TILE)},${Math.floor(P[0].y / TILE)}`;
        for (let i = 1; i < P.length; i++) { const k = `${Math.floor(P[i].x / TILE)},${Math.floor(P[i].y / TILE)}`; if (k !== curT) { flush(i); curT = k; } }
        flush(P.length - 1);
      }
      const trackGroup = new THREE.Group(); scene.add(trackGroup);
      for (const t of tiles.values()) {
        for (const [b, mat] of [[t.top, ballastTopMat], [t.side, ballastMat], [t.rail, railMat]] as [Buf, Material][]) {
          if (!b.idx.length) continue;
          const geo = new THREE.BufferGeometry();
          geo.setAttribute("position", new THREE.Float32BufferAttribute(b.pos, 3)); geo.setAttribute("uv", new THREE.Float32BufferAttribute(b.uv, 2));
          geo.setIndex(b.idx); geo.computeVertexNormals(); geo.computeBoundingSphere();
          const mesh = new THREE.Mesh(geo, mat); mesh.position.copy(W3(t.ox, t.oy)); mesh.receiveShadow = true; trackGroup.add(mesh);
        }
      }

      const { Line2 } = await import("three/examples/jsm/lines/Line2.js");
      const { LineGeometry } = await import("three/examples/jsm/lines/LineGeometry.js");
      const { LineMaterial } = await import("three/examples/jsm/lines/LineMaterial.js");
      const routeMat = new LineMaterial({ color: 0x1f3d57, linewidth: 3, depthTest: false, transparent: true, opacity: 0.9 });
      const routeGeo = new LineGeometry();
      { const arr: number[] = []; for (let i = 0; i < nM; i += 3) arr.push(MX[i] - cx, 0.5, -(MY[i] - cy)); arr.push(MX[nM - 1] - cx, 0.5, -(MY[nM - 1] - cy)); routeGeo.setPositions(arr); }
      const route = new Line2(routeGeo, routeMat); route.position.copy(W3(cx, cy)); route.renderOrder = 5; route.frustumCulled = false; scene.add(route);

      // ---------- trees: seeded, instanced per tile; kept clear of the track and thinned in towns (illustrative)
      const rnd = mulberry32(20261209);
      const clearOf = (x: number, y: number) => {   // distance to the main line (approximate: nearest main vertex)
        let best = Infinity; const i0 = 0;
        for (let i = i0; i < nM; i += 4) { const d = (MX[i] - x) ** 2 + (MY[i] - y) ** 2; if (d < best) best = d; }
        return Math.sqrt(best);
      };
      const towns = [["OTT", 2600], ["SF", 1600], ["BRK", 1500], ["FF", 600]].map(([k, r]) => ({ x: g.cps[k as string].origin[0], y: g.cps[k as string].origin[1], r: r as number }));
      const inTown = (x: number, y: number) => towns.some((t) => (x - t.x) ** 2 + (y - t.y) ** 2 < t.r * t.r);
      const yardClear = (x: number, y: number) => {   // stations and sidings: keep 30 m beyond the outermost track
        for (const key of g.order) { const cp = g.cps[key]; if (cp.tracks < 2) continue;
          const m = Math.max(...cp.lateral.map(Math.abs)) + 30, o = cp.origin, h = cp.heading;
          const u = (x - o[0]) * Math.cos(h) + (y - o[1]) * Math.sin(h), v = -(x - o[0]) * Math.sin(h) + (y - o[1]) * Math.cos(h);
          if (u > -cp.length - 200 && u < cp.length + 1400 && Math.abs(v) < m + 20) return false; }
        return true;
      };
      type TreeP = { x: number; y: number; h: number; kind: 0 | 1; tint: number };
      const trees: TreeP[] = [];
      const wood = (s: number) => 0.5 + 0.5 * Math.sin(s / 1900 + 1.3) * Math.sin(s / 670 + 0.4) + 0.25 * Math.sin(s / 260);
      for (let s = 0; s < LUP; s += 3.5) {             // along the line: hedgerows and woods, 14-260 m out
        const dens = Math.max(0, Math.min(1, wood(s)));
        if (rnd() > dens * 0.85) continue;
        const m = mainAt(s), side = rnd() < 0.5 ? -1 : 1, off = side * (18 + Math.pow(rnd(), 1.7) * 250);
        const x = m.x - m.ty * off, y = m.y + m.tx * off;
        if (inTown(x, y) && rnd() < 0.85) continue;
        if (!yardClear(x, y)) continue;
        trees.push({ x, y, h: 7 + rnd() * 13, kind: rnd() < 0.55 ? 0 : 1, tint: rnd() });
      }
      for (let s = 0; s < LUP; s += 450) {             // woodlots further out, so the overview is not a bare strip
        for (let c = 0; c < 4; c++) {
          if (rnd() < 0.45) continue;
          const m = mainAt(s + rnd() * 450), side = rnd() < 0.5 ? -1 : 1, off = side * (300 + rnd() * 2600);
          const ox = m.x - m.ty * off, oy = m.y + m.tx * off, R = 60 + rnd() * 220, n = Math.floor(30 + rnd() * 160);
          if (inTown(ox, oy)) continue;
          for (let i = 0; i < n; i++) {
            const a = rnd() * Math.PI * 2, r = R * Math.sqrt(rnd()), x = ox + Math.cos(a) * r, y = oy + Math.sin(a) * r;
            if (clearOf(x, y) < 40) continue;
            trees.push({ x, y, h: 8 + rnd() * 14, kind: rnd() < 0.6 ? 0 : 1, tint: rnd() });
          }
        }
      }
      const coneGeo = new THREE.ConeGeometry(0.32, 1, 7); coneGeo.translate(0, 0.62, 0);     // unit tree: crown from 0.12 h to 1.12 h
      const trunkGeo = new THREE.CylinderGeometry(0.035, 0.05, 0.3, 5); trunkGeo.translate(0, 0.15, 0);
      const blobGeo = new THREE.IcosahedronGeometry(0.36, 1); blobGeo.scale(1, 0.9, 1); blobGeo.translate(0, 0.66, 0);
      const coniferMat = new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.95 });
      const leafMat = new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.95 });
      const bareMat = new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 1, transparent: true, opacity: 0.42, depthWrite: false });
      const trunkMat = new THREE.MeshStandardMaterial({ color: 0x4a3a2c, roughness: 1 });
      const byTile = new Map<string, TreeP[]>();
      for (const t of trees) { const k = `${Math.floor(t.x / TILE)},${Math.floor(t.y / TILE)}`; (byTile.get(k) ?? byTile.set(k, []).get(k)!).push(t); }
      const leafMeshes: { mesh: import("three").InstancedMesh; tints: number[] }[] = [];
      const mtx = new THREE.Matrix4(), q = new THREE.Quaternion(), up = new THREE.Vector3(0, 1, 0), sc = new THREE.Vector3(), col = new THREE.Color();
      for (const [k, list] of byTile) {
        const [tx, ty] = k.split(",").map(Number), ox = (tx + 0.5) * TILE, oy = (ty + 0.5) * TILE;
        const tileGroup = new THREE.Group(); tileGroup.position.copy(W3(ox, oy)); scene.add(tileGroup);
        const con = list.filter((t) => t.kind === 0), dec = list.filter((t) => t.kind === 1);
        const make = (geo: import("three").BufferGeometry, mat: Material, arr: TreeP[], w: number, shadow: boolean) => {
          const im = new THREE.InstancedMesh(geo, mat, arr.length);
          arr.forEach((t, i) => { im.setMatrixAt(i, mtx.compose(new THREE.Vector3(t.x - ox, -0.75, -(t.y - oy)), q.setFromAxisAngle(up, t.tint * 6.28), sc.set(t.h * w, t.h, t.h * w))); });
          im.castShadow = shadow; im.receiveShadow = true; im.computeBoundingSphere(); tileGroup.add(im); return im;
        };
        if (con.length) {
          const im = make(coneGeo, coniferMat, con, 1, true);
          con.forEach((t, i) => im.setColorAt(i, col.setHSL(0.30 + 0.05 * t.tint, 0.38, 0.17 + 0.08 * t.tint)));
          make(trunkGeo, trunkMat, con, 1, false);
        }
        if (dec.length) {
          const im = make(blobGeo, leafMat, dec, 1, true);
          leafMeshes.push({ mesh: im, tints: dec.map((t) => t.tint) });
          make(trunkGeo, trunkMat, dec, 1.4, true);
        }
      }
      const paintLeaves = (winter: boolean) => {
        for (const { mesh, tints } of leafMeshes) {
          mesh.material = winter ? bareMat : leafMat;
          tints.forEach((t, i) => mesh.setColorAt(i, winter ? col.setHSL(0.06, 0.16, 0.16 + 0.07 * t) : col.setHSL(0.2 + 0.08 * t, 0.42, 0.24 + 0.1 * t)));
          if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
        }
      };
      const applySeason = (s: "summer" | "winter") => { groundMat.map = s === "winter" ? texWinter : texSummer; groundMat.needsUpdate = true; paintLeaves(s === "winter"); };
      applySeason("winter");

      // ---------- labels (always on top, constant screen size: a far train never disappears)
      const makeLabel = (text: string, bg: string, fg: string) => {
        const cv = document.createElement("canvas"); cv.width = 768; cv.height = 96;
        const tex = new THREE.CanvasTexture(cv); tex.colorSpace = THREE.SRGBColorSpace;
        const sp = new THREE.Sprite(new THREE.SpriteMaterial({ map: tex, depthTest: false, sizeAttenuation: false, transparent: true }));
        sp.renderOrder = 10; sp.center.set(0.5, 0);
        const draw = (t: string, b: string, f: string) => {
          const c = cv.getContext("2d")!; c.clearRect(0, 0, 768, 96); c.font = "bold 40px system-ui, sans-serif";
          const w = Math.min(756, c.measureText(t).width + 36);
          c.fillStyle = b; c.beginPath(); c.roundRect((768 - w) / 2, 6, w, 62, 14); c.fill();
          c.beginPath(); c.moveTo(374, 68); c.lineTo(394, 68); c.lineTo(384, 90); c.fill();
          c.fillStyle = f; c.textAlign = "center"; c.textBaseline = "middle"; c.fillText(t, 384, 38, 740); tex.needsUpdate = true;
        };
        draw(text, bg, fg); return { sp, draw };
      };
      const labelScale = (sp: Sprite, k: number) => sp.scale.set(0.3 * k, 0.0375 * k, 1);
      const cpLabels = new Map<string, { draw: (t: string, b: string, f: string) => void; base: string; text: string; sp: Sprite }>();
      const ringMat = new THREE.MeshBasicMaterial({ color: 0xff8a5c, transparent: true, opacity: 0.0, depthWrite: false, side: THREE.DoubleSide });
      const rings = new Map<string, Mesh>();
      for (const key of g.order) {
        const cp = g.cps[key]; if (cp.tracks < 2) continue;
        { // ground ring around the passing place: lights up while two opposing trains are in it
          const half = cp.length / 2 + 40, w = Math.max(...cp.lateral.map(Math.abs)) / 2 + 30;
          const ring = new THREE.Mesh(new THREE.RingGeometry(1, 1.06, 64), ringMat.clone()); ring.rotation.x = -Math.PI / 2;
          ring.scale.set(half, w, 1); const mid = posAt(cp.s0 + cp.length / 2);
          const grp = new THREE.Group(); grp.add(ring); grp.position.copy(W3(mid.x, mid.y, 0.4)); grp.rotation.y = cp.heading; scene.add(grp);
          rings.set(key, ring);
        }
        const base = (cp.name ?? key).replace(/\s*\(.*$/, "");
        const made = makeLabel(base, CP_STATION[key] ? "#12202bdd" : "#2b3440bb", "#e8f1f7"); cpLabels.set(key, { draw: made.draw, base, text: base, sp: made.sp });
        const { sp } = made;
        const c = posAt(cp.s0 + cp.length / 2); sp.position.copy(W3(c.x, c.y, 40)); labelScale(sp, CP_STATION[key] ? 0.8 : 0.6); scene.add(sp);
      }

      // ---------- station models (upstream placement) and placeholder platforms where there is no model
      const loader = new GLTFLoader();
      await Promise.all(Object.entries(STATION_GLB).map(async ([key, url]) => {
        const cp = g.cps[key], st = cp.station; if (!st) return;
        try {
          const src = (await loader.loadAsync(url)).scene;
          const outer = new THREE.Group(), c = Math.cos(cp.heading), s = Math.sin(cp.heading);
          outer.position.copy(W3(cp.origin[0] + c * st.u, cp.origin[1] + s * st.u)); outer.rotation.y = cp.heading;
          const inner = new THREE.Group(); inner.position.set(0, 0, -st.v); if (st.mirror) inner.scale.z = -1;
          // the model's own site plate (station_ground) is hidden: it sits at the scene ground level and would z-fight with it
          src.traverse((o) => { const m = o as Mesh; if (m.isMesh) { m.castShadow = true; m.receiveShadow = true; } if (o.name === "station_ground") o.visible = false; });
          inner.add(src); outer.add(inner); scene.add(outer);
        } catch { /* a missing station model leaves the track and trains intact */ }
      }));
      if (disposed) return;
      { // Brockville: no upstream station model; low platforms (assumed) beside the served tracks
        const platMat = new THREE.MeshStandardMaterial({ color: 0x9a9da0, roughness: 0.95 });
        for (const key of g.order) {
          const cp = g.cps[key]; if (STATION_GLB[key] || !cp.platforms?.length) continue;
          for (const p of cp.platforms) {
            const lats = p.serves.map((k) => cp.lateral[k - 1]);
            const v = p.kind === "island" ? (lats[0] + lats[lats.length - 1]) / 2 : lats[0] + (lats[0] >= Math.max(...cp.lateral) ? 3.5 : -3.5);
            const w = p.kind === "island" ? Math.max(3, Math.abs(lats[0] - lats[lats.length - 1]) - 3.5) : 3;
            const u = (p.u0 + p.u1) / 2, c = Math.cos(cp.heading), s = Math.sin(cp.heading);
            const box = new THREE.Mesh(new THREE.BoxGeometry(p.u1 - p.u0, 0.95, w), platMat);
            box.position.copy(W3(cp.origin[0] + c * u - s * v, cp.origin[1] + s * u + c * v, -0.27)); box.rotation.y = cp.heading;
            box.receiveShadow = true; box.castShadow = true; scene.add(box);
          }
        }
      }

      // ---------- rolling stock prototypes: lod1 near, lod2 mid, a box beyond (THREE.LOD)
      const cons = bundle.consist;
      const specs = [...new Set(cons.vehicles.map((v) => v.spec))];
      const protos: Record<string, Object3D[]> = {};
      try { await Promise.all(specs.map(async (id) => { protos[id] = await Promise.all(([1, 2] as const).map(async (l) => (await loader.loadAsync(glbUrl(id, l))).scene)); })); }
      catch (e) { setStatus(`Could not load rolling stock: ${e instanceof Error ? e.message : e}`); return; }
      if (disposed) return;
      { const roleMaterials = new Map<string, Set<Material>>();
        for (const arr of Object.values(protos)) for (const o of arr) o.traverse((n) => { const m = n as Mesh; if (m.isMesh) { m.castShadow = true; for (const mm of Array.isArray(m.material) ? m.material : [m.material]) { if (!roleMaterials.has(mm.name)) roleMaterials.set(mm.name, new Set()); roleMaterials.get(mm.name)!.add(mm); } } });
        const liv = bundle.liveries["via-rail-venture-2022-inspired"], fin = bundle.finishes;
        for (const [role, mats] of roleMaterials) {
          const f = fin.finishes[liv?.roles?.[role] || fin.default_role_finish[role]]; if (!f) continue;
          for (const m of mats) { const mm = m as import("three").MeshPhysicalMaterial; mm.color = new THREE.Color().setRGB(f.color[0], f.color[1], f.color[2], THREE.LinearSRGBColorSpace); mm.metalness = f.metallic ?? 0; mm.roughness = f.roughness ?? 0.5; if ("clearcoat" in mm) { mm.clearcoat = f.coat ?? 0; mm.clearcoatRoughness = f.coat_roughness ?? 0.1; } mm.needsUpdate = true; }
        }
      }
      const proxyMat = new THREE.MeshStandardMaterial({ color: 0xb9bec3, roughness: 0.5, metalness: 0.3 });
      const proxyGeo = (len: number) => { const b = new THREE.BoxGeometry(len, 3.6, 3.1); b.translate(0, 2.4, 0); return b; };
      const lengths: Record<string, number> = {};
      for (const id of specs) { const box = new THREE.Box3().setFromObject(protos[id][0]); lengths[id] = box.max.x - box.min.x; }
      const proxies: Record<string, import("three").BufferGeometry> = Object.fromEntries(specs.map((id) => [id, proxyGeo(lengths[id] || 25)]));
      setStatus("");

      interface Consist {
        id: string; group: import("three").Group; prevNose: number | null; onTrack: Map<string, number>;
        veh: { v: (typeof cons.vehicles)[number]; lod: import("three").LOD; tc: number }[];
        wheels: { node: Object3D; r: number; rev: boolean }[];
        label: ReturnType<typeof makeLabel>; labelText: string; centre: V3; heading: number;
      }
      const consists = new Map<string, Consist>();
      const makeConsist = (tr: TrainSnapshot): Consist => {
        const group = new THREE.Group(); scene.add(group);
        const label = makeLabel(tr.label, "#0d1b26dd", "#f6d24a"); labelScale(label.sp, 0.7); scene.add(label.sp);
        const c: Consist = { id: tr.id, group, prevNose: null, onTrack: new Map(), veh: [], wheels: [], label, labelText: "", centre: new THREE.Vector3(), heading: 0 };
        for (const v of cons.vehicles) {
          const md = bundle.metadata[v.spec];
          const sk = Object.fromEntries((md.sockets as { id: string; position: number[] }[]).map((k) => [k.id, k.position]));
          const r = (md.components as { kind: string; rolling_radius: number }[]).find((k) => k.kind === "wheelset_pivot")!.rolling_radius;
          const lod = new THREE.LOD();
          const near = protos[v.spec][0].clone(true);
          near.traverse((o) => { if (/_axle\d$/.test(o.name)) c.wheels.push({ node: o, r, rev: v.reversed }); });
          lod.addLevel(near, 0); lod.addLevel(protos[v.spec][1].clone(true), 220);
          const box = new THREE.Mesh(proxies[v.spec], proxyMat); box.castShadow = true; lod.addLevel(box, 900);
          group.add(lod);
          c.veh.push({ v, lod, tc: sk.bogie_A_pivot[0] - sk.bogie_B_pivot[0] });
        }
        consists.set(tr.id, c); return c;
      };

      // ---------- camera modes
      let camMode: CamMode = "overview", followId: string | null = null;
      let fly: { t0: number; dur: number; p0: V3; t0v: V3; goal: () => { p: V3; t: V3 } } | null = null;
      const lastFollow = new THREE.Vector3(); let haveLastFollow = false;
      let trackside: { x: number; y: number; sUp: number } | null = null;
      const overviewGoal = () => {
        const span = Math.max(maxX - minX, maxY - minY);
        return { p: W3(cx - span * 0.35, cy - span * 0.62, span * 0.62), t: W3(cx, cy, 0) };
      };
      const startFly = (goal: () => { p: V3; t: V3 }, dur = 1.6) => { fly = { t0: performance.now(), dur: dur * 1000, p0: camera.position.clone(), t0v: controls.target.clone(), goal }; };
      const stationGoal = (key: string) => {
        const cp = g.cps[key], u = cp.station ? cp.station.u : cp.length / 2, c = Math.cos(cp.heading), s = Math.sin(cp.heading);
        const lat = cp.station ? cp.station.v : 0;
        const tx = cp.origin[0] + c * u - s * lat, ty = cp.origin[1] + s * u + c * lat;
        const dist = key === "OTT" ? 420 : 260;
        return { p: W3(tx - c * dist * 0.6 - s * dist * 0.7, ty - s * dist * 0.6 + c * dist * 0.7, dist * 0.45), t: W3(tx, ty, 0) };
      };
      api.current = {
        setMode: (m, id) => {
          camMode = m; if (id !== undefined) followId = id;
          controls.enabled = m !== "cab" && m !== "trackside";
          haveLastFollow = false; trackside = null;
          if (m === "overview") { startFly(overviewGoal, 2.2); camMode = "free"; }
          if (m === "follow") {
            const c = followId ? consists.get(followId) : null;
            if (c) { const back = c.heading + Math.PI; startFly(() => ({ p: c.centre.clone().add(new THREE.Vector3(Math.cos(back) * 110 + Math.sin(back) * 60, 45, -(Math.sin(back) * 110 - Math.cos(back) * 60))), t: c.centre.clone() }), 2); }
          }
        },
        jump: (key) => { camMode = "free"; controls.enabled = true; startFly(() => stationGoal(key), 2.2); },
        watch: (key) => {   // high enough to see both tracks of the passing place and the trains approaching it
          camMode = "free"; controls.enabled = true;
          const cp = g.cps[key], mid = posAt(cp.s0 + cp.length / 2), c = Math.cos(cp.heading), sn = Math.sin(cp.heading);
          const tx = mid.x - sn * (cp.lateral.reduce((x, y) => x + y, 0) / cp.lateral.length), ty = mid.y + c * (cp.lateral.reduce((x, y) => x + y, 0) / cp.lateral.length);
          const dist = Math.max(260, cp.length * 0.5);   // close enough to tell the two tracks apart
          startFly(() => ({ p: W3(tx - sn * dist * 0.6 - c * dist * 0.35, ty + c * dist * 0.6 - sn * dist * 0.35, dist * 0.75), t: W3(tx, ty, 0) }), 2.2);
        },
        setSeason: (s) => applySeason(s),
        setSun: (s) => { sunMode = s; if (s === "day") applySun(0.42, (200 * Math.PI) / 180); },
      };
      { const o = overviewGoal(); camera.position.copy(o.p); controls.target.copy(o.t); }

      const resize = () => { const w = el.clientWidth, h = el.clientHeight; if (!w || !h) return; renderer.setSize(w, h); camera.aspect = w / h; camera.updateProjectionMatrix(); };
      const ro = new ResizeObserver(resize); ro.observe(el); resize();

      let lastEngine: RailOpsEngine | null = null, lastUi = 0, raf = 0;
      const pairSign = new Map<string, number>(), liveMeets: LiveMeet[] = [];
      const tmpA = new THREE.Vector3();
      const frame = (now: number) => {
        raf = requestAnimationFrame(frame);
        const e = engineRef.current;
        if (e !== lastEngine) { for (const c of consists.values()) { scene.remove(c.group, c.label.sp); } consists.clear(); lastEngine = e; pairSign.clear(); liveMeets.length = 0; }
        const rowsOut: TrainRow[] = [];
        if (e) {
          const snap = e.snapshot();
          if (sunMode === "clock") { const s = sunFromClock(snap.clockS); applySun(s.el, s.az); }
          const stBlocks = new Map(snap.blocks.filter((b) => b.kind === "station").map((b) => [b.id, b]));
          const seen = new Set<string>();
          for (const tr of snap.trains) {
            seen.add(tr.id);
            const c = consists.get(tr.id) ?? makeConsist(tr);
            const midUp = toUp((tr.noseS + tr.tailS) / 2);
            // which track at each two-track place: held platform, else routed platform, else direction (loops)
            for (const [key, pr] of profiles) {
              if (midUp < pr.s0 - 2500 || midUp > pr.s1 + 2500) { c.onTrack.delete(key); continue; }
              const stId = CP_STATION[key];
              let plat: string | null = null;
              if (stId) {
                plat = stBlocks.get(key)?.platforms.find((p) => p.trainId === tr.id)?.id ?? null;
                if (!plat && tr.atStationId === stId) plat = tr.platformId;
                if (!plat && tr.nextStationId === stId) plat = tr.platformNext;
              }
              if (plat) { const k = pr.served[Number(plat) - 1]; if (k) c.onTrack.set(key, k); }
              else if (!c.onTrack.has(key)) c.onTrack.set(key, pr.served.length > 1 && !stId && tr.dir < 0 ? pr.served[1] : pr.served[0]);
            }
            const face = tr.locoLeading ? tr.dir : -tr.dir, flip = face < 0;
            const chFront = tr.locoLeading ? tr.noseS : tr.tailS;
            for (const { v, lod, tc } of c.veh) {
              const sc2 = chFront + face * v.centre;
              const a = posAt(toUp(sc2 + tc / 2), c.onTrack), b = posAt(toUp(sc2 - tc / 2), c.onTrack);
              lod.position.copy(W3((a.x + b.x) / 2, (a.y + b.y) / 2));
              lod.rotation.y = Math.atan2(a.y - b.y, a.x - b.x) + (flip ? Math.PI : 0) + (v.reversed ? Math.PI : 0);
            }
            if (c.prevNose !== null) { const ds = (tr.noseS - c.prevNose) * face; if (Math.abs(ds) < 60) for (const w of c.wheels) w.node.rotateZ(-(w.rev ? -1 : 1) * ds / w.r); }
            c.prevNose = tr.noseS;
            const pa = posAt(toUp(tr.noseS), c.onTrack), pb = posAt(toUp(tr.tailS), c.onTrack);
            c.centre.copy(W3((pa.x + pb.x) / 2, (pa.y + pb.y) / 2, 2));
            c.heading = Math.atan2(pa.y - pb.y, pa.x - pb.x);
            c.label.sp.position.copy(c.centre).setY(9);
            const kmh = Math.round(tr.speedMps * 3.6), text = `${tr.serviceId} · ${kmh} km/h`, isSel = tr.id === selRef.current;
            if (text + isSel !== c.labelText) { c.labelText = text + isSel; c.label.draw(text, isSel ? "#f6d24add" : "#0d1b26dd", isSel ? "#10181f" : "#f6d24a"); }
            rowsOut.push({ id: tr.id, label: tr.label, kmh, state: tr.state, next: tr.nextStationId ? e.network.stations.get(tr.nextStationId)?.name ?? null : null, delayMin: tr.delayS === null ? null : Math.round(tr.delayS / 60) });
          }
          for (const [id, c] of consists) if (!seen.has(id)) { scene.remove(c.group, c.label.sp); consists.delete(id); }

          // crossings: opposing trains inside one two-track place now, and order swaps (a meet happened)
          const byId = new Map(snap.trains.map((t) => [t.id, t]));
          const crossNow: Record<string, string> = {};
          for (const b of snap.blocks) {
            if (b.tracks !== 2) continue;
            const ups = b.trainIds.map((i) => byId.get(i)).filter((t) => t && t.dir > 0), dns = b.trainIds.map((i) => byId.get(i)).filter((t) => t && t.dir < 0);
            if (ups.length && dns.length) crossNow[b.id] = `${ups[0]!.serviceId} × ${dns[0]!.serviceId}`;
          }
          const ups = snap.trains.filter((t) => t.dir > 0), dns = snap.trains.filter((t) => t.dir < 0);
          for (const u of ups) for (const d of dns) {
            const k = `${u.id}|${d.id}`, sgn = Math.sign((u.noseS + u.tailS) / 2 - (d.noseS + d.tailS) / 2), was = pairSign.get(k);
            if (was !== undefined && was < 0 && sgn >= 0) {
              const blk = snap.blocks.find((b) => (u.noseS + u.tailS) / 2 >= b.s0 && (u.noseS + u.tailS) / 2 <= b.s1);
              liveMeets.push({ a: u.serviceId, b: d.serviceId, blockId: blk?.id ?? "?", clockS: snap.clockS });
            }
            pairSign.set(k, sgn);
          }
          const pulse = 0.55 + 0.45 * Math.sin(now / 220);
          for (const [key, lab] of cpLabels) {
            const next = meetsRef.current.find((m) => m.blockId === key && m.t >= e.t - 120 && m.t <= e.t + 5400);
            const txt = crossNow[key] ? `${lab.base} · crossing now ${crossNow[key]}` : next ? `${lab.base} · meet ${next.clock} ${next.a} × ${next.b}` : lab.base;
            if (txt !== lab.text) {
              lab.text = txt; lab.draw(txt, crossNow[key] ? "#c4422add" : next ? "#7a3d1edd" : CP_STATION[key] ? "#12202bdd" : "#2b3440bb", "#fff4ea");
              labelScale(lab.sp, txt === lab.base ? (CP_STATION[key] ? 0.8 : 0.6) : 1.05);
            }
            const ring = rings.get(key)!; (ring.material as import("three").MeshBasicMaterial).opacity = crossNow[key] ? 0.35 + 0.5 * pulse : next ? 0.3 : 0;
          }

          // camera that depends on a train
          const ft = followId ? snap.trains.find((t) => t.id === followId) : undefined;
          const fc = followId ? consists.get(followId) : undefined;
          if (camMode === "follow" && fc) {
            if (haveLastFollow && !fly) { tmpA.subVectors(fc.centre, lastFollow); camera.position.add(tmpA); controls.target.add(tmpA); }
            lastFollow.copy(fc.centre); haveLastFollow = true;
          } else if (camMode === "cab" && ft && fc) {
            const lead = ft.noseS, dir = ft.dir;
            const p = posAt(toUp(lead + dir * 0.6), fc.onTrack), ahead = posAt(toUp(lead + dir * 220), fc.onTrack);
            camera.position.copy(W3(p.x, p.y, 3.0)); controls.target.copy(W3(ahead.x, ahead.y, 2.2)); fly = null;
          } else if (camMode === "trackside" && ft && fc) {
            const sNose = toUp(ft.noseS);
            const ahead = Math.min(600, Math.max(110, ft.speedMps * 12));
            if (!trackside || (sNose - trackside.sUp) * ft.dir > 180 || Math.abs(sNose - trackside.sUp) > 2500) {
              const sUp = sNose + ft.dir * ahead, m = mainAt(sUp), side = Math.random() < 0.5 ? 1 : -1, off = side * (8 + Math.random() * 5);
              trackside = { x: m.x - m.ty * off, y: m.y + m.tx * off, sUp };
            }
            camera.position.copy(W3(trackside.x, trackside.y, 2.2 + 3 * Math.abs(Math.sin(trackside.sUp)))); controls.target.copy(fc.centre); fly = null;
          }
          if (camMode !== "follow" && camMode !== "cab" && camMode !== "trackside") haveLastFollow = false;
          if (now - lastUi > 300) {
            lastUi = now;
            const json = JSON.stringify([rowsOut, Object.keys(crossNow), liveMeets.length, Math.floor(snap.clockS / 30)]);
            if (json !== lastJson.current) { lastJson.current = json; setRows(rowsOut); setCrossing(Object.keys(crossNow)); setSeen([...liveMeets]); setNowClock(snap.clockS); }
          }
        }
        if (fly) {
          const f = fly, k = Math.min(1, (now - f.t0) / f.dur), ease = k * k * (3 - 2 * k), goal = f.goal();
          const lift = Math.sin(Math.PI * k) * Math.min(20000, f.p0.distanceTo(goal.p) * 0.25);
          camera.position.lerpVectors(f.p0, goal.p, ease).y += lift; controls.target.lerpVectors(f.t0v, goal.t, ease);
          if (k >= 1) fly = null;
        }
        // light, shadows and fog scale with how far the camera is from what it looks at
        const d = camera.position.distanceTo(controls.target);
        fog.near = 300 + d * 0.9; fog.far = 5000 + d * 2.6;
        route.visible = d > 2500; routeMat.resolution.set(el.clientWidth, el.clientHeight);
        const sh = Math.min(600, Math.max(80, d * 1.2));
        Object.assign(sunLight.shadow.camera, { left: -sh, right: sh, top: sh, bottom: -sh, near: 10, far: 4 * sh + 2000 });
        sunLight.shadow.camera.updateProjectionMatrix();
        sunLight.castShadow = d < 3000 && sunLight.intensity > 0.05;
        sunLight.target.position.copy(controls.target); sunLight.position.copy(controls.target).addScaledVector(sunDir, 2 * sh + 800);
        sky.position.copy(camera.position);
        if (controls.enabled) controls.update(); else camera.lookAt(controls.target);
        renderer.render(scene, camera);
      };
      raf = requestAnimationFrame(frame);
      cleanup = () => {
        cancelAnimationFrame(raf); ro.disconnect(); controls.dispose(); api.current = null;
        scene.traverse((o) => { const m = o as Mesh; if (m.isMesh) m.geometry?.dispose(); });
        renderer.dispose(); renderer.domElement.remove();
      };
    })();
    return () => { disposed = true; cleanup(); };
  }, []);

  const pick = (m: CamMode, id?: string | null) => {
    const target = id === undefined ? sel ?? rows[0]?.id ?? null : id;
    if (m === "follow" || m === "cab" || m === "trackside") { if (!target) return; setSel(target); selRef.current = target; }
    setMode(m); api.current?.setMode(m, target);
  };
  const selRow = rows.find((r) => r.id === sel);
  const engineT = engine ? nowClock - engine.scenario.clockStart : 0;
  /** Fly to the passing place; with skip, also run the simulation forward to 3 min before the meet (in small steps). */
  const watchMeet = (m: Meet, skip: boolean) => {
    setMode("free"); api.current?.watch(m.blockId);
    const e = engine; if (!skip || !e || !onStep) return;
    const target = m.t - 180;
    if (e.t >= target) return;
    const from = e.t, label = fmtClock(e.scenario.clockStart + target);
    setSkipping(`Running forward to ${label}…`);
    // run the engine in ~150 ms bursts and refresh the page between bursts (a re-render per step would dominate)
    const go = () => {
      if (!engineRef.current || engineRef.current !== e) { setSkipping(null); return; }
      const t0 = performance.now();
      while (e.t < target - 1 && performance.now() - t0 < 150) e.advanceTo(Math.min(target, e.t + 60));
      onStep(0);
      if (e.t >= target - 1) { setSkipping(null); api.current?.watch(m.blockId); onWatch?.(); return; }
      setSkipping(`Running forward to ${label}… ${Math.round((100 * (e.t - from)) / (target - from))}%`);
      setTimeout(go, 0);
    };
    setTimeout(go, 50);
  };
  const seenFor = (m: Meet) => seen.find((x) => x.a === m.a && x.b === m.b);

  return (
    <div className="roUnion">
      <div className="roBtns wrap" role="group" aria-label="Corridor camera">
        <button type="button" aria-pressed={mode === "overview"} onClick={() => pick("overview")}>Whole line</button>
        <button type="button" aria-pressed={mode === "follow"} onClick={() => pick("follow")} disabled={!rows.length}>Follow</button>
        <button type="button" aria-pressed={mode === "cab"} onClick={() => pick("cab")} disabled={!rows.length}>Cab view</button>
        <button type="button" aria-pressed={mode === "trackside"} onClick={() => pick("trackside")} disabled={!rows.length}>Trackside</button>
        <span className="roMuted small">Go to:</span>
        {JUMPS.map(([k, n]) => <button key={k} type="button" onClick={() => { setMode("free"); api.current?.jump(k); }}>{n}</button>)}
      </div>
      <div className="roBtns wrap" role="group" aria-label="Scenery">
        <span className="roMuted small">Scenery:</span>
        <button type="button" aria-pressed={season === "winter"} onClick={() => { setSeason("winter"); api.current?.setSeason("winter"); }}>Winter</button>
        <button type="button" aria-pressed={season === "summer"} onClick={() => { setSeason("summer"); api.current?.setSeason("summer"); }}>Summer</button>
        <span className="roMuted small">Sun:</span>
        <button type="button" aria-pressed={sun === "day"} onClick={() => { setSun("day"); api.current?.setSun("day"); }}>Daylight</button>
        <button type="button" aria-pressed={sun === "clock"} onClick={() => { setSun("clock"); api.current?.setSun("clock"); }} title="Sun position for Ottawa in early December at the simulation clock">Follow clock</button>
        <span className="roMuted small">{playing ? `Running at ${speed}×.` : "Paused — press play."}</span>
      </div>
      <div className="roUnionGrid">
        <div className="roInspectorView" aria-label="3D corridor: drag to orbit, right-drag to pan, scroll to zoom">
          <div ref={host} className="roInspectorCanvas" />
          {status && <div className="roOverlay">{status}</div>}
        </div>
        <aside className="roUnionSide" aria-label="Trains on the corridor">
          <h4>Where trains cross ({meets.length})</h4>
          <p className="roMuted small">Single track: opposing trains can only pass at a siding or a two-track station. Times are the forecast for this run with no dispatcher changes. Skip to runs the simulation to 3 minutes before the meet, then plays at 5× from above the siding.</p>
          {skipping && <p className="small" role="status">{skipping}</p>}
          <ul className="roList small roMeets">
            {meets.map((m) => {
              const sw = seenFor(m), live = crossing.includes(m.blockId) && Math.abs(m.t - engineT) < 900;
              const mins = Math.round((m.t - engineT) / 60);
              return (
                <li key={`${m.t}${m.a}`} className={live ? "now" : sw || mins < -5 ? "done" : ""}>
                  <div><b>{m.clock}</b> · {m.place}</div>
                  <div>{m.a} × {m.b}<span className="roMuted"> · {live ? "crossing now" : sw ? `seen ${fmtClock(sw.clockS)}` : mins > 0 ? `in ${mins >= 60 ? `${Math.floor(mins / 60)} h ${mins % 60} min` : `${mins} min`}` : mins < -5 ? "passed" : "now"}</span>
                  </div>
                  <span className="roBtns">
                    <button type="button" onClick={() => watchMeet(m, false)}>Show</button>
                    {mins > 4 && onStep && <button type="button" onClick={() => watchMeet(m, true)} disabled={Boolean(skipping)}>Skip to</button>}
                  </span>
                </li>
              );
            })}
          </ul>
          {seen.filter((x) => !meets.some((m) => m.a === x.a && m.b === x.b)).length > 0 && (
            <p className="small">Also seen (not in the forecast, after dispatcher changes): {seen.filter((x) => !meets.some((m) => m.a === x.a && m.b === x.b)).map((x) => `${fmtClock(x.clockS)} ${x.a} × ${x.b}`).join("; ")}</p>
          )}
          <h4>Trains in the model ({rows.length})</h4>
          {rows.length === 0 && <p className="roMuted small">No train has entered yet. Press play.</p>}
          {selRow && <p className="small"><b>{selRow.label}</b><br />{selRow.state.replace("_", " ")} · {selRow.kmh} km/h{selRow.next ? ` · next ${selRow.next}` : ""}{selRow.delayMin !== null ? ` · ${selRow.delayMin > 0 ? "+" : ""}${selRow.delayMin} min` : ""}</p>}
          <div className="roBtns wrap" role="group" aria-label="Choose a train to follow">
            {rows.map((r) => <button key={r.id} type="button" aria-pressed={sel === r.id} onClick={() => pick(mode === "cab" || mode === "trackside" ? mode : "follow", r.id)} title={r.label}>{r.label.split(" ").slice(0, 2).join(" ")}</button>)}
          </div>
          <p className="roMuted small">
            Every train stays drawn at any distance: full detail close up, simpler models further out, and a label always. Track and stations are RailwayAssets corridor data (estimated geometry, assumed layouts). The path between tracks at stations and sidings is approximate. Fields and trees are illustrative scenery, not surveyed land cover. Not VIA Rail operations.
          </p>
        </aside>
      </div>
    </div>
  );
}

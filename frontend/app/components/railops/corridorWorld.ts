// Brockville – Ottawa corridor as a three.js world, drawn by the RailOps map when zoomed in (MapLibre custom layer)
// and by the cab view. Built once; train positions come from the RailOps engine snapshot on every frame.
//   - Track: every upstream corridor edge (stations, crossovers, single line), RailwayAssets corridor geometry.json.
//   - Stations: upstream station models placed with the upstream convention (corridor_demo/app.js).
//   - Which track a train uses at a two-track place is TransitOps's reading of the engine's platform choice, and its
//     sideways path between tracks is approximate (a smooth ramp, not the turnout geometry).
//   - Trees and the cab view's ground are ILLUSTRATIVE scenery generated from a fixed seed, not surveyed land cover.
// Coordinates: x east (m, the corridor's local frame), z = -Y where Y is the local north coordinate warped so that the
// world lines up with Web Mercator about the corridor origin (the map's 2D layers use the same lat/lon), y up.
import type { Group, LOD, Mesh, Object3D, PerspectiveCamera, Scene, Vector3 } from "three";
import type { EngineSnapshot } from "../../../lib/railops/engine.ts";
import { getUpstreamBundle, glbUrl } from "../../../lib/railops/upstream/browserBundle.ts";
import { getCorridorData } from "../../../lib/railops/upstream/corridorBundle.ts";
import { buildCorridorNetwork, R_EARTH, toLatLon, type CorridorCp, type CorridorGeometry } from "../../../lib/railops/scenarios/via-brockville-ottawa.ts";

type T3 = typeof import("three");
type Cp = CorridorCp & { name?: string; origin: [number, number]; heading: number; lateral: number[];
  station?: { asset: string; glb: string; u: number; v: number; mirror: boolean } | null;
  platforms?: { id: string; kind: string; serves: number[]; u0: number; u1: number }[] };
interface Edge { kind: string; cp?: string; length: number; pts: number[] }

const GAUGE = 1.435;
const TILE = 4000;
export const CP_STATION: Record<string, string> = { BRK: "brockville", SF: "smiths-falls", FF: "fallowfield", OTT: "ottawa" };
const STATION_GLB: Record<string, string> = {
  SF: "/railwayassets/glb/stations/via-rail.smiths-falls-station-generic.lod1.glb",
  FF: "/railwayassets/glb/stations/via-rail.fallowfield-station-generic.lod1.glb",
  OTT: "/railwayassets/glb/stations/via-rail.ottawa-station-generic-rev2.lod1.glb",
};

function mulberry32(seed: number) {
  return () => { seed |= 0; seed = (seed + 0x6d2b79f5) | 0; let t = Math.imul(seed ^ (seed >>> 15), 1 | seed); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}

export interface PassingPlace { key: string; name: string; station: boolean; lon: number; lat: number }
export interface CorridorWorld {
  scene: Scene;
  /** Lon/lat of the world origin (x = 0, z = 0). */
  origin: [number, number];
  places: PassingPlace[];
  /** Place trains from the engine; returns the two-track places where opposing trains are both inside now. */
  update(snap: EngineSnapshot, now: number, selected: string | null): Record<string, string>;
  /** Switch LODs for a camera at this world position. */
  updateLod(camPos: Vector3): void;
  /** Sky, fog and ground for a view without the basemap (cab). */
  setEnvironment(on: boolean, camera?: PerspectiveCamera): void;
  /** Driver's eye and look-at point for a train (null if the train is not in the model). */
  cabPose(trainId: string): { eye: Vector3; look: Vector3 } | null;
  dispose(): void;
}

export async function buildCorridorWorld(THREE: T3, onStatus: (s: string) => void = () => {}): Promise<CorridorWorld> {
  const { GLTFLoader } = await import("three/examples/jsm/loaders/GLTFLoader.js");
  const data = getCorridorData();
  const geo = data.geometry as unknown as CorridorGeometry & { length_m: number; order: string[]; cps: Record<string, Cp>; main: number[]; edges: Record<string, Edge>; origin_lonlat: [number, number] };
  const { network, toLocal } = buildCorridorNetwork(data);
  const bundle = getUpstreamBundle();

  // local north (m) -> Mercator north about the origin, in metres at the origin's latitude
  const lat0 = (geo.origin_lonlat[1] * Math.PI) / 180, merc = (phi: number) => Math.log(Math.tan(Math.PI / 4 + phi / 2));
  const Yw = (y: number) => Math.cos(lat0) * R_EARTH * (merc(lat0 + y / R_EARTH) - merc(lat0));
  const W3 = (x: number, y: number, h = 0) => new THREE.Vector3(x, h, -Yw(y));

  // ---------- main line: upstream chainage <-> position, and RailOps chainage -> upstream chainage
  const nM = geo.main.length / 2;
  const MX = new Float64Array(nM), MY = new Float64Array(nM), CUM = new Float64Array(nM);
  for (let i = 0; i < nM; i++) { MX[i] = geo.main[2 * i]; MY[i] = geo.main[2 * i + 1]; if (i) CUM[i] = CUM[i - 1] + Math.hypot(MX[i] - MX[i - 1], MY[i] - MY[i - 1]); }
  const LUP = CUM[nM - 1];
  const segAt = (s: number) => { let lo = 0, hi = nM - 2; while (lo < hi) { const m = (lo + hi + 1) >> 1; if (CUM[m] <= s) lo = m; else hi = m - 1; } return lo; };
  const mainAt = (s: number) => {
    const i = segAt(Math.min(Math.max(s, 0), LUP)), L = CUM[i + 1] - CUM[i] || 1;
    const tx = (MX[i + 1] - MX[i]) / L, ty = (MY[i + 1] - MY[i]) / L, f = s - CUM[i];
    return { x: MX[i] + tx * f, y: MY[i] + ty * f, tx, ty };
  };
  const STEP = 20, nU = Math.ceil(geo.length_m / STEP) + 1;
  const LOC = new Float64Array(nU);
  for (let i = 0; i < nU; i++) LOC[i] = toLocal(Math.min(i * STEP, geo.length_m));
  const toUp = (sLoc: number) => {
    let lo = 0, hi = nU - 2; while (lo < hi) { const m = (lo + hi + 1) >> 1; if (LOC[m] <= sLoc) lo = m; else hi = m - 1; }
    const d = LOC[lo + 1] - LOC[lo]; return (lo + (d > 1e-9 ? (sLoc - LOC[lo]) / d : 0)) * STEP;
  };

  // ---------- lateral profile of each track at each two-track place, from the upstream track edges
  interface Profile { s: number[]; lat: number[] }
  const profiles = new Map<string, { s0: number; s1: number; tracks: Map<number, Profile>; served: number[] }>();
  for (const key of geo.order) {
    const cp = geo.cps[key]; if (cp.tracks < 2) continue;
    const i0 = segAt(cp.s0 - 200), i1 = Math.min(nM - 2, segAt(cp.s0 + cp.length + 200));
    const tracks = new Map<number, Profile>();
    let lo = Infinity, hi = -Infinity;
    for (let k = 1; k <= cp.tracks; k++) {
      const samples: [number, number][] = [];
      for (const [name, e] of Object.entries(geo.edges)) {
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
  const posAt = (sUp: number, onTrack?: Map<string, number>) => {
    const m = mainAt(sUp);
    if (onTrack) for (const [key, k] of onTrack) {
      const pr = profiles.get(key); if (!pr || sUp < pr.s0 || sUp > pr.s1) continue;
      const tp = pr.tracks.get(k); if (!tp) continue;
      const l = latOf(tp, sUp); return { x: m.x - m.ty * l, y: m.y + m.tx * l };
    }
    return { x: m.x, y: m.y };
  };

  // ---------- scene, light (the map supplies the ground; the cab view adds sky, fog and fields)
  const scene = new THREE.Scene();
  const root = new THREE.Group(); root.position.y = 0.75; scene.add(root);   // ground level of the models at map height 0
  const sun = new THREE.DirectionalLight(0xfff2e0, 2.2); sun.position.set(0.5, 0.6, 0.45);
  const hemi = new THREE.HemisphereLight(0xcfe0f0, 0x4d5040, 1.1);
  scene.add(sun, hemi);

  let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
  for (let i = 0; i < nM; i++) { minX = Math.min(minX, MX[i]); maxX = Math.max(maxX, MX[i]); minY = Math.min(minY, MY[i]); maxY = Math.max(maxY, MY[i]); }
  const cx = (minX + maxX) / 2, cy = (minY + maxY) / 2;

  // environment for the cab view: sky dome, fog and an illustrative field patchwork (not land-cover data)
  const env = new THREE.Group(); env.visible = false; root.add(env);
  const skyGeo = new THREE.SphereGeometry(250000, 32, 16), skyCol = new Float32Array(skyGeo.attributes.position.count * 3);
  { const pos = skyGeo.attributes.position, c = new THREE.Color(), zen = new THREE.Color(0x3f78b8), hor = new THREE.Color(0xc9d6e2);
    for (let i = 0; i < pos.count; i++) { const h = Math.max(0, pos.getY(i) / 250000); c.copy(hor).lerp(zen, Math.pow(h, 0.5)); skyCol.set([c.r, c.g, c.b], i * 3); } }
  skyGeo.setAttribute("color", new THREE.BufferAttribute(skyCol, 3));
  const sky = new THREE.Mesh(skyGeo, new THREE.MeshBasicMaterial({ vertexColors: true, side: THREE.BackSide, fog: false, depthWrite: false }));
  sky.renderOrder = -1; sky.visible = false; scene.add(sky);
  const fog = new THREE.Fog(0xc9d6e2, 300, 6000);
  { const N = 1024, cv = document.createElement("canvas"); cv.width = cv.height = N;
    const c = cv.getContext("2d")!, r = mulberry32(11), pal = ["#e9eef2", "#e2e8ed", "#dde4ea", "#eef2f5", "#d6dee5", "#e6ebef"];
    c.fillStyle = pal[0]; c.fillRect(0, 0, N, N);
    for (let i = 0; i < 70; i++) { c.save(); c.translate(r() * N, r() * N); c.rotate((r() - 0.5) * 0.5); const w = 80 + r() * 260, h = 60 + r() * 200;
      for (const dx of [-N, 0, N]) for (const dy of [-N, 0, N]) { c.fillStyle = pal[Math.floor(r() * pal.length)]; c.fillRect(dx - w / 2, dy - h / 2, w, h); } c.restore(); }
    c.globalAlpha = 0.08; for (let i = 0; i < 9000; i++) { c.fillStyle = r() < 0.5 ? "#000" : "#fff"; c.fillRect(r() * N, r() * N, 2, 2); }
    const tex = new THREE.CanvasTexture(cv); tex.colorSpace = THREE.SRGBColorSpace; tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
    const GW = maxX - minX + 40000, GH = maxY - minY + 40000; tex.repeat.set(GW / 1800, GH / 1800);
    const ground = new THREE.Mesh(new THREE.PlaneGeometry(GW, GH), new THREE.MeshStandardMaterial({ map: tex, roughness: 1 }));
    ground.rotation.x = -Math.PI / 2; ground.position.copy(W3(cx, cy, -0.78)); env.add(ground); }

  // ---------- track: every upstream edge swept as ballast + sleepers (texture) + two rails, split into tiles
  const tieTex = (() => {
    const cv = document.createElement("canvas"); cv.width = 64; cv.height = 64; const c = cv.getContext("2d")!; const r = mulberry32(3);
    c.fillStyle = "#615c55"; c.fillRect(0, 0, 64, 64);
    for (let i = 0; i < 500; i++) { c.fillStyle = `rgba(${r() < 0.5 ? "30,30,30" : "210,205,195"},0.25)`; c.fillRect(r() * 64, r() * 64, 2, 2); }
    c.fillStyle = "#3b332c"; c.fillRect(0, 22, 64, 20);
    const t = new THREE.CanvasTexture(cv); t.colorSpace = THREE.SRGBColorSpace; t.wrapS = t.wrapT = THREE.RepeatWrapping; t.anisotropy = 8; return t;
  })();
  const ballastTopMat = new THREE.MeshStandardMaterial({ map: tieTex, roughness: 1 });
  const ballastMat = new THREE.MeshStandardMaterial({ color: 0x56524c, roughness: 1 });
  const railMat = new THREE.MeshStandardMaterial({ color: 0x8a7a6c, metalness: 0.5, roughness: 0.5 });
  type Buf = { pos: number[]; uv: number[]; idx: number[] };
  const tiles = new Map<string, { top: Buf; side: Buf; rail: Buf; ox: number; oy: number }>();
  const tileOf = (x: number, y: number) => {
    const k = `${Math.floor(x / TILE)},${Math.floor(y / TILE)}`;
    let t = tiles.get(k); if (!t) { t = { top: { pos: [], uv: [], idx: [] }, side: { pos: [], uv: [], idx: [] }, rail: { pos: [], uv: [], idx: [] }, ox: (Math.floor(x / TILE) + 0.5) * TILE, oy: (Math.floor(y / TILE) + 0.5) * TILE }; tiles.set(k, t); }
    return t;
  };
  const sweep = (b: Buf, ox: number, oy: number, P: { x: number; y: number; nx: number; ny: number; d: number }[], section: [number, number][], uvScale: number) => {
    const base = b.pos.length / 3, m = section.length, Oy = Yw(oy);
    for (const p of P) section.forEach(([l, h], j) => { b.pos.push(p.x + p.nx * l - ox, h, -(Yw(p.y + p.ny * l) - Oy)); b.uv.push(j / (m - 1), p.d / uvScale); });
    for (let i = 0; i < P.length - 1; i++) for (let j = 0; j < m - 1; j++) { const a = base + i * m + j, bb = a + 1, c = a + m, d = c + 1; b.idx.push(a, bb, c, bb, d, c); }
  };
  for (const e of Object.values(geo.edges)) {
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
      sweep(t.top, t.ox, t.oy, run, [[1.3, -0.2], [-1.3, -0.2]], 0.61);
      sweep(t.side, t.ox, t.oy, run, [[3.3, -0.75], [1.3, -0.2]], 4);
      sweep(t.side, t.ox, t.oy, run, [[-1.3, -0.2], [-3.3, -0.75]], 4);
      for (const sg of [1, -1]) { const c = sg * (GAUGE / 2 + 0.035); sweep(t.rail, t.ox, t.oy, run, [[c + 0.036, -0.17], [c + 0.036, 0], [c - 0.036, 0], [c - 0.036, -0.17]], 10); }
      start = endIdx;
    };
    let curT = `${Math.floor(P[0].x / TILE)},${Math.floor(P[0].y / TILE)}`;
    for (let i = 1; i < P.length; i++) { const k = `${Math.floor(P[i].x / TILE)},${Math.floor(P[i].y / TILE)}`; if (k !== curT) { flush(i); curT = k; } }
    flush(P.length - 1);
  }
  for (const t of tiles.values()) {
    for (const [b, mat] of [[t.top, ballastTopMat], [t.side, ballastMat], [t.rail, railMat]] as [Buf, import("three").Material][]) {
      if (!b.idx.length) continue;
      const g = new THREE.BufferGeometry();
      g.setAttribute("position", new THREE.Float32BufferAttribute(b.pos, 3)); g.setAttribute("uv", new THREE.Float32BufferAttribute(b.uv, 2));
      g.setIndex(b.idx); g.computeVertexNormals(); g.computeBoundingSphere();
      const mesh = new THREE.Mesh(g, mat); mesh.position.copy(W3(t.ox, t.oy)); mesh.receiveShadow = true; root.add(mesh);
    }
  }

  // ---------- trees: seeded, instanced per tile; clear of the track, thinned in towns (illustrative)
  const rnd = mulberry32(20261209);
  const clearOf = (x: number, y: number) => { let best = Infinity; for (let i = 0; i < nM; i += 4) { const d = (MX[i] - x) ** 2 + (MY[i] - y) ** 2; if (d < best) best = d; } return Math.sqrt(best); };
  const towns = [["OTT", 2600], ["SF", 1600], ["BRK", 1500], ["FF", 600]].map(([k, r]) => ({ x: geo.cps[k as string].origin[0], y: geo.cps[k as string].origin[1], r: r as number }));
  const inTown = (x: number, y: number) => towns.some((t) => (x - t.x) ** 2 + (y - t.y) ** 2 < t.r * t.r);
  const yardClear = (x: number, y: number) => {
    for (const key of geo.order) { const cp = geo.cps[key]; if (cp.tracks < 2) continue;
      const m = Math.max(...cp.lateral.map(Math.abs)) + 30, o = cp.origin, h = cp.heading;
      const u = (x - o[0]) * Math.cos(h) + (y - o[1]) * Math.sin(h), v = -(x - o[0]) * Math.sin(h) + (y - o[1]) * Math.cos(h);
      if (u > -cp.length - 200 && u < cp.length + 1400 && Math.abs(v) < m + 20) return false; }
    return true;
  };
  type TreeP = { x: number; y: number; h: number; kind: 0 | 1; tint: number };
  const trees: TreeP[] = [];
  const wood = (s: number) => 0.5 + 0.5 * Math.sin(s / 1900 + 1.3) * Math.sin(s / 670 + 0.4) + 0.25 * Math.sin(s / 260);
  for (let s = 0; s < LUP; s += 3.5) {
    const dens = Math.max(0, Math.min(1, wood(s)));
    if (rnd() > dens * 0.85) continue;
    const m = mainAt(s), side = rnd() < 0.5 ? -1 : 1, off = side * (18 + Math.pow(rnd(), 1.7) * 250);
    const x = m.x - m.ty * off, y = m.y + m.tx * off;
    if (inTown(x, y) && rnd() < 0.85) continue;
    if (!yardClear(x, y)) continue;
    trees.push({ x, y, h: 7 + rnd() * 13, kind: rnd() < 0.55 ? 0 : 1, tint: rnd() });
  }
  for (let s = 0; s < LUP; s += 450) {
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
  const coneGeo = new THREE.ConeGeometry(0.32, 1, 7); coneGeo.translate(0, 0.62, 0);
  const trunkGeo = new THREE.CylinderGeometry(0.035, 0.05, 0.3, 5); trunkGeo.translate(0, 0.15, 0);
  const blobGeo = new THREE.IcosahedronGeometry(0.36, 1); blobGeo.scale(1, 0.9, 1); blobGeo.translate(0, 0.66, 0);
  const coniferMat = new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.95 });
  const bareMat = new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 1, transparent: true, opacity: 0.5, depthWrite: false });
  const trunkMat = new THREE.MeshStandardMaterial({ color: 0x4a3a2c, roughness: 1 });
  const byTile = new Map<string, TreeP[]>();
  for (const t of trees) { const k = `${Math.floor(t.x / TILE)},${Math.floor(t.y / TILE)}`; (byTile.get(k) ?? byTile.set(k, []).get(k)!).push(t); }
  const mtx = new THREE.Matrix4(), q = new THREE.Quaternion(), up = new THREE.Vector3(0, 1, 0), sc = new THREE.Vector3(), col = new THREE.Color();
  for (const [k, list] of byTile) {
    const [tx, ty] = k.split(",").map(Number), ox = (tx + 0.5) * TILE, oy = (ty + 0.5) * TILE, Oy = Yw(oy);
    const tileGroup = new THREE.Group(); tileGroup.position.copy(W3(ox, oy)); root.add(tileGroup);
    const con = list.filter((t) => t.kind === 0), dec = list.filter((t) => t.kind === 1);
    const make = (g: import("three").BufferGeometry, mat: import("three").Material, arr: TreeP[], w: number) => {
      const im = new THREE.InstancedMesh(g, mat, arr.length);
      arr.forEach((t, i) => { im.setMatrixAt(i, mtx.compose(new THREE.Vector3(t.x - ox, -0.75, -(Yw(t.y) - Oy)), q.setFromAxisAngle(up, t.tint * 6.28), sc.set(t.h * w, t.h, t.h * w))); });
      im.computeBoundingSphere(); tileGroup.add(im); return im;
    };
    if (con.length) { const im = make(coneGeo, coniferMat, con, 1); con.forEach((t, i) => im.setColorAt(i, col.setHSL(0.30 + 0.05 * t.tint, 0.38, 0.17 + 0.08 * t.tint))); make(trunkGeo, trunkMat, con, 1); }
    if (dec.length) { const im = make(blobGeo, bareMat, dec, 1); dec.forEach((t, i) => im.setColorAt(i, col.setHSL(0.06, 0.16, 0.16 + 0.07 * t.tint))); make(trunkGeo, trunkMat, dec, 1.4); }
  }

  // ---------- rings at the passing places: light up while two opposing trains are inside
  const rings = new Map<string, Mesh>();
  const places: PassingPlace[] = [];
  for (const key of geo.order) {
    const cp = geo.cps[key]; if (cp.tracks < 2) continue;
    const half = cp.length / 2 + 40, w = Math.max(...cp.lateral.map(Math.abs)) / 2 + 30;
    const ring = new THREE.Mesh(new THREE.RingGeometry(1, 1.06, 64), new THREE.MeshBasicMaterial({ color: 0xff8a5c, transparent: true, opacity: 0, depthWrite: false, side: THREE.DoubleSide }));
    ring.rotation.x = -Math.PI / 2; ring.scale.set(half, w, 1);
    const mid = posAt(cp.s0 + cp.length / 2);
    const grp = new THREE.Group(); grp.add(ring); grp.position.copy(W3(mid.x, mid.y, -0.3)); grp.rotation.y = cp.heading; root.add(grp);
    rings.set(key, ring);
    const ll = toLatLon(geo, mid.x, mid.y);
    places.push({ key, name: (cp.name ?? key).replace(/\s*\(.*$/, ""), station: Boolean(CP_STATION[key]), lon: ll.lon, lat: ll.lat });
  }

  // ---------- station models (upstream placement); low placeholder platforms where there is no model
  onStatus("Loading stations…");
  const loader = new GLTFLoader();
  await Promise.all(Object.entries(STATION_GLB).map(async ([key, url]) => {
    const cp = geo.cps[key], st = cp.station; if (!st) return;
    try {
      const src = (await loader.loadAsync(url)).scene;
      const outer = new THREE.Group(), c = Math.cos(cp.heading), s = Math.sin(cp.heading);
      outer.position.copy(W3(cp.origin[0] + c * st.u, cp.origin[1] + s * st.u)); outer.rotation.y = cp.heading;
      const inner = new THREE.Group(); inner.position.set(0, 0, -st.v); if (st.mirror) inner.scale.z = -1;
      src.traverse((o) => { const m = o as Mesh; if (m.isMesh) { m.castShadow = true; m.receiveShadow = true; } if (o.name === "station_ground") o.visible = false; });
      inner.add(src); outer.add(inner); root.add(outer);
    } catch { /* a missing station model leaves the track and trains intact */ }
  }));
  { const platMat = new THREE.MeshStandardMaterial({ color: 0x9a9da0, roughness: 0.95 });
    for (const key of geo.order) {
      const cp = geo.cps[key]; if (STATION_GLB[key] || !cp.platforms?.length) continue;
      for (const p of cp.platforms) {
        const lats = p.serves.map((k) => cp.lateral[k - 1]);
        const v = p.kind === "island" ? (lats[0] + lats[lats.length - 1]) / 2 : lats[0] + (lats[0] >= Math.max(...cp.lateral) ? 3.5 : -3.5);
        const w = p.kind === "island" ? Math.max(3, Math.abs(lats[0] - lats[lats.length - 1]) - 3.5) : 3;
        const u = (p.u0 + p.u1) / 2, c = Math.cos(cp.heading), s = Math.sin(cp.heading);
        const box = new THREE.Mesh(new THREE.BoxGeometry(p.u1 - p.u0, 0.95, w), platMat);
        box.position.copy(W3(cp.origin[0] + c * u - s * v, cp.origin[1] + s * u + c * v, -0.27)); box.rotation.y = cp.heading; root.add(box);
      }
    } }

  // ---------- rolling stock prototypes: lod1 near, lod2 mid, a box beyond
  onStatus("Loading trains…");
  const cons = bundle.consist;
  const specs = [...new Set(cons.vehicles.map((v) => v.spec))];
  const protos: Record<string, Object3D[]> = {};
  await Promise.all(specs.map(async (id) => { protos[id] = await Promise.all(([1, 2] as const).map(async (l) => (await loader.loadAsync(glbUrl(id, l))).scene)); }));
  { const roleMaterials = new Map<string, Set<import("three").Material>>();
    for (const arr of Object.values(protos)) for (const o of arr) o.traverse((n) => { const m = n as Mesh; if (m.isMesh) { m.castShadow = true; for (const mm of Array.isArray(m.material) ? m.material : [m.material]) { if (!roleMaterials.has(mm.name)) roleMaterials.set(mm.name, new Set()); roleMaterials.get(mm.name)!.add(mm); } } });
    const liv = bundle.liveries["via-rail-venture-2022-inspired"], fin = bundle.finishes;
    for (const [role, mats] of roleMaterials) {
      const f = fin.finishes[liv?.roles?.[role] || fin.default_role_finish[role]]; if (!f) continue;
      for (const m of mats) { const mm = m as import("three").MeshPhysicalMaterial; mm.color = new THREE.Color().setRGB(f.color[0], f.color[1], f.color[2], THREE.LinearSRGBColorSpace); mm.metalness = f.metallic ?? 0; mm.roughness = f.roughness ?? 0.5; if ("clearcoat" in mm) { mm.clearcoat = f.coat ?? 0; mm.clearcoatRoughness = f.coat_roughness ?? 0.1; } mm.needsUpdate = true; }
    }
  }
  const proxyMat = new THREE.MeshStandardMaterial({ color: 0xb9bec3, roughness: 0.5, metalness: 0.3 });
  const selMat = new THREE.MeshBasicMaterial({ color: 0xf6d24a, transparent: true, opacity: 0.55, depthWrite: false });
  const lengths: Record<string, number> = {};
  for (const id of specs) { const box = new THREE.Box3().setFromObject(protos[id][0]); lengths[id] = box.max.x - box.min.x; }
  const proxies = Object.fromEntries(specs.map((id) => { const b = new THREE.BoxGeometry(lengths[id] || 25, 3.6, 3.1); b.translate(0, 2.4, 0); return [id, b]; }));
  const lods: LOD[] = [];

  interface Consist { id: string; group: Group; prevNose: number | null; onTrack: Map<string, number>;
    veh: { v: (typeof cons.vehicles)[number]; lod: LOD; tc: number }[]; wheels: { node: Object3D; r: number; rev: boolean }[];
    halo: Mesh; noseS: number; dir: number }
  const consists = new Map<string, Consist>();
  const makeConsist = (id: string): Consist => {
    const group = new THREE.Group(); root.add(group);
    const halo = new THREE.Mesh(new THREE.PlaneGeometry(1, 1), selMat); halo.rotation.x = -Math.PI / 2; halo.visible = false; root.add(halo);
    const c: Consist = { id, group, prevNose: null, onTrack: new Map(), veh: [], wheels: [], halo, noseS: 0, dir: 1 };
    for (const v of cons.vehicles) {
      const md = bundle.metadata[v.spec];
      const sk = Object.fromEntries((md.sockets as { id: string; position: number[] }[]).map((k) => [k.id, k.position]));
      const r = (md.components as { kind: string; rolling_radius: number }[]).find((k) => k.kind === "wheelset_pivot")!.rolling_radius;
      const lod = new THREE.LOD(); lod.autoUpdate = false;
      const near = protos[v.spec][0].clone(true);
      near.traverse((o) => { if (/_axle\d$/.test(o.name)) c.wheels.push({ node: o, r, rev: v.reversed }); });
      lod.addLevel(near, 0); lod.addLevel(protos[v.spec][1].clone(true), 220);
      lod.addLevel(new THREE.Mesh(proxies[v.spec], proxyMat), 900);
      group.add(lod); lods.push(lod);
      c.veh.push({ v, lod, tc: sk.bogie_A_pivot[0] - sk.bogie_B_pivot[0] });
    }
    consists.set(id, c); return c;
  };
  const dropConsist = (c: Consist) => { root.remove(c.group, c.halo); for (const { lod } of c.veh) lods.splice(lods.indexOf(lod), 1); consists.delete(c.id); };
  const camProxy = new THREE.PerspectiveCamera();
  onStatus("");

  return {
    scene, places, origin: geo.origin_lonlat,
    update(snap, now, selected) {
      const stBlocks = new Map(snap.blocks.filter((b) => b.kind === "station").map((b) => [b.id, b]));
      const present = new Set<string>();
      for (const tr of snap.trains) {
        present.add(tr.id);
        const c = consists.get(tr.id) ?? makeConsist(tr.id);
        const midUp = toUp((tr.noseS + tr.tailS) / 2);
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
          const s2 = chFront + face * v.centre;
          const a = posAt(toUp(s2 + tc / 2), c.onTrack), b = posAt(toUp(s2 - tc / 2), c.onTrack);
          lod.position.copy(W3((a.x + b.x) / 2, (a.y + b.y) / 2));
          lod.rotation.y = Math.atan2(a.y - b.y, a.x - b.x) + (flip ? Math.PI : 0) + (v.reversed ? Math.PI : 0);
        }
        if (c.prevNose !== null) { const ds = (tr.noseS - c.prevNose) * face; if (Math.abs(ds) < 60) for (const w of c.wheels) w.node.rotateZ(-(w.rev ? -1 : 1) * ds / w.r); }
        c.prevNose = tr.noseS; c.noseS = tr.noseS; c.dir = tr.dir;
        // selected train: a glowing pad under the consist
        c.halo.visible = tr.id === selected;
        if (c.halo.visible) {
          const pa = posAt(toUp(tr.noseS), c.onTrack), pb = posAt(toUp(tr.tailS), c.onTrack);
          c.halo.position.copy(W3((pa.x + pb.x) / 2, (pa.y + pb.y) / 2, -0.55));
          c.halo.rotation.set(-Math.PI / 2, 0, Math.atan2(pa.y - pb.y, pa.x - pb.x));
          c.halo.scale.set(Math.hypot(pa.x - pb.x, pa.y - pb.y) + 16, 9, 1);
        }
      }
      for (const c of [...consists.values()]) if (!present.has(c.id)) dropConsist(c);

      const byId = new Map(snap.trains.map((t) => [t.id, t]));
      const crossNow: Record<string, string> = {};
      for (const b of snap.blocks) {
        if (b.tracks !== 2) continue;
        const ups = b.trainIds.map((i) => byId.get(i)).filter((t) => t && t.dir > 0), dns = b.trainIds.map((i) => byId.get(i)).filter((t) => t && t.dir < 0);
        if (ups.length && dns.length) crossNow[b.id] = `${ups[0]!.serviceId} × ${dns[0]!.serviceId}`;
      }
      const pulse = 0.55 + 0.45 * Math.sin(now / 220);
      for (const [key, ring] of rings) (ring.material as import("three").MeshBasicMaterial).opacity = crossNow[key] ? 0.35 + 0.5 * pulse : 0;
      return crossNow;
    },
    updateLod(camPos) {
      camProxy.position.copy(camPos); camProxy.updateMatrixWorld();
      for (const l of lods) l.update(camProxy);
    },
    setEnvironment(on, camera) {
      env.visible = on; sky.visible = on; scene.fog = on ? fog : null;
      if (on && camera) sky.position.copy(camera.position);
    },
    cabPose(trainId) {
      const c = consists.get(trainId); if (!c) return null;
      const p = posAt(toUp(c.noseS + c.dir * 0.6), c.onTrack), ahead = posAt(toUp(c.noseS + c.dir * 220), c.onTrack);
      const eye = W3(p.x, p.y, 3.0).add(root.position), look = W3(ahead.x, ahead.y, 2.2).add(root.position);
      return { eye, look };
    },
    dispose() {
      scene.traverse((o) => { const m = o as Mesh; if (m.isMesh) m.geometry?.dispose(); });
    },
  };
}

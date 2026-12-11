// RailOps scene: renderer, lighting, sky, ground, the Ottawa station GLBs (RailwayAssets, loaded as-is), procedural track built from the
// RailwayAssets track geometry, signals (RailwayAssets signal GLBs) and turnout point blades.
import * as THREE from "three";
import { GLTFLoader } from "three/addons/loaders/GLTFLoader.js";
import { RoomEnvironment } from "three/addons/environments/RoomEnvironment.js";
import { Aspect } from "../sim/interlocking.js";

export const ASSET = "/railops/ra/";
export const loader = new GLTFLoader();
const cache = new Map();
/** Asset loading outcome for the session (shown in the health readout): a model that will not load is retried twice with backoff, then
 *  replaced by an empty placeholder so one missing file never takes the whole view down. Failures are recorded, never silent. */
export const assetHealth = { failed: [], retried: 0, loaded: 0 };
export function loadGLB(path, { load = (url) => loader.loadAsync(url), retryMs = 400 } = {}) {
  if (!cache.has(path)) cache.set(path, (async () => {
    for (let i = 0; ; i++) {
      try { const g = (await load(ASSET + path)).scene; assetHealth.loaded++; return g; }
      catch (e) {
        if (i >= 2) { assetHealth.failed.push({ path, error: String(e?.message ?? e).slice(0, 160) }); console.warn("RailOps asset failed, using placeholder:", path, e); const g = new THREE.Group(); g.userData.missingAsset = path; return g; }
        assetHealth.retried++; await new Promise((r) => setTimeout(r, retryMs * 2 ** i));
      }
    }
  })());
  return cache.get(path);
}

/** world (X east, Y north) -> three, relative to the station origin so float32 stays precise. */
export function makeFrame(origin) {
  const [ox, oy] = origin;
  return { ox, oy, P: (x, y, h = 0, out = new THREE.Vector3()) => out.set(x - ox, h, -(y - oy)) };
}

/** A WebGL renderer configured for RailOps, attached to host. Separate from the scene so a lost GPU context can be replaced with a new
 *  renderer while the scene graph (and the simulation, which never lives here) carries on. */
export function makeRenderer(host, { antialias = true, pixelRatio = Math.min(window.devicePixelRatio || 1, 2), shadows = true } = {}) {
  const renderer = new THREE.WebGLRenderer({ antialias, powerPreference: "high-performance" });
  renderer.setPixelRatio(pixelRatio);
  renderer.toneMapping = THREE.AgXToneMapping; renderer.toneMappingExposure = 1.05;
  renderer.shadowMap.enabled = shadows; renderer.shadowMap.type = THREE.PCFSoftShadowMap;
  host.appendChild(renderer.domElement);
  renderer.domElement.style.display = "block"; renderer.domElement.style.touchAction = "none";
  return renderer;
}
/** Image-based lighting: a GPU render target, so it is regenerated after every context restore or renderer replacement. */
export function setEnvironment(scene, renderer) {
  const old = scene.environment, pm = new THREE.PMREMGenerator(renderer);
  scene.environment = pm.fromScene(new RoomEnvironment(), 0.04).texture; pm.dispose(); old?.dispose?.();
}
export function makeStage(host) {
  const renderer = makeRenderer(host);
  const scene = new THREE.Scene();
  const fogCol = new THREE.Color(0xb9c7d4);
  scene.fog = new THREE.Fog(fogCol, 260, 1700);
  setEnvironment(scene, renderer);
  scene.environmentIntensity = 0.55;
  const hemi = new THREE.HemisphereLight(0xdbe8f5, 0x4d5640, 0.55); scene.add(hemi);
  const sun = new THREE.DirectionalLight(0xfff1dc, 2.4);
  sun.castShadow = true; sun.shadow.mapSize.set(2048, 2048); sun.shadow.bias = -0.0004; sun.shadow.normalBias = 0.05;
  const sc = sun.shadow.camera; sc.left = -90; sc.right = 90; sc.top = 90; sc.bottom = -90; sc.near = 1; sc.far = 400;
  scene.add(sun, sun.target);
  // sky dome (vertical gradient)
  const sky = new THREE.Mesh(new THREE.SphereGeometry(4000, 24, 12), new THREE.ShaderMaterial({
    side: THREE.BackSide, depthWrite: false, fog: false,
    uniforms: { top: { value: new THREE.Color(0x5f8fc6) }, mid: { value: new THREE.Color(0xb9c7d4) }, low: { value: new THREE.Color(0xc9ccc4) } },
    vertexShader: "varying vec3 vP; void main(){ vP = normalize(position); gl_Position = projectionMatrix * modelViewMatrix * vec4(position,1.0); }",
    fragmentShader: "uniform vec3 top; uniform vec3 mid; uniform vec3 low; varying vec3 vP; void main(){ float h = vP.y; vec3 c = h > 0.0 ? mix(mid, top, pow(clamp(h,0.0,1.0), 0.55)) : mix(mid, low, clamp(-h*4.0,0.0,1.0)); gl_FragColor = vec4(c,1.0); }",
  }));
  sky.renderOrder = -10; scene.add(sky);
  const camera = new THREE.PerspectiveCamera(50, 1, 0.3, 6000);
  return { renderer, scene, camera, sun, sky, hemi };
}

function noiseTexture(size, base, spread) {
  const c = document.createElement("canvas"); c.width = c.height = size; const g = c.getContext("2d");
  const img = g.createImageData(size, size); let s = 12345;
  const r = () => ((s = (s * 1103515245 + 12345) >>> 0) / 4294967296);
  for (let i = 0; i < size * size; i++) { const k = 1 + (r() - 0.5) * spread; img.data[i * 4] = base[0] * k; img.data[i * 4 + 1] = base[1] * k; img.data[i * 4 + 2] = base[2] * k; img.data[i * 4 + 3] = 255; }
  g.putImageData(img, 0, 0);
  const t = new THREE.CanvasTexture(c); t.wrapS = t.wrapT = THREE.RepeatWrapping; t.colorSpace = THREE.SRGBColorSpace; t.anisotropy = 4; return t;
}

export function addGround(scene) {
  const tex = noiseTexture(256, [96, 112, 78], 0.28); tex.repeat.set(900, 900);
  const g = new THREE.Mesh(new THREE.PlaneGeometry(9000, 9000), new THREE.MeshStandardMaterial({ map: tex, roughness: 1, metalness: 0 }));
  g.rotation.x = -Math.PI / 2; g.position.y = -0.62; g.receiveShadow = true; g.name = "ground"; scene.add(g);
  return g;
}

// ------------------------------------------------------------------ station GLBs
/** The Ottawa station (rev2, "awaiting visual review" in RailwayAssets) and its surroundings/equipment, placed with the data's own matrices. */
export async function addStation(scene, world, F) {
  const st = world.RA.data.ott.station, grp = new THREE.Group(); grp.name = "station"; scene.add(grp);
  const out = { group: grp, surroundings: null, screens: new Map(), deviceNodes: new Map() };
  const [mod, sur] = await Promise.all([loadGLB("exports/glb/via-rail.ottawa-station-generic-rev2.lod1.glb"), loadGLB("exports/glb/surroundings/corridor.OTT.glb")]);
  // station model: the gltf_matrix maps model -> glTF world (x, z=-y); subtract the scene origin
  const m = mod.clone(true), wrap = new THREE.Group(); wrap.add(m);
  wrap.matrixAutoUpdate = false; wrap.matrix.fromArray(st.gltf_matrix);
  wrap.matrix.elements[12] -= F.ox; wrap.matrix.elements[14] += F.oy;
  wrap.traverse((o) => { if (o.isMesh) { o.castShadow = true; o.receiveShadow = true; } });
  grp.add(wrap);
  // surroundings/equipment are in the nav (window) frame: x = u, glTF z = -v. Rigid about the platform centre.
  const sg = new THREE.Group(), inner = sur.clone(true);
  inner.position.x = -848.783063521849; sg.add(inner);
  sg.rotation.y = world.geo.heading; grp.add(sg);
  sg.traverse((o) => { if (o.isMesh) o.receiveShadow = true; });
  out.surroundings = inner;
  const san = (n) => THREE.PropertyBinding.sanitizeNodeName(n);
  inner.traverse((o) => { if (o.name) out.deviceNodes.set(o.name, o); });
  out.sanitize = san;
  return out;
}

// ------------------------------------------------------------------ track
function sampleEdge(edge, step = 2, a = 0, b = edge.length) {
  const len = b - a, n = Math.max(2, Math.ceil(len / step) + 1), pts = [];
  for (let i = 0; i < n; i++) { const p = edge.geom.at(Math.min(edge.length, a + (i / (n - 1)) * len)); pts.push(p); }
  return pts;
}

function extrude(sections, profile) {   // sections: [{x,y,h(heading)}] ; profile: [[lateral, height]...] closed loop of faces (open strip)
  const pos = [], idx = [], k = profile.length;
  for (const p of sections) {
    const nx = -Math.sin(p.h), ny = Math.cos(p.h);
    for (const [lat, y] of profile) pos.push(p.x + nx * lat, y, -(p.y + ny * lat));
  }
  for (let i = 0; i < sections.length - 1; i++) for (let j = 0; j < k - 1; j++) {
    const a = i * k + j, b = a + 1, c = a + k, d = c + 1;
    idx.push(a, c, b, b, c, d);
  }
  return { pos, idx };
}

/** `cull(edge) -> [[s0, s1], ...]` removes procedural trackwork over those chainages of an edge (where an upstream GLB stands in for it). */
export function buildTrack(scene, world, F, { cull } = {}) {
  const net = world.net, ballast = { pos: [], idx: [] }, rails = { pos: [], idx: [] }, tieM = [];
  const merge = (dst, e) => { const o = dst.pos.length / 3; for (let i = 0; i < e.pos.length; i += 3) dst.pos.push(e.pos[i] - F.ox, e.pos[i + 1], e.pos[i + 2] + F.oy); for (const i of e.idx) dst.idx.push(i + o); };
  const lines = [];                                              // sampled centre-lines for ground picking: [edgeId, x, y]
  for (const edge of Object.values(net.edges)) {
    let runs = [[0, edge.length]];
    for (const [c0, c1] of cull?.(edge) ?? []) runs = runs.flatMap(([a, b]) => (c1 <= a || c0 >= b ? [[a, b]] : [[a, Math.min(b, c0)], [Math.max(a, c1), b]].filter(([x, y]) => y - x > 0.05)));
    for (const [a, b] of runs) {
      const pts = sampleEdge(edge, 2, a, b).map((p) => ({ x: p.x, y: p.y, h: p.heading }));
      for (const p of pts) lines.push({ edge: edge.id, x: p.x, y: p.y });
      merge(ballast, extrude(pts, [[-2.15, -0.5], [-1.55, -0.14], [1.55, -0.14], [2.15, -0.5]]));
      for (const side of [-1, 1]) {
        const c = side * 0.7175;
        merge(rails, extrude(pts, [[c - 0.045, 0], [c + 0.045, 0], [c + 0.045, -0.16], [c + 0.1, -0.16]]));
      }
      for (let s = a + 0.3; s < b; s += 0.62) { const p = edge.geom.at(s); tieM.push(p.x, p.y, p.heading); }
    }
  }
  const mk = (g, mat, shadow = false) => {
    const geo = new THREE.BufferGeometry(); geo.setAttribute("position", new THREE.Float32BufferAttribute(g.pos, 3)); geo.setIndex(g.idx); geo.computeVertexNormals();
    const m = new THREE.Mesh(geo, mat); m.receiveShadow = true; m.castShadow = shadow; m.frustumCulled = false; scene.add(m); return m;
  };
  const gravel = noiseTexture(128, [112, 110, 106], 0.5); gravel.repeat.set(1, 1);
  mk(ballast, new THREE.MeshStandardMaterial({ color: 0x8b8a85, roughness: 1, side: THREE.DoubleSide }));
  mk(rails, new THREE.MeshStandardMaterial({ color: 0x9aa0a6, roughness: 0.35, metalness: 0.85, side: THREE.DoubleSide }));
  const n = tieM.length / 3, ties = new THREE.InstancedMesh(new THREE.BoxGeometry(0.26, 0.17, 2.6), new THREE.MeshStandardMaterial({ color: 0x5d544c, roughness: 0.95 }), n);
  const M = new THREE.Matrix4(), q = new THREE.Quaternion(), up = new THREE.Vector3(0, 1, 0), v = new THREE.Vector3();
  for (let i = 0; i < n; i++) {
    q.setFromAxisAngle(up, tieM[i * 3 + 2]); v.set(tieM[i * 3] - F.ox, -0.2, -(tieM[i * 3 + 1] - F.oy));
    ties.setMatrixAt(i, M.compose(v, q, new THREE.Vector3(1, 1, 1)));
  }
  ties.receiveShadow = true; ties.frustumCulled = false; scene.add(ties);
  return { lines };
}

// ------------------------------------------------------------------ turnouts
/** Switch blades (two point tongues) + a point-indicator stand; the RailwayAssets turnout GLB is a single static mesh, so the moving parts are drawn here. */
export function buildSwitchOne(scene, world, F, sw) {
  const net = world.net;
  const bladeGeo = (buildSwitchOne.bladeGeo ??= new THREE.BoxGeometry(5.5, 0.14, 0.09).translate(2.75, 0, 0));
  const steel = (buildSwitchOne.steel ??= new THREE.MeshStandardMaterial({ color: 0xc8cdd2, roughness: 0.3, metalness: 0.9 }));
  const [eid, end] = sw.toe, E = net.edges[eid];
  const s = end === "end" ? E.length : 0, p = E.geom.at(s), fwd = end === "end" ? p.heading : p.heading + Math.PI;     // pointing into the points
  const [rid, rend] = sw.reverse, RE = net.edges[rid], rp = RE.geom.at(rend === "start" ? Math.min(12, RE.length) : Math.max(0, RE.length - 12));
  const dx = rp.x - p.x, dy = rp.y - p.y, lat = -Math.sin(fwd) * dx + Math.cos(fwd) * dy, div = lat >= 0 ? 1 : -1;
  const g = new THREE.Group(); g.position.copy(F.P(p.x, p.y, 0)); g.rotation.y = fwd;
  const tg = [];
  for (const side of [-1, 1]) { const b = new THREE.Mesh(bladeGeo, steel); b.position.set(0, 0.02, -side * 0.7175); b.castShadow = false; g.add(b); tg.push({ b, side }); }
  const lampMat = new THREE.MeshStandardMaterial({ color: 0xffffff, emissive: 0xffffff, emissiveIntensity: 1.2, roughness: 0.4 });   // per switch (its colour is its state)
  const stand = new THREE.Group(); stand.position.set(1.0, 0, -div * 2.7);
  const postGeo = (buildSwitchOne.postGeo ??= new THREE.CylinderGeometry(0.05, 0.05, 0.9, 8)), lampGeo = (buildSwitchOne.lampGeo ??= new THREE.SphereGeometry(0.16, 12, 8));
  const postMat = (buildSwitchOne.postMat ??= new THREE.MeshStandardMaterial({ color: 0x333840, roughness: 0.7 }));
  const post = new THREE.Mesh(postGeo, postMat); post.position.y = 0.45;
  const lamp = new THREE.Mesh(lampGeo, lampMat); lamp.position.y = 1.0;
  stand.add(post, lamp); g.add(stand); scene.add(g);
  const un = F.anchor(g, p.x, p.y, 0);
  return { sw, group: g, tg, lampMat, div, pos: sw.position, wx: p.x, wy: p.y, fwd, anchor: F.P(p.x, p.y, 1.4), unanchor: un };
}
/** Remove a built switch from the scene and free what it owns (its lamp material; geometry and the other materials are shared). */
export function disposeSwitchOne(scene, o) { scene.remove(o.group); o.unanchor?.(); o.lampMat.dispose(); }
export function buildSwitches(scene, world, F) {
  const out = new Map();
  for (const sw of Object.values(world.net.switches)) out.set(sw.node, buildSwitchOne(scene, world, F, sw));
  return out;
}

export function updateSwitchOne(o, world) {
  const sw = world.net.switches[o.sw.node], pos = sw.position;
  const tgt = pos === "reverse" ? 1 : 0;
  o.k = (o.k ?? tgt) + (tgt - (o.k ?? tgt)) * 0.15;       // eased blade throw
  for (const { b, side } of o.tg) {
    const closing = side === o.div ? o.k : 1 - o.k;
    b.rotation.y = side * (1 - closing) * 0.022; b.position.z = -side * (0.7175 - (1 - closing) * 0.07);
  }
  o.lampMat.color.setHex(sw.blocked ? 0xff3b30 : pos === "reverse" ? 0xffb020 : 0xf4f4f0);
  o.lampMat.emissive.setHex(sw.blocked ? 0xff3b30 : pos === "reverse" ? 0xffb020 : 0xf4f4f0);
}

export function updateSwitches(map, world) { for (const o of map.values()) updateSwitchOne(o, world); }

// ------------------------------------------------------------------ signals
const LAMP = { red: 0xff2a1f, yellow: 0xffc21a, green: 0x2dff6a };
export function buildSignalOne(scene, world, F, sig, src) {
  const pose = world.signalPose(sig), o = src.clone(true), lamps = {};
  o.traverse((n) => {
    if (n.isMesh) {
      n.castShadow = true;
      const mats = Array.isArray(n.material) ? n.material : [n.material];
      const cl = mats.map((m) => { if (/^sig_lamp_/.test(m.name)) { const c = m.clone(); c.emissive = new THREE.Color(LAMP[m.name.slice(9)]); c.emissiveIntensity = 0; lamps[m.name.slice(9)] = c; return c; } return m; });
      n.material = Array.isArray(n.material) ? cl : cl[0];
    }
  });
  const g = new THREE.Group(); g.add(o); g.position.copy(F.P(pose.x, pose.y, 0)); g.rotation.y = pose.yaw; scene.add(g);
  const un = F.anchor(g, pose.x, pose.y, 0);
  return { sig, group: g, lamps, wx: pose.x, wy: pose.y, anchor: F.P(pose.x, pose.y, sig.kind === "mast" ? 5.4 : 1.7), unanchor: un };
}
/** Remove a built signal from the scene and free what it owns (its cloned lamp materials; the GLB geometry is shared). */
export function disposeSignalOne(scene, o) { scene.remove(o.group); o.unanchor?.(); for (const m of Object.values(o.lamps)) m.dispose(); }
export async function buildSignals(scene, world, F) {
  const [mast, dwarf] = await Promise.all([loadGLB("exports/glb/track/signal.generic-mast-3.lod1.glb"), loadGLB("exports/glb/track/signal.generic-dwarf-2.lod1.glb")]);
  const out = new Map();
  for (const sig of world.signals) out.set(sig.id, buildSignalOne(scene, world, F, sig, sig.kind === "mast" ? mast : dwarf));
  return out;
}

export function updateSignalOne(o, world) {
  const held = world.heldSignals.has(o.sig.id), a = held ? Aspect.STOP : world.aspectOf(o.sig);
  const on = a === Aspect.CLEAR ? "green" : a === Aspect.STOP || a === Aspect.RESTRICTING ? "red" : "yellow";
  if (o.aspect === a && o.held === held) return;
  o.aspect = a; o.held = held;
  for (const [k, m] of Object.entries(o.lamps)) m.emissiveIntensity = k === on ? 3.2 : 0.0;
}
export function updateSignals(map, world) { for (const o of map.values()) updateSignalOne(o, world); }

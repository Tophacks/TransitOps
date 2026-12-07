// SPDX-License-Identifier: CC-BY-NC-SA-4.0
// Copyright (c) 2026 Tophacks - see NOTICE (attribution required; commercial use needs a licence)
// Browser playback of a recorded autonomous corridor run (data/run-*.json from scripts/run_corridor_sim.py).
// Spatial chunking: track is built per 2 km tile (merged ribbons), sleepers are instanced lazily near the camera, tiles outside the
// view/distance are culled; stations and trains switch GLB LOD by distance and far trains become markers.
// Failures never produce a black screen: they are listed in the Diagnostics panel and the schematic/timeline keep working.
import * as THREE from "three";
import { GLTFLoader } from "three/addons/loaders/GLTFLoader.js";
import { OrbitControls } from "three/addons/controls/OrbitControls.js";

const $ = (id) => document.getElementById(id);
const diag = [];
const stats = { glb_ok: 0, glb_failed: 0, tiles: 0, tiles_visible: 0, sleeper_tiles: 0 };
function note(m) { diag.push(m); if (diag.length > 80) diag.shift(); $("diag").textContent = diag.join("\n"); }
function fail(m) { note("ERROR " + m); const f = $("fail"); f.hidden = false; f.textContent = (f.textContent ? f.textContent + "\n" : "") + m; }
addEventListener("error", (e) => fail("JS error: " + e.message));
addEventListener("unhandledrejection", (e) => fail("Unhandled: " + (e.reason && e.reason.message || e.reason)));

const ROOT = "./assets";                                  // repository root (serve it: python -m http.server from the repo root)
const W3 = (x, y, h = 0) => new THREE.Vector3(x, h, -y);
const TILE = 2000, GAUGE = 1.435;

// ---------------------------------------------------------------------------------------------- renderer (may fail: diagnostics only)
let renderer = null, scene = null, camera = null, controls = null;
try {
  renderer = new THREE.WebGLRenderer({ antialias: true });
  renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
  $("scene").appendChild(renderer.domElement);
  scene = new THREE.Scene();
  scene.background = new THREE.Color(0xc9d3dc);
  scene.fog = new THREE.Fog(0xc9d3dc, 3000, 12000);
  scene.add(new THREE.HemisphereLight(0xdfe8f0, 0x4a4a40, 1.1));
  const sun = new THREE.DirectionalLight(0xffffff, 2.0); sun.position.set(300, 500, 200); scene.add(sun);
  camera = new THREE.PerspectiveCamera(45, 1, 0.5, 40000);
  camera.position.set(0, 400, 600);
  controls = new OrbitControls(camera, renderer.domElement);
  const ground = new THREE.Mesh(new THREE.PlaneGeometry(400000, 400000), new THREE.MeshStandardMaterial({ color: 0x5b6a45, roughness: 1 }));
  ground.rotation.x = -Math.PI / 2; ground.position.y = -0.4; scene.add(ground);
  note("WebGL renderer created");
} catch (e) {
  fail("WebGL unavailable: " + e.message + " (schematic, timeline and event log still work)");
  renderer = null;
}

// ---------------------------------------------------------------------------------------------- data
let geom = null, runs = null, run = null;
async function getJSON(p) { const r = await fetch(p); if (!r.ok) throw new Error(`${p}: HTTP ${r.status}`); return r.json(); }

// ---------------------------------------------------------------------------------------------- track tiles
const trackTiles = new Map();
const matBallast = renderer && new THREE.MeshStandardMaterial({ color: 0x8a8378, roughness: 1 });
const matRail = renderer && new THREE.MeshStandardMaterial({ color: 0x3b3f44, metalness: 0.6, roughness: 0.5 });
const matTie = renderer && new THREE.MeshStandardMaterial({ color: 0x5a4a3a, roughness: 1 });
const tieGeom = renderer && new THREE.BoxGeometry(0.26, 0.18, 2.6);

function ribbon(poly, off, width, y, pos, idx) {
  const n = poly.length / 2; if (n < 2) return;
  const base = pos.length / 3;
  for (let i = 0; i < n; i++) {
    const i0 = Math.max(0, i - 1), i1 = Math.min(n - 1, i + 1);
    let dx = poly[2 * i1] - poly[2 * i0], dy = poly[2 * i1 + 1] - poly[2 * i0 + 1];
    const l = Math.hypot(dx, dy) || 1; dx /= l; dy /= l;
    const nx = -dy, ny = dx, x = poly[2 * i], yy = poly[2 * i + 1];
    for (const o of [off - width / 2, off + width / 2]) pos.push(x + nx * o, y, -(yy + ny * o));
  }
  for (let i = 0; i < n - 1; i++) { const a = base + 2 * i; idx.push(a, a + 2, a + 1, a + 1, a + 2, a + 3); }
}

function buildTracks() {
  const polysByTile = new Map();
  for (const e of Object.values(geom.edges)) {
    const p = e.pts; let cur = null, ck = null;
    for (let i = 0; i < p.length; i += 2) {
      const k = Math.floor(p[i] / TILE) + "," + Math.floor(p[i + 1] / TILE);
      if (k !== ck) {
        if (cur && i >= 2) cur.push(p[i], p[i + 1]);                 // close the old tile's polyline at the boundary
        ck = k; cur = i >= 2 ? [p[i - 2], p[i - 1]] : [];            // start the new one from the previous point
        if (!polysByTile.has(k)) polysByTile.set(k, []);
        polysByTile.get(k).push(cur);
      }
      cur.push(p[i], p[i + 1]);
    }
  }
  for (const [k, polys] of polysByTile) {
    const [tx, ty] = k.split(",").map(Number);
    const group = new THREE.Group(); group.userData = { cx: (tx + 0.5) * TILE, cy: (ty + 0.5) * TILE, polys };
    if (renderer) {
      const bp = [], bi = [], rp = [], ri = [];
      for (const poly of polys) {
        ribbon(poly, 0, 3.6, -0.3, bp, bi);
        ribbon(poly, GAUGE / 2 + 0.04, 0.11, 0.0, rp, ri); ribbon(poly, -(GAUGE / 2 + 0.04), 0.11, 0.0, rp, ri);
      }
      for (const [pos, idx, mat] of [[bp, bi, matBallast], [rp, ri, matRail]]) {
        if (!idx.length) continue;
        const g = new THREE.BufferGeometry();
        g.setAttribute("position", new THREE.Float32BufferAttribute(pos, 3)); g.setIndex(idx); g.computeVertexNormals(); g.computeBoundingSphere();
        const m = new THREE.Mesh(g, mat); group.add(m);
      }
      scene.add(group);
    }
    trackTiles.set(k, group);
  }
  stats.tiles = trackTiles.size;
  note(`track: ${Object.keys(geom.edges).length} edges in ${stats.tiles} tiles (${TILE} m)`);
}

function addSleepers(group) {
  if (group.userData.ties || !renderer) return;
  const m4 = new THREE.Matrix4(), q = new THREE.Quaternion(), up = new THREE.Vector3(0, 1, 0), s1 = new THREE.Vector3(1, 1, 1);
  const mats = [];
  for (const poly of group.userData.polys) {
    let carry = 0;
    for (let i = 0; i + 3 < poly.length; i += 2) {
      const dx = poly[i + 2] - poly[i], dy = poly[i + 3] - poly[i + 1], L = Math.hypot(dx, dy); if (L < 1e-6) continue;
      const h = Math.atan2(dy, dx); q.setFromAxisAngle(up, h);
      for (let d = carry; d < L; d += 0.65) { m4.compose(new THREE.Vector3(poly[i] + dx * d / L, -0.1, -(poly[i + 1] + dy * d / L)), q, s1); mats.push(m4.clone()); }
      carry = ((carry - L) % 0.65 + 0.65) % 0.65;
    }
  }
  const im = new THREE.InstancedMesh(tieGeom, matTie, mats.length);
  mats.forEach((m, i) => im.setMatrixAt(i, m)); im.instanceMatrix.needsUpdate = true; im.computeBoundingSphere();
  group.add(im); group.userData.ties = im; stats.sleeper_tiles++;
}

// ---------------------------------------------------------------------------------------------- assets (GLB with LOD + diagnostics)
const loader = new GLTFLoader();
const glbCache = new Map();
async function loadGLB(path) {
  if (glbCache.has(path)) return glbCache.get(path);
  const p = loader.loadAsync(path).then((g) => { stats.glb_ok++; return g.scene; }).catch((e) => {
    stats.glb_failed++; note(`GLB failed (${path}): ${e.message || e} -> placeholder box`);
    return new THREE.Mesh(new THREE.BoxGeometry(20, 4, 3), new THREE.MeshStandardMaterial({ color: 0xcc4444 }));
  });
  glbCache.set(path, p);
  return p;
}

const stationGroups = [];
async function buildStations() {
  if (!renderer) return;
  for (const [id, cp] of Object.entries(geom.cps)) {
    if (!cp.station) continue;
    const st = cp.station, lods = [];
    const outer = new THREE.Group();
    const c = Math.cos(cp.heading), s = Math.sin(cp.heading);
    const x = cp.origin[0] + c * st.u, y = cp.origin[1] + s * st.u;
    outer.position.copy(W3(x, y)); outer.rotation.y = cp.heading;
    for (const lod of [0, 2]) {
      const src = await loadGLB(`${ROOT}/${st.glb.replace("{lod}", lod)}`);
      const inner = new THREE.Group(); inner.position.set(0, 0, -st.v); inner.add(src.clone(true)); outer.add(inner); lods.push(inner);
    }
    scene.add(outer);
    stationGroups.push({ id, cp, outer, lods, x, y });
  }
  note(`stations placed: ${stationGroups.map((g) => g.id).join(", ")}`);
}

const trainsView = new Map();
const COLORS = [0xe0a400, 0x3aa0e0, 0xd05050, 0x60c070, 0xb070d0, 0x50c0c0];
async function buildTrains() {
  trainsView.forEach((v) => v.group && scene && scene.remove(v.group)); trainsView.clear();
  let k = 0;
  for (const id of Object.keys(run.trains)) {
    const view = { id, color: COLORS[k++ % COLORS.length], cars: [], group: null, marker: null };
    if (renderer) {
      view.group = new THREE.Group();
      for (const car of run.consist.cars) {
        const lods = [];
        for (const lod of [1, 2]) { const src = await loadGLB(`${ROOT}/exports/glb/${car.spec}.lod${lod}.glb`); const o = src.clone(true); view.group.add(o); lods.push(o); }
        view.cars.push({ lods, rev: car.reversed });
      }
      view.marker = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), new THREE.MeshBasicMaterial({ color: view.color }));
      view.group.add(view.marker); scene.add(view.group);
    }
    trainsView.set(id, view);
  }
}

// ---------------------------------------------------------------------------------------------- playback
let T = 0, playing = true, lastWall = performance.now();
const pose = new Map();                                     // train -> {t, cars:[[x,y,yaw]...], v, ch} at T

function sampleTrain(tr, t) {
  const ts = tr.t; if (!ts.length || t < ts[0] || t > ts[ts.length - 1] + run.sample_dt_s) return null;
  let lo = 0, hi = ts.length - 1;
  while (lo < hi) { const m = (lo + hi + 1) >> 1; if (ts[m] <= t) lo = m; else hi = m - 1; }
  const j = Math.min(lo + 1, ts.length - 1), a = tr.cars[lo], b = tr.cars[j];
  const f = j === lo || ts[j] - ts[lo] > 3 * run.sample_dt_s ? 0 : (t - ts[lo]) / (ts[j] - ts[lo]);
  const cars = [];
  for (let i = 0; i < a.length; i += 3) {
    let dy = b[i + 2] - a[i + 2]; dy = Math.atan2(Math.sin(dy), Math.cos(dy));
    cars.push([a[i] + (b[i] - a[i]) * f, a[i + 1] + (b[i + 1] - a[i + 1]) * f, a[i + 2] + dy * f]);
  }
  return { cars, v: tr.v[lo], ch: tr.ch[lo] + (tr.ch[j] - tr.ch[lo]) * f, ph: tr.ph[lo] };
}

function applyTrains() {
  const camPos = camera ? camera.position : null;
  pose.clear();
  for (const [id, view] of trainsView) {
    const p = sampleTrain(run.trains[id], T);
    if (!p) { if (view.group) view.group.visible = false; continue; }
    pose.set(id, p);
    if (!view.group) continue;
    view.group.visible = true;
    const lead = p.cars[0], d = camPos ? Math.hypot(camPos.x - lead[0], -camPos.z - lead[1]) : 0;
    const far = d > 2500, mid = d > 600;
    view.marker.visible = far;
    if (far) {
      const first = p.cars[0], last = p.cars[p.cars.length - 1];
      const dx = first[0] - last[0], dy = first[1] - last[1], L = Math.hypot(dx, dy) + 25;
      view.marker.position.copy(W3((first[0] + last[0]) / 2, (first[1] + last[1]) / 2, 8));
      view.marker.scale.set(L, 10, 10); view.marker.rotation.set(0, Math.atan2(dy, dx), 0);
    }
    view.cars.forEach((c, i) => {
      const q = p.cars[i], o = c.lods;
      o[0].visible = !far && !mid; o[1].visible = !far && mid;
      for (const m of o) { m.position.copy(W3(q[0], q[1])); m.rotation.y = q[2] + (c.rev ? Math.PI : 0); }
    });
  }
}

function applyLOD() {
  if (!camera) return;
  stats.tiles_visible = 0;
  for (const g of trackTiles.values()) {
    const d = Math.hypot(camera.position.x - g.userData.cx, -camera.position.z - g.userData.cy);
    g.visible = d < 14000; if (g.visible) stats.tiles_visible++;
    if (d < 900) addSleepers(g);
    if (g.userData.ties) g.userData.ties.visible = d < 1100;
  }
  for (const s of stationGroups) {
    const d = Math.hypot(camera.position.x - s.x, -camera.position.z - s.y);
    s.lods[0].visible = d < 500; s.lods[1].visible = d >= 500;
  }
}

// ---------------------------------------------------------------------------------------------- cameras
const tmp = new THREE.Vector3();
function updateCamera(dt) {
  if (!camera) return;
  const mode = $("camera").value; controls.enabled = mode === "free";
  const st = geom.cps[$("station").value] || geom.cps.FF, tr = pose.get($("train").value) || [...pose.values()][0];
  if (mode === "follow" && tr) {
    const q = tr.cars[0], h = q[2], dir = new THREE.Vector3(Math.cos(h), 0, -Math.sin(h));
    const want = W3(q[0], q[1], 14).addScaledVector(dir, -48).add(new THREE.Vector3(-dir.z * 10, 0, dir.x * 10));
    camera.position.lerp(want, Math.min(1, dt * 3)); camera.up.set(0, 1, 0); camera.lookAt(W3(q[0], q[1], 3).addScaledVector(dir, 25));
  } else if (mode === "trackside") {
    const c = Math.cos(st.heading), s = Math.sin(st.heading), u = st.station ? st.station.u : st.length / 2;
    const px = st.origin[0] + c * u - s * (st.lateral[0] + 14), py = st.origin[1] + s * u + c * (st.lateral[0] + 14);
    camera.position.copy(W3(px, py, 3)); camera.up.set(0, 1, 0);
    camera.lookAt(W3(st.origin[0] + c * (u + 30) - s * st.lateral[0], st.origin[1] + s * (u + 30) + c * st.lateral[0], 2));
  } else if (mode === "overhead") {
    const c = Math.cos(st.heading), s = Math.sin(st.heading), u = st.station ? st.station.u : st.length / 2;
    const cx = st.origin[0] + c * u, cy = st.origin[1] + s * u, H = st.kind === "terminal-ladder" ? 520 : (st.kind === "loop" ? 300 : 160);
    camera.position.copy(W3(cx, cy, H)); camera.up.copy(new THREE.Vector3(Math.cos(st.heading), 0, -Math.sin(st.heading)));
    camera.lookAt(W3(cx, cy, 0));
  } else if (mode === "free") controls.update();
}

// ---------------------------------------------------------------------------------------------- schematic + events
const sch = $("schematic"), g2 = sch.getContext("2d");
function drawSchematic() {
  const W = sch.width, H = sch.height, L = geom.length_m, X = (ch) => 24 + (ch / (L + 1500)) * (W - 48);
  g2.clearRect(0, 0, W, H); g2.font = "11px system-ui"; g2.fillStyle = "#9fb0c0";
  g2.strokeStyle = "#566"; g2.lineWidth = 2; g2.beginPath(); g2.moveTo(X(0), H / 2); g2.lineTo(X(L + 1200), H / 2); g2.stroke();
  for (const id of geom.order) {
    const cp = geom.cps[id], x = X(cp.s0), w = Math.max(6, (cp.length / (L + 1500)) * (W - 48));
    g2.fillStyle = cp.kind === "loop" ? "#46607a" : "#6a8a5a"; g2.fillRect(x, H / 2 - 9, w, 18);
    g2.fillStyle = "#c8d4de"; g2.fillText(id === "OTT" ? "Ottawa" : cp.name.split(" (")[0], x - 4, 14);
    g2.fillText(`${(cp.s0 / 1000).toFixed(1)} km`, x - 4, H - 6);
  }
  for (const [id, p] of pose) {
    const view = trainsView.get(id), col = "#" + (view ? view.color : 0xffffff).toString(16).padStart(6, "0");
    const x = X(p.ch), lane = p.cars[0][2], up = Math.cos(lane) > 0 ? -1 : 1;
    g2.fillStyle = col; g2.fillRect(x - 151 / (L + 1500) * (W - 48) * (up < 0 ? 1 : 0), H / 2 + (up < 0 ? -26 : 12), Math.max(10, 151 / (L + 1500) * (W - 48)), 12);
    g2.fillStyle = "#e6ebf0"; g2.fillText(`${id} ${(p.v * 3.6).toFixed(0)} km/h`, x + 2, H / 2 + (up < 0 ? -30 : 36));
  }
  g2.fillStyle = "#9fb0c0"; g2.textAlign = "right"; g2.fillText(`t = ${fmt(T)}`, W - 10, H - 6); g2.textAlign = "left";
}
const fmt = (t) => `${Math.floor(t / 3600)}:${String(Math.floor(t / 60) % 60).padStart(2, "0")}:${String(Math.floor(t % 60)).padStart(2, "0")}`;

function describe(e) {
  switch (e.type) {
    case "spawn": return `appears at ${e.cp} track ${e.track}`;
    case "depart": return `departs ${e.cp}` + (e.delay_s > 5 ? ` (+${e.delay_s.toFixed(0)} s)` : "");
    case "arrive": return `stops at ${e.cp} track ${e.track} (${e.stop_error_m >= 0 ? "+" : ""}${e.stop_error_m} m)`;
    case "hold": return `holds at ${e.cp} track ${e.track}`;
    case "waiting": return `waits at ${e.at}: ${e.reason.slice(0, 70)}`;
    case "doors_open": return `doors open ${e.cp} (${e.platforms.join("/")}) ${e.boarding}`;
    case "reverse": return `reverses at ${e.cp} (${e.leading} leading)`;
    case "despawn": return `leaves service at ${e.cp}`;
    case "authority": return `movement authority to ${e.to} T${e.track} [${e.aspect}]`;
    default: return JSON.stringify(e);
  }
}
let evEls = [];
function buildEvents() {
  const box = $("events"); box.textContent = ""; evEls = [];
  const all = $("evfilter").value === "all";
  for (const e of run.events) {
    if (!all && ["authority", "boarding_window"].includes(e.type)) continue;
    const d = document.createElement("div"); d.textContent = `${fmt(e.t)}  ${e.train || ""}  ${describe(e)}`;
    d.onclick = () => { T = Math.max(0, e.t - 15); if (e.train) $("train").value = e.train; };
    box.appendChild(d); evEls.push([e.t, d]);
  }
}
function markEvents() { let last = null; for (const [t, d] of evEls) { d.classList.remove("cur"); if (t <= T) last = d; } if (last) { last.classList.add("cur"); } }

// ---------------------------------------------------------------------------------------------- main
async function loadRun(name) {
  run = await getJSON(`data/${runs[name].file}`);
  T = 0; $("time").max = Math.ceil(run.end_time_s);
  $("train").innerHTML = Object.keys(run.trains).map((t) => `<option>${t}</option>`).join("");
  buildEvents(); await buildTrains();
  note(`run ${name}: ${Object.keys(run.trains).length} trains, ${run.events.length} events, ${run.end_time_s.toFixed(0)} s, overlaps=${run.metrics.overlaps}`);
}

function frame(now) {
  const dt = Math.min(0.1, (now - lastWall) / 1000); lastWall = now;
  if (run) {
    if (playing) { T += dt * Number($("speed").value); if (T > run.end_time_s) T = 0; }
    $("time").value = T; $("clock").textContent = fmt(T);
    applyTrains();
    if (renderer) {
      try {
        applyLOD(); updateCamera(dt);
        const w = $("scene").clientWidth, h = $("scene").clientHeight;
        if (renderer.domElement.width !== w * renderer.getPixelRatio()) { renderer.setSize(w, h); camera.aspect = w / h; camera.updateProjectionMatrix(); }
        renderer.render(scene, camera);
        if (Math.floor(now / 1000) !== frame.sec) { frame.sec = Math.floor(now / 1000); note(`render: ${renderer.info.render.calls} calls, ${renderer.info.render.triangles} tris, tiles ${stats.tiles_visible}/${stats.tiles}, sleeper tiles ${stats.sleeper_tiles}, glb ok/failed ${stats.glb_ok}/${stats.glb_failed}`); }
      } catch (e) { fail("render failed: " + e.message); renderer = null; }
    }
    drawSchematic(); markEvents();
  }
  requestAnimationFrame(frame);
}

async function main() {
  geom = await getJSON("data/geometry.json"); runs = await getJSON("data/runs.json");
  $("scenario").innerHTML = Object.keys(runs).map((k) => `<option value="${k}">${k} – ${runs[k].description.slice(0, 60)}</option>`).join("");
  $("station").innerHTML = geom.order.map((k) => `<option value="${k}">${geom.cps[k].name}</option>`).join("");
  $("station").value = "FF";
  const fitSch = () => { sch.width = Math.max(300, sch.clientWidth); sch.height = 150; }; fitSch(); addEventListener("resize", fitSch);
  buildTracks(); await buildStations();
  await loadRun($("scenario").value);
  if (camera && controls) { const o = geom.cps.FF.origin; controls.target.copy(W3(o[0], o[1], 0)); camera.position.copy(W3(o[0] - 200, o[1] - 400, 250)); controls.update(); }
  $("scenario").onchange = () => loadRun($("scenario").value);
  $("play").onclick = () => { playing = !playing; $("play").textContent = playing ? "Pause" : "Play"; };
  $("time").oninput = () => { T = Number($("time").value); };
  $("evfilter").onchange = buildEvents;
  window.corridorDemo = { get T() { return T; }, set T(v) { T = v; }, stats, run: () => run, pose, diag };   // for automated tests
  requestAnimationFrame(frame);
}
main().catch((e) => fail("startup failed: " + e.message));

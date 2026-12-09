// SPDX-License-Identifier: CC-BY-NC-SA-4.0
// Copyright (c) 2026 Tophacks - see NOTICE (attribution required; commercial use needs a licence)
// Passengers page (viewer/passengers.html): a station from passengers/data/stations, its example scenario, the
// passenger simulation (passengers.js, a port of passengers/sim.py) and simple procedural people drawn with
// instancing. Nav frame (x along the tracks, y left, z up) -> three.js (x, z, -y), as the station GLBs.
import * as THREE from "three";
import { OrbitControls } from "three/addons/controls/OrbitControls.js";
import { GLTFLoader } from "three/addons/loaders/GLTFLoader.js";
import { RoomEnvironment } from "three/addons/environments/RoomEnvironment.js";
import { PassengerSim } from "./passengers.js";

const ROOT = "..";
const $ = (id) => document.getElementById(id);
const V = (x, y, z = 0) => new THREE.Vector3(x, z, -y);
async function loadJSON(p) { const r = await fetch(p); if (!r.ok) throw new Error(`${p}: ${r.status}`); return r.json(); }

// ------------------------------------------------------------------ scene
const host = $("scene");
const renderer = new THREE.WebGLRenderer({ antialias: true });
renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
renderer.toneMapping = THREE.AgXToneMapping;
host.appendChild(renderer.domElement);
const scene = new THREE.Scene();
scene.background = new THREE.Color(0xc9d3dc);
scene.fog = new THREE.Fog(0xc9d3dc, 150, 900);
scene.environment = new THREE.PMREMGenerator(renderer).fromScene(new RoomEnvironment(), 0.04).texture;
const sun = new THREE.DirectionalLight(0xffffff, 2.0); sun.position.set(40, 60, 30); scene.add(sun);
scene.add(new THREE.HemisphereLight(0xdfe8f0, 0x4a4a40, 0.7));
const camera = new THREE.PerspectiveCamera(40, 1, 0.1, 3000);
const controls = new OrbitControls(camera, renderer.domElement);
const ground = new THREE.Mesh(new THREE.PlaneGeometry(6000, 6000), new THREE.MeshStandardMaterial({ color: 0x5d6a47, roughness: 1 }));
ground.rotation.x = -Math.PI / 2; ground.position.y = -0.8; scene.add(ground);
function resize() { const w = host.clientWidth, h = host.clientHeight; renderer.setSize(w, h); camera.aspect = w / h; camera.updateProjectionMatrix(); }
addEventListener("resize", resize);

const loader = new GLTFLoader();
const mat = (color, o = {}) => new THREE.MeshStandardMaterial({ color, roughness: 0.8, ...o });
const box = (w, h, d, m) => new THREE.Mesh(new THREE.BoxGeometry(w, h, d), m);

// ------------------------------------------------------------------ people (instanced simple figures)
// Proportions of an unbranded generic figure, scaled to each person's height (1.75 m reference).
const CAP = 4000;
const PART = {
  leg: { geo: new THREE.BoxGeometry(0.13, 0.82, 0.13).translate(0, -0.41, 0) },
  torso: { geo: new THREE.BoxGeometry(0.24, 0.6, 0.38).translate(0, 0.3, 0) },
  arm: { geo: new THREE.BoxGeometry(0.09, 0.6, 0.09).translate(0, -0.3, 0) },
  head: { geo: new THREE.SphereGeometry(0.115, 10, 8) },
  case: { geo: new THREE.BoxGeometry(0.42, 0.55, 0.22).translate(0, 0.275, 0) },
  ring: { geo: new THREE.RingGeometry(0.28, 0.36, 16).rotateX(-Math.PI / 2) },
};
const inst = {};
for (const [k, p] of Object.entries(PART)) {
  const n = k === "leg" || k === "arm" ? 2 * CAP : CAP;
  const m = new THREE.InstancedMesh(p.geo, new THREE.MeshStandardMaterial({ roughness: 0.85 }), n);
  m.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
  m.count = 0; m.frustumCulled = false;
  inst[k] = m; scene.add(m);
}
const TOPS = [0x2f4b7c, 0x8c2d2d, 0x3d6b45, 0x444444, 0xc9a227, 0x6a4c93, 0xd9d9d9, 0x1f7a8c, 0xa0522d, 0x222a35];
const BOTTOMS = [0x1c2433, 0x2b2b2b, 0x4a4a52, 0x2e3b55, 0x5b4636, 0x30302a];
const SKIN = [0xf1c27d, 0xe0ac69, 0xc68642, 0x8d5524, 0x5c3a1e, 0xffdbac];
const CASES = [0x111111, 0x2c3e50, 0x7f1d1d, 0x3f6212];
const STATE_COL = { waiting: 0x2d8cf0, queueing: 0x2bb24c, wait_info: 0xe0b000, to_wait_info: 0xe0b000, at_staff: 0xe0b000, to_staff: 0xe0b000,
                    missed: 0xdd2233, to_concourse_missed: 0xdd2233, no_accessible_route: 0xdd2233, waiting_no_door: 0xdd2233, exiting: 0xa050d0 };
function hash(i, k) { let h = (i * 2654435761 + k * 40503) >>> 0; h ^= h >>> 13; h = Math.imul(h, 1274126177) >>> 0; return (h ^ (h >>> 16)) >>> 0; }
const look = new Map();   // agent id -> {h, top, bottom, skin, case, yaw, phase}
function lookOf(a) {
  let L = look.get(a.id);
  if (!L) {
    L = { h: 1.55 + 0.35 * (hash(a.id, 1) % 1000) / 1000, top: TOPS[hash(a.id, 2) % TOPS.length], bottom: BOTTOMS[hash(a.id, 3) % BOTTOMS.length],
          skin: SKIN[hash(a.id, 4) % SKIN.length], case: CASES[hash(a.id, 5) % CASES.length], yaw: 0, phase: 0, x: a.x, y: a.y };
    look.set(a.id, L);
  }
  return L;
}
const M = new THREE.Matrix4(), B = new THREE.Matrix4(), T = new THREE.Matrix4(), R = new THREE.Matrix4(), C = new THREE.Color();
function put(mesh, i, base, tx, ty, tz, rotZ, color) {
  T.makeTranslation(tx, ty, tz); R.makeRotationZ(rotZ);
  M.multiplyMatrices(base, T).multiply(R);
  mesh.setMatrixAt(i, M); mesh.setColorAt(i, C.setHex(color));
}
function drawPeople(list, staffFigs) {
  let n = 0, nc = 0;
  const all = list.concat(staffFigs);
  for (const a of all) {
    const L = a.staff ? a.look : lookOf(a);
    const moving = a.staff ? false : sim.activity(a) !== null;
    const hd = a.staff ? null : sim.heading(a);
    if (hd !== null) L.yaw = hd;
    else if (!a.staff && (a.state === "waiting" || a.state === "queueing") && a.face) L.yaw = faceYaw(a);
    const step = Math.hypot(a.x - L.x, a.y - L.y); L.x = a.x; L.y = a.y;
    L.phase += step * 3.2;
    const sw = moving ? 0.55 * Math.sin(L.phase) : 0;
    const s = L.h / 1.75;
    B.compose(V(a.x, a.y, a.z), new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), L.yaw), new THREE.Vector3(s, s, s));
    put(inst.leg, 2 * n, B, 0, 0.84, 0.1, sw, L.bottom);
    put(inst.leg, 2 * n + 1, B, 0, 0.84, -0.1, -sw, L.bottom);
    put(inst.torso, n, B, 0, 0.84, 0, 0, L.top);
    put(inst.arm, 2 * n, B, 0, 1.40, 0.235, -0.8 * sw, L.top);
    put(inst.arm, 2 * n + 1, B, 0, 1.40, -0.235, 0.8 * sw, L.top);
    put(inst.head, n, B, 0, 1.58, 0, 0, L.skin);
    put(inst.ring, n, B, 0, 0.02, 0, 0, a.staff ? 0xc8ff00 : (a.kind === "alight" ? STATE_COL.exiting : (STATE_COL[a.state] ?? 0x888888)));
    if (!a.staff && a.luggage) { put(inst.case, nc, B, -0.15, 0, -0.38, 0, L.case); nc++; }
    n++;
    if (n >= CAP) break;
  }
  for (const k of ["torso", "head", "ring"]) inst[k].count = n;
  inst.leg.count = inst.arm.count = 2 * n; inst.case.count = nc;
  for (const m of Object.values(inst)) { m.instanceMatrix.needsUpdate = true; if (m.instanceColor) m.instanceColor.needsUpdate = true; }
}
function faceYaw(a) {
  for (const p of nav.platforms) for (const f of p.faces) if (f.id === a.face && p.id === a.plat) return f.side > 0 ? -Math.PI / 2 : Math.PI / 2;
  return lookOf(a).yaw;
}

// ------------------------------------------------------------------ station drawing
let nav = null, scenario = null, params = null, sim = null, world = null, staffFigs = [], boardTex = null, pidTex = [], trainGroups = [];
let playing = true, followId = null, lastBoard = -1, texById = new Map();

function canvasTex(w, h) {
  const c = document.createElement("canvas"); c.width = w; c.height = h;
  const t = new THREE.CanvasTexture(c); t.colorSpace = THREE.SRGBColorSpace;
  return { c, t, g: c.getContext("2d") };
}
function hhmm(t) { const m = Math.floor(t / 60), s = Math.floor(t % 60); return `${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`; }

function drawBoard(tex, title, trains) {
  const { g, c, t } = tex;
  g.fillStyle = "#0b0f14"; g.fillRect(0, 0, c.width, c.height);
  g.fillStyle = "#ffcc33"; g.font = "bold 28px monospace"; g.fillText(title, 14, 36);
  g.font = "24px monospace";
  trains.slice(0, 6).forEach((tr, i) => {
    const ann = sim.t >= tr.announce_s;
    const status = sim.t >= tr.depart_s ? "departed" : (tr.doors_open ? "boarding" : (ann ? `track ${tr.track_now}` : "track —"));
    g.fillStyle = sim.t >= tr.depart_s ? "#667" : "#e8f0ff";
    g.fillText(`${hhmm(tr.depart_s)}  ${tr.id.padEnd(8)} ${status}`, 14, 76 + 34 * i);
  });
  t.needsUpdate = true;
}

async function buildStation(id) {
  if (world) scene.remove(world);
  world = new THREE.Group(); scene.add(world);
  pidTex = []; trainGroups = []; staffFigs = []; look.clear();
  nav = await loadJSON(`${ROOT}/passengers/data/stations/${id}.nav.json`);
  scenario = await loadJSON(`${ROOT}/passengers/data/scenarios/${id}.example.json`);
  const xs = nav.platforms.flatMap((p) => [p.x0, p.x1]), x0 = Math.min(...xs) - 120, x1 = Math.max(...xs) + 120;
  // tracks: ballast and rails along the nav x axis (corridor stations: the window drawn straight)
  const rail = mat(0x6b6b6b, { metalness: 0.6, roughness: 0.4 }), ballast = mat(0x7a756c, { roughness: 1 });
  for (const t of nav.tracks) {
    const g = box(x1 - x0, 0.3, 3.2, ballast); g.position.copy(V(0.5 * (x0 + x1), t.y, -0.35)); world.add(g);
    for (const o of [-0.7175, 0.7175]) { const r = box(x1 - x0, 0.16, 0.07, rail); r.position.copy(V(0.5 * (x0 + x1), t.y + o, -0.08)); world.add(r); }
  }
  // platforms (always drawn; the station model, when loaded, sits on top)
  const concrete = mat(0xb9b6ae), edge = mat(0xe8c21a);
  for (const p of nav.platforms) {
    const h = p.z + 0.75, sl = box(p.x1 - p.x0, h, p.y_hi - p.y_lo, concrete);
    sl.position.copy(V(0.5 * (p.x0 + p.x1), 0.5 * (p.y_lo + p.y_hi), p.z - h / 2)); world.add(sl);
    for (const f of p.faces) { const e = box(p.x1 - p.x0, 0.01, 0.6, edge); e.position.copy(V(0.5 * (p.x0 + p.x1), f.edge_y + f.side * 0.3, p.z + 0.006)); world.add(e); }
  }
  // walking network: tunnels, stairs, ramps, elevators drawn as lines
  const KIND = { walk: 0x666666, stairs: 0xff8800, ramp: 0x22aa55, elevator: 0x2277ff };
  const nodes = new Map(nav.nodes.map((n) => [n.id, n]));
  for (const e of nav.edges) {
    const a = nodes.get(e.a), b = nodes.get(e.b);
    const geo = new THREE.BufferGeometry().setFromPoints([V(a.x, a.y, a.z + 0.05), V(b.x, b.y, b.z + 0.05)]);
    world.add(new THREE.Line(geo, new THREE.LineBasicMaterial({ color: KIND[e.kind] ?? 0x666666 })));
  }
  for (const n of nav.nodes) if (n.kind === "tunnel" && n.id.endsWith(".street")) {
    const t = box(4, 2.7, 3.4, mat(0x8d8a84, { transparent: true, opacity: 0.35 })); t.position.copy(V(n.x, n.y, n.z + 1.35)); world.add(t);
  }
  const c = nodes.get("concourse"), en = nodes.get("entrance");
  // placeholders, hidden when the generic surroundings + equipment GLB loads (exports/glb/surroundings/<id>.glb)
  const ph = new THREE.Group(); world.add(ph);
  texById = new Map();
  const hall = box(24, 0.1, 14, mat(0xd8d2c4)); hall.position.copy(V(c.x, c.y, 0.0)); ph.add(hall);
  const door = box(3, 2.4, 0.3, mat(0x334455)); door.position.copy(V(en.x, en.y, 1.2)); ph.add(door);
  // information equipment
  const dark = mat(0x1d232b), pole = mat(0x30343a, { metalness: 0.5 });
  for (const d of nav.devices) {
    if (d.kind === "departure_board") {
      boardTex = canvasTex(640, 300); texById.set(d.id, boardTex);
      const m = box(3.2, 1.5, 0.12, dark);
      m.material = [dark, dark, dark, dark, new THREE.MeshBasicMaterial({ map: boardTex.t, toneMapped: false }), dark];
      m.position.copy(V(d.x, d.y, d.z)); ph.add(m);
      const p = box(0.12, d.z, 0.12, pole); p.position.copy(V(d.x, d.y + 0.15, d.z / 2)); ph.add(p);
    } else if (d.kind === "platform_display") {
      const tx = canvasTex(320, 110);
      pidTex.push({ tex: tx, dev: d }); texById.set(d.id, tx);
      const m = box(1.4, 0.5, 0.1, dark);
      m.material = [dark, dark, dark, dark, new THREE.MeshBasicMaterial({ map: tx.t, toneMapped: false }), dark];
      m.position.copy(V(d.x, d.y, d.z)); m.rotation.y = Math.PI / 2; ph.add(m);
      const p = box(0.08, 2.4, 0.08, pole); p.position.copy(V(d.x, d.y, d.z - 1.4)); ph.add(p);
    } else if (d.kind === "pa_speaker") {
      const m = new THREE.Mesh(new THREE.ConeGeometry(0.16, 0.35, 10, 1, true), mat(0xdddddd, { side: THREE.DoubleSide }));
      m.position.copy(V(d.x, d.y, d.z)); m.rotation.z = Math.PI / 2; m.userData.speaker = true; ph.add(m);
      const p = box(0.06, 3.2, 0.06, pole); p.position.copy(V(d.x, d.y, d.z - 1.6)); ph.add(p);
    } else if (d.kind === "wayfinding_sign") {
      const m = box(1.6, 0.45, 0.08, mat(0x24303c)); m.position.copy(V(d.x, d.y, d.z)); ph.add(m);
    } else if (d.kind === "staff_post") {
      const desk = box(1.8, 1.05, 0.7, mat(0x6d5a44)); desk.position.copy(V(d.x, d.y, 0.52)); ph.add(desk);
      staffFigs.push({ staff: true, x: d.x, y: d.y + 0.7, z: 0, look: { h: 1.75, top: 0xc8ff00, bottom: 0x1c2433, skin: SKIN[1], yaw: -Math.PI / 2, phase: 0 } });
    }
  }
  // trains: simple bodies shown while at the platform, doors lit when open
  for (const tr of scenario.trains) {
    const g = new THREE.Group(); g.visible = false; world.add(g);
    const ty = nav.tracks.find((t) => t.number === tr.track)?.y ?? 0;
    const dx = tr.doors.length ? [Math.min(...tr.doors) - 14, Math.max(...tr.doors) + 14] : [0, 0];
    const body = box(dx[1] - dx[0], 4.2, 3.0, mat(0x2f6b3a, { roughness: 0.5 })); body.position.set(0.5 * (dx[0] + dx[1]), 2.55, 0); g.add(body);
    const doorMat = mat(0x333333, { emissive: 0x000000 });
    for (const x of tr.doors) for (const sgn of [-1, 1]) { const d = box(1.3, 2.0, 0.05, doorMat); d.position.set(x, 1.5, sgn * 1.53); g.add(d); }
    g.userData = { tr, doorMat, dx };
    g.position.z = -ty;
    trainGroups.push(g);
  }
  if ($("glb").checked) { await loadStationModel(id); await loadSurroundings(id, ph); }
  const cx = 0.5 * (Math.min(...xs) + Math.max(...xs)), cy = 0.5 * (Math.min(...nav.platforms.map((p) => p.y_lo)) + c.y);
  controls.target.copy(V(cx, cy, 0)); camera.position.copy(V(cx - 60, cy - 90, 70));
  $("stinfo").textContent = `${nav.name}. ${nav.platforms.length} platforms, ${nav.tracks.length} tracks, ${nav.devices.length} devices. ` +
    (nav.frame.kind === "cp_window" ? "Corridor station drawn in its CP window frame (straightened)." : "");
}

async function loadStationModel(id) {
  let file = null, place = null;
  if (id.startsWith("gta.")) file = id === "gta.toronto-union" ? null : `exports/glb/stations/${id}.lod1.glb`;
  else if (id.startsWith("terminal.")) file = "exports/glb/stations/terminal.generic-union-style.n6.glb";
  else if (nav.station_model) { file = nav.station_model.glb.replace("{lod}", "1"); place = nav.station_model; }
  if (!file) return;
  try {
    const g = (await loader.loadAsync(`${ROOT}/${file}`)).scene;
    if (place) {   // nav.station_model: model origin, yaw and mirror in the nav frame (passengers/stations.py)
      const inner = new THREE.Group(); inner.add(g);
      if (place.mirror) inner.scale.z = -1;
      const outer = new THREE.Group(); outer.add(inner);
      outer.position.copy(V(place.x, place.y, 0)); outer.rotation.y = place.yaw;
      world.add(outer); return;
    }
    world.add(g);
  } catch (e) { $("stinfo").textContent += ` Station model not loaded (${e.message}).`; }
}

async function loadSurroundings(id, ph) {
  try {
    const g = (await loader.loadAsync(`${ROOT}/exports/glb/surroundings/${id}.glb`)).scene;
    world.add(g);
    ph.visible = false;
    // live text on the equipment screens: nodes named "<device id>/EQ_screen*" (sanitised by GLTFLoader)
    const san = (n) => THREE.PropertyBinding.sanitizeNodeName(n);
    const byName = new Map();
    for (const [dev, tx] of texById) for (const sfx of ["", "_back", "_front"]) byName.set(san(`${dev}/EQ_screen${sfx}`), tx);
    g.traverse((o) => {
      const tx = o.isMesh ? byName.get(o.name) : null;
      if (tx) o.material = new THREE.MeshBasicMaterial({ map: tx.t, toneMapped: false });
    });
  } catch (e) { $("stinfo").textContent += ` Surroundings not loaded (${e.message}).`; }
}

function restart() {
  const sc = structuredClone(scenario);
  sc.seed = Math.max(1, parseInt($("seed").value, 10) || 1);
  for (const t of sc.trains) { t.board = parseInt($("board").value, 10) || 0; t.alight = parseInt($("alight").value, 10) || 0; }
  sim = new PassengerSim(nav, sc, params);
  sim.t0wall = null; followId = null; lastBoard = -1; look.clear();
  // start a little before the first arrivals
  const first = Math.min(...sc.trains.map((t) => t.depart_s)) - params.arrive_early_s.value - 30;
  while (sim.t < Math.max(0, first)) sim.step();
  $("events").textContent = "";
}

// ------------------------------------------------------------------ panel text
const SRC = { board: "read the departure board", pa: "heard the PA", staff: "asked staff", platform_display: "read the platform display" };
function eventText(e) {
  const who = e.agent !== undefined ? `#${e.agent}` : "";
  switch (e.event) {
    case "enter": return `${who} enters for ${e.train}${e.reduced_mobility ? " (step-free route)" : ""}${e.luggage ? " with a suitcase" : ""}`;
    case "info": return `${who} ${SRC[e.source] ?? e.source}: track ${e.track}`;
    case "pa": return `PA: ${e.train} departs from track ${e.track}`;
    case "track_change": return `TRACK CHANGE: ${e.train} now on track ${e.track}`;
    case "doors_open": return `${e.train} doors open (${e.doors} doors)`;
    case "doors_closed": return `${e.train} doors closed, ${e.left_behind} left behind`;
    case "board": return `${who} boards ${e.train} after ${Math.round(e.wait_s)} s`;
    case "missed": return `${who} missed ${sim.agents[e.agent].train}`;
    case "no_accessible_route": return `${who} has no step-free route: needs staff assistance`;
    case "on_platform": return null;
    case "alight": return null;
    case "exit": return null;
    default: return `${who} ${e.event}`;
  }
}
let shown = 0;
function panel() {
  $("clock").textContent = `t = ${hhmm(sim.t)}  (scenario time)`;
  const counts = {};
  for (const a of sim.agents) counts[a.state] = (counts[a.state] || 0) + 1;
  const vis = sim.visible().length;
  $("stats").textContent = `In the station: ${vis}. ` + Object.entries(counts).map(([k, v]) => `${k} ${v}`).join(", ");
  $("trains").innerHTML = sim.trains.map((tr) => {
    let b = 0, m = 0;
    for (const a of sim.agents) if (a.ti === sim.tidx.get(tr.id) && a.kind === "board") { if (a.state === "boarded") b++; else if (a.state === "missed" || a.state === "to_concourse_missed") m++; }
    return `${tr.id}: track ${tr.track_now}, arr ${hhmm(tr.arrive_s)} dep ${hhmm(tr.depart_s)} — boarded ${b}, left behind ${m}`;
  }).join("<br>");
  const ev = $("events");
  let txt = "";
  for (; shown < sim.events.length; shown++) { const s = eventText(sim.events[shown]); if (s) txt += `${hhmm(sim.events[shown].t)} ${s}\n`; }
  if (txt) { ev.textContent = (txt + ev.textContent).slice(0, 6000); }
}

// ------------------------------------------------------------------ loop
let last = performance.now(), panelT = 0;
function frame(now) {
  const dt = Math.min(0.1, (now - last) / 1000); last = now;
  if (sim && playing) {
    const target = sim.t + dt * Number($("speed").value);
    while (sim.t < target) sim.step();
    if (sim.t > sim.horizon()) playing = false;
  }
  if (sim) {
    drawPeople(sim.visible(), staffFigs);
    for (const g of trainGroups) {
      const { tr } = g.userData, live = sim.trains[sim.tidx.get(tr.id)];
      g.visible = sim.t >= tr.arrive_s && sim.t < tr.depart_s;
      g.position.z = -(nav.tracks.find((t) => t.number === live.track_now)?.y ?? 0);
      g.userData.doorMat.emissive.setHex(live.doors_open ? 0x22aa33 : 0x000000);
    }
    const sec = Math.floor(sim.t);
    if (sec !== lastBoard) {
      lastBoard = sec;
      if (boardTex) drawBoard(boardTex, "DEPARTURES", sim.trains);
      for (const { tex, dev } of pidTex) drawBoard(tex, `Tracks ${dev.tracks.join(", ")}`, sim.trains.filter((t) => dev.tracks.includes(t.track_now)));
    }
    panelT += dt;
    if (panelT > 0.25) { panel(); panelT = 0; }
    if (followId !== null) {
      const a = sim.agents[followId];
      if (a && a.state !== "boarded" && a.state !== "exited") {
        const p = V(a.x, a.y, a.z + 1); const d = p.clone().sub(controls.target); controls.target.add(d); camera.position.add(d);
      } else followId = null;
    }
  }
  controls.update();
  renderer.render(scene, camera);
  requestAnimationFrame(frame);
}

// ------------------------------------------------------------------ UI
async function selectStation() {
  await buildStation($("station").value);
  shown = 0;
  restart();
}
$("station").onchange = selectStation;
$("glb").onchange = selectStation;
$("restart").onclick = () => { shown = 0; restart(); playing = true; $("play").textContent = "Pause"; };
for (const k of ["seed", "board", "alight"]) $(k).onchange = () => { shown = 0; restart(); };
$("play").onclick = () => { playing = !playing; $("play").textContent = playing ? "Pause" : "Play"; };
$("follow").onclick = () => {
  const v = sim.visible().filter((a) => a.kind === "board");
  if (v.length) { followId = v[Math.floor(Math.random() * v.length)].id; }
};

(async function main() {
  resize();
  params = (await loadJSON(`${ROOT}/passengers/data/params.json`)).params;
  const idx = await loadJSON(`${ROOT}/passengers/data/stations/index.json`);
  for (const s of idx.stations) { const o = document.createElement("option"); o.value = s.id; o.textContent = s.id; $("station").appendChild(o); }
  $("station").value = "gta.bramalea";
  await selectStation();
  requestAnimationFrame(frame);
})();

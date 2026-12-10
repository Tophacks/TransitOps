// Visual layer for the permanent station registry (network/stations.js). The registry exists whether or not anything is drawn; this layer only
// builds meshes for stations near the camera (levels: 0 none, 1 platforms/building/name board/footbridge, 2 adds canopies, lighting, roads, parking)
// and drops them again when far, so loading and unloading visuals never touches the simulation. Procedural, functional-scale volumes.
import * as THREE from "three";

const M = (c, o = {}) => new THREE.MeshStandardMaterial({ color: c, roughness: 0.85, ...o });
const MAT = { deck: M(0xb9b5ac), strip: M(0xe0b53a, { roughness: 0.6 }), wall: M(0xc9bda6), roof: M(0x5b4a40), glass: M(0x7fa3b8, { roughness: 0.2, metalness: 0.3 }), steel: M(0x6f7780, { metalness: 0.5, roughness: 0.5 }),
  canopy: M(0x4e6f82), road: M(0x3a3d41, { roughness: 1 }), lot: M(0x4a4d51, { roughness: 1 }), line: M(0xe8e8e8), pole: M(0x50555b), lamp: new THREE.MeshStandardMaterial({ color: 0xfff1c9, emissive: 0xffe9a8, emissiveIntensity: 0.7 }), car: M(0x9a3b3b), car2: M(0x3b5a9a), bridge: M(0x7b8590) };
const BOX = new THREE.BoxGeometry(1, 1, 1), CYL = new THREE.CylinderGeometry(0.5, 0.5, 1, 8);
const box = (mat, w, h, d, x, y, z) => { const m = new THREE.Mesh(BOX, mat); m.scale.set(w, h, d); m.position.set(x, y, z); m.castShadow = m.receiveShadow = true; return m; };

function nameBoard(text, w = 12) {
  const c = document.createElement("canvas"); c.width = 768; c.height = 96; const g = c.getContext("2d");
  g.fillStyle = "#12324a"; g.fillRect(0, 0, 768, 96); g.fillStyle = "#f3f6f9"; g.font = "bold 52px sans-serif"; g.textAlign = "center"; g.textBaseline = "middle"; g.fillText(text.toUpperCase(), 384, 50, 730);
  const t = new THREE.CanvasTexture(c); t.colorSpace = THREE.SRGBColorSpace; t.anisotropy = 4;
  const m = new THREE.Mesh(new THREE.PlaneGeometry(w, w * 96 / 768), new THREE.MeshBasicMaterial({ map: t, side: THREE.DoubleSide })); m.userData.dispose = () => { t.dispose(); m.geometry.dispose(); m.material.dispose(); }; return m;
}

/** Local frame of a station group: x along the line from the station chainage, z = -lateral (left of the direction of chainage is +lateral). */
function buildBase(st) {
  const g = new THREE.Group(), L = (lat) => -lat;
  for (const p of st.platforms) {
    const cx = (p.x0 + p.x1) / 2 - st.chain, cz = L((p.lat0 + p.lat1) / 2), h = p.heightM;
    g.add(box(MAT.deck, p.length, h, p.width, cx, h / 2, cz));
    const edges = p.kind === "island" ? [[p.lat0, 1], [p.lat1, -1]] : p.side < 0 ? [[p.lat1, -1]] : [[p.lat0, 1]];
    for (const [lat, dir] of edges) g.add(box(MAT.strip, p.length, 0.02, Math.min(0.61, p.width / 2), cx, h + 0.012, L(lat + dir * 0.31)));
  }
  const b = st.building, bz = L(b.lat), len = b.len;
  const body = box(MAT.wall, len, b.h, b.dep, 0, b.h / 2, bz), roof = box(MAT.roof, len + 1.2, 0.6, b.dep + 1.2, 0, b.h + 0.3, bz);
  const front = box(MAT.glass, len * 0.7, Math.min(3.2, b.h - 1), 0.12, 0, Math.min(3.2, b.h - 1) / 2 + 0.3, L(b.lat + b.dep / 2) + 0.02);
  g.add(body, roof, front);
  const board = nameBoard(st.name, Math.min(len * 0.8, 14)); board.position.set(0, b.h - 0.9, L(b.lat + b.dep / 2) - 0.1); board.rotation.y = Math.PI; g.add(board); g.userData.board = board;
  if (st.footbridge) {
    const f = st.footbridge, zc = L((f.lat0 + f.lat1) / 2), span = f.lat1 - f.lat0;
    g.add(box(MAT.bridge, f.width, 0.35, span, 0, f.deckHeight, zc), box(MAT.bridge, f.width, 0.9, 0.2, 0, f.deckHeight + 0.55, zc + span / 2), box(MAT.bridge, f.width, 0.9, 0.2, 0, f.deckHeight + 0.55, zc - span / 2));
    for (const lat of [f.lat0, f.lat1]) g.add(box(MAT.bridge, f.width + 0.6, f.deckHeight, 2.4, 0, f.deckHeight / 2, L(lat)));       // stair/lift towers at both ends
  }
  return g;
}

function buildDetail(st) {
  const g = new THREE.Group(), L = (lat) => -lat;
  for (const p of st.platforms) {
    const c = p.canopy, cx = (c.x0 + c.x1) / 2 - st.chain, cl = c.x1 - c.x0, mid = (p.lat0 + p.lat1) / 2, wid = Math.max(p.width + 1.8, 5.2), top = p.heightM + c.underside;
    g.add(box(MAT.canopy, cl, 0.22, wid, cx, top + 0.11, L(mid)));
    const n = Math.max(2, Math.floor(cl / 12));
    for (let i = 0; i <= n; i++) for (const lat of p.kind === "island" ? [p.lat0 + 0.2, p.lat1 - 0.2] : [p.side < 0 ? p.lat0 + 0.9 : p.lat1 - 0.9]) { const col = box(MAT.steel, 0.25, c.underside, 0.25, c.x0 - st.chain + (cl * i) / n, p.heightM + c.underside / 2, L(lat)); g.add(col); }
    const poles = p.lights, lampAt = (i) => p.x0 + (p.length * (i + 0.5)) / poles - st.chain;
    for (let i = 0; i < poles; i++) { const lat = p.side < 0 ? p.lat0 + 0.4 : p.side > 0 ? p.lat1 - 0.4 : mid, x = lampAt(i); g.add(box(MAT.pole, 0.14, st.lighting.poleHeightM, 0.14, x, p.heightM + st.lighting.poleHeightM / 2, L(lat)), box(MAT.lamp, 0.5, 0.18, 0.5, x, p.heightM + st.lighting.poleHeightM + 0.1, L(lat))); }
    for (let i = 0; i < 3; i++) g.add(box(MAT.steel, 1.8, 0.45, 0.5, c.x0 - st.chain + (cl * (i + 0.5)) / 3, p.heightM + 0.25, L(p.side <= 0 ? p.lat0 + 0.9 : p.lat1 - 0.9)));    // benches
  }
  const r = st.road, rz = L(r.lat); g.add(box(MAT.road, r.x1 - r.x0, 0.06, r.width, (r.x0 + r.x1) / 2 - st.chain, -0.5, rz));
  const b = st.building; g.add(box(MAT.lot, 5, 0.06, Math.abs(r.lat - (b.lat - b.dep / 2)), 0, -0.48, L((r.lat + b.lat - b.dep / 2) / 2)));                       // forecourt link road
  if (st.parking) {
    const k = st.parking, pz = L(k.lat); g.add(box(MAT.lot, k.w, 0.06, k.d, k.x - st.chain, -0.47, pz));
    const rows = 2, cols = Math.min(18, Math.floor(k.spots / 6)), cars = []; for (let r2 = 0; r2 < rows; r2++) for (let c2 = 0; c2 < cols; c2++) if ((r2 * 7 + c2 * 3) % 5 < 3) cars.push([k.x - st.chain - k.w / 2 + 4 + c2 * ((k.w - 8) / Math.max(1, cols - 1)), L(k.lat) + (r2 ? 5.5 : -5.5)]);
    const inst = new THREE.InstancedMesh(BOX, MAT.car, cars.length); const mt = new THREE.Matrix4(), sc = new THREE.Vector3(1.9, 1.4, 4.4), q = new THREE.Quaternion(); cars.forEach(([x, z], i) => { mt.compose(new THREE.Vector3(x, 0.4, z), q, sc); inst.setMatrixAt(i, mt); }); g.add(inst);
    for (let i = 0; i <= cols; i++) g.add(box(MAT.line, 0.12, 0.02, k.d - 4, k.x - st.chain - k.w / 2 + 2 + (i * (k.w - 4)) / cols, -0.44, pz));
  }
  return g;
}

export class StationEnvLayer {
  constructor(scene, F, world, { near = 520, mid = 2400, drop = 3600 } = {}) {
    this.scene = scene; this.F = F; this.world = world; this.near = near; this.mid = mid; this.drop = drop; this.items = new Map(); this.stats = { built: 0, dropped: 0 };
    this.env = world.D.stationEnv;
    for (const st of Object.values(this.env.stations)) if (st.visual === "procedural") this.items.set(st.id, { st, group: null, detail: null, level: 0, off: null, dist: Infinity });
  }
  levelFor(d) { return d < this.near ? 2 : d < this.mid ? 1 : 0; }
  _make(it) {
    const st = it.st, grp = new THREE.Group(); grp.name = `stationenv:${st.id}`; grp.rotation.y = st.heading;
    grp.add(buildBase(st)); this.scene.add(grp); it.group = grp; it.off = this.F.anchor(grp, st.x, st.y, 0); this.stats.built++;
  }
  _drop(it) {
    if (!it.group) return; it.off?.(); this.scene.remove(it.group);
    it.group.traverse((o) => { o.userData?.dispose?.(); if (o.material?.map) o.material.map.dispose(); if (o.isInstancedMesh) o.dispose?.(); });
    it.group = it.detail = it.off = null; it.level = 0; this.stats.dropped++;
  }
  update(tx, ty, budget = 1) {
    let spent = 0;
    for (const it of this.items.values()) {
      const d = Math.hypot(it.st.x - tx, it.st.y - ty); it.dist = d; const want = this.levelFor(d);
      if (!want) { if (d > this.drop) this._drop(it); else if (it.group) it.group.visible = false; continue; }
      if (spent >= budget && !it.group) continue;
      if (!it.group) { this._make(it); spent++; }
      it.group.visible = true;
      if (want === 2 && !it.detail && spent < budget + 1) { it.detail = buildDetail(it.st); it.group.add(it.detail); spent++; }
      if (it.detail) it.detail.visible = want === 2;
      it.level = want;
    }
  }
  /** Which stations currently have meshes (for diagnostics and tests). */
  loaded() { return [...this.items.values()].filter((i) => i.group).map((i) => ({ id: i.st.id, level: i.level })); }
  dispose() { for (const it of this.items.values()) this._drop(it); }
}

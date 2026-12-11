// RailOps scene actors: Venture trainsets (RailwayAssets GLBs, door leaves driven by the RailwayAssets door contract), passengers and
// staff (RailwayAssets person GLBs), user-placed equipment (RailwayAssets equipment GLBs).
import * as THREE from "three";
import { loadGLB } from "./env.js";

const G = "exports/glb/";
const CAR_GLB = { loco: "via-rail.siemens-scv42", coach: "via-rail.siemens-venture-coach.doors", cab: "via-rail.siemens-venture-cab-car.doors",
  goloco: "go-transit.mp40ph-3c", gocoach: "go-transit.bilevel-coach.doors", gocab: "go-transit.bilevel-cab-car" };
export const EQUIP_GLB = {
  departure_board: "equipment/equipment.departure-board.glb", platform_display: "equipment/equipment.platform-display.glb",
  staff_post: "equipment/equipment.staff-post.glb", wayfinding_sign: "equipment/equipment.wayfinding-sign.glb", pa_speaker: "equipment/equipment.pa-speaker.glb",
};

const HIT_MAT = new THREE.MeshBasicMaterial({ visible: false });
const hitBox = (w, h, d, data) => { const m = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), HIT_MAT); m.userData.pick = data; return m; };

export class Actors {
  constructor(scene, world, F, pickRoot) {
    this.scene = scene; this.world = world; this.F = F; this.pickRoot = pickRoot;
    this.trains = new Map(); this.people = new Map(); this.staff = new Map(); this.equip = new Map();
    this.tpl = {}; this.free = []; this.persons = [];
  }
  async load() {
    const lods = async (base) => { const [a, b] = await Promise.all([loadGLB(`${G}${base}.lod1.glb`), loadGLB(`${G}${base}.lod2.glb`)]); return [a, b]; };
    for (const [k, v] of Object.entries(CAR_GLB)) this.tpl[k] = await lods(v);
    const [g, b, s, st] = await Promise.all(["people/person.generic.glb", "people/person.generic-backpack.glb", "people/person.generic-suitcase.glb", "people/person.staff.glb"].map((p) => loadGLB(G + p)));
    this.person = { generic: g, backpack: b, suitcase: s, staff: st };
    this.eqTpl = {};
    for (const [k, p] of Object.entries(EQUIP_GLB)) this.eqTpl[k] = await loadGLB(G + p);
  }

  // ---------------------------------------------------------------- trains
  makeTrain(tr) {
    const world = this.world, root = new THREE.Group(), cars = [];
    root.name = `train:${tr.id}`;
    for (let i = 0; i < tr.cars.length; i++) {
      const c = tr.cars[i], [l1, l2] = this.tpl[c.glb ?? c.kind];
      const lod = new THREE.LOD(); const a = l1.clone(true), b = l2.clone(true);
      for (const o of [a, b]) o.traverse((n) => { if (n.isMesh) { n.castShadow = true; n.receiveShadow = true; } });
      lod.addLevel(a, 0); lod.addLevel(b, 110);
      const leaves = [];
      if (c.hasDoors && !c.glb?.startsWith("go")) {
        const meta = c.kind === "cab" ? world.RA.data.cabMeta : world.RA.data.coachMeta;
        for (const o of [a, b]) for (const lf of meta.doors.leaves) { const n = o.getObjectByName(THREE.PropertyBinding.sanitizeNodeName(lf.node)); if (n) leaves.push({ n, lf, doors: meta.doors }); }
      }
      const g = new THREE.Group(); g.add(lod);
      const hit = hitBox(c.length, 4.3, 3.2, { kind: "car", train: tr.id, car: i }); hit.position.y = 2.2; g.add(hit);
      root.add(g); cars.push({ g, lod, leaves, hit });
    }
    this.scene.add(root); this.pickRoot.push(...cars.map((c) => c.hit));
    this.world.fleet?.setRendered(tr.trainset, true);                     // fleet: a render object exists; the trainset's identity and state do not depend on it
    return { tr, root, cars, tail: 0 };
  }
  updateTrains() {
    const { world, F } = this, seen = new Set(), doorsMod = world.RA.modules.doors;
    for (const tr of world.trains.values()) {
      if (tr.phase === "gone") continue;
      seen.add(tr.id);
      let tv = this.trains.get(tr.id); if (!tv) { tv = this.makeTrain(tr); this.trains.set(tr.id, tv); }
      const poses = tr.carPoses(Math.max(0, tr.v) * world.acc);
      for (let i = 0; i < poses.length; i++) {
        const p = poses[i], c = tv.cars[i];
        F.P(p.x, p.y, 0, c.g.position); c.g.rotation.y = p.yaw;
        if (c.leaves.length) for (const { n, lf, doors } of c.leaves) n.position.fromArray(doorsMod.doorTranslation(doors, lf, tr.doorPs?.[i]?.[lf.y_surface >= 0 ? 0 : 1] ?? tr.doorP[i] ?? 0));
      }
    }
    for (const [id, tv] of this.trains) if (!seen.has(id)) { this.scene.remove(tv.root); this.world.fleet?.setRendered(tv.tr.trainset, false); for (const c of tv.cars) { const k = this.pickRoot.indexOf(c.hit); if (k >= 0) this.pickRoot.splice(k, 1); } this.trains.delete(id); }
  }
  carCentre(trainId, i, out = new THREE.Vector3()) { const tv = this.trains.get(trainId); if (!tv) return null; return out.copy(tv.cars[i].g.position).setY(2.0); }
  carHit(trainId, i) { return this.trains.get(trainId)?.cars[i].hit; }

  // ---------------------------------------------------------------- people
  _person(kind) {
    const o = this.person[kind].clone(true), parts = {};
    o.traverse((n) => { if (n.name?.startsWith("P_")) parts[n.name] = n; if (n.isMesh) { n.castShadow = true; n.material = Array.isArray(n.material) ? n.material.map((m) => m.clone()) : n.material.clone(); } });
    const g = new THREE.Group(); g.add(o); g.visible = false; this.scene.add(g);
    return { g, parts, phase: 0, last: null, kind };
  }
  _tint(p, seed) {
    const TOPS = [0x2f4b7c, 0x8c2d2d, 0x3d6b45, 0x444444, 0xc9a227, 0x6a4c93, 0xd9d9d9, 0x1f7a8c, 0xa0522d, 0x222a35], BOT = [0x1c2433, 0x2b2b2b, 0x4a4a52, 0x2e3b55, 0x5b4636];
    p.g.traverse((n) => { if (!n.isMesh) return; for (const m of [].concat(n.material)) { if (m.name === "person_top") m.color.setHex(TOPS[seed % TOPS.length]); else if (m.name === "person_bottom") m.color.setHex(BOT[(seed >> 3) % BOT.length]); } });
  }
  updatePeople(dtReal) {
    const { world, F } = this, used = new Set();
    let n = 0;
    for (const v of world.visits.values()) {
      if (v.done) continue;
      for (const a of v.sim.visible()) {
        if (n++ > 260) break;
        const key = `${v.train.id}:${v.sim.id ?? v.sim.sc?.id ?? ""}:${a.id}`; used.add(key);
        let p = this.people.get(key);
        if (!p) {
          const kind = a.kind === "board" && a.luggage ? "suitcase" : (a.id % 5 === 0 ? "backpack" : "generic");
          p = this.free.find((q) => q.kind === kind); if (p) this.free.splice(this.free.indexOf(p), 1); else p = this._person(kind);
          this._tint(p, a.id * 2654435761 >>> 8); this.people.set(key, p); p.last = null; p.key = key;
        }
        const [x, y] = world.geo.navToWorld(a.x, a.y);
        F.P(x, y, a.z, p.g.position); p.g.visible = true;
        if (p.last) {
          const dx = p.g.position.x - p.last.x, dz = p.g.position.z - p.last.z, d = Math.hypot(dx, dz);
          if (d > 0.002) { const yaw = Math.atan2(-dz, dx); p.yaw = p.yaw === undefined ? yaw : p.yaw + shortest(yaw - p.yaw) * 0.25; p.g.rotation.y = p.yaw; p.phase += d * 3.4; p.moving = 0.15; }
          else p.moving = Math.max(0, (p.moving ?? 0) - dtReal);
        }
        (p.last ??= new THREE.Vector3()).copy(p.g.position);
        this._swing(p, p.moving > 0);
      }
    }
    for (const [key, p] of this.people) if (!used.has(key)) { p.g.visible = false; this.people.delete(key); this.free.push(p); }
  }
  _swing(p, moving) {
    const sw = moving ? 0.55 * Math.sin(p.phase) : 0, P = p.parts;
    if (P.P_leg_L) { P.P_leg_L.rotation.z = sw; P.P_leg_R.rotation.z = -sw; P.P_arm_L.rotation.z = -0.8 * sw; P.P_arm_R.rotation.z = 0.8 * sw; }
  }

  // ---------------------------------------------------------------- staff
  updateStaff() {
    const { world, F } = this;
    for (const s of world.staff) {
      let p = this.staff.get(s.id);
      if (!p) {
        p = this._person("staff"); p.g.visible = true; this.staff.set(s.id, p);
        const hit = hitBox(1.0, 2.0, 1.0, { kind: "staff", id: s.id }); hit.position.y = 1.0; p.g.add(hit); this.pickRoot.push(hit); p.hit = hit;
      }
      F.P(s.x, s.y, 0, p.g.position);
      if (s.walking) { p.g.rotation.y = s.yaw; p.phase += 1.4 * world.dt * world.scale * 3.4 * 0.5 + 0.01; }
      this._swing(p, !!s.walking);
    }
  }
  staffAnchor(id) { const p = this.staff.get(id); return p ? p.g.position.clone().setY(2.1) : null; }

  // ---------------------------------------------------------------- equipment (user-placed; the built-in devices are in corridor.OTT.glb)
  syncEquipment(station) {
    const { world, F } = this;
    for (const e of world.equipment) {
      if (this.equip.has(e.id)) { const q = this.equip.get(e.id); q.g.visible = !world.removedDevices.has(e.id); continue; }
      let g;
      if (e.user) {
        g = new THREE.Group(); const m = this.eqTpl[e.kind]?.clone(true);
        if (m) { m.traverse((n) => { if (n.isMesh) n.castShadow = true; }); g.add(m); }
        const [x, y] = world.geo.navToWorld(e.u, e.v); F.P(x, y, e.z ?? 0, g.position); g.rotation.y = (world.geo.heading ?? 0) + (e.yaw ?? Math.PI / 2); this.scene.add(g);
      } else { g = new THREE.Group(); const [x, y] = world.geo.navToWorld(e.u, e.v); F.P(x, y, e.z ?? 0, g.position); this.scene.add(g); }
      const post = e.kind === "staff_post", hit = post ? hitBox(1.8, 1.2, 0.9, { kind: "equipment", id: e.id }) : hitBox(e.kind === "departure_board" ? 3.2 : 1.2, 0.9, e.kind === "departure_board" ? 0.9 : 1.2, { kind: "equipment", id: e.id }); hit.position.y = post ? 0.6 : (e.z ?? 2.4); g.add(hit); this.pickRoot.push(hit);
      this.equip.set(e.id, { g, hit, e });
      if (!e.user) { /* the model lives in the station surroundings GLB */ }
    }
    for (const [id, q] of this.equip) {
      const e = world.equipment.find((x) => x.id === id);
      if (!e) { this.scene.remove(q.g); const k = this.pickRoot.indexOf(q.hit); if (k >= 0) this.pickRoot.splice(k, 1); this.equip.delete(id); }
      else if (!e.user) { const node = station?.deviceNodes.get(THREE.PropertyBinding.sanitizeNodeName(id)); if (node) node.visible = !world.removedDevices.has(id); }
    }
  }
  equipAnchor(id) { const q = this.equip.get(id); return q ? q.g.position.clone().setY(q.e.kind === "staff_post" ? 1.8 : (q.e.z ?? 2.4) + 0.8) : null; }
}

function shortest(a) { while (a > Math.PI) a -= 2 * Math.PI; while (a < -Math.PI) a += 2 * Math.PI; return a; }

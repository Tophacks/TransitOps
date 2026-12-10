// Visual layer for the station passengers of network/riders.js. Reads agents, never changes the simulation.
//  * Instanced rendering: torso, head, legs (near only) and bags are THREE.InstancedMesh with per-instance colour: a few draw calls for hundreds of people.
//  * Level of detail by distance to the camera: full figure with swinging legs near, a two-part body with a bob farther out, nothing beyond.
//  * No pop-in: every person scales in over ~0.6 s when first drawn (spawning in the building, entering the draw radius) and scales out when they
//    vanish (through a door or the building), at the position they were last seen.
//  * Walking: leg swing and body bob follow the distance walked; idle people sway slightly and face the platform edge.
import * as THREE from "three";

const MAX = 1400, NEAR = 70, FAR = 280, FADE_S = 0.6;
const TOPS = [0x2f4b7c, 0x8c2d2d, 0x3d6b45, 0x444444, 0xc9a227, 0x6a4c93, 0xd9d9d9, 0x1f7a8c, 0xa0522d, 0x222a35], BOT = [0x1c2433, 0x2b2b2b, 0x4a4a52, 0x2e3b55, 0x5b4636], SKIN = [0xf1c9a5, 0xd9a577, 0xa86f48, 0x7a4b2a, 0xe8b894];
const tmp = new THREE.Matrix4(), q = new THREE.Quaternion(), e = new THREE.Euler(), pos = new THREE.Vector3(), sc = new THREE.Vector3(), col = new THREE.Color(), up = new THREE.Vector3(0, 1, 0);

export class CrowdLayer {
  constructor(scene, F, world) {
    this.scene = scene; this.F = F; this.world = world; this.seen = new Map(); this.clock = 0; this.stats = { drawn: 0, near: 0, far: 0, fading: 0, calls: 4 };
    const mat = new THREE.MeshLambertMaterial({ color: 0xffffff });
    const mk = (geo, n = MAX) => { const m = new THREE.InstancedMesh(geo, mat, n); m.count = 0; m.frustumCulled = false; m.instanceMatrix.setUsage(THREE.DynamicDrawUsage); m.instanceColor = new THREE.InstancedBufferAttribute(new Float32Array(n * 3), 3); m.castShadow = false; m.name = "crowd"; scene.add(m); return m; };
    this.torso = mk(new THREE.BoxGeometry(0.42, 0.62, 0.24).translate(0, 1.12, 0));
    this.head = mk(new THREE.SphereGeometry(0.115, 8, 6).translate(0, 1.58, 0));
    this.legs = mk(new THREE.BoxGeometry(0.15, 0.8, 0.17).translate(0, -0.4, 0), MAX * 2);
    this.bags = mk(new THREE.BoxGeometry(0.34, 0.42, 0.2).translate(0, 0.28, 0), 600);
  }
  /** World point (m) of a station-frame pair. */
  _world(rec, x, lat) { const Fr = this.world.net.frame, c = Math.cos(Fr.heading), s = Math.sin(Fr.heading); return { x: Fr.x0 + x * c - lat * s, y: Fr.y0 + x * s + lat * c, h: Fr.heading }; }
  update(camX, camY, dtReal) {
    const riders = this.world.riders; if (!riders) return;
    this.clock += dtReal; const F = this.F, want = new Set();
    let nT = 0, nL = 0, nB = 0, nNear = 0, nFar = 0;
    const put = (a, w, dist, rec, ghost) => {
      let s = this.seen.get(a.key ?? a.id); if (!s) { s = { k: 0, phase: a.id * 0.77, last: null, x: 0, y: 0, z: 0, yaw: 0, walk: 0, id: a.id }; this.seen.set(a.id, s); }
      s.want = ghost ? 0 : dist > FAR ? 0 : 1;
      return s;
    };
    for (const c of riders.crowds.values()) {
      const rec = c.rec, p0 = this._world(rec, c.L.door.x, c.L.door.lat); if (Math.hypot(p0.x - camX, p0.y - camY) > FAR + 250) continue;
      for (const a of c.agents) {
        const w = this._world(rec, a.x, a.lat), dist = Math.hypot(w.x - camX, w.y - camY); want.add(a.id);
        const s = put(a, w, dist, rec, false); s.x = w.x; s.y = w.y; s.z = a.z; s.yaw = a.yaw + w.h; s.moving = a.walking; s.dist = dist; s.a = a; s.gone = false; s.vanishing = a.state === "board" || a.state === "exit";
      }
    }
    for (const [id, s] of this.seen) { if (!want.has(id)) { s.want = 0; s.gone = true; } }
    let fading = 0;
    for (const [id, s] of this.seen) {
      const d = (s.want ? 1 : -1) * dtReal / FADE_S; s.k = Math.min(1, Math.max(0, s.k + d));
      if (s.k <= 0 && !s.want) { this.seen.delete(id); continue; }
      if (s.k < 1) fading++;
      if (nT >= MAX) break;
      const dist = s.dist ?? 0, near = dist < NEAR, bob = s.moving ? Math.abs(Math.sin(this.clock * 6.2 + s.phase)) * 0.035 : Math.sin(this.clock * 0.8 + s.phase) * 0.004;
      F.P(s.x, s.y, s.z + bob, pos); const k = s.k * s.k * (3 - 2 * s.k);
      q.setFromAxisAngle(up, s.yaw); sc.set(1, 1, 1).multiplyScalar(0.92 + (s.id % 7) * 0.025).multiplyScalar(k);
      tmp.compose(pos, q, sc);
      this.torso.setMatrixAt(nT, tmp); this.head.setMatrixAt(nT, tmp);
      col.setHex(TOPS[(s.id * 2654435761 >>> 8) % TOPS.length]); this.torso.setColorAt(nT, col);
      col.setHex(SKIN[(s.id * 40503 >>> 4) % SKIN.length]); this.head.setColorAt(nT, col);
      if (near) {
        const sw = s.moving ? Math.sin(this.clock * 6.2 + s.phase) * 0.5 : 0;
        for (let l = 0; l < 2 && nL < MAX * 2; l++) {
          e.set(0, 0, (l ? -sw : sw)); const lq = new THREE.Quaternion().setFromEuler(e);
          const off = new THREE.Vector3(0, 0.8, l ? 0.1 : -0.1).applyQuaternion(q).multiplyScalar(sc.x).add(pos);
          tmp.compose(off, q.clone().multiply(lq), sc); this.legs.setMatrixAt(nL, tmp); col.setHex(BOT[(s.id * 97 >>> 3) % BOT.length]); this.legs.setColorAt(nL, col); nL++;
        }
        if (s.a && (s.a.luggage || s.a.pack) && nB < 600) { const off = new THREE.Vector3(s.a.pack ? -0.2 : 0.35, 0, s.a.pack ? 0.9 : 0).applyQuaternion(q).multiplyScalar(sc.x).add(pos); tmp.compose(off, q, sc); this.bags.setMatrixAt(nB, tmp); col.setHex(s.a.pack ? 0x33414f : 0x7a2222); this.bags.setColorAt(nB, col); nB++; }
        nNear++;
      } else nFar++;
      nT++;
    }
    this.torso.count = this.head.count = nT; this.legs.count = nL; this.bags.count = nB;
    for (const m of [this.torso, this.head, this.legs, this.bags]) { m.instanceMatrix.needsUpdate = true; if (m.instanceColor) m.instanceColor.needsUpdate = true; }
    this.stats.drawn = nT; this.stats.near = nNear; this.stats.far = nFar; this.stats.fading = fading;
  }
  dispose() { for (const m of [this.torso, this.head, this.legs, this.bags]) { this.scene.remove(m); m.geometry.dispose(); m.dispose?.(); } this.torso.material.dispose(); this.seen.clear(); }
}

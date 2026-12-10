// Live view of yard shunting: the shunter, the vehicles standing on yard tracks and the cut being moved, drawn as simple volumes at functional scale
// (RailwayAssets models are the long-term replacement). Poses come from world.shunting.poses(yard); nothing here changes simulation state.
import * as THREE from "three";

const COLORS = { shunter: 0xf2c400, loco: 0x9c2b25, coach: 0xb9c2c9, cab: 0x7f8a93 }, GO = 0x2e8b57, VIA = 0x2a5d9f;
const geo = new THREE.BoxGeometry(1, 1, 1), mats = new Map();
const mat = (c) => mats.get(c) ?? mats.set(c, new THREE.MeshStandardMaterial({ color: c, roughness: 0.7, metalness: 0.15 })).get(c);

export class ShuntLayer {
  constructor(scene, F, world) { this.scene = scene; this.F = F; this.world = world; this.group = new THREE.Group(); this.group.name = "shunting"; scene.add(this.group); this.mesh = new Map(); this.near = new Set(); this.count = 0; }
  _site(y) { const t = Object.values(y.tracks)[0], E = this.world.net.edges[t.id], p = E.geom.at(E.length / 2); return { x: p.x, y: p.y }; }
  _pose(track, s) { const E = this.world.net.edges[track]; if (!E) return null; if (s < 0) { const p = E.geom.at(0); return { x: p.x + s * Math.cos(p.heading), y: p.y + s * Math.sin(p.heading), h: p.heading }; } const p = E.geom.at(Math.min(E.length, s)); return { x: p.x, y: p.y, h: p.heading }; }
  update(fx, fy) {
    const S = this.world.shunting; if (!S?.yards.size) { if (this.mesh.size) this._clear(); return; }
    const alive = new Set();
    for (const y of S.yards.values()) {
      const c = this._site(y); if (Math.hypot(c.x - fx, c.y - fy) > 1800) continue;
      for (const p of S.poses(y.id) ?? []) {
        const pose = this._pose(p.track, p.s); if (!pose) continue; alive.add(p.id);
        let m = this.mesh.get(p.id);
        if (!m) { const col = p.kind === "shunter" ? COLORS.shunter : p.kind === "loco" ? COLORS.loco : p.stock === "go" ? GO : p.stock === "via" ? VIA : COLORS[p.kind]; m = new THREE.Mesh(geo, mat(col)); m.scale.set(p.len - 0.4, p.kind === "shunter" ? 4.4 : p.kind === "loco" ? 4.2 : 4.0, 3.0); m.castShadow = false; this.group.add(m); this.mesh.set(p.id, m); }
        this.F.P(pose.x, pose.y, (p.kind === "shunter" ? 2.2 : 2.1) + 0.3, m.position); m.rotation.y = pose.h;
      }
    }
    for (const [id, m] of this.mesh) if (!alive.has(id)) { this.group.remove(m); this.mesh.delete(id); }
    this.count = this.mesh.size;
  }
  _clear() { for (const m of this.mesh.values()) this.group.remove(m); this.mesh.clear(); this.count = 0; }
  dispose() { this._clear(); this.scene.remove(this.group); }
}

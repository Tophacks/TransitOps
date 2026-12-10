// Scene streaming for the continuous railway: a floating origin (float32 precision stays centimetric 100 km from the datum), the ground,
// and a distance-keyed loader for station environments. Track geometry is streamed by trackstream.js.
import * as THREE from "three";
import { loadGLB } from "./env.js";

/** Floating origin. Everything positioned in the world is a child of a group whose position is re-derived when the origin moves. */
export class Frame {
  constructor(x, y) { this.ox = x; this.oy = y; this.listeners = new Set(); this.rebases = 0; }
  P(x, y, h = 0, out = new THREE.Vector3()) { return out.set(x - this.ox, h, -(y - this.oy)); }
  /** Move the origin; every anchored object is re-positioned (positions inside an anchored group are local, so nothing else changes). */
  rebase(x, y) { this.ox = x; this.oy = y; this.rebases++; for (const f of this.listeners) f(); }
  /** Keep `obj` at world (x, y, h) whatever the origin is. */
  anchor(obj, x, y, h = 0) { const f = () => this.P(x, y, h, obj.position); f(); this.listeners.add(f); return () => this.listeners.delete(f); }
}

const noiseTexture = (size, base, spread, seed = 12345) => {
  const c = document.createElement("canvas"); c.width = c.height = size; const g = c.getContext("2d"), img = g.createImageData(size, size); let s = seed;
  const r = () => ((s = (s * 1103515245 + 12345) >>> 0) / 4294967296);
  for (let i = 0; i < size * size; i++) { const k = 1 + (r() - 0.5) * spread; img.data[i * 4] = base[0] * k; img.data[i * 4 + 1] = base[1] * k; img.data[i * 4 + 2] = base[2] * k; img.data[i * 4 + 3] = 255; }
  g.putImageData(img, 0, 0); const t = new THREE.CanvasTexture(c); t.wrapS = t.wrapT = THREE.RepeatWrapping; t.colorSpace = THREE.SRGBColorSpace; t.anisotropy = 4; return t;
};

/** Ground plane that follows the view, snapped to the texture period so the texture never swims. */
export class Ground {
  constructor(scene) {
    const tex = noiseTexture(256, [96, 112, 78], 0.28), size = 12000, period = 10; tex.repeat.set(size / period, size / period);
    this.mesh = new THREE.Mesh(new THREE.PlaneGeometry(size, size), new THREE.MeshStandardMaterial({ map: tex, roughness: 1, metalness: 0 }));
    this.mesh.rotation.x = -Math.PI / 2; this.mesh.position.y = -0.62; this.mesh.receiveShadow = true; this.mesh.name = "ground"; scene.add(this.mesh); this.period = period;
  }
  follow(F, tx, ty) {                      // tx, ty: view target in world coordinates
    const gx = Math.round(tx / this.period) * this.period, gy = Math.round(ty / this.period) * this.period;
    F.P(gx, gy, -0.62, this.mesh.position);
  }
}

// Track streaming lives in trackstream.js (skeleton + LOD tiles + predictive loading); re-exported so existing imports keep working.
export { TrackStreamer } from "./trackstream.js";

// ------------------------------------------------------------------ station environments
/** Loads a station's GLB at the level of detail its distance justifies and drops it when far. GLBs are cached by loadGLB (shared). */
export class StationLayer {
  constructor(scene, F, world) { this.scene = scene; this.F = F; this.world = world; this.items = []; }
  /** def: {id, cp, glb(lod)->path, surroundings?:path, matrix:[16], hx, hy (anchor world point), near, far, sur?:{x,y,heading,shiftU}} */
  add(def) { this.items.push({ def, state: null, lod: -1, holder: null, sur: null, loading: false }); return this.items.at(-1); }
  async _load(it, lod) {
    if (it.loading) return; it.loading = true;
    try {
      const d = it.def, mod = await loadGLB(d.glb(lod));
      if (!it.holder) { it.holder = new THREE.Group(); it.holder.name = `station:${d.id}`; this.scene.add(it.holder); it.off = this.F.anchor(it.holder, d.hx, d.hy, 0); }
      if (it.model) it.holder.remove(it.model);
      const wrap = new THREE.Group(), m = mod.clone(true); wrap.add(m); wrap.matrixAutoUpdate = false;
      const mt = d.matrix.slice(); mt[12] -= d.hx; mt[14] += d.hy; wrap.matrix.fromArray(mt);                 // model -> glTF world, relative to the anchor
      wrap.traverse((o) => { if (o.isMesh) { o.castShadow = lod < 2; o.receiveShadow = true; } });
      it.holder.add(wrap); it.model = wrap; it.lod = lod;
    } finally { it.loading = false; }
  }
  async _loadSur(it) {
    const d = it.def; if (!d.surroundings || it.sur || it.surLoading) return; it.surLoading = true;
    try {
      const g = await loadGLB(d.surroundings), inner = g.clone(true), sg = new THREE.Group();
      inner.position.x = -d.sur.shiftU; sg.add(inner); sg.rotation.y = d.sur.heading; sg.traverse((o) => { if (o.isMesh) o.receiveShadow = true; });
      if (!it.holder) { it.holder = new THREE.Group(); this.scene.add(it.holder); it.off = this.F.anchor(it.holder, d.hx, d.hy, 0); }
      // the anchor is the CP origin: the surroundings' frame origin (u = 0) sits there, rotated by the window heading
      sg.position.set(d.sur.x - d.hx, 0, -(d.sur.y - d.hy)); it.holder.add(sg); it.sur = sg; it.surInner = inner;
    } finally { it.surLoading = false; }
  }
  update(tx, ty) {
    for (const it of this.items) {
      const d = it.def, dist = Math.hypot(d.hx - tx, d.hy - ty), want = dist < d.near ? 0 : dist < d.far ? 2 : -1;
      if (want >= 0 && it.lod !== want) this._load(it, want);
      if (want < 0 && it.holder) it.holder.visible = false; else if (it.holder) it.holder.visible = true;
      if (dist < d.near * 1.3) this._loadSur(it); else if (it.sur) it.sur.visible = false;
      if (it.sur && dist < d.near * 1.3) it.sur.visible = true;
      it.near = dist < d.near * 1.3; it.distance = dist;
    }
  }
}

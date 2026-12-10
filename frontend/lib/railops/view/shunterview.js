// Shunters and the cuts they move, drawn in the yards. Procedural models (functional scale): the EMD SW1500 is built from the reference drawings
// the project supplied (side / end / plan views and photographs); other candidate types reuse that hood-unit body with their own length until
// reference drawings exist (flagged `referenced: false`). Cuts and rakes are drawn as simple car boxes per vehicle (the line trains' vehicle models
// belong to Actors; stock standing in the shunting stacks is not a Train).
//
// SW1500 dimensions, scaled from the side drawing (385 px over couplers = 13.6 m, i.e. 28.3 px/m): length over couplers 13.6 m; cab 3.1 m wide, roof
// 4.5 m above rail; hood 2.75 m wide, 3.2 m high (radiator end 3.7 m); platform (deck) 1.15 m; two B-B trucks at 7.0 m centres, 2.45 m wheelbase.
// ASSUMED (not on the drawing): colours, handrail details, exact window sizes. Local frame: +x towards the cab end, y up, z across, rail top y = 0.
import * as THREE from "three";
import { STOCK } from "../network/shunting.js";

const std = (color, o = {}) => new THREE.MeshStandardMaterial({ color, roughness: 0.75, metalness: 0.15, ...o });
const M = { body: std(0x3a4a5c), hood: std(0x2f3d4d), deck: std(0x4b4b4b), safety: std(0xe2b21d), dark: std(0x151a1f, { roughness: 0.4 }), glass: std(0x23303a, { roughness: 0.2, metalness: 0.4 }), steel: std(0x6a6f75, { metalness: 0.5 }), wheel: std(0x22252a, { metalness: 0.5 }),
  go: std(0x2d7d3a), via: std(0x2a5d9f), cab: std(0xe8e8e8), roof: std(0x9aa0a6) };
const box = (w, h, d, mat, x = 0, y = 0, z = 0) => { const m = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), mat); m.position.set(x, y + h / 2, z); return m; };
const cyl = (r, h, mat, x, y, z, axis = "y") => { const m = new THREE.Mesh(new THREE.CylinderGeometry(r, r, h, 12), mat); m.position.set(x, y, z); if (axis === "z") m.rotation.x = Math.PI / 2; return m; };

/** The reference-matched EMD SW1500 hood unit. `scaleLen` lets other candidate types stretch the long hood. */
export function makeSw1500({ lengthM = 13.6 } = {}) {
  const g = new THREE.Group(), half = lengthM / 2, k = lengthM / 13.6;
  const frame = box(lengthM - 0.5, 0.5, 2.9, M.deck, 0, 0.65); g.add(frame);                                  // underframe + deck, top at 1.15
  g.add(box(3.4, 0.6, 1.9, M.steel, 0, 0.1));                                                                   // fuel tank between the trucks
  for (const sx of [-3.5, 3.5]) {                                                                                // two B-B trucks: side frames + four wheels
    for (const sz of [-0.9, 0.9]) g.add(box(3.1, 0.35, 0.28, M.wheel, sx, 0.4, sz));
    for (const ax of [-1.22, 1.22]) for (const sz of [-0.72, 0.72]) g.add(cyl(0.5, 0.14, M.wheel, sx + ax, 0.5, sz, "z"));
  }
  const hx0 = -half + 0.3, hx1 = 3.44;                                                                          // long hood from the radiator end to the cab
  g.add(box(hx1 - hx0, 2.05, 2.75, M.hood, (hx0 + hx1) / 2, 1.15));                                           // 3.2 m high
  g.add(box(3.0 * k, 0.55, 2.75, M.hood, -half + 0.3 + 1.7 * k, 3.2));                                         // radiator section (3.7 m)
  g.add(box(0.06, 1.6, 2.4, M.dark, -half + 0.28, 1.6));                                                        // radiator grille
  for (const sx of [-1.47, 0.74]) g.add(cyl(0.16, 0.62, M.steel, sx, 3.2 + 0.31, 0));                         // two exhaust stacks
  const cabX0 = 3.44, cabX1 = 5.72;                                                                              // cab: 2.3 m long, roof 4.5 m
  g.add(box(cabX1 - cabX0, 3.35, 3.1, M.cab, (cabX0 + cabX1) / 2, 1.15));
  g.add(box(cabX1 - cabX0 + 0.5, 0.15, 3.25, M.roof, (cabX0 + cabX1) / 2 + 0.05, 4.5));                      // roof overhang
  for (const sz of [-1.56, 1.56]) g.add(box(1.5, 1.0, 0.04, M.glass, (cabX0 + cabX1) / 2, 2.55, sz));        // side windows
  for (const sz of [-0.9, 0.9]) g.add(box(0.04, 1.0, 0.8, M.glass, cabX1 + 0.01, 2.55, sz));                  // front windows
  g.add(box(0.7, 1.5, 2.6, M.hood, 6.05, 1.15));                                                                // short nose
  for (const e of [-1, 1]) {                                                                                     // end platforms: safety rail, footboards, coupler
    const x = e * (half - 0.2);
    g.add(box(0.45, 0.12, 3.0, M.safety, x, 1.03)); g.add(box(0.05, 0.9, 2.9, M.safety, x + e * 0.15, 1.15));
    g.add(box(0.6, 0.18, 0.5, M.steel, e * (half + 0.05), 0.78));                                                // knuckle coupler
    for (const sz of [-1.4, 1.4]) g.add(box(0.3, 0.1, 0.5, M.steel, x, 0.3, sz));                               // footboards
  }
  for (const sz of [-1.38, 1.38]) g.add(box(hx1 - hx0, 0.04, 0.04, M.steel, (hx0 + hx1) / 2, 2.2, sz));       // walkway handrail along the hood
  g.traverse((o) => { o.castShadow = true; }); g.userData = { kind: "emd-sw1500", lengthM, referenced: true };
  return g;
}
/** Other candidate types: the SW1500 hood unit at their length until reference drawings are supplied (flagged, not claimed to be accurate). */
export const makeShunter = (spec) => { const g = makeSw1500({ lengthM: spec.id === "emd-mp15dc" ? 14.6 : spec.id === "road-rail-mover" ? 5.2 : 13.6 }); g.userData.kind = spec.id; g.userData.referenced = spec.id === "emd-sw1500"; if (spec.id === "road-rail-mover") g.scale.set(1, 0.7, 0.8); return g; };

/** A car-sized box for one vehicle of a cut (placeholder body; colour by stock). */
function makeCar(v) { const s = STOCK[v.spec] ?? { lengthM: 25 }, mat = v.stock === "via" ? M.via : M.go, h = v.kind === "loco" ? 4.0 : 4.4;
  const g = new THREE.Group(); g.add(box(s.lengthM - 0.4, h - 0.9, 3.0, mat, 0, 0.9)); g.add(box(s.lengthM - 1, 0.3, 2.8, M.deck, 0, 0.6)); g.userData = { vehicle: v.id, lengthM: s.lengthM }; return g; }

/** Position along a yard track measured from its dead end (d metres in) -> world pose. */
export function trackPose(net, edgeId, dFromDeadEnd) { const E = net.edges[edgeId], u = Math.max(0, Math.min(E.length, E.length - dFromDeadEnd)), p = E.geom.at(u); return { x: p.x, y: p.y, h: p.heading }; }

/** Draws every shunter and every cut of the world's shunting subsystem. Created cheaply; does nothing until the world has a shunting subsystem. */
export class ShunterLayer {
  constructor(scene, world, F) { this.scene = scene; this.world = world; this.F = F; this.group = new THREE.Group(); this.group.name = "shunting"; scene.add(this.group); this.objs = new Map(); this.stats = { shunters: 0, vehicles: 0 }; }
  _obj(key, make) { let o = this.objs.get(key); if (!o) { o = { g: make(), x: 0, y: 0, seen: 0 }; o.f = () => this.F.P(o.x, o.y, 0, o.g.position); this.F.listeners.add(o.f); this.group.add(o.g); this.objs.set(key, o); } return o; }
  _place(o, x, y, h, flip = 1) { o.x = x; o.y = y; o.g.rotation.y = flip > 0 ? h : h + Math.PI; o.f(); o.seen = this._frame; o.g.visible = true; }
  /** Called once per frame. */
  update() {
    const sh = this.world._shunting; if (!sh) return; this._frame = (this._frame ?? 0) + 1; const net = this.world.net, f = sh.fleet;
    let nS = 0, nV = 0;
    for (const [tid, yt] of sh.tracks) {                                                     // standing stock and parked shunters
      for (const c of yt.cuts) {
        if (c.shunter) { const s = sh.shunters.get(c.shunter); if (!s || s.state === "working") continue; const p = trackPose(net, tid, c.s0 + c.lengthM / 2); this._place(this._obj(`S:${s.id}`, () => makeShunter(s.spec)), p.x, p.y, p.h, 1); nS++; continue; }
        let d = c.s0;
        for (const vid of c.vehicles) { const v = f.vehicles.get(vid); if (!v) continue; const L = (STOCK[v.spec]?.lengthM ?? 25), p = trackPose(net, tid, d + L / 2); this._place(this._obj(`V:${vid}`, () => makeCar(v)), p.x, p.y, p.h, 1); d += L + 0.4; nV++; }
      }
    }
    for (const mv of sh.moves) {                                                             // moving rake: shunter at the front (pull) or the rear (push)
      const leg = mv.legs[mv.i]; if (!leg?.rid) continue; const s = sh.shunters.get(mv.shunter);
      const at = (d) => { let i = 0; while (i < leg.steps.length - 1 && leg.offs[i + 1] <= d) i++; const [e, dir] = leg.steps[i], E = net.edges[e], u = Math.max(0, Math.min(E.length, d - leg.offs[i])), p = E.geom.at(dir > 0 ? u : E.length - u); return { x: p.x, y: p.y, h: p.heading, dir }; };
      const SH = s.cut.lengthM, push = leg.kind === "in" && leg.towKg > 0;
      let d = leg.s - (push ? 0 : SH / 2); const front = at(leg.s - SH / 2), ps = push ? at(leg.s - leg.rakeLen + SH / 2) : front;
      this._place(this._obj(`S:${s.id}`, () => makeShunter(s.spec)), ps.x, ps.y, ps.h, ps.dir);
      nS++;
      if (leg.towKg > 0 && mv.cut) { let dd = push ? leg.s : leg.s - SH - 0.4; for (const vid of mv.cut.vehicles) { const v = f.vehicles.get(vid), L = STOCK[v.spec]?.lengthM ?? 25, p = at(dd - L / 2); this._place(this._obj(`V:${vid}`, () => makeCar(v)), p.x, p.y, p.h, p.dir); dd -= L + 0.4; nV++; } }
      void d;
    }
    for (const [k, o] of this.objs) if (o.seen !== this._frame) o.g.visible = false;
    this.stats = { shunters: nS, vehicles: nV };
  }
  dispose() { for (const o of this.objs.values()) this.F.listeners.delete(o.f); this.scene.remove(this.group); this.group.traverse((o) => { if (o.geometry) o.geometry.dispose(); }); }
}

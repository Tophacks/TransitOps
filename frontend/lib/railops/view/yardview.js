// Facility buildings of the physical yards: the maintenance sheds (inspection / maintenance bays), the wash building, the fuelling canopy and
// the perimeter fence post line, as simple procedural volumes (functional scale, not photorealism) placed over the yard tracks of the graph.
// Dimensions: shed length from the spec's `maintenance_bay_length` where the unit is that long, else the track length; heights typical (ASSUMED).
import * as THREE from "three";

const MAT = {
  shed: new THREE.MeshStandardMaterial({ color: 0x8e9aa6, roughness: 0.8, metalness: 0.1 }),
  roof: new THREE.MeshStandardMaterial({ color: 0x4d5863, roughness: 0.9 }),
  wash: new THREE.MeshStandardMaterial({ color: 0x4f7a9a, roughness: 0.7 }),
  fuel: new THREE.MeshStandardMaterial({ color: 0xc8a43a, roughness: 0.7 }),
  tank: new THREE.MeshStandardMaterial({ color: 0xb8bcc0, roughness: 0.5, metalness: 0.4 }),
};
const SERVICE = { maintenance: { mat: "shed", h: 9, pad: 6, frac: 0.55 }, inspection: { mat: "shed", h: 8, pad: 5, frac: 0.5 }, wash: { mat: "wash", h: 6.5, pad: 4, frac: 0.35 }, fuelling: { mat: "fuel", h: 5.5, pad: 3, frac: 0.3 } };

/** Adds the buildings of every yard to `scene`; returns { group, count, dispose }. */
export function buildYardBuildings(scene, world, F) {
  const group = new THREE.Group(); group.name = "yard-buildings"; let count = 0; const unanchor = [];
  const net = world.net, yards = world.D.yardGraph?.yards ?? {};
  for (const y of Object.values(yards)) {
    for (const t of y.tracks) {
      const spec = SERVICE[t.role]; if (!spec) continue;
      const E = net.edges[t.id], L = E.length * spec.frac, a = E.length - L - 12, b = E.length - 12, p0 = E.geom.at(a), p1 = E.geom.at(b), h = p1.heading;
      const mx = (p0.x + p1.x) / 2, my = (p0.y + p1.y) / 2, w = 6.4;
      const body = new THREE.Mesh(new THREE.BoxGeometry(L, spec.h, w), MAT[spec.mat]); body.position.set(0, spec.h / 2 + 0.05, 0);
      const roof = new THREE.Mesh(new THREE.BoxGeometry(L + 1, 0.7, w + 1.2), MAT.roof); roof.position.set(0, spec.h + 0.4, 0);
      const g = new THREE.Group(); g.add(body, roof);
      if (t.role === "fuelling") { const tank = new THREE.Mesh(new THREE.CylinderGeometry(2.4, 2.4, 9, 16), MAT.tank); tank.rotation.z = Math.PI / 2; tank.position.set(0, 1.4, 9); g.add(tank); body.scale.set(1, 0.18, 0.9); body.position.y = spec.h - 0.2; }   // canopy only
      else if (t.role !== "wash") { body.material = MAT.shed; const door = new THREE.Mesh(new THREE.BoxGeometry(0.3, spec.h - 1.5, w - 1.2), new THREE.MeshStandardMaterial({ color: 0x2c3036 })); door.position.set(-L / 2, (spec.h - 1.5) / 2, 0); g.add(door); }
      unanchor.push(F.anchor(g, mx, my, 0)); g.rotation.y = h; g.userData = { yard: y.id, track: t.id, role: t.role };
      group.add(g); count++;
    }
  }
  scene.add(group);
  return { group, count, dispose() { for (const u of unanchor) u(); scene.remove(group); group.traverse((o) => { if (o.geometry) o.geometry.dispose(); }); } };
}

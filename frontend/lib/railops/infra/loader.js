// Registry-driven infrastructure loader (three.js). Every model comes from the RailwayAssets registry: callers name an asset id, the
// registry says which file and LOD is shipped, and the model is used as delivered (no geometry or material is replaced). Each placed
// object is tagged with the asset id, instance id, tier and honesty label so any instance can be selected in context.
import * as THREE from "three";
import { GLTFLoader } from "three/addons/loaders/GLTFLoader.js";
import { localMatrix } from "./frames.js";
import { TIER } from "./registry.js";

export const RA_BASE = "/railops/ra/";

export class InfraLoader {
  /** @param registry AssetRegistry @param opts {base, gltf (GLTFLoader), RA (loaded RailwayAssets modules, for vehicles)} */
  constructor(registry, { base = RA_BASE, gltf = new GLTFLoader(), RA = null } = {}) {
    this.reg = registry; this.base = base; this.gltf = gltf; this.RA = RA; this.cache = new Map(); this.instances = new Map(); this.seq = 0;
    this.report = [];       // what was loaded, degraded or refused: surfaced by the gallery and the validation report
  }

  /** The delivered scene for a vendored path (cached; callers clone). */
  glb(path) {
    if (!this.cache.has(path)) this.cache.set(path, this.gltf.loadAsync(this.base + path).then((g) => g.scene));
    return this.cache.get(path);
  }

  /** One LOD of one asset (or variant), cloned and tagged; null (and a report line) when it is not shipped. */
  async asset(id, { lod = 1, variant, kind, part, extra = {} } = {}) {
    const pick = this.reg.glb(id, { lod, variant });
    if (!pick) { this.report.push({ id, variant, status: "refused", why: this.reg.tier(id).label }); return null; }
    if (pick.degraded) this.report.push({ id, variant, status: "degraded", requested: lod, got: pick.lod });
    const o = (await this.glb(pick.path)).clone(true);
    o.userData.glb = pick.path;
    return this.tag(o, id, { kind: kind ?? this.reg.get(id).kind, part, lod: pick.lod, ...extra });
  }

  /** Every shipped LOD as one THREE.LOD (the upstream guidance: LOD0 within ~500 m, LOD2 beyond). */
  async lodObject(id, { variant, distances = [0, 500, 1500], kind, extra } = {}) {
    const ladder = this.reg.lodLadder(id, { variant });
    if (!ladder.length) return this.asset(id, { variant, kind, extra });
    const lod = new THREE.LOD();
    for (let i = 0; i < ladder.length; i++) lod.addLevel((await this.glb(ladder[i].path)).clone(true), distances[Math.min(ladder[i].lod, distances.length - 1)]);
    lod.userData.glbLods = ladder.map((l) => l.path);
    lod.traverse((n) => { if (n.isMesh) { n.castShadow = true; n.receiveShadow = true; } });
    return this.tag(lod, id, { kind: kind ?? this.reg.get(id).kind, lod: ladder.map((l) => l.lod), ...extra });
  }

  /** Tag a root with its registry identity. Selection resolves any hit back to this record. */
  tag(root, id, { kind, part, instanceId, ...rest } = {}) {
    const t = this.reg.tier(id), iid = instanceId ?? `${id}#${++this.seq}`;
    root.userData.infra = { assetId: id, instanceId: iid, kind, tier: t.tier, label: t.label, visual: t.visual, engineering: t.engineering, ...rest };
    root.name ||= iid; this.instances.set(iid, root);
    return root;
  }
  /**
   * Make the model's own top-level components selectable parts: `station_platforms`, `OTT_building`, `yard_tracks`, and in surroundings
   * every `SUR_bench_3` / `SUR_tree_7` / equipment node. Descends through a single `*_root` wrapper. Children of a part (the primitives of
   * a multi-material mesh) belong to it and are not parts themselves.
   */
  tagParts(root) {
    const levels = root.isLOD ? root.levels.map((l) => l.object) : [root];
    for (const lv of levels) {
      let top = lv; while (top.children.length === 1 && /_root$/.test(top.children[0].name)) top = top.children[0];
      for (const c of top.children) if (c.name) c.userData.infraPart = c.name;
    }
    return root;
  }

  // ------------------------------------------------------------------ stations
  /** Corridor station GLB with its upstream placement matrix (declared or best_fit), relative to the scene frame F. */
  async placeStation(placement, F, { distances, extra } = {}) {
    const m = await this.lodObject(placement.asset, { kind: "station", distances, extra: { placement: placement.mode, residual_m: placement.residual.used, ...extra } });
    if (!m) return null;
    this.tagParts(m);
    const wrap = new THREE.Group(); wrap.add(m); wrap.matrixAutoUpdate = false; wrap.matrix.fromArray(localMatrix(placement.matrix, F)); wrap.matrixWorldNeedsUpdate = true;
    wrap.name = `station:${placement.asset}`;
    return wrap;
  }
  /** A station-local model (GTA station, yard, Union-style terminal): Blender frame, +X along the tracks, origin as the asset defines it. */
  async placeLocal(id, { origin = [0, 0], heading = 0, F, lod, variant, extra } = {}) {
    const m = lod === undefined ? await this.lodObject(id, { variant, extra }) : await this.asset(id, { lod, variant, extra });
    if (!m) return null;
    this.tagParts(m);
    const g = new THREE.Group(); g.add(m); g.position.set(origin[0] - F.ox, 0, -(origin[1] - F.oy)); g.rotation.y = heading; g.name = `local:${id}`;
    return g;
  }
  /** Surroundings (concourse equipment, signs, boards) in a station's navigation frame. Rigid about the frame's pivot, as the straight station model needs. */
  async placeSurroundings(stationKey, frame, F, { extra } = {}) {
    const a = this.reg.surroundingsFor(stationKey);
    if (!a) { this.report.push({ id: `surroundings.${stationKey}`, status: "refused", why: "no surroundings model upstream (OI-I3): the walking network is loaded without equipment models" }); return null; }
    const inner = await this.asset(a.id, { kind: "surroundings", extra });
    if (!inner) return null;
    inner.position.x = -frame.pivot; this.tagParts(inner);
    const g = new THREE.Group(); g.add(inner); g.position.set(frame.origin[0] - F.ox, 0, -(frame.origin[1] - F.oy)); g.rotation.y = frame.heading; g.name = `surroundings:${stationKey}`;
    g.traverse((n) => { if (n.isMesh) n.receiveShadow = true; });
    return { group: g, root: inner };
  }

  // ------------------------------------------------------------------ rolling stock
  /**
   * A consist placed on a track with RailwayAssets' train_position module, doors from the doors variant where one exists.
   * Returns { group, cars:[{index, spec, object, doorNodes, doors}], setDoors(p | fn(carIndex) -> p) }.
   * Cars whose doors are MISSING upstream (BiLevel cab car) are loaded without doors and flagged, never faked.
   */
  async placeConsist(consistId, track, sFront, F, { orientation = 1, lod = 1 } = {}) {
    const TP = this.RA.modules.train_position, DM = this.RA.modules.doors;
    const entry = this.reg.consists().find((c) => c.id === consistId); if (!entry) throw new Error(`unknown consist ${consistId}`);
    const pos = JSON.parse(await (await fetch(this.base + entry.positioning)).text());
    const placed = TP.placeTrain(track, pos, sFront, orientation), group = new THREE.Group(); group.name = `consist:${consistId}`;
    const cars = [];
    for (const v of placed.vehicles) {
      const pv = pos.vehicles[v.index], hasDoors = !!pv.doors && !/^MISSING/.test(pv.doors_status ?? "");
      const doorsGlb = hasDoors && this.reg.glb(pv.spec, { lod, variant: "doors" });
      const obj = await this.asset(pv.spec, { lod, variant: doorsGlb ? "doors" : undefined, kind: "vehicle", extra: { consist: consistId, car: v.index, label: pv.label, doors_status: pv.doors_status } });
      if (!obj) continue;
      obj.traverse((n) => { if (n.isMesh) { n.castShadow = true; n.receiveShadow = true; } });
      const g = new THREE.Group(); g.add(obj); g.position.set(v.x - F.ox, 0, -(v.y - F.oy)); g.rotation.y = v.yaw; group.add(g);
      const meta = doorsGlb ? JSON.parse(await (await fetch(this.base + `assets/vehicles/${pv.spec}/metadata.json`)).text()) : null;
      const nodes = [];
      if (meta?.doors) for (const leaf of DM.animatedNodes(meta.doors)) { const n = obj.getObjectByName(THREE.PropertyBinding.sanitizeNodeName(leaf.node)); if (n) nodes.push({ n, leaf, doors: meta.doors }); }
      cars.push({ index: v.index, spec: pv.spec, label: pv.label, object: g, doorNodes: nodes, doorsStatus: pv.doors_status, hasDoors: nodes.length > 0 });
    }
    const setDoors = (p) => { for (const c of cars) { const f = typeof p === "function" ? p(c.index) : p; for (const { n, leaf, doors } of c.doorNodes) n.position.fromArray(DM.doorTranslation(doors, leaf, f)); } };
    return { group, cars, placed, setDoors, positioning: pos };
  }
}

/** Resolve a raycast hit to the registry instance it belongs to (nearest tagged ancestor), skipping hidden LOD levels. */
export function resolveHit(hit) {
  for (let o = hit.object; o; o = o.parent) if (o.visible === false) return null;
  let part = null, device = null;
  const mat = [].concat(hit.object.material ?? [])[hit.face?.materialIndex ?? 0] ?? [].concat(hit.object.material ?? [])[0];
  for (let o = hit.object; o; o = o.parent) {
    if (!part && o.userData?.infraPart) part = o.userData.infraPart;
    if (!device && o.userData?.infraDevice) device = o.userData.infraDevice;
    if (o.userData?.infra) return { ...o.userData.infra, part, device, material: mat?.name || null, node: hit.object.name || null, point: hit.point.clone(), root: o };
  }
  return null;
}
/** First tagged infrastructure instance under a ray. */
export function pickInfra(raycaster, roots) {
  for (const h of raycaster.intersectObjects(roots, true)) { const r = resolveHit(h); if (r) return r; }
  return null;
}

export const tierBadge = (tier) => ({ [TIER.APPROVED]: "APPROVED", [TIER.PROVISIONAL]: "PROVISIONAL", [TIER.SCHEMATIC]: "SCHEMATIC", [TIER.GENERATED]: "GENERATED", [TIER.UNAVAILABLE]: "UNAVAILABLE" }[tier]);

// Operational rigs: they bind upstream models to simulated state. A rig drives only what the upstream asset exposes
// (material names, node names, door contract); where the asset has no such contract RailOps draws a procedural stand-in and the
// rig reports it in `limits` so the documentation and the UI never overstate what is upstream.
import * as THREE from "three";
import { Aspect } from "../sim/interlocking.js";
import { turnoutFit, turnoutExtent, inPoseFrame, faceStrip } from "./frames.js";

const LAMP = { red: 0xff2a1f, yellow: 0xffc21a, green: 0x2dff6a };

// ------------------------------------------------------------------ turnouts
/**
 * Turnout GLBs at every switch whose network geometry they lie on (turnoutFit), bound to the simulated switch position.
 *  - normal: the model as delivered.
 *  - reverse: the delivered model's `switch_point` primitive (both point rails) is hidden and a procedural tongue pair closed
 *    onto the diverging side is drawn in its place, because the upstream GLB is one static pose with no blade nodes.
 *  - a position lamp (white normal, amber reverse, red blocked) stands beside the toe, as in the existing Ottawa rig.
 * Switches whose geometry the model does not fit (curved through track, bent crossovers) are not given a model: `cull` is empty
 * for them, so the procedural trackwork stays, and the reason is recorded in `limits`.
 */
export class TurnoutRig {
  static async build(loader, net, F, { Track, alignments, scene, mode = "glb", lod = 1 }) {
    const rig = new TurnoutRig(); rig.net = net; rig.F = F; rig.items = new Map(); rig.limits = []; rig.culls = new Map();
    const group = (rig.group = new THREE.Group()); group.name = "turnouts"; scene.add(group);
    const steel = new THREE.MeshStandardMaterial({ color: 0xc8cdd2, roughness: 0.3, metalness: 0.9 });
    for (const sw of Object.values(net.switches)) {
      const fit = turnoutFit(net, sw, Track, alignments), pose = fit.pose;
      const use = mode === "glb" && fit.conforms && loader.reg.availability(pose.asset).vendored;
      const g = new THREE.Group(); g.position.set(pose.x - F.ox, 0, -(pose.y - F.oy)); g.rotation.y = pose.yaw; group.add(g);
      let model = null, pointMeshes = [], tongueLen = 5.5;
      if (use) {
        model = await loader.asset(pose.asset, { lod, kind: "turnout", extra: { switch: sw.node, hand: pose.mirror ? "RH (mirrored LH model)" : "LH", turnout: sw.turnout } });
        if (model) {
          model.scale.z = pose.mirror ? -1 : 1; g.add(model);
          model.traverse((n) => {
            if (!n.isMesh) return; n.castShadow = false; n.receiveShadow = true;
            if ([].concat(n.material).some((m) => /switch_point$/.test(m.name))) { pointMeshes.push(n); n.geometry.computeBoundingBox(); tongueLen = Math.max(1, n.geometry.boundingBox.max.x); }
          });
          const [lo, hi] = turnoutExtent(sw.turnout), reach = [lo + 1.4, hi - 0.3];
          for (const eref of [sw.toe, sw.normal, sw.reverse]) {
            const E = net.edges[eref[0]], list = rig.culls.get(E.id) ?? []; list.push(rig._interval(E, pose, reach)); rig.culls.set(E.id, list);
          }
        }
      } else if (mode === "glb") rig.limits.push({ switch: sw.node, why: fit.reason ?? "model not vendored", asset: pose.asset });
      // procedural tongue pair + position lamp (the state indicator exists whatever the trackwork source)
      const tg = [], bladeGeo = new THREE.BoxGeometry(tongueLen, 0.14, 0.09).translate(tongueLen / 2, 0, 0);
      for (const side of [-1, 1]) { const b = new THREE.Mesh(bladeGeo, steel); b.position.set(0, 0.02, -side * 0.7175); g.add(b); tg.push({ b, side }); }
      const lampMat = new THREE.MeshStandardMaterial({ color: 0xffffff, emissive: 0xffffff, emissiveIntensity: 1.2, roughness: 0.4 });
      const stand = new THREE.Group(); stand.position.set(1.0, 0, -pose.side * 2.7);
      const post = new THREE.Mesh(new THREE.CylinderGeometry(0.05, 0.05, 0.9, 8), new THREE.MeshStandardMaterial({ color: 0x333840, roughness: 0.7 })); post.position.y = 0.45;
      const lamp = new THREE.Mesh(new THREE.SphereGeometry(0.16, 12, 8), lampMat); lamp.position.y = 1.0; stand.add(post, lamp); g.add(stand);
      // hit volume for contextual selection
      const hit = new THREE.Mesh(new THREE.BoxGeometry(8, 1.6, 4.5), new THREE.MeshBasicMaterial({ visible: false })); hit.position.set(4, 0.6, 0); g.add(hit);
      const item = { sw, pose, group: g, tg, lampMat, pointMeshes, hasModel: !!model, k: null, div: pose.side, hit, asset: use && model ? pose.asset : null };
      hit.userData.infraTurnout = sw.node; g.userData.infra = { assetId: item.asset ?? "(procedural)", instanceId: `turnout:${sw.node}`, kind: "turnout", tier: item.asset ? loader.reg.tier(pose.asset).tier : "procedural", label: item.asset ? loader.reg.tier(pose.asset).label : "procedural stand-in (no conforming upstream model)", switch: sw.node };
      rig.items.set(sw.node, item);
    }
    return rig;
  }
  /** Chainage interval of an edge inside a model's footprint along its facing axis (and within the lateral band of the legs). */
  _interval(E, pose, [lo, hi]) {
    let a = null, b = null; const step = 0.25;
    for (let s = 0; s <= E.length + 1e-9; s += step) {
      const p = E.geom.at(Math.min(s, E.length)), q = inPoseFrame(pose, p.x, p.y);
      if (q.along >= lo && q.along <= hi && Math.abs(q.lateral) < 6) { a ??= s; b = s; }
    }
    return a === null ? [0, 0] : [Math.max(0, a - step), Math.min(E.length, b + step)];
  }
  /** `cull` callback for env.buildTrack: chainages covered by upstream turnout models. */
  cull = (edge) => this.culls.get(edge.id) ?? [];

  /** Drive every turnout from the simulated switch positions. */
  update() {
    for (const o of this.items.values()) {
      const sw = this.net.switches[o.sw.node], tgt = sw.position === "reverse" ? 1 : 0;
      o.k = (o.k ?? tgt) + (tgt - (o.k ?? tgt)) * 0.15;
      const proceduralBlades = !o.hasModel || o.k > 0.5;                   // the delivered tongues are the normal pose
      for (const m of o.pointMeshes) m.visible = o.k <= 0.5;
      for (const { b, side } of o.tg) {
        b.visible = proceduralBlades || o.k > 0.02;
        const closing = side === o.div ? o.k : 1 - o.k;
        b.rotation.y = side * (1 - closing) * 0.022; b.position.z = -side * (0.7175 - (1 - closing) * 0.07);
      }
      if (o.hasModel && o.k <= 0.02) for (const { b } of o.tg) b.visible = false;
      const c = sw.blocked ? 0xff3b30 : sw.position === "reverse" ? 0xffb020 : 0xf4f4f0;
      o.lampMat.color.setHex(c); o.lampMat.emissive.setHex(c);
    }
  }
  setPosition(node, position) { this.net.switches[node].position = position; }
  get hitObjects() { return [...this.items.values()].map((o) => o.hit); }
}

// ------------------------------------------------------------------ signals
/**
 * Signal masts and dwarf signals (approved upstream models) with lamp materials driven by simulated aspects.
 * Upstream exposes lamps as MATERIALS (sig_lamp_red|yellow|green), not nodes: each placed signal gets its own cloned lamp
 * materials so aspects are independent. `defs`: [{ id, kind: "mast"|"dwarf", x, y, yaw }] in world coordinates (block_signals.json
 * positions/yaw are already in this form; the Ottawa interlocking poses come from world.signalPose).
 */
export class SignalRig {
  static async build(loader, defs, F, { scene, lod = 1 }) {
    const rig = new SignalRig(); rig.items = new Map(); rig.group = new THREE.Group(); rig.group.name = "signals"; scene.add(rig.group);
    const src = {};
    for (const k of ["mast", "dwarf"]) src[k] = await loader.asset(k === "mast" ? "signal.generic-mast-3" : "signal.generic-dwarf-2", { lod, kind: "signal" });
    for (const d of defs) {
      const base = src[d.kind]; if (!base) continue;
      const o = base.clone(true), lamps = {};
      o.traverse((n) => {
        if (!n.isMesh) return; n.castShadow = true;
        const mats = [].concat(n.material), cl = mats.map((m) => { if (/^sig_lamp_/.test(m.name)) { const c = m.clone(); c.emissive = new THREE.Color(LAMP[m.name.slice(9)]); c.emissiveIntensity = 0; lamps[m.name.slice(9)] = c; return c; } return m; });
        n.material = Array.isArray(n.material) ? cl : cl[0];
      });
      const g = new THREE.Group(); g.add(o); g.position.set(d.x - F.ox, 0, -(d.y - F.oy)); g.rotation.y = d.yaw; rig.group.add(g);
      loader.tag(g, d.kind === "mast" ? "signal.generic-mast-3" : "signal.generic-dwarf-2", { kind: "signal", instanceId: `signal:${d.id}`, signal: d.id });
      rig.items.set(d.id, { def: d, group: g, lamps, aspect: null, height: d.kind === "mast" ? 5.4 : 1.7 });
    }
    return rig;
  }
  /** Aspect enum of the interlocking port (STOP / RESTRICTING -> red, CLEAR -> green, others yellow) or a colour name. */
  setAspect(id, a) {
    const o = this.items.get(id); if (!o || o.aspect === a) return;
    o.aspect = a;
    const on = typeof a === "string" ? a : a === Aspect.CLEAR ? "green" : a === Aspect.STOP || a === Aspect.RESTRICTING ? "red" : "yellow";
    for (const [k, m] of Object.entries(o.lamps)) m.emissiveIntensity = k === on ? 3.2 : 0;
  }
  get hitObjects() { return [...this.items.values()].map((o) => o.group); }
}

/** block_signals.json -> SignalRig definitions (corridor mast placements; upstream positions, yaw and side). */
export const blockSignalDefs = (block) => block.signals.map((s) => ({ id: s.id, kind: "mast", x: s.position[0], y: s.position[1], yaw: s.yaw }));

// ------------------------------------------------------------------ equipment
/**
 * Station equipment from the surroundings GLB (departure boards, platform displays, signs, PA speakers), bound to the walking network's
 * devices by node name (`<device id>/EQ_*`). Supported states: a board or display's screen texture (text supplied by the caller from
 * simulated state), a speaker zone's announcement highlight, a staff post's staffed flag. Nothing else is animated upstream.
 */
export class EquipmentRig {
  constructor(root, nav) {
    this.root = root; this.devices = new Map(nav.devices.map((d) => [d.id, d])); this.nodes = new Map(); this.screens = new Map(); this.speakers = new Map();
    const san = THREE.PropertyBinding.sanitizeNodeName;
    root.traverse((o) => {
      if (!o.name) return;
      for (const id of this.devices.keys()) {
        if (o.name === san(id)) { this.nodes.set(id, o); o.userData.infraDevice = id; }
        else if (o.isMesh && (o.name === san(`${id}/EQ_screen`) || o.name === san(`${id}/EQ_screen_front`) || o.name === san(`${id}/EQ_screen_back`))) { (this.screens.get(id) ?? this.screens.set(id, []).get(id)).push(o); }
        else if (o.name === san(`${id}/EQ_speaker`)) (this.speakers.get(id) ?? this.speakers.set(id, []).get(id)).push(o);
      }
    });
    this.tex = new Map();
  }
  /** Draw text lines onto a device's screen meshes. `lines` = [{ text, colour, x, y, size }]; the screen material is replaced by a canvas texture (not the model). */
  drawScreen(id, lines, { w = 320, h = 110, bg = "#0b0f14" } = {}) {
    const meshes = this.screens.get(id); if (!meshes) return false;
    let t = this.tex.get(id);
    if (!t) { const c = document.createElement("canvas"); c.width = w; c.height = h; const tx = new THREE.CanvasTexture(c); tx.colorSpace = THREE.SRGBColorSpace; t = { c, tx, g: c.getContext("2d") }; this.tex.set(id, t); for (const m of meshes) m.material = new THREE.MeshBasicMaterial({ map: tx, toneMapped: false }); }
    const { g, c } = t; g.fillStyle = bg; g.fillRect(0, 0, c.width, c.height);
    for (const l of lines) { g.fillStyle = l.colour ?? "#e8eef5"; g.font = `bold ${l.size ?? 22}px monospace`; g.fillText(l.text, l.x ?? 10, l.y ?? 30); }
    t.tx.needsUpdate = true; return true;
  }
  /** Highlight (announcing) or release the speakers whose device ids start with the zone prefix (`spk.P1`). */
  announce(prefix, on) {
    for (const [id, nodes] of this.speakers) if (id.startsWith(prefix)) for (const n of nodes) n.traverse((m) => {
      if (!m.isMesh) return;
      if (!m.userData.spkOwn) { m.material = Array.isArray(m.material) ? m.material.map((x) => x.clone()) : m.material.clone(); m.userData.spkOwn = true; }
      for (const x of [].concat(m.material)) if (x.emissive) { x.emissive.setHex(on ? 0xffb020 : 0x000000); x.emissiveIntensity = on ? 1.5 : 0; }
    });
  }
  list(kind) { return [...this.devices.values()].filter((d) => d.kind === kind); }
}

// ------------------------------------------------------------------ platform faces (verification overlay)
/**
 * Coloured strips on every platform face at the face's declared height, drawn from the CP's per-track geometry. Lets a reviewer see
 * directly whether the (straight) station GLB deck coincides with the faces the door logic uses (upstream `fit`, up to 1.6 m at Ottawa).
 */
export function faceOverlay(routes, Track, F, { scene }) {
  const g = new THREE.Group(); g.name = "platform-faces"; scene.add(g);
  const mat = new THREE.MeshBasicMaterial({ color: 0xff3df2, transparent: true, opacity: 0.85, depthTest: false, side: THREE.DoubleSide, toneMapped: false });
  const tracks = {};
  for (const f of routes.faces) {
    const tr = (tracks[f.track_id] ??= new Track(routes.tracks[f.track_id])), s = faceStrip(tr, f), pos = [], idx = [];
    s.inner.forEach((p, i) => { pos.push(p[0] - F.ox, s.height + 0.02, -(p[1] - F.oy), s.outer[i][0] - F.ox, s.height + 0.02, -(s.outer[i][1] - F.oy)); if (i) { const a = (i - 1) * 2; idx.push(a, a + 1, a + 2, a + 1, a + 3, a + 2); } });
    const geo = new THREE.BufferGeometry(); geo.setAttribute("position", new THREE.Float32BufferAttribute(pos, 3)); geo.setIndex(idx);
    const m = new THREE.Mesh(geo, mat); m.renderOrder = 15; m.userData.infraFace = f.id; g.add(m);
  }
  return g;
}

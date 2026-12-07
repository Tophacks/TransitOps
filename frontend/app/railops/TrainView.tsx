"use client";

import { useEffect, useRef, useState } from "react";
import * as T from "three";
import { GLTFLoader } from "three/addons/loaders/GLTFLoader.js";
import consist from "../../lib/railops/upstream/via-rail.venture-standard-6.json";
import pin from "../../lib/railops/upstream/pin.json";
import tracks from "../../lib/railops/upstream/tracks.json";
import { Track, vehiclePose } from "../../lib/railops/upstream/track";

const track = new Track(tracks.tracks.straight);
const models = Object.entries(pin.models);
const railLength = 600;

function box(width: number, height: number, depth: number, colour: number) {
  return new T.Mesh(new T.BoxGeometry(width, height, depth), new T.MeshStandardMaterial({ color: colour }));
}

function disposeScene(scene: T.Object3D) {
  const geometries = new Set<T.BufferGeometry>();
  const materials = new Set<T.Material>();
  scene.traverse(node => {
    if (!(node instanceof T.Mesh)) return;
    geometries.add(node.geometry);
    for (const material of [node.material].flat()) materials.add(material);
  });
  for (const geometry of geometries) geometry.dispose();
  for (const material of materials) material.dispose();
}

export default function TrainView({ metres }: { metres: number }) {
  const host = useRef<HTMLDivElement>(null);
  const draw = useRef<(position: number) => void>(() => {});
  const latest = useRef(metres);
  const [status, setStatus] = useState("Loading Venture models…");

  useEffect(() => {
    latest.current = metres;
    draw.current(metres);
  }, [metres]);

  useEffect(() => {
    const container = host.current!;
    let renderer: T.WebGLRenderer;
    try {
      renderer = new T.WebGLRenderer({ antialias: true, alpha: false });
    } catch {
      setStatus("3D view unavailable. The track diagram below shows the train’s position.");
      return;
    }
    let disposed = false;
    renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
    container.appendChild(renderer.domElement);
    const scene = new T.Scene();
    scene.background = new T.Color(0xb7ced7);
    scene.fog = new T.FogExp2(0xb7ced7, 0.004);
    const camera = new T.PerspectiveCamera(42, 1, 0.3, 700);
    scene.add(new T.HemisphereLight(0xf7fbff, 0x78806f, 2.4));
    const sun = new T.DirectionalLight(0xffedcf, 2.5);
    sun.position.set(45, 65, 32);
    scene.add(sun);

    const terrain = new T.Group();
    scene.add(terrain);
    const ground = box(railLength, 1, 800, 0x78876a);
    ground.position.y = -1.1;
    const ballast = box(railLength, 0.45, 5.2, 0x6c6865);
    ballast.position.y = -0.45;
    terrain.add(ground, ballast);
    for (const side of [-1, 1]) {
      const rail = box(railLength, 0.17, 0.07, 0xb3b6b9);
      rail.position.set(0, -0.085, side * 0.7175);
      terrain.add(rail);
    }
    const ties = new T.InstancedMesh(new T.BoxGeometry(0.23, 0.12, 2.6),
      new T.MeshStandardMaterial({ color: 0x574b41 }), 1000);
    const translation = new T.Matrix4();
    for (let i = 0; i < ties.count; i++) ties.setMatrixAt(i, translation.makeTranslation(i * 0.6 - 300, -0.2, 0));
    terrain.add(ties);
    for (let x = -300; x < 300; x += 30) {
      const post = box(0.22, 2.2, 0.22, 0xdfdbbc);
      post.position.set(x, 0.55, -4);
      terrain.add(post);
    }
    const marker = box(0.7, 3.4, 0.7, 0xe2a42e);
    marker.position.set(1000, 1.1, -3);
    scene.add(marker);

    const vehicles: Array<(distance: number) => void> = [];
    draw.current = distance => {
      // A fixed trackside view at departure, then pan with the locomotive.
      const pan = Math.max(0, distance - 25);
      terrain.position.x = Math.round(pan / 30) * 30;
      camera.position.set(pan + 30, 14, 33);
      camera.lookAt(pan - 21, 2, 0);
      for (const place of vehicles) place(distance);
      renderer.render(scene, camera);
    };
    const resize = new ResizeObserver(() => {
      if (disposed) return;
      const { clientWidth: w, clientHeight: h } = container;
      if (!w || !h) return;
      renderer.setSize(w, h, false);
      camera.aspect = w / h;
      camera.updateProjectionMatrix();
      draw.current(latest.current);
    });
    resize.observe(container);

    const loader = new GLTFLoader();
    const templates = new Map<string, T.Group>();
    async function load() {
      await Promise.all(models.map(async ([id, model]) => {
        const { scene: template } = await loader.loadAsync("/railops/" + model.file);
        if (disposed) disposeScene(template);
        else templates.set(id, template);
      }));
      if (disposed) return;
      for (const car of consist.vehicles) {
        const model = pin.models[car.spec as keyof typeof pin.models];
        const body = templates.get(car.spec)!.clone(true);
        scene.add(body);
        const wheels: Array<{ axle: T.Object3D; initial: T.Quaternion }> = [];
        const axis = new T.Vector3(0, 0, 1);
        body.traverse(node => {
          if (/_axle\d$/.test(node.name)) wheels.push({ axle: node, initial: node.quaternion.clone() });
        });
        vehicles.push(distance => {
          const pose = vehiclePose(track, distance + car.centre, model.pivotSpacing);
          body.position.set(pose.x, 0, -pose.y);
          body.rotation.y = pose.yaw + (car.reversed ? Math.PI : 0);
          for (const { axle, initial } of wheels) {
            axle.quaternion.copy(initial);
            axle.rotateOnAxis(axis, (car.reversed ? 1 : -1) * distance / model.wheelRadius);
          }
        });
      }
      draw.current(latest.current);
      setStatus("");
    }
    load().catch(() => {
      if (!disposed) setStatus("Venture models could not load. Reload to retry, or use the track diagram.");
    });
    return () => {
      disposed = true;
      draw.current = () => {};
      resize.disconnect();
      for (const template of templates.values()) scene.add(template);
      disposeScene(scene);
      renderer.dispose();
      renderer.domElement.remove();
    };
  }, []);

  return <div className="railScene" role="img" aria-label="Live 3D view of the six-car Venture train">
    <div ref={host} className="railCanvas" />
    {status && <span role="status">{status}</span>}
  </div>;
}

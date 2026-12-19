"use client";

import { useEffect, useRef, useState } from "react";
import type { Viewer, Entity, ScreenSpaceEventHandler } from "cesium";
import "cesium/Build/Cesium/Widgets/widgets.css";
import { cityOverlays } from "../../lib/railops/geo/city-map.js";

type Cesium = typeof import("cesium");
type Point = { id: string; label: string; coordinates: [number, number]; fitted: boolean; operator?: string; waiting?: boolean; selected?: boolean; kmh?: number };
type OverlayState = { trains: Point[]; places: Point[] };
const KEY = process.env.NEXT_PUBLIC_GOOGLE_MAP_TILES_API_KEY?.trim();
const OP: Record<string, string> = { via: "#4aa3ff", go: "#43c07a" };

/** Photorealistic geospatial context for the simulated railway, not an operational tracking or signalling feed. */
export default function CityMap({ st, geo, selected, onTrain, onPlace, onBack }: {
  st: any; geo: any; selected: string | null; onTrain: (id: string) => void; onPlace: (p: any) => void; onBack: () => void;
}) {
  const host = useRef<HTMLDivElement>(null);
  const viewer = useRef<Viewer | null>(null), api = useRef<Cesium | null>(null);
  const state = useRef({ st, geo, selected, onTrain, onPlace });
  state.current = { st, geo, selected, onTrain, onPlace };
  const entities = useRef<Map<string, Entity>>(new Map());
  const [status, setStatus] = useState<"loading" | "ready" | "error" | "missing">(KEY ? "loading" : "missing");
  const [tileWarning, setTileWarning] = useState(false);
  const overlay: OverlayState = cityOverlays(st, geo, selected);

  function focus(p: Point, height = 1000) {
    const C = api.current, v = viewer.current;
    if (!C || !v || v.isDestroyed()) return;
    v.camera.flyTo({ destination: C.Cartesian3.fromDegrees(...p.coordinates, height),
      orientation: { heading: 0, pitch: C.Math.toRadians(-65), roll: 0 }, duration: 1.3 });
  }
  function fit() {
    const C = api.current, v = viewer.current;
    if (!C || !v || v.isDestroyed()) return;
    const coords: [number, number][] = state.current.geo.path();
    if (!coords.length) return;
    const xs = coords.map(p => p[0]), ys = coords.map(p => p[1]);
    v.camera.flyTo({ destination: C.Rectangle.fromDegrees(Math.min(...xs)-0.1, Math.min(...ys)-0.1, Math.max(...xs)+0.1, Math.max(...ys)+0.1), duration: 1.3 });
  }
  function sync() {
    const C = api.current, v = viewer.current;
    if (!C || !v || v.isDestroyed()) return;
    const current: OverlayState = cityOverlays(state.current.st, state.current.geo, state.current.selected);
    const keep = new Set<string>();
    const upsert = (p: Point, train: boolean) => {
      const id = (train ? "train:" : "place:") + p.id;
      keep.add(id);
      let e = entities.current.get(id);
      if (!e) {
        e = v.entities.add({ id, point: { pixelSize: train ? 10 : 7, outlineWidth: 2, outlineColor: C.Color.BLACK,
          heightReference: C.HeightReference.CLAMP_TO_GROUND, disableDepthTestDistance: Number.POSITIVE_INFINITY },
          label: { font: "12px system-ui", fillColor: C.Color.WHITE, outlineColor: C.Color.BLACK, outlineWidth: 3,
            style: C.LabelStyle.FILL_AND_OUTLINE, pixelOffset: new C.Cartesian2(0, -18),
            horizontalOrigin: C.HorizontalOrigin.CENTER, verticalOrigin: C.VerticalOrigin.BOTTOM,
            heightReference: C.HeightReference.CLAMP_TO_GROUND, disableDepthTestDistance: Number.POSITIVE_INFINITY,
            distanceDisplayCondition: new C.DistanceDisplayCondition(0, 150000) } });
        entities.current.set(id, e);
      }
      const pos = C.Cartesian3.fromDegrees(...p.coordinates);
      e.position = new C.ConstantPositionProperty(pos);
      const color = train ? (p.waiting ? "#ff6b5e" : OP[p.operator ?? ""] ?? "#9fb3c8") : "#e8eef5";
      e.point!.color = new C.ConstantProperty(C.Color.fromCssColorString(color).withAlpha(p.fitted ? 1 : 0.65));
      e.point!.pixelSize = new C.ConstantProperty(p.selected ? 15 : train ? 10 : 7);
      e.label!.text = new C.ConstantProperty(train ? `${p.label} · SIM${p.fitted ? "" : " · schematic"}` : p.label);
      e.label!.show = new C.ConstantProperty(train || p.fitted);
    };
    current.places.forEach(p => upsert(p, false));
    current.trains.forEach(p => upsert(p, true));
    for (const [id, e] of entities.current) if (!keep.has(id)) { v.entities.remove(e); entities.current.delete(id); }
    v.scene.requestRender();
  }

  useEffect(() => {
    if (!KEY) return;
    let dead = false;
    let v: Viewer | undefined, click: ScreenSpaceEventHandler | undefined;
    let unwatch: (() => void) | undefined;
    let unrender: (() => void) | undefined;
    const localEntities = entities.current;
    async function start() {
      try {
        (window as Window & { CESIUM_BASE_URL?: string }).CESIUM_BASE_URL = "/cesium/";
        const C = await import("cesium");
        if (dead || !host.current) return;
        api.current = C;
        v = new C.Viewer(host.current, { globe: false, baseLayer: false, geocoder: false, baseLayerPicker: false, animation: false,
          timeline: false, homeButton: false, navigationHelpButton: false, sceneModePicker: false, fullscreenButton: false,
          infoBox: false, selectionIndicator: false, requestRenderMode: true, maximumRenderTimeChange: Infinity });
        viewer.current = v;
        unrender = v.scene.renderError.addEventListener(() => { if (!dead) setStatus("error"); });
        const tiles = await C.createGooglePhotorealistic3DTileset({ key: KEY, onlyUsingWithGoogleGeocoder: true }, {
          showCreditsOnScreen: true, maximumScreenSpaceError: 24, cacheBytes: 128 * 1024 * 1024, maximumCacheOverflowBytes: 64 * 1024 * 1024
        });
        if (dead || v.isDestroyed()) { tiles.destroy(); return; }
        v.scene.primitives.add(tiles);
        unwatch = tiles.tileFailed.addEventListener(() => { if (!dead) setTileWarning(true); });
        for (const path of state.current.geo.paths(1800)) {
          if (path.coords.length < 2) continue;
          const fitted = path.cls === "fitted";
          v.entities.add({ polyline: { positions: C.Cartesian3.fromDegreesArray(path.coords.flat()), width: fitted ? 3 : 2,
            clampToGround: true,
            material: fitted ? C.Color.fromCssColorString("#78c9ff").withAlpha(0.8) : new C.PolylineDashMaterialProperty({ color: C.Color.LIGHTGRAY.withAlpha(0.65), dashLength: 14 }) } });
        }
        click = new C.ScreenSpaceEventHandler(v.scene.canvas);
        click.setInputAction((event: { position: import("cesium").Cartesian2 }) => {
          if (!v || v.isDestroyed()) return;
          const hit = v.scene.pick(event.position);
          const id = hit?.id?.id;
          if (typeof id !== "string") return;
          if (id.startsWith("train:")) state.current.onTrain(id.slice(6));
          if (id.startsWith("place:")) {
            const p = state.current.st.places.find((r: any) => r.id === id.slice(6));
            if (p) { state.current.onPlace(p); const o = cityOverlays(state.current.st, state.current.geo, state.current.selected).places.find((r: Point) => r.id === p.id); if (o) focus(o); }
          }
        }, C.ScreenSpaceEventType.LEFT_CLICK);
        const places: Point[] = cityOverlays(state.current.st, state.current.geo, state.current.selected).places;
        const first = places.find(p => /Ottawa/i.test(p.label)) ?? places[0];
        if (first) focus(first, 1500); else fit();
        sync();
        setStatus("ready");
      } catch { if (!dead) setStatus("error"); }
    }
    void start();
    const onFit = () => fit();
    window.addEventListener("railops-map-fit", onFit);
    const ro = new ResizeObserver(() => { if (v && !v.isDestroyed()) { v.resize(); v.scene.requestRender(); } });
    if (host.current) ro.observe(host.current);
    return () => { dead = true; ro.disconnect(); window.removeEventListener("railops-map-fit", onFit);
      unwatch?.(); unrender?.(); click?.destroy(); localEntities.clear();
      if (v && !v.isDestroyed()) v.destroy(); viewer.current = null; api.current = null; };
    // The viewer is created once per map mount; all moving state is read through state.current.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [geo]);

  useEffect(() => { if (status === "ready") sync(); }); // update existing entities without rebuilding viewer
  useEffect(() => {
    if (status !== "ready" || !selected) return;
    const p: Point | undefined = cityOverlays(state.current.st, state.current.geo, selected).trains.find((p: Point) => p.id === selected);
    if (p) focus(p, 1800);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selected, status]);

  return <div className="roCity" aria-label="Photorealistic 3D city map">
    <div ref={host} className="roCityCanvas" />
    {(status === "missing" || status === "error") && <div className="roCityNotice" role="status">
      <strong>{status === "missing" ? "3D imagery needs a Map Tiles API key" : "3D imagery could not load"}</strong>
      <p>{status === "missing" ? "Configure NEXT_PUBLIC_GOOGLE_MAP_TILES_API_KEY in the frontend and rebuild. A restricted browser key is required." : "Check provider access, billing, quota, network connectivity and WebGL support."}</p>
      <button className="roBtn sm" onClick={onBack}>Return to geographic map</button>
    </div>}
    {status === "loading" && <div className="roCityNotice" role="status">Loading photorealistic city tiles…</div>}
    {status === "ready" && <>
      <div className="roCityTools">
        <label>Focus station <select aria-label="Focus station" defaultValue="" onChange={e => { const p = overlay.places.find(p => p.id === e.target.value); if (p) focus(p); e.target.value = ""; }}>
          <option value="" disabled>Choose station</option>{overlay.places.map(p => <option key={p.id} value={p.id}>{p.label}</option>)}
        </select></label>
        <button className="roBtn sm" onClick={fit}>Corridor overview</button>
        {tileWarning && <small role="status">Some imagery tiles unavailable</small>}
      </div>
      <div className="roCityLegend">Historical imagery · Simulated train positions · Solid: mapped alignment · Dashed: schematic connector, not track</div>
    </>}
    </div>;
}

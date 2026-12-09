"use client";
// One map for RailOps: zoomed out it shows the route, stations, sidings and an icon + label for every train; zoom in
// and the 3D corridor (track, stations, trees, trains from RailwayAssets) takes over in the same map, like the GRT
// map's 3D vehicles at street zoom. Train labels stay at every zoom so no train ever disappears.
import { useEffect, useMemo, useRef, useState, type MutableRefObject, type ReactNode } from "react";
import type { GeoJSONSource, Map as MapInstance } from "maplibre-gl";
import type { RailOpsEngine, EngineSnapshot } from "../../../lib/railops/engine.ts";
import { buildCorridorWorld, type CorridorWorld } from "./corridorWorld.ts";

const MAP_STYLE = "https://tiles.openfreemap.org/styles/dark";
const BLANK_STYLE = { version: 8, glyphs: "https://tiles.openfreemap.org/fonts/{fontstack}/{range}.pbf", sources: {}, layers: [{ id: "bg", type: "background", paint: { "background-color": "#0e1a22" } }] } as const;
const STATE_COLOR: Record<string, string> = { free: "#344956", reserved: "#e8c274", occupied: "#f08e8e", closed: "#8a5cf0" };
/** The 3D corridor is drawn from this zoom; icons hand over to the models a little later. */
export const WORLD_MIN_ZOOM = 13;
const ICON_MAX_ZOOM = 15.2;

export interface RailOpsMapApi {
  flyToTrain: (id: string, close?: boolean) => void;
  flyToStation: (id: string) => void;
  flyToPlace: (key: string) => void;
  overview: () => void;
  world: () => CorridorWorld | null;
}

interface Props {
  engine: RailOpsEngine | null; snap: EngineSnapshot | null;
  selectedTrain: string | null; selectedStation: string | null; following: string | null; paused3d: boolean;
  onSelectTrain: (id: string | null) => void; onSelectStation: (id: string | null) => void; onStopFollow: () => void;
  onCrossing?: (c: Record<string, string>) => void;
  apiRef: MutableRefObject<RailOpsMapApi | null>;
  children?: ReactNode;
}

function trainIcon(): ImageData {
  const c = document.createElement("canvas"); c.width = c.height = 44; const g = c.getContext("2d")!;
  g.fillStyle = "#071018"; g.strokeStyle = "#f6d24a"; g.lineWidth = 3;
  g.beginPath(); g.roundRect(4, 4, 36, 36, 9); g.fill(); g.stroke();
  g.fillStyle = "#f6d24a"; g.beginPath(); g.roundRect(13, 11, 18, 17, 4); g.fill();          // body
  g.fillStyle = "#071018"; g.fillRect(16, 14, 12, 6);                                    // windscreen
  g.fillStyle = "#f6d24a"; g.beginPath(); g.arc(17, 32, 2.6, 0, 7); g.arc(27, 32, 2.6, 0, 7); g.fill();
  return g.getImageData(0, 0, 44, 44);
}

export default function RailOpsMap({ engine, snap, selectedTrain, selectedStation, following, paused3d, onSelectTrain, onSelectStation, onStopFollow, onCrossing, apiRef, children }: Props) {
  const host = useRef<HTMLDivElement>(null);
  const mapRef = useRef<MapInstance | null>(null);
  const worldRef = useRef<CorridorWorld | null>(null);
  const [ready, setReady] = useState(false);
  const [status, setStatus] = useState("");
  const [zoom, setZoom] = useState(8);
  const flyingUntil = useRef(0);
  const live = useRef({ engine, selectedTrain, selectedStation, following, paused3d, onSelectTrain, onSelectStation, onStopFollow, onCrossing });
  live.current = { engine, selectedTrain, selectedStation, following, paused3d, onSelectTrain, onSelectStation, onStopFollow, onCrossing };

  const network = engine?.network ?? null;
  const stationGeo = useMemo(() => network ? ({
    type: "FeatureCollection", features: network.def.stations.map((s) => ({ type: "Feature", properties: { id: s.id, name: s.name }, geometry: { type: "Point", coordinates: [s.lon, s.lat] } })),
  }) : null, [network]);

  useEffect(() => {
    let disposed = false, raf = 0;
    (async () => {
      const maplibre = await import("maplibre-gl");
      const THREE = await import("three");
      if (disposed || !host.current) return;
      maplibre.setWorkerUrl("/maplibre/maplibre-gl-worker.mjs");
      let style: unknown = MAP_STYLE;
      try { const r = await fetch(MAP_STYLE, { method: "HEAD", signal: AbortSignal.timeout(2500) }); if (!r.ok) style = BLANK_STYLE; } catch { style = BLANK_STYLE; }
      if (disposed || !host.current) return;
      const map = new maplibre.Map({ container: host.current, style: style as never, center: [-75.9, 45.05], zoom: 8.6, maxPitch: 80, attributionControl: false });
      map.addControl(new maplibre.NavigationControl({ visualizePitch: true }), "top-right");
      map.addControl(new maplibre.AttributionControl({ compact: true, customAttribution: "Track and stations: RailwayAssets corridor data (estimated); trees illustrative" }), "bottom-right");
      map.on("zoom", () => setZoom(map.getZoom()));
      map.on("dragstart", () => { if (live.current.following) live.current.onStopFollow(); });

      map.on("load", () => {
        const empty = { type: "FeatureCollection", features: [] } as never;
        for (const id of ["blocks", "tsr", "stations", "places", "trains", "heads"]) map.addSource(id, { type: "geojson", data: empty });
        map.addImage("train", trainIcon(), { pixelRatio: 2 });
        const firstSymbol = map.getStyle().layers.find((l) => l.type === "symbol")?.id;
        const fadeOut = (z0: number, z1: number, v = 1) => ["interpolate", ["linear"], ["zoom"], z0, v, z1, 0] as never;

        // 3D corridor: MapLibre custom layer drawing the three.js world in the map's own GL context
        const modelOrigin = { x: 0, y: 0, s: 1 };
        const rot = new THREE.Matrix4().makeRotationX(Math.PI / 2);
        const camera = new THREE.Camera();
        let renderer: import("three").WebGLRenderer | null = null;
        map.addLayer({
          id: "corridor3d", type: "custom", renderingMode: "3d",
          onAdd: (_m, gl) => {
            renderer = new THREE.WebGLRenderer({ canvas: map.getCanvas(), context: gl, antialias: true });
            renderer.autoClear = false;
            setStatus("Building the 3D corridor…");
            buildCorridorWorld(THREE, (s) => setStatus(s)).then((w) => {
              if (disposed) return;
              worldRef.current = w;
              const mc = maplibre.MercatorCoordinate.fromLngLat(w.origin as [number, number], 0);
              modelOrigin.x = mc.x; modelOrigin.y = mc.y; modelOrigin.s = mc.meterInMercatorCoordinateUnits();
              setStatus(""); map.triggerRepaint();
            }).catch((e) => setStatus(`3D corridor unavailable: ${e instanceof Error ? e.message : e}`));
          },
          render: (_gl, args) => {
            const w = worldRef.current, e = live.current.engine;
            if (!w || !renderer || live.current.paused3d || map.getZoom() < WORLD_MIN_ZOOM) return;
            const s = modelOrigin.s;
            const model = new THREE.Matrix4().makeTranslation(modelOrigin.x, modelOrigin.y, 0).scale(new THREE.Vector3(s, -s, s)).multiply(rot);
            camera.projectionMatrix = new THREE.Matrix4().fromArray(args.defaultProjectionData.mainMatrix as unknown as number[]).multiply(model);
            camera.projectionMatrixInverse.copy(camera.projectionMatrix).invert();
            if (e) w.update(e.snapshot(), performance.now(), live.current.selectedTrain);
            // camera position in world coordinates: the eye is where clip w = 0
            const eye = new THREE.Vector4(0, 0, 1, 0).applyMatrix4(camera.projectionMatrixInverse);
            if (Math.abs(eye.w) > 1e-12) w.updateLod(new THREE.Vector3(eye.x / eye.w, eye.y / eye.w, eye.z / eye.w));
            renderer.resetState();
            renderer.render(w.scene, camera);
          },
        }, firstSymbol);

        map.addLayer({ id: "track-casing", type: "line", source: "blocks", paint: { "line-color": "#071018", "line-width": 7, "line-opacity": fadeOut(14, 15.5) } }, firstSymbol);
        map.addLayer({ id: "blocks", type: "line", source: "blocks", layout: { "line-cap": "butt" }, paint: { "line-color": ["get", "color"], "line-width": ["case", ["==", ["get", "tracks"], 2], 4.5, 3], "line-opacity": fadeOut(14, 15.5) } }, firstSymbol);
        map.addLayer({ id: "tsr", type: "line", source: "tsr", paint: { "line-color": "#f0a77a", "line-width": ["interpolate", ["linear"], ["zoom"], 9, 9, 16, 26], "line-opacity": 0.35 } });
        map.addLayer({ id: "trains", type: "line", source: "trains", layout: { "line-cap": "round" }, paint: { "line-color": ["case", ["get", "selected"], "#f6d24a", "#75e0bd"], "line-width": ["case", ["get", "selected"], 9, 6], "line-offset": ["get", "lo"], "line-opacity": fadeOut(14, 15) } });
        map.addLayer({ id: "trains-hit", type: "line", source: "trains", layout: { "line-cap": "round" }, paint: { "line-color": "#000", "line-width": ["interpolate", ["linear"], ["zoom"], 8, 16, 16, 30, 19, 90], "line-opacity": 0.01 } });
        map.addLayer({ id: "stations", type: "circle", source: "stations", paint: { "circle-radius": ["case", ["get", "selected"], 8, 6], "circle-color": ["case", ["get", "selected"], "#f6d24a", "#edf4f7"], "circle-stroke-width": 2, "circle-stroke-color": "#071018", "circle-opacity": fadeOut(13.5, 15), "circle-stroke-opacity": fadeOut(13.5, 15) } });
        map.addLayer({ id: "station-labels", type: "symbol", source: "stations", layout: { "text-field": ["get", "name"], "text-size": 13, "text-offset": [0, 1.3], "text-font": ["Noto Sans Bold"], "text-anchor": "top", "text-allow-overlap": true }, paint: { "text-color": "#edf4f7", "text-halo-color": "#071018", "text-halo-width": 1.8 } });
        map.addLayer({ id: "place-labels", type: "symbol", source: "places", filter: ["any", ["!", ["get", "station"]], ["get", "crossing"]], minzoom: 9, layout: { "text-field": ["get", "text"], "text-size": 11.5, "text-font": ["Noto Sans Regular"], "text-anchor": "bottom", "text-offset": [0, -0.8], "text-allow-overlap": true }, paint: { "text-color": ["case", ["get", "crossing"], "#ffb08a", "#9fb4c2"], "text-halo-color": "#071018", "text-halo-width": 1.8 } });
        map.addLayer({ id: "heads", type: "symbol", source: "heads", layout: { "icon-image": "train", "icon-size": ["case", ["get", "selected"], 1.2, 0.95], "icon-offset": ["get", "io"], "icon-allow-overlap": true }, paint: { "icon-opacity": fadeOut(ICON_MAX_ZOOM - 0.6, ICON_MAX_ZOOM) } });
        map.addLayer({ id: "train-labels", type: "symbol", source: "heads", layout: { "text-field": ["get", "label"], "text-size": 12, "text-offset": ["get", "to"], "text-font": ["Noto Sans Bold"], "text-allow-overlap": true, "text-anchor": "bottom" }, paint: { "text-color": ["case", ["get", "selected"], "#f6d24a", "#edf4f7"], "text-halo-color": "#071018", "text-halo-width": 2 } });

        const pick = (layer: string, fn: (id: string) => void) => {
          map.on("click", layer, (ev) => { const id = ev.features?.[0]?.properties?.id; if (id) fn(String(id)); });
          map.on("mouseenter", layer, () => { map.getCanvas().style.cursor = "pointer"; });
          map.on("mouseleave", layer, () => { map.getCanvas().style.cursor = ""; });
        };
        pick("heads", (id) => live.current.onSelectTrain(id));
        pick("trains-hit", (id) => live.current.onSelectTrain(id));
        pick("stations", (id) => live.current.onSelectStation(id));
        pick("station-labels", (id) => live.current.onSelectStation(id));
        map.on("click", (ev) => {   // a click on empty map closes the card
          const hit = map.queryRenderedFeatures(ev.point, { layers: ["heads", "trains-hit", "stations", "station-labels"] });
          if (!hit.length) { live.current.onSelectTrain(null); live.current.onSelectStation(null); }
        });
        mapRef.current = map; setReady(true);

        // live layers: train icons/labels and crossing labels, refreshed ~12 times a second; repaint the 3D while visible
        let lastData = 0, lastCross = "";
        const loop = (now: number) => {
          raf = requestAnimationFrame(loop);
          const e = live.current.engine; if (!e) return;
          if (now - lastData > 80) {
            lastData = now;
            const sn = e.snapshot(), line = e.network.line, sel = live.current.selectedTrain;
            // Trains close together on screen (side by side at a station, passing at a siding) would draw on top of
            // each other on the centre line: spread their icons apart, stack their labels, offset their lines.
            const scr = sn.trains.map((t) => ({ id: t.id, p: map.project([t.lon, t.lat]), s: (t.noseS + t.tailS) / 2 }));
            scr.sort((a, b) => a.s - b.s);
            const spread = new Map<string, { k: number; n: number }>();
            for (let i = 0; i < scr.length; ) {
              let j = i + 1;
              while (j < scr.length && Math.hypot(scr[j].p.x - scr[j - 1].p.x, scr[j].p.y - scr[j - 1].p.y) < 34) j++;
              for (let k = i; k < j; k++) spread.set(scr[k].id, { k: k - i, n: j - i });
              i = j;
            }
            const off = (id: string) => { const g = spread.get(id) ?? { k: 0, n: 1 }; return g.k - (g.n - 1) / 2; };
            (map.getSource("trains") as GeoJSONSource).setData({ type: "FeatureCollection", features: sn.trains.map((t) => {
              const a = Math.min(t.noseS, t.tailS), b = Math.max(t.noseS, t.tailS), pts: number[][] = [];
              for (let s = a; s < b; s += 40) { const p = line.at(s); pts.push([p.lon, p.lat]); }
              const pb = line.at(b); pts.push([pb.lon, pb.lat]); if (pts.length < 2) pts.push(pts[0]);
              return { type: "Feature", properties: { id: t.id, selected: t.id === sel, lo: off(t.id) * 7 }, geometry: { type: "LineString", coordinates: pts } };
            }) } as never);
            (map.getSource("heads") as GeoJSONSource).setData({ type: "FeatureCollection", features: sn.trains.map((t) => ({
              type: "Feature", properties: { id: t.id, selected: t.id === sel, label: `${t.serviceId} · ${Math.round(t.speedMps * 3.6)} km/h`,
                io: [off(t.id) * 30, 0], to: [0, -1.7 - (spread.get(t.id)?.k ?? 0) * 1.3] },
              geometry: { type: "Point", coordinates: [t.lon, t.lat] },
            })) } as never);
            const byId = new Map(sn.trains.map((t) => [t.id, t]));
            const cross: Record<string, string> = {};
            for (const b of sn.blocks) {
              if (b.tracks !== 2) continue;
              const ups = b.trainIds.map((i) => byId.get(i)).filter((t) => t && t.dir > 0), dns = b.trainIds.map((i) => byId.get(i)).filter((t) => t && t.dir < 0);
              if (ups.length && dns.length) cross[b.id] = `${ups[0]!.serviceId} × ${dns[0]!.serviceId}`;
            }
            const ck = JSON.stringify(cross);
            const w = worldRef.current;
            if (w && ck !== lastCross) {
              lastCross = ck; live.current.onCrossing?.(cross);
              (map.getSource("places") as GeoJSONSource).setData({ type: "FeatureCollection", features: w.places.map((p) => ({
                type: "Feature", properties: { key: p.key, station: p.station, crossing: Boolean(cross[p.key]), text: cross[p.key] ? `${p.name} · crossing now: ${cross[p.key]}` : p.name },
                geometry: { type: "Point", coordinates: [p.lon, p.lat] },
              })) } as never);
            }
            const f = live.current.following && sn.trains.find((t) => t.id === live.current.following);
            if (f && performance.now() > flyingUntil.current) map.jumpTo({ center: [f.lon, f.lat] });
          }
          if (map.getZoom() >= WORLD_MIN_ZOOM && !live.current.paused3d) map.triggerRepaint();
        };
        raf = requestAnimationFrame(loop);
      });
    })();
    return () => { disposed = true; cancelAnimationFrame(raf); worldRef.current?.dispose(); worldRef.current = null; mapRef.current?.remove(); mapRef.current = null; setReady(false); };
  }, []);

  // static layers for the current network
  useEffect(() => {
    const m = mapRef.current;
    if (!ready || !m || !stationGeo || !network) return;
    (m.getSource("stations") as GeoJSONSource).setData({ ...stationGeo, features: stationGeo.features.map((f) => ({ ...f, properties: { ...f.properties, selected: f.properties.id === selectedStation } })) } as never);
  }, [ready, stationGeo, network, selectedStation]);
  useEffect(() => {
    const m = mapRef.current;
    if (!ready || !m || !network) return;
    const pts = network.line.points;
    const lons = pts.map((p) => p.lon), lats = pts.map((p) => p.lat);
    m.fitBounds([[Math.min(...lons), Math.min(...lats)], [Math.max(...lons), Math.max(...lats)]], { padding: { top: 90, bottom: 50, left: 50, right: 50 }, duration: 0 });
  }, [ready, network]);

  // block states and restrictions (from the hook's snapshot, ~10 Hz)
  useEffect(() => {
    const m = mapRef.current;
    if (!ready || !m || !snap || !network) return;
    const line = network.line;
    const seg = (s0: number, s1: number) => { const out: number[][] = []; const n = Math.max(2, Math.ceil((s1 - s0) / 150)); for (let i = 0; i <= n; i++) { const p = line.at(s0 + ((s1 - s0) * i) / n); out.push([p.lon, p.lat]); } return out; };
    (m.getSource("blocks") as GeoJSONSource).setData({ type: "FeatureCollection", features: snap.blocks.map((b) => ({ type: "Feature", properties: { id: b.id, color: STATE_COLOR[b.state], tracks: b.tracks }, geometry: { type: "LineString", coordinates: seg(b.s0, b.s1) } })) } as never);
    (m.getSource("tsr") as GeoJSONSource).setData({ type: "FeatureCollection", features: snap.tsrs.map((z) => ({ type: "Feature", properties: {}, geometry: { type: "LineString", coordinates: seg(z.s0, z.s1) } })) } as never);
  }, [ready, snap, network]);

  apiRef.current = {
    flyToTrain: (id, close = true) => {
      const m = mapRef.current, t = live.current.engine?.snapshot().trains.find((x) => x.id === id); if (!m || !t) return;
      flyingUntil.current = performance.now() + 1600;
      m.flyTo({ center: [t.lon, t.lat], zoom: close ? Math.max(m.getZoom(), 16.3) : Math.max(m.getZoom(), 11), pitch: close ? 62 : m.getPitch(), bearing: close ? (t.bearing + 70) % 360 : m.getBearing(), duration: 1500 });
    },
    flyToStation: (id) => {
      const m = mapRef.current, s = live.current.engine?.network.stations.get(id); if (!m || !s) return;
      m.flyTo({ center: [s.lon, s.lat], zoom: id === "ottawa" ? 16 : 16.6, pitch: 58, duration: 2200 });
    },
    flyToPlace: (key) => {
      const m = mapRef.current, p = worldRef.current?.places.find((x) => x.key === key); if (!m || !p) return;
      m.flyTo({ center: [p.lon, p.lat], zoom: 15.6, pitch: 55, duration: 2200 });
    },
    overview: () => {
      const m = mapRef.current, net = live.current.engine?.network; if (!m || !net) return;
      const lons = net.line.points.map((p) => p.lon), lats = net.line.points.map((p) => p.lat);
      m.fitBounds([[Math.min(...lons), Math.min(...lats)], [Math.max(...lons), Math.max(...lats)]], { padding: { top: 90, bottom: 50, left: 50, right: 50 }, pitch: 0, bearing: 0, duration: 1800 });
    },
    world: () => worldRef.current,
  };

  return (
    <div className="roMapWrap roOneMap">
      <div ref={host} className="roMap" aria-label="Railway map: zoom in to see the line in 3D. Click a train or a station." />
      <div className="roMapHint small">{zoom < WORLD_MIN_ZOOM ? "Zoom in to see the line in 3D · click a train or station" : status || "3D · right-drag or Ctrl-drag to tilt and turn"}</div>
      {children}
    </div>
  );
}

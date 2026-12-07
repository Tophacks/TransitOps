"use client";
import { useEffect, useMemo, useRef, useState } from "react";
import type { GeoJSONSource, Map as MapInstance } from "maplibre-gl";
import type { RailOpsEngine, EngineSnapshot } from "../../../lib/railops/engine.ts";

const MAP_STYLE = "https://tiles.openfreemap.org/styles/dark";
// Offline / blocked-basemap fallback so the railway still renders.
const BLANK_STYLE = { version: 8, sources: {}, layers: [{ id: "bg", type: "background", paint: { "background-color": "#0a141c" } }] } as const;

const STATE_COLOR: Record<string, string> = { free: "#344956", reserved: "#e8c274", occupied: "#f08e8e", closed: "#8a5cf0" };
const TRAIN_COLORS = ["#75e0bd", "#8ecbf0", "#e8c274", "#d79af0", "#f0a77a", "#9ae08e"];

interface Props {
  engine: RailOpsEngine | null; snap: EngineSnapshot | null; tick: number;
  selectedTrain: string | null; selectedStation: string | null;
  onSelectTrain: (id: string) => void; onSelectStation: (id: string) => void;
}

export default function RailMap({ engine, snap, selectedTrain, selectedStation, onSelectTrain, onSelectStation }: Props) {
  const host = useRef<HTMLDivElement>(null);
  const mapRef = useRef<MapInstance | null>(null);
  const [ready, setReady] = useState(false);
  const cb = useRef({ onSelectTrain, onSelectStation });
  cb.current = { onSelectTrain, onSelectStation };

  const network = engine?.network ?? null;
  const trackGeo = useMemo(() => network ? ({
    type: "FeatureCollection", features: [{ type: "Feature", properties: {}, geometry: { type: "LineString", coordinates: network.line.points.map((p) => [p.lon, p.lat]) } }],
  }) : null, [network]);
  const stationGeo = useMemo(() => network ? ({
    type: "FeatureCollection", features: network.def.stations.map((s) => ({ type: "Feature", properties: { id: s.id, name: s.name }, geometry: { type: "Point", coordinates: [s.lon, s.lat] } })),
  }) : null, [network]);

  // create the map once
  useEffect(() => {
    let disposed = false;
    (async () => {
      const maplibre = await import("maplibre-gl");
      if (disposed || !host.current) return;
      maplibre.setWorkerUrl("/maplibre/maplibre-gl-worker.mjs");
      let style: unknown = MAP_STYLE;
      try { const r = await fetch(MAP_STYLE, { method: "HEAD", signal: AbortSignal.timeout(2500) }); if (!r.ok) style = BLANK_STYLE; } catch { style = BLANK_STYLE; }
      if (disposed || !host.current) return;
      const map = new maplibre.Map({ container: host.current, style: style as never, center: [-79.95, 43.6], zoom: 8.2, attributionControl: false });
      map.addControl(new maplibre.NavigationControl({ visualizePitch: false }), "top-right");
      map.addControl(new maplibre.AttributionControl({ compact: true, customAttribution: "Alignment and stations: approximate, illustrative" }), "bottom-right");
      map.on("load", () => {
        const empty = { type: "FeatureCollection", features: [] } as never;
        for (const id of ["track", "blocks", "tsr", "stations", "trains", "heads"]) map.addSource(id, { type: "geojson", data: empty });
        map.addLayer({ id: "track-casing", type: "line", source: "track", paint: { "line-color": "#0a141c", "line-width": 7 } });
        map.addLayer({ id: "blocks", type: "line", source: "blocks", layout: { "line-cap": "butt" }, paint: { "line-color": ["get", "color"], "line-width": ["case", ["==", ["get", "tracks"], 2], 4.5, 3] } });
        map.addLayer({ id: "tsr", type: "line", source: "tsr", paint: { "line-color": "#f0a77a", "line-width": 9, "line-opacity": 0.35 } });
        map.addLayer({ id: "trains", type: "line", source: "trains", layout: { "line-cap": "round" }, paint: { "line-color": ["get", "color"], "line-width": ["case", ["get", "selected"], 9, 6] } });
        map.addLayer({ id: "heads", type: "circle", source: "heads", paint: { "circle-radius": ["case", ["get", "selected"], 8, 6], "circle-color": "#071018", "circle-stroke-width": 2.5, "circle-stroke-color": ["get", "color"] } });
        map.addLayer({ id: "train-labels", type: "symbol", source: "heads", layout: { "text-field": ["get", "label"], "text-size": 11, "text-offset": [0, -1.5], "text-font": ["Noto Sans Regular"], "text-allow-overlap": true }, paint: { "text-color": "#edf4f7", "text-halo-color": "#071018", "text-halo-width": 1.6 } });
        map.addLayer({ id: "stations", type: "circle", source: "stations", paint: { "circle-radius": 6, "circle-color": "#edf4f7", "circle-stroke-width": 2, "circle-stroke-color": "#071018" } });
        map.addLayer({ id: "station-labels", type: "symbol", source: "stations", layout: { "text-field": ["get", "name"], "text-size": 12, "text-offset": [0, 1.4], "text-font": ["Noto Sans Regular"], "text-anchor": "top" }, paint: { "text-color": "#8ea0ac", "text-halo-color": "#071018", "text-halo-width": 1.6 } });
        map.on("click", "heads", (e) => { const id = e.features?.[0]?.properties?.id; if (id) cb.current.onSelectTrain(String(id)); });
        map.on("click", "stations", (e) => { const id = e.features?.[0]?.properties?.id; if (id) cb.current.onSelectStation(String(id)); });
        for (const l of ["heads", "stations"]) {
          map.on("mouseenter", l, () => { map.getCanvas().style.cursor = "pointer"; });
          map.on("mouseleave", l, () => { map.getCanvas().style.cursor = ""; });
        }
        mapRef.current = map; setReady(true);
      });
    })();
    return () => { disposed = true; mapRef.current?.remove(); mapRef.current = null; setReady(false); };
  }, []);

  // static geometry
  useEffect(() => {
    const m = mapRef.current;
    if (!ready || !m || !trackGeo || !stationGeo || !network) return;
    (m.getSource("track") as GeoJSONSource).setData(trackGeo as never);
    (m.getSource("stations") as GeoJSONSource).setData(stationGeo as never);
    const pts = network.line.points;
    const lons = pts.map((p) => p.lon), lats = pts.map((p) => p.lat);
    m.fitBounds([[Math.min(...lons), Math.min(...lats)], [Math.max(...lons), Math.max(...lats)]], { padding: 60, duration: 0 });
  }, [ready, trackGeo, stationGeo, network]);

  // live state
  useEffect(() => {
    const m = mapRef.current;
    if (!ready || !m || !snap || !network) return;
    const line = network.line;
    const coords = (a: number, b: number) => line.slice(a, b).map((p) => [p.lon, p.lat]);
    (m.getSource("blocks") as GeoJSONSource).setData({
      type: "FeatureCollection",
      features: snap.blocks.map((b) => ({ type: "Feature", properties: { color: STATE_COLOR[b.state], tracks: b.tracks }, geometry: { type: "LineString", coordinates: coords(b.s0, b.s1) } })),
    } as never);
    (m.getSource("tsr") as GeoJSONSource).setData({
      type: "FeatureCollection", features: snap.tsrs.map((z) => ({ type: "Feature", properties: {}, geometry: { type: "LineString", coordinates: coords(z.s0, z.s1) } })),
    } as never);
    const ids = snap.trains.map((t) => t.id);
    const color = (id: string) => TRAIN_COLORS[ids.indexOf(id) % TRAIN_COLORS.length];
    (m.getSource("trains") as GeoJSONSource).setData({
      type: "FeatureCollection",
      features: snap.trains.map((t) => ({ type: "Feature", properties: { color: color(t.id), selected: t.id === selectedTrain }, geometry: { type: "LineString", coordinates: coords(t.noseS, t.tailS) } })),
    } as never);
    (m.getSource("heads") as GeoJSONSource).setData({
      type: "FeatureCollection",
      features: snap.trains.map((t) => {
        const p = line.at(t.noseS);
        return { type: "Feature", properties: { id: t.id, label: t.serviceId, color: color(t.id), selected: t.id === selectedTrain }, geometry: { type: "Point", coordinates: [p.lon, p.lat] } };
      }),
    } as never);
  }, [ready, snap, network, selectedTrain]);

  // fly to selection
  useEffect(() => {
    const m = mapRef.current; if (!ready || !m || !network) return;
    if (selectedStation) { const s = network.stations.get(selectedStation); if (s) m.easeTo({ center: [s.lon, s.lat], zoom: Math.max(m.getZoom(), 11), duration: 600 }); }
  }, [selectedStation, ready, network]);

  return (
    <div className="roMapWrap">
      <div ref={host} className="roMap" role="application" aria-label="Railway map: Toronto to Kitchener corridor" />
      <div className="roLegend" aria-label="Block state legend">
        {Object.entries(STATE_COLOR).map(([k, c]) => <span key={k}><i style={{ background: c }} />{k}</span>)}
        <span><i style={{ background: "#f0a77a", opacity: 0.6 }} />restriction</span>
      </div>
    </div>
  );
}

"use client";
/* eslint-disable @typescript-eslint/no-explicit-any */
import { useEffect, useRef, useState } from "react";
import type { Map as MapInstance, GeoJSONSource } from "maplibre-gl";
import { ACCURACY } from "../../lib/railops/geo/contract.js";

// Geographic view of the SAME world state the schematic map and the 3D scene read (mapState): every marker is a simulation train, placed
// through the shared positioning contract (lib/railops/geo/contract.js). Nothing here is animated or interpolated on its own.
const STYLE = "https://tiles.openfreemap.org/styles/dark";   // OpenMapTiles schema, ODbL data (c) OpenStreetMap contributors, OpenFreeMap / OpenMapTiles
const OP: Record<string, string> = { via: "#4aa3ff", go: "#43c07a" };
const empty = { type: "FeatureCollection", features: [] } as any;
const fc = (features: any[]) => ({ type: "FeatureCollection", features }) as any;
const pt = (c: number[], props: any) => ({ type: "Feature", geometry: { type: "Point", coordinates: c }, properties: props });
const ln = (c: number[][], props: any = {}) => ({ type: "Feature", geometry: { type: "LineString", coordinates: c }, properties: props });

/** The line between two distances as lon/lat. */
const span = (geo: any, a: number, b: number) => { const lo = Math.min(a, b), hi = Math.max(a, b), out = [geo.lonlatAt(lo)]; for (const an of geo.anchors) if (an.s > lo && an.s < hi) out.push(an.lonlat); out.push(geo.lonlatAt(hi)); return out; };

export default function GeoMap({ st, geo, selected, onTrain, onPlace, onFailure }: any) {
  const host = useRef<HTMLDivElement>(null), map = useRef<MapInstance | null>(null), ready = useRef(false), stRef = useRef<any>(null);
  const [base, setBase] = useState<"loading" | "ok" | "down">("loading");
  stRef.current = { st, geo, selected, onTrain, onPlace };

  useEffect(() => {                                                                                  // create once
    let dead = false, m: MapInstance | undefined;
    (async () => {
      try {
        const ml = await import("maplibre-gl"); if (dead || !host.current) return;
        ml.setWorkerUrl("/maplibre/maplibre-gl-worker.mjs");
        const { geo: G } = stRef.current, [a, b] = [G.lonlatAt(0), G.lonlatAt(1e9)];
        m = new ml.Map({ container: host.current, style: STYLE, bounds: [[Math.min(a[0], b[0]) - 0.2, Math.min(a[1], b[1]) - 0.2], [Math.max(a[0], b[0]) + 0.2, Math.max(a[1], b[1]) + 0.2]], fitBoundsOptions: { padding: 12 }, minZoom: 5, maxZoom: 18, attributionControl: false });
        map.current = m;
        m.addControl(new ml.AttributionControl({ compact: true, customAttribution: "Ottawa - Brockville: NRWN-fitted centreline (NRCan, OGL-Canada). Dashed: schematic connector, not railway track" }), "bottom-right");
        m.addControl(new ml.NavigationControl({ showCompass: false }), "top-right");
        m.on("error", (e: any) => { if (!ready.current && /style|tiles|fetch|Failed/i.test(String(e?.error?.message ?? e?.message ?? ""))) { setBase("down"); onFailure?.(); } });
        m.once("load", () => {
          if (dead) return; setBase("ok"); m!.resize(); fitAll(); host.current?.querySelector(".maplibregl-ctrl-attrib")?.classList.remove("maplibregl-compact-show");
          const add = (id: string, data: any = empty) => m!.addSource(id, { type: "geojson", data });
          ["line", "occ", "journey", "places", "trains", "conf"].forEach((s) => add(s));
          m!.getSource("line") && (m!.getSource("line") as GeoJSONSource).setData(fc(G.paths(3000).map((p: any) => ln(p.coords, { cls: p.cls }))));
          m!.addLayer({ id: "line-case", type: "line", source: "line", paint: { "line-color": "#0b141c", "line-width": ["interpolate", ["linear"], ["zoom"], 5, 4, 12, 8] } });
          m!.addLayer({ id: "line-main", type: "line", source: "line", filter: ["==", ["get", "cls"], "fitted"], paint: { "line-color": "#cbd5e1", "line-width": ["interpolate", ["linear"], ["zoom"], 5, 2, 12, 4] } });
          // east of Brockville there is no mapped track: a dashed, dimmer schematic connector between station coordinates (never drawn as rail)
          m!.addLayer({ id: "line-schematic", type: "line", source: "line", filter: ["==", ["get", "cls"], "schematic"], paint: { "line-color": "#7d8a99", "line-width": ["interpolate", ["linear"], ["zoom"], 5, 1.5, 12, 3], "line-dasharray": [1.5, 2] } });
          m!.addLayer({ id: "occ", type: "line", source: "occ", paint: { "line-color": ["case", ["get", "match"], "#ffe08a", "#5b6572"], "line-width": ["interpolate", ["linear"], ["zoom"], 5, 5, 12, 9] } });
          m!.addLayer({ id: "journey", type: "line", source: "journey", paint: { "line-color": "#7fd0ff", "line-width": 3, "line-dasharray": [2, 1.5] } });
          m!.addLayer({ id: "places", type: "circle", source: "places", paint: { "circle-radius": ["match", ["get", "kind"], "hub", 6, "yard", 4.5, 4], "circle-color": ["match", ["get", "kind"], "yard", "#c58a3e", "boundary", "#7a8794", "#e8eef5"], "circle-opacity": ["case", ["get", "match"], 1, 0.25], "circle-stroke-width": 2, "circle-stroke-color": ["case", [">=", ["get", "waiting"], 2], "#ff6b5e", ["==", ["get", "waiting"], 1], "#ffb23e", "#0b141c"] } });
          m!.addLayer({ id: "place-names", type: "symbol", source: "places", minzoom: 7, filter: ["any", ["==", ["get", "kind"], "station"], ["==", ["get", "kind"], "hub"], [">=", ["zoom"], 11]], layout: { "text-field": ["get", "name"], "text-size": 11, "text-offset": [0, 1.1], "text-anchor": "top", "text-font": ["Noto Sans Regular"] }, paint: { "text-color": "#cfd8e3", "text-halo-color": "#07101a", "text-halo-width": 1.4 } });
          m!.addLayer({ id: "conf", type: "symbol", source: "conf", layout: { "text-field": "⚠", "text-size": 16, "text-allow-overlap": true, "text-font": ["Noto Sans Regular"] }, paint: { "text-color": "#ff8b80", "text-halo-color": "#07101a", "text-halo-width": 1 } });
          m!.addLayer({ id: "train-sel", type: "circle", source: "trains", filter: ["get", "sel"], paint: { "circle-radius": 11, "circle-color": "rgba(0,0,0,0)", "circle-stroke-color": "#fff", "circle-stroke-width": 2 } });
          m!.addLayer({ id: "trains", type: "circle", source: "trains", paint: { "circle-radius": ["case", ["get", "stopped"], 5, 6], "circle-color": ["get", "color"], "circle-opacity": ["case", ["get", "match"], 1, 0.22], "circle-stroke-width": 1.5, "circle-stroke-color": "#07101a" } });
          m!.addLayer({ id: "train-names", type: "symbol", source: "trains", minzoom: 9, layout: { "text-field": ["get", "name"], "text-size": 11, "text-offset": [0.9, -0.8], "text-anchor": "left", "text-font": ["Noto Sans Regular"] }, paint: { "text-color": "#fff", "text-halo-color": "#07101a", "text-halo-width": 1.4 } });
          m!.on("click", (e) => {
            const hit = m!.queryRenderedFeatures([[e.point.x - 8, e.point.y - 8], [e.point.x + 8, e.point.y + 8]], { layers: ["trains", "places"] })[0], S = stRef.current;
            if (hit?.layer.id === "trains") S.onTrain(hit.properties!.id); else if (hit) { const p = S.st.places.find((x: any) => x.id === hit.properties!.id); if (p) S.onPlace(p); }
          });
          m!.on("mousemove", (e) => { m!.getCanvas().style.cursor = m!.queryRenderedFeatures(e.point, { layers: ["trains", "places"] }).length ? "pointer" : ""; });
          ready.current = true; push();
        });
      } catch { setBase("down"); onFailure?.(); }
    })();
    return () => { dead = true; ready.current = false; m?.remove(); map.current = null; };
  }, []);                                                                                           // eslint-disable-line react-hooks/exhaustive-deps

  const push = () => {                                                                               // redraw from the current simulation state
    const m = map.current; if (!m || !ready.current) return; const { st: S, geo: G, selected: sel } = stRef.current; if (!S) return;
    const set = (id: string, d: any) => (m.getSource(id) as GeoJSONSource)?.setData(d);
    set("trains", fc(S.trains.map((t: any) => pt(G.lonlatOf(t), { id: t.id, name: t.primary, color: t.waiting ? "#ff6b5e" : t.held ? "#ffb23e" : OP[t.operator] ?? "#9fb3c8", match: t.match, stopped: t.stopped, sel: t.id === sel }))));
    set("places", fc(S.places.map((p: any) => pt(G.lonlatOf({ s: p.s, px: p.x, py: p.y }), { id: p.id, name: p.name.replace(" Station", ""), kind: p.kind, match: p.match, waiting: p.waiting ?? 0 }))));
    set("occ", fc(S.occupied.map((o: any) => ln(span(G, o.s0 - 150, o.s1 + 150), { match: o.match }))));
    set("journey", fc(S.journey ? [ln(span(G, S.journey.from, S.journey.to))] : []));
    set("conf", fc(S.conflicts.filter((c: any) => c.s != null).map((c: any) => pt(G.lonlatAt(c.s), {}))));
  };
  useEffect(push);                                                                                   // every render = a new simulation state

  const fitAll = () => { const m = map.current; if (!m) return; const G = stRef.current.geo, a = G.lonlatAt(0), b = G.lonlatAt(1e9); m.fitBounds([[Math.min(a[0], b[0]) - 0.15, Math.min(a[1], b[1]) - 0.15], [Math.max(a[0], b[0]) + 0.15, Math.max(a[1], b[1]) + 0.15]], { padding: 14, duration: 0 }); };
  useEffect(() => { const el = host.current; if (!el || typeof ResizeObserver === "undefined") return; const ro = new ResizeObserver(() => map.current?.resize()); ro.observe(el); return () => ro.disconnect(); }, []);
  useEffect(() => { const f = () => fitAll(); window.addEventListener("railops-map-fit", f); return () => window.removeEventListener("railops-map-fit", f); }, []);   // eslint-disable-line react-hooks/exhaustive-deps
  const fly = (s: number, zoom = 11) => map.current?.flyTo({ center: G(s), zoom, speed: 1.4 });
  const G = (s: number) => stRef.current.geo.lonlatAt(s) as [number, number];
  useEffect(() => { const t = st?.trains.find((x: any) => x.id === selected); if (t && ready.current) fly(t.s, Math.max(map.current!.getZoom(), 9)); }, [selected]);   // eslint-disable-line react-hooks/exhaustive-deps

  const acc = st?.trains.length ? null : null;
  void acc;
  return (
    <div className="roGeo" ref={host} role="application" aria-label="Geographic map of trains, stations and yards between Ottawa and Sarnia">
      {base === "loading" && <div className="roGeoMsg">Loading map…</div>}
      {base === "down" && <div className="roGeoMsg">Base map unavailable - showing the line and trains only. <small>Use the schematic view if this persists.</small></div>}
      <div className="roGeoAcc" title={`${ACCURACY.fitted}. East of Brockville: ${ACCURACY.schematic}.`}>Solid: mapped track (Ottawa - Brockville). Dashed: schematic connector, not track (no mapped geometry yet)</div>
    </div>
  );
}

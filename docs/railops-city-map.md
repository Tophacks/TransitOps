# RailOps photorealistic city map

The optional **Map → 3D City** view streams Google Maps Platform Photorealistic 3D Tiles using CesiumJS. It is a map visualization of the existing RailOps simulation, not a live imagery feed, an operational railway control system, or a new physical track model. The geographic and schematic maps remain available.

## Configuration

1. Create a Google Cloud project and enable the **Map Tiles API**.
2. Set billing, budgets and appropriate quota limits. The Google map provider can charge for usage.
3. Create a browser API key restricted to the Map Tiles API and the specific TransitOps development/deployment HTTP referrers.
4. Set `NEXT_PUBLIC_GOOGLE_MAP_TILES_API_KEY` in `frontend/.env.local` for local use or the deployment platform's environment configuration. Never commit the value. It is intentionally a browser-visible, restricted key.
5. Rebuild the frontend. Its prebuild/predev scripts copy the versioned Cesium worker and widget assets locally.

Open RailOps, select Map, then 3D City. Choose a station to fly to it, or select a simulated train marker. The normal RailOps state determines the markers; filtering and changes in simulation time update them. The tile provider's attribution remains visible.

The viewer does not make provider requests unless the map mode is opened and a key has been configured. Imagery is streamed for rendering, not downloaded for offline storage or used to derive engineering geometry. No alternative geocoder is used.

## Accuracy and limitations

- Google coverage, freshness and availability vary. Its imagery depicts the real-world environment at the time of capture, not current vehicle locations.
- Train markers are **simulated**, not a VIA Rail or GO telemetry feed. The common geographic positioning contract maps their coordinates; where the underlying RailOps network lacks fitted track geometry, the approximate markers say "schematic" and connectors are dashed.
- Ground-clamped markers and lines are visualization aids, not measurements of rails, platform elevations, or clearances.
- The Google-backed view requires network access, a WebGL-capable browser, API access and available quota. Missing or failed credentials show a fallback rather than silently substituting simulated imagery.
- Validate visual coverage and positioning in an authenticated browser before production rollout.

## References

- [CesiumJS Google Photorealistic 3D Tiles](https://cesium.com/learn/cesiumjs-learn/cesiumjs-photorealistic-3d-tiles/)
- [Google Maps Tile API policies](https://developers.google.com/maps/documentation/tile/policies)
- [CesiumJS asset setup](https://cesium.com/learn/cesiumjs-learn/cesiumjs-quickstart/)

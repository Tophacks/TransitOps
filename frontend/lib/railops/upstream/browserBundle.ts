// Browser/bundler entry for the pinned RailwayAssets import. Static imports let Next.js bundle the verbatim
// upstream physics module and the pinned data; nothing here is fetched from GitHub at runtime.
import * as physicsModule from "../../../vendor/railwayassets/physics_l1.js";
import lock from "../../../vendor/railwayassets/upstream.lock.json";
import consist from "../../../vendor/railwayassets/data/via-rail.venture-standard-6.json";
import tracks from "../../../vendor/railwayassets/data/tracks.json";
import finishes from "../../../vendor/railwayassets/data/finishes.json";
import livVia from "../../../vendor/railwayassets/specifications/liveries/via-rail-venture-2022-inspired.json";
import livGeneric from "../../../vendor/railwayassets/specifications/liveries/generic-unbranded.json";
import mdLoco from "../../../vendor/railwayassets/assets/via-rail.siemens-scv42.metadata.json";
import mdCoach from "../../../vendor/railwayassets/assets/via-rail.siemens-venture-coach.metadata.json";
import mdCab from "../../../vendor/railwayassets/assets/via-rail.siemens-venture-cab-car.metadata.json";
import { createUpstreamBundle, type UpstreamBundle, type UpstreamFiles } from "./adapter.ts";

let cached: UpstreamBundle | null = null;

export function getUpstreamBundle(): UpstreamBundle {
  if (!cached) {
    cached = createUpstreamBundle({
      physicsModule: physicsModule as unknown as UpstreamFiles["physicsModule"],
      lock: lock as unknown as UpstreamFiles["lock"],
      consist: consist as unknown as UpstreamFiles["consist"],
      metadata: {
        "via-rail.siemens-scv42": mdLoco, "via-rail.siemens-venture-coach": mdCoach, "via-rail.siemens-venture-cab-car": mdCab,
      },
      tracks, finishes,
      liveries: { "via-rail-venture-2022-inspired": livVia, "generic-unbranded": livGeneric },
    });
  }
  return cached;
}

/** Public URL of a vendored GLB (served from frontend/public/railwayassets/glb). */
export function glbUrl(specId: string, lod: 0 | 1 | 2): string {
  return `/railwayassets/glb/${specId}.lod${lod}.glb`;
}

/** Public URL of a vendored doors-variant GLB (door leaves as separate nodes, RailwayAssets doors contract). */
export function doorsGlbUrl(specId: string, lod: 0 | 1 | 2): string {
  return `/railwayassets/glb/${specId}.doors.lod${lod}.glb`;
}

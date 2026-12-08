// Browser/bundler entry for the corridor-channel RailwayAssets import (Brockville - Ottawa). Pinned separately from
// the main import: see tools/railwayassets/imports.corridor.json and docs/railops/UPSTREAM_DEPENDENCIES.md.
import geometry from "../../../vendor/railwayassets/corridor/geometry.json";
import speeds from "../../../vendor/railwayassets/corridor/section_speeds.json";
import tt09 from "../../../vendor/railwayassets/corridor/timetables/via_2026-12-09.json";
import tt12 from "../../../vendor/railwayassets/corridor/timetables/via_2026-12-12.json";
import tt13 from "../../../vendor/railwayassets/corridor/timetables/via_2026-12-13.json";
import lock from "../../../vendor/railwayassets/corridor/upstream.lock.json";
import type { CorridorData } from "../scenarios/via-brockville-ottawa.ts";

export const corridorLock = lock as unknown as { upstream: { commit: string; commit_date: string; subject: string; branch_note?: string }; files: unknown[] };

export function getCorridorData(): CorridorData {
  return {
    geometry: geometry as unknown as CorridorData["geometry"],
    speeds: speeds as unknown as CorridorData["speeds"],
    timetables: { "2026-12-09": tt09, "2026-12-12": tt12, "2026-12-13": tt13 } as unknown as CorridorData["timetables"],
    lock: corridorLock,
  };
}

// Test helper: corridor data from the corridor-channel vendor directory (default) or from a staged candidate tree
// (RAILOPS_CORRIDOR_DIR, set by `tools/railwayassets/sync.mjs evaluate --channel corridor`).
import { readFileSync, existsSync } from "node:fs";
import { join } from "node:path";
import { REPO_FRONTEND } from "./upstream.mjs";

const ROOT = process.env.RAILOPS_CORRIDOR_DIR ?? REPO_FRONTEND;
const DIR = join(ROOT, "vendor/railwayassets/corridor");
const read = (p) => JSON.parse(readFileSync(join(DIR, p), "utf8"));

export function loadCorridorData() {
  const lockPath = existsSync(join(DIR, "upstream.lock.json")) ? join(DIR, "upstream.lock.json") : join(REPO_FRONTEND, "vendor/railwayassets/corridor/upstream.lock.json");
  const lock = existsSync(lockPath) ? JSON.parse(readFileSync(lockPath, "utf8")) : { upstream: { commit: "unpinned-candidate", commit_date: "" } };
  return {
    geometry: read("geometry.json"),
    speeds: read("section_speeds.json"),
    timetables: Object.fromEntries(["2026-12-09", "2026-12-12", "2026-12-13"].map((d) => [d, read(`timetables/via_${d}.json`)])),
    lock,
  };
}

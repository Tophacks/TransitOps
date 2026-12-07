// Test helper: builds the RailOps upstream bundle from the pinned vendor directory (default) or from a staged
// candidate tree (RAILOPS_UPSTREAM_DIR, set by `tools/railwayassets/sync.mjs evaluate`).
import { readFileSync, existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { createUpstreamBundle } from "../../lib/railops/upstream/adapter.ts";

const here = dirname(fileURLToPath(import.meta.url));
export const REPO_FRONTEND = join(here, "../..");
export const REPO_ROOT = join(REPO_FRONTEND, "..");
export const UPSTREAM_FRONTEND = process.env.RAILOPS_UPSTREAM_DIR ?? REPO_FRONTEND;
export const EVALUATING = Boolean(process.env.RAILOPS_UPSTREAM_DIR);
export const VENDOR = join(UPSTREAM_FRONTEND, "vendor/railwayassets");

export const readJson = (p) => JSON.parse(readFileSync(p, "utf8"));
const vend = (p) => readJson(join(VENDOR, p));

let cached = null;
export async function loadBundle() {
  if (cached) return cached;
  const physicsModule = await import(pathToFileURL(join(VENDOR, "physics_l1.js")).href);
  const lockPath = existsSync(join(VENDOR, "upstream.lock.json")) ? join(VENDOR, "upstream.lock.json") : join(REPO_FRONTEND, "vendor/railwayassets/upstream.lock.json");
  const ids = ["via-rail.siemens-scv42", "via-rail.siemens-venture-coach", "via-rail.siemens-venture-cab-car"];
  cached = createUpstreamBundle({
    physicsModule,
    lock: readJson(lockPath),
    consist: vend("data/via-rail.venture-standard-6.json"),
    metadata: Object.fromEntries(ids.map((id) => [id, vend(`assets/${id}.metadata.json`)])),
    tracks: vend("data/tracks.json"),
    finishes: vend("data/finishes.json"),
    liveries: {
      "via-rail-venture-2022-inspired": vend("specifications/liveries/via-rail-venture-2022-inspired.json"),
      "generic-unbranded": vend("specifications/liveries/generic-unbranded.json"),
    },
  });
  return cached;
}

export async function loadTrackModule() {
  return import(pathToFileURL(join(VENDOR, "track.js")).href);
}

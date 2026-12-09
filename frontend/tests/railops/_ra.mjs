// Test helper: load the vendored RailwayAssets modules and data under node.
import { readFileSync } from "node:fs";
import { pathToFileURL, fileURLToPath } from "node:url";
import path from "node:path";
import { loadRA } from "../../lib/railops/ra.js";

export const BASE = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "..", "public", "railops", "ra") + path.sep;
export const nodeIO = { readText: async (r) => readFileSync(BASE + r, "utf8"), importModule: (r) => import(pathToFileURL(BASE + r).href) };
let cache;
export const getRA = () => (cache ??= loadRA(nodeIO));

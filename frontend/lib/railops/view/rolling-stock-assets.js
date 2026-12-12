// Shared visual asset contract for mainline Actors and yard ShunterLayer.
// Rendering only: never change fleet identity, vehicle dimensions, poses or authority.
// Use the existing env.js loadGLB cache by injecting that loader at the view boundary.
const rows = [
  ["loco", "via-rail.siemens-scv42", "via-rail.siemens-scv42"],
  ["coach", "via-rail.siemens-venture-coach", "via-rail.siemens-venture-coach.doors"],
  ["cab", "via-rail.siemens-venture-cab-car", "via-rail.siemens-venture-cab-car.doors"],
  ["goloco", "go-transit.mp40ph-3c", "go-transit.mp40ph-3c"],
  ["gocoach", "go-transit.bilevel-coach", "go-transit.bilevel-coach.doors"],
  ["gocab", "go-transit.bilevel-cab-car", "go-transit.bilevel-cab-car"],
];

export const ROLLING_STOCK_ASSETS = Object.freeze(Object.fromEntries(rows.map(([key, spec, base]) =>
  [key, Object.freeze({ key, spec, base, paths: Object.freeze([1, 2].map(n => `exports/glb/${base}.lod${n}.glb`)) })])));
const bySpec = new Map(Object.values(ROLLING_STOCK_ASSETS).map(asset => [asset.spec, asset]));

/** Mainline car keys and fleet spec IDs are deliberately distinct namespaces. */
export function mainlineAsset(car) {
  const key = car?.glb ?? car?.kind;
  return Object.hasOwn(ROLLING_STOCK_ASSETS, key) ? ROLLING_STOCK_ASSETS[key] : null;
}
export function yardAsset(vehicle) { return bySpec.get(vehicle?.spec) ?? null; }

/** env.loadGLB reports exhausted load attempts with a missingAsset Group. */
export function usableTemplate(template) {
  return !!template && !template.userData?.missingAsset && typeof template.clone === "function";
}

/** Load once through the existing URL cache. Each renderer must clone templates, never attach them directly.
 * Return original LOD results (including failure markers) so callers cannot silently hide missing assets.
 */
export async function loadRollingStockTemplates(loadGLB) {
  return Object.fromEntries(await Promise.all(Object.values(ROLLING_STOCK_ASSETS).map(async asset =>
    [asset.key, await Promise.all(asset.paths.map(path => loadGLB(path)))])));
}

/** Return the nearest available template, preferring requested detail. Null means both failed;
 * renderer must expose an asset error rather than representing a placeholder as a real model.
 */
export function selectRollingStockTemplate(templates, key, lod = 1) {
  const pair = Object.hasOwn(templates ?? {}, key) ? templates[key] : null;
  const i = lod === 2 ? 1 : 0;
  if (usableTemplate(pair?.[i])) return pair[i];
  if (usableTemplate(pair?.[1 - i])) return pair[1 - i];
  return null;
}

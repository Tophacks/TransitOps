import test from "node:test";
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { STOCK } from "../../lib/railops/network/shunting.js";
import { ROLLING_STOCK_ASSETS, mainlineAsset, yardAsset, loadRollingStockTemplates, selectRollingStockTemplate } from "../../lib/railops/view/rolling-stock-assets.js";

test("every yard stock specification resolves to the same family as mainline", () => {
  assert.equal(Object.keys(ROLLING_STOCK_ASSETS).length, 6);
  for (const spec of Object.keys(STOCK)) {
    const asset = yardAsset({ spec });
    assert.ok(asset, spec);
    assert.equal(mainlineAsset({ glb: asset.key }), asset);
    for (const path of asset.paths) assert.ok(existsSync(new URL("../../public/railops/ra/" + path, import.meta.url)), path);
  }
  assert.equal(mainlineAsset({ kind: "loco" }).spec, "via-rail.siemens-scv42");
  assert.equal(yardAsset({ spec: "unknown", kind: "loco" }), null);
  assert.equal(mainlineAsset({ glb: "toString" }), null);
});

test("loader requests each approved LOD path and retains failure markers", async () => {
  const calls = [];
  const missing = { userData: { missingAsset: "test" }, clone() {} };
  const valid = { userData: {}, clone() {} };
  const templates = await loadRollingStockTemplates(async path => {
    calls.push(path);
    return path.endsWith(".lod1.glb") ? missing : valid;
  });
  assert.equal(calls.length, 12);
  assert.equal(new Set(calls).size, 12);
  for (const asset of Object.values(ROLLING_STOCK_ASSETS)) {
    assert.equal(templates[asset.key][0], missing);
    assert.equal(selectRollingStockTemplate(templates, asset.key, 1), valid);
    assert.equal(selectRollingStockTemplate(templates, asset.key, 2), valid);
  }
  assert.equal(selectRollingStockTemplate({ loco: [missing, missing] }, "loco"), null);
  assert.equal(selectRollingStockTemplate(templates, "unknown"), null);
});

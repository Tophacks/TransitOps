import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { basename } from "node:path";
import test from "node:test";
import { TrainL1JS } from "../lib/railops/upstream/physics_l1.js";

const upstream = new URL("../lib/railops/upstream/", import.meta.url);
const read = name => readFileSync(new URL(name, upstream));

test("vendored RailwayAssets files match the pinned source digests", () => {
  const pin = JSON.parse(read("pin.json"));
  assert.match(pin.commit, /^[a-f0-9]{40}$/);
  for (const [path, digest] of Object.entries(pin.sha256)) {
    assert.equal(createHash("sha256").update(read(basename(path))).digest("hex"), digest, path);
  }
});

test("the pinned six-car consist accelerates, brakes to rest and holds position", () => {
  const consist = JSON.parse(read("via-rail.venture-standard-6.json"));
  assert.equal(consist.vehicles.length, 6);
  const train = new TrainL1JS(consist, { dt: 0.1 });
  train.setThrottle(1);
  for (let i = 0; i < 300; i++) train.step();
  assert.ok(train.velocity > 0 && train.position > 0);
  const brakeAt = train.position;
  train.setThrottle(0);
  train.setBrake(1);
  for (let i = 0; i < 1200; i++) train.step();
  assert.equal(train.velocity, 0);
  assert.ok(train.position > brakeAt);
  const stopped = train.position;
  train.step();
  assert.equal(train.position, stopped);
});

test("all six vehicles resolve to pinned local models", () => {
  const { models } = JSON.parse(read("pin.json"));
  const { vehicles } = JSON.parse(read("via-rail.venture-standard-6.json"));
  for (const { spec } of vehicles) {
    const { file, sha256, pivotSpacing, wheelRadius } = models[spec];
    const glb = readFileSync(new URL("../public/railops/" + file, import.meta.url));
    assert.equal(createHash("sha256").update(glb).digest("hex"), sha256);
    assert.ok(pivotSpacing > 0 && wheelRadius > 0);
  }
});

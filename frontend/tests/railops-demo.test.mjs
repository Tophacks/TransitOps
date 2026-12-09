// Demo channel compatibility: every file the hosted Passengers viewer fetches is present, for all stations it lists.
// RAILOPS_DEMO_DIR points at a staged candidate's frontend/ during `sync.mjs evaluate --channel demo`.
import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const FRONT = process.env.RAILOPS_DEMO_DIR ?? join(dirname(fileURLToPath(import.meta.url)), "..");
const BASE = join(FRONT, "public/demos/railwayassets-passengers");
const json = (p) => JSON.parse(readFileSync(join(BASE, p), "utf8"));

test("passengers viewer: page, modules and shared data are present", () => {
  for (const p of ["viewer/passengers.html", "viewer/css/app.css", "viewer/js/passengers_view.js", "viewer/js/passengers.js", "passengers/data/params.json", "LICENSE", "NOTICE"])
    assert.ok(existsSync(join(BASE, p)), p);
});

test("passengers viewer: every listed station has its nav, scenario, surroundings and station model", () => {
  const idx = json("passengers/data/stations/index.json");
  assert.ok(idx.stations.length > 0);
  for (const s of idx.stations) {
    const nav = json(s.file);
    const need = [s.file, `passengers/data/scenarios/${s.id}.example.json`, `exports/glb/surroundings/${s.id}.glb`];
    if (s.id.startsWith("gta.") && s.id !== "gta.toronto-union") need.push(`exports/glb/stations/${s.id}.lod1.glb`);
    else if (s.id.startsWith("terminal.")) need.push("exports/glb/stations/terminal.generic-union-style.n6.glb");
    else if (nav.station_model) need.push(nav.station_model.glb.replace("{lod}", "1"));
    for (const p of need) assert.ok(existsSync(join(BASE, p)), `${s.id}: ${p}`);
  }
});

test("passengers viewer: the sim module loads and runs a station headless", async () => {
  const { PassengerSim } = await import(join(BASE, "viewer/js/passengers.js"));
  const id = "corridor.OTT";
  const sim = new PassengerSim(json(`passengers/data/stations/${id}.nav.json`), json(`passengers/data/scenarios/${id}.example.json`), json("passengers/data/params.json").params);
  const events = sim.run();
  assert.ok(Array.isArray(events) && events.length > 0, "the Ottawa example produces events");
});

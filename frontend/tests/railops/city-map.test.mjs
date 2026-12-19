import test from "node:test";
import assert from "node:assert/strict";
import { cityOverlays } from "../../lib/railops/geo/city-map.js";
const geo = { lonlatOf: p => [p.px, p.py], isTrack: s => s < 50 };
test("city overlay preserves simulation coordinates and identifies schematic positions", () => {
  const result = cityOverlays({ trains: [
    { id:"live-sim", primary:"VIA 60", px:-75, py:45, s:25, match:true, operator:"via", kmh:120 },
    { id:"schematic", primary:"VIA 70", px:-79, py:43, s:100, match:false },
    { id:"unselected", px:-76, py:44, s:1, match:false },
    { id:"invalid", px:NaN, py:43, s:1, match:true },
  ], places: [
    { id:"OTT", name:"Ottawa", kind:"station", x:-75, y:45, s:2, match:true },
    { id:"yard", name:"Yard", kind:"yard", x:-75, y:45, s:2, match:true },
  ] }, geo, "schematic");
  assert.deepEqual(result.trains.map(t => [t.id,t.coordinates,t.fitted,t.selected]), [
    ["live-sim",[-75,45],true,false], ["schematic",[-79,43],false,true],
  ]);
  assert.deepEqual(result.places.map(p=>p.id), ["OTT"]);
});
test("city overlay tolerates empty world", () => {
  assert.deepEqual(cityOverlays({ trains:[], places:[] }, geo, null), { trains:[], places:[] });
});

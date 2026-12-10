// Navigable places on the line: stations, yards, passing places, the model boundary. Built from the exports only. Future corridors
// register their places through the same function (see corridors.js); places of corridors that are not available are listed with
// status "awaiting-upstream" and cannot be selected.
export function listPlaces(world) {
  const out = [], G = world.G, net = world.net;
  const at = (cp, frac = 0.5) => { const c = world.cps[cp]; const p = (net.alignment ?? net.main).at(c.s0 + c.length * frac); return { x: p.x, y: p.y, heading: p.heading }; };
  for (const id of world.passing) {
    const c = world.cps[id], p = at(id);
    if (id === "OTT") {
      const [sx, sy] = world.geo.navToWorld(1000, 22), [yx, yy] = world.geo.navToWorld(1130, 6.7);
      out.push({ id: "OTT", name: "Ottawa Station", kind: "station", cp: "OTT", ...p, x: sx, y: sy, chain: c.s0, corridor: "ottawa-brockville", status: "active" });
      out.push({ id: "OTT.YARD", name: "Ottawa Yard", kind: "yard", cp: "OTT", ...p, x: yx, y: yy, chain: c.s0 + 1100, corridor: "ottawa-brockville", status: "active" });
    } else out.push({ id, name: c.name.replace(" (model boundary)", ""), kind: world.stations[id] ? "station" : id === "BRK" ? "boundary" : "loop", cp: id, ...p, chain: c.s0, corridor: "ottawa-brockville", status: "active" });
  }
  return out.sort((a, b) => b.chain - a.chain);                 // Ottawa first
}
export function placeById(world, id) { return listPlaces(world).find((p) => p.id === id) ?? null; }
/** The place nearest to a world point, with its distance (spatial query over a dozen places; the network has its own grid index). */
export function nearestPlace(places, x, y) { let b = null, bd = Infinity; for (const p of places) { const d = Math.hypot(p.x - x, p.y - y); if (d < bd) { bd = d; b = p; } } return { place: b, distance: bd }; }

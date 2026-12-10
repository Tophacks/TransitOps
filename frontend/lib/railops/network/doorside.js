// Platform-side door control. Pure geometry: given where the cars of a stopped train are, which platform faces serve its track, and where each
// door leaf sits, decide which door leaves may open. It is independent of train orientation (a turned consist has its car-local sides swapped,
// but a leaf's lateral position in the station frame does not care), supports island and side platforms and any number of platforms on one track,
// and keeps closed every door that is not beside the platform deck (the train overhangs the platform, or the leaf is on the track side without a platform).
// It never moves anything; the world applies the result to the door animation, and passengers use `opens` to know which doors they may use.

const EPS = 0.5;                                  // m of tolerance at a platform end

/** World point -> station frame (chainage along the frame heading, lateral to its left). */
export function toStation(F, x, y) { const dx = x - F.x0, dy = y - F.y0, c = Math.cos(F.heading), s = Math.sin(F.heading); return { x: dx * c + dy * s, lat: -dx * s + dy * c }; }

/** Platform faces serving a track: [{platform, side (+1 | -1 of the track centreline in station lateral), x0, x1, kind}]. */
export function platformFaces(rec, trackKey) {
  if (!rec?.platforms || rec.visual === "glb") return null;
  const k = Number(String(trackKey).split(".T")[1]), trackLat = (k - 1) * (rec.trackSpacing ?? 4.5), out = [];
  for (const p of rec.platforms) {
    if (!p.tracks?.includes(trackKey)) continue;
    const b = p.boarding?.find((x) => x.track === trackKey) ?? { x0: p.x0, x1: p.x1 };
    const mid = (p.lat0 + p.lat1) / 2;
    out.push({ platform: p.id, kind: p.kind, side: mid >= trackLat ? 1 : -1, x0: p.x0, x1: p.x1, board0: b.x0, board1: b.x1 });
  }
  return out;
}

/**
 * Door plan of a stopped train.
 *  poses: carPoses() entries ({x, y, yaw}); cars: train.cars (hasDoors, doors.leaves {x_range, y_surface}).
 * Returns { faces, mask, leaves, openCars, beyond, plan } where
 *   mask[i] = [allowLocalPositive, allowLocalNegative] for car i (local side = sign of leaf y_surface),
 *   leaves = [{car, local: 0|1, x, lat, side, face, open}] (station frame positions), beyond = cars with a door off the platform,
 *   openCars = cars with at least one door allowed.
 * Returns null where the station has no platform geometry (the caller keeps its existing behaviour).
 */
export function doorPlan({ F, rec, trackKey, poses, cars }) {
  const faces = platformFaces(rec, trackKey); if (!faces || !faces.length) return null;
  const k = Number(String(trackKey).split(".T")[1]), trackLat = (k - 1) * (rec.trackSpacing ?? 4.5);
  const mask = cars.map(() => [false, false]), leaves = [], beyond = new Set(), openCars = new Set();
  for (let i = 0; i < cars.length; i++) {
    const car = cars[i], p = poses[i]; if (!car.hasDoors || !p) continue;
    const c = Math.cos(p.yaw), s = Math.sin(p.yaw), ok = [true, true], has = [false, false];
    for (const lf of car.doors.leaves) {
      const xm = (lf.x_range[0] + lf.x_range[1]) / 2, w = toStation(F, p.x + c * xm - s * lf.y_surface, p.y + s * xm + c * lf.y_surface);
      const local = lf.y_surface >= 0 ? 0 : 1, side = w.lat >= trackLat ? 1 : -1;
      const face = faces.find((f) => f.side === side && w.x >= f.x0 - EPS && w.x <= f.x1 + EPS) ?? null;
      has[local] = true; if (!face) ok[local] = false;
      if (!face && faces.some((f) => f.side === side)) beyond.add(i);
      leaves.push({ car: i, local, x: w.x, lat: w.lat, side, face: face?.platform ?? null, open: !!face });
    }
    for (let l = 0; l < 2; l++) mask[i][l] = has[l] && ok[l];
    if (mask[i][0] || mask[i][1]) openCars.add(i);
  }
  return { faces, mask, leaves, beyond: [...beyond], openCars: [...openCars], trackLat };
}

/** True where a door-open request is acceptable: nothing is moving and the train stands. */
export const mayOpenDoors = (tr, eps = 0.05) => !tr.moving && Math.abs(tr.v ?? 0) <= eps;

/** Non-revenue movements (positioning, yard and shunting work, staging) never open doors for passengers. */
export const NON_REVENUE_KINDS = new Set(["positioning", "yard", "shunt", "staging", "light"]);
export const isRevenueTrip = (trip) => !!trip && !NON_REVENUE_KINDS.has(trip.kind);

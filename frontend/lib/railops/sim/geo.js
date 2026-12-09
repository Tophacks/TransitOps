// Geometry helpers tying RailwayAssets' Ottawa data together: window frame (u, v) <-> world, platform faces, berths, door positions.
export const KMH = 1 / 3.6;

// Berth stop positions (window u of the FRONT of a train arriving eastbound). Same values the RailwayAssets corridor engine uses
// (corridor/network.py: berth = platform end - 4 m, double-berth "near half" = berth - 250 m). Provisional station dimensions.
export const BERTH = { far: 1094.783063521849, near: 844.783063521849 };
export const PLATFORM_U = [598.783063521849, 1098.783063521849];
export const PLATFORM_CENTRE_U = 848.783063521849;

export class Geo {
  constructor(net, ott, nav) {
    this.net = net; this.ott = ott; this.nav = nav;
    const st = ott.station;
    this.origin = st.cp_origin; this.heading = st.cp_heading;
    this.faces = ott.faces;
  }
  /** Window-frame point -> world, rigid about the platform centre: the transform the station GLB and passenger surroundings use. */
  navToWorld(u, v) {
    const [ox, oy] = this.origin, h = this.heading, uc = u - PLATFORM_CENTRE_U;
    return [ox + uc * Math.cos(h) - v * Math.sin(h), oy + uc * Math.sin(h) + v * Math.cos(h)];
  }
  worldToNav(x, y) {
    const [ox, oy] = this.origin, h = this.heading, dx = x - ox, dy = y - oy;
    return [PLATFORM_CENTRE_U + dx * Math.cos(h) + dy * Math.sin(h), -dx * Math.sin(h) + dy * Math.cos(h)];
  }
  trackPieces(trackId) { return this.ott.tracks[trackId].edges; }
  /** window u -> chainage along a platform/yard track (piecewise linear per edge piece). */
  uToTrackS(trackId, u) {
    const ps = this.trackPieces(trackId);
    for (const p of ps) if (u >= p.u0 - 1e-9 && u <= p.u1 + 1e-9) return p.s0 + (u - p.u0) / (p.u1 - p.u0) * (p.s1 - p.s0);
    const first = ps[0], last = ps[ps.length - 1];
    return u < first.u0 ? first.s0 : last.s1;
  }
  trackSToU(trackId, s) {
    const ps = this.trackPieces(trackId);
    for (const p of ps) if (s >= p.s0 - 1e-9 && s <= p.s1 + 1e-9) return p.u0 + (s - p.s0) / (p.s1 - p.s0) * (p.u1 - p.u0);
    return s < 0 ? ps[0].u0 : ps[ps.length - 1].u1;
  }
  pieceAtU(trackId, u) { return this.trackPieces(trackId).find((p) => u >= p.u0 - 1e-9 && u <= p.u1 + 1e-9) ?? this.trackPieces(trackId).at(-1); }
  trackNumber(trackId) { return Number(trackId.split(".T")[1]); }
  trackId(n) { return `OTT.T${n}`; }
  facesOf(n) { return this.faces.filter((f) => f.track === n); }
  isPlatformTrack(n) { return n >= 1 && n <= 5; }
  /** Full path along one track, west to east (steps with +1) or east to west (-1): chainage equals track chainage (+1). */
  trackSteps(trackId, dir = 1) {
    const es = this.trackPieces(trackId).map((p) => p.edge);
    return dir > 0 ? es.map((e) => [e, 1]) : [...es].reverse().map((e) => [e, -1]);
  }
}

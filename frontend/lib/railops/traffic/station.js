// Station controller: platform allocation for terminals and stops whose platform tracks are used as parking. A set that stands on a platform for
// a long time before its next departure (a layover) blocks arrivals; arrivals then wait outside, sometimes for hours (Sarnia: one platform track).
// The controller shifts such a set to a free non-platform track of the same control point just before the platform is needed and brings it back
// to a platform shortly before its own departure. It is the same train throughout: the move is an ordinary routed hop through the interlocking
// (the existing `park` / `cpberth` goals), no teleporting, and the set is never shifted unless a free side track is routable.
//
// The decision is made from the plan, not from the clock alone: demand for a platform = a revenue train that will call here within HORIZON_S
// (scheduled arrival) or a set standing on a side track that must be back on a platform LEAD_S before it departs.
const HORIZON_S = 40 * 60, CLEAR_MIN_S = 25 * 60, LEAD_S = 14 * 60, TICK_S = 20;

export class StationController {
  constructor(world, { recorder = null } = {}) { this.w = world; this.rec = recorder; this.next = 0; this.shifted = new Map(); this.stats = { shifts: 0, returns: 0, refused: 0, returnLate: 0 }; }

  tick() {
    const w = this.w; if (w.t < this.next) return; this.next = w.t + TICK_S;
    this._returns();
    for (const [cp, info] of Object.entries(w.cps)) {
      if (!info.doc || !info.platformTracks?.length || info.tracks.length <= info.platformTracks.length || /^terminal-ladder/.test(info.kind ?? "")) continue;
      if (!this._demand(cp, info)) continue;
      if (info.platformTracks.some((t) => w._trackFree(t, null))) continue;                      // a platform is free: nobody needs to move
      const occ = this._occupants(cp, info).filter((x) => x.idleFor >= CLEAR_MIN_S).sort((a, b) => b.idleFor - a.idleFor)[0];
      if (occ) this._shift(occ.tr, cp, info);
    }
  }
  /** Is a revenue train due to call at `cp` soon, or a shifted set due back? */
  _demand(cp, info) {
    const w = this.w;
    for (const tr of w.trains.values()) {
      if (tr.phase === "gone" || !tr.trip || tr.trip.kind || tr.trip.state !== "running") continue;
      const i = (tr.stopIdx ?? 0) + 1, s = tr.trip.stops.slice(i).find((x) => x.cp === cp && (x.call || x.cp === tr.trip.dest)); if (!s) continue;
      if ((s.arr ?? Infinity) - w.t <= HORIZON_S) return true;
    }
    for (const [id, m] of this.shifted) if (m.cp === cp && (w.trains.get(id)?.trip?.dep ?? Infinity) - w.t <= LEAD_S + HORIZON_S) return true;
    return false;
  }
  _occupants(cp, info) {
    const w = this.w, out = [];
    for (const tr of w.trains.values()) {
      if (tr.phase === "gone" || tr.stage !== "line_idle" || tr.moving || Math.abs(tr.v) > 0.05 || tr.parked || tr.holdDep || !tr.trip || tr.trip.kind || tr.trip.state !== "assigned" || tr.trip.origin !== cp) continue;
      const pos = w._standing(tr); if (pos.cp !== cp || !info.platformTracks.includes(pos.track)) continue;
      if (tr._tmShiftFor === tr.trip.id) continue;                                                // at most once per departure
      out.push({ tr, idleFor: tr.trip.dep - w.t });
    }
    return out;
  }
  _shift(tr, cp, info) {
    const w = this.w; tr.stopCp ??= cp; tr.stopTrack ??= w._standing(tr).track; tr._tmShiftFor = tr.trip.id;
    const before = tr.want; let turned = false; w._parkAway(tr);
    if (!(tr.parked && tr.want?.purpose === "park") && w.changeEnds(tr)) { turned = true; w._parkAway(tr); }        // a dead-end platform: the side tracks are reached after changing ends
    if (!(tr.parked && tr.want?.purpose === "park")) { if (turned) w.changeEnds(tr); tr.want = before; this.stats.refused++; this.rec?.decision("shift_refused", { train: tr.id, cp }); return false; }
    tr.waitUntil = 0; tr._tmShifted = tr.trip.id;                                                // the park hop runs now; on arrival `onArrive` makes it wait there
    this.shifted.set(tr.id, { cp, trip: tr.trip.id, t: w.t, track: tr.want.track }); this.stats.shifts++;
    w.emit("platform_shift", { train: tr.id, cp, track: tr.want.track, until: tr.trip.dep }); this.rec?.decision("platform_shift", { train: tr.id, cp, track: tr.want.track, dep: Math.round(tr.trip.dep) });
    return true;
  }
  /** Bring shifted sets back LEAD_S before their departure (and straight away if the departure is nearer than that). */
  _returns() {
    const w = this.w;
    for (const [id, m] of [...this.shifted]) {
      const tr = w.trains.get(id); if (!tr || tr.phase === "gone" || tr.trip?.id !== m.trip) { this.shifted.delete(id); continue; }
      if (tr.stage !== "line_idle" || tr.moving || !tr.parkedDone || tr._tmReturn || w.t < tr.trip.dep - LEAD_S) continue;
      const info = w.cps[m.cp]; if (!info.platformTracks.some((t) => w._trackFree(t, tr.id))) { if (w.t > tr.trip.dep - 120) this.stats.returnLate++; continue; }
      if (!this._return(tr, m, info)) { if (w.t > tr.trip.dep - 60) { tr.holdDep = null; tr.parked = false; tr.waitUntil = 0; this.shifted.delete(id); this.stats.returnLate++; } }
    }
  }
  _return(tr, m, info) {
    const w = this.w; let [, st] = w._frontEdge(tr), d = st[1], want = w._stopWant(tr, info, d);
    if (!want || !w.net.route(st, want.edge, d)) { if (!w.changeEnds(tr)) return false; [, st] = w._frontEdge(tr); d = st[1]; want = w._stopWant(tr, info, d); if (!want || !w.net.route(st, want.edge, d)) return false; }
    tr.parked = false; tr.parkedDone = false; tr._tmReturn = true; tr.want = want; tr.holdDep = null; tr.waitUntil = 0; tr.nextTry = 0; this.stats.returns++;
    w.emit("platform_return", { train: tr.id, cp: m.cp, track: want.track }); this.rec?.decision("platform_return", { train: tr.id, cp: m.cp, track: want.track }); return true;
  }
  /** World hook, called AFTER the world's own arrival handling: a shifted set that reached its side track waits there; one that returned is an ordinary standing train again. */
  onArrive(tr, goal) {
    if (goal.purpose === "park" && tr._tmShifted && tr.trip?.id === tr._tmShifted) { tr.trip.state = "assigned"; tr.waitUntil = 1e12; tr.holdDep = "tm:layover"; tr.parkedDone = true; }
    else if (goal.purpose === "stop" && tr._tmReturn) { tr._tmReturn = false; tr._tmShifted = null; this.shifted.delete(tr.id); }
  }
}

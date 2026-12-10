// Hand-over between line operation and shunting. A set standing in a yard is one object in exactly one place at a time:
//   * a line Train (moves under movement authority, owns its consist), or
//   * a cut on a yard track (moved by a shunter, may be split and re-coupled).
// `handOverToShunting` retires the Train (it is NOT deleted from the fleet: the consist stays in the registry, located on the very track it
// stood on, at the very position it stood at) and `returnToService` builds the Train again from the same consist and roster set at the cut's
// position, with its pending trip. Both refuse (changing nothing) when the set is moving, not wholly on a yard track body, not whole, or
// when the track state would make the position jump.
export const shuntOps = {
  _handed: null,
  /**
   * Station a shunter at every GO yard that can host the work (policy, not a fact: the shunter types are CANDIDATES and no real allocation at any
   * VIA or GO facility is confirmed). A shunter parks on the last stabling track of its yard, so a yard needs at least `minStabling` stabling tracks
   * (the other tracks build and store consists). It uses up that track for line trains (counted in `report.parkTracks`). Idempotent.
   * @param {{type?: string, operator?: RegExp, minStabling?: number}} o   type: shunter type from SHUNTERS (default "emd-sw1500").
   */
  assignShunters({ type = "emd-sw1500", operator = /^go\./, minStabling = 3 } = {}) {
    const report = { type, assigned: [], skipped: [], basis: "ASSUMED policy: one candidate shunter per GO yard with >= " + minStabling + " stabling tracks; not a confirmed allocation" };
    const sh = this.shunting;
    for (const y of Object.values(this.D.yardGraph?.yards ?? {})) {
      if (!operator.test(y.id)) continue;
      const stab = y.tracks.filter((t) => t.role === "stabling");
      if ([...sh.shunters.values()].some((s) => s.yard === y.id)) { report.skipped.push({ yard: y.id, why: "already has a shunter" }); continue; }
      if (stab.length < minStabling) { report.skipped.push({ yard: y.id, why: `only ${stab.length} stabling tracks` }); continue; }
      const track = stab.at(-1), occ = this._yardOccupant(track.id, null);
      const park = occ ? stab.slice().reverse().find((t) => !this._yardOccupant(t.id, null)) : track;
      if (!park) { report.skipped.push({ yard: y.id, why: "no free track to park on" }); continue; }
      try { const s = sh.assignShunter(`SH-${y.id.replace(/^go\./, "")}`, type, y.id, park.id); report.assigned.push({ yard: y.id, shunter: s.id, track: park.id }); }
      catch (e) { report.skipped.push({ yard: y.id, why: e.message }); }
    }
    this.emit("shunters_assigned", { n: report.assigned.length }); return report;
  },
  /** A Train standing on a yard track body (stabled, or waiting there for its release) becomes a cut under shunting control. */
  handOverToShunting(trainId) {
    const tr = this.trains.get(trainId), f = this.nfleet; if (!tr || tr.phase === "gone") return { ok: false, reason: "no such train" };
    const yv = tr.yv, track = yv?.track; if (!yv || !track) return { ok: false, reason: "the set is not on a yard track" };
    if (tr.moving || Math.abs(tr.v) > 0.05) return { ok: false, reason: "the set is moving" };
    if (!["yard_work", "line_idle"].includes(tr.stage) || (tr.stage === "line_idle" && !yv.done)) return { ok: false, reason: `the set is not standing in the yard (${tr.stage})` };
    const cov = tr.coverage(); if (cov.size !== 1 || !cov.has(track)) return { ok: false, reason: "the set is not wholly on its yard track" };
    const c = f?.consists.get(tr.consistId); if (!c) return { ok: false, reason: "the set has no registered consist" };
    if (this._mobHold?.has(c.id)) return { ok: false, reason: "the consist is booked by a fleet mobilization" };
    const E = this.net.edges[track], front = E.length - tr.s, sh = this.shunting;     // front end: distance from the dead end
    try { var cut = sh.standOn(c.id, track, { s0: front, via: trainId }); } catch (e) { return { ok: false, reason: e.message, code: e.code }; }
    this._handed ??= {}; this._handed[c.id] = { id: tr.id, label: tr.label, set: tr.set, tripIdx: tr.tripIdx, trip: tr.trip, yard: yv.yard, track, stock: c.stock };
    if (tr.hopId && this.il.active[tr.hopId]) delete this.il.active[tr.hopId];
    tr.phase = "gone"; tr.stage = "gone"; tr.waitUntil = Infinity; this.visits.get(tr.id)?.closeNow();
    c.trainId = null; this.emit("despawn", { train: tr.id, why: "to-shunting" });
    return { ok: true, consist: c.id, track, cut };
  },
  /** A whole consist standing on a yard track returns to line operation as a Train again (same roster set, same pending trip). */
  returnToService(consistId) {
    const f = this.nfleet, rec = this._handed?.[consistId], sh = this.shunting, c = f?.consists.get(consistId);
    if (!rec || !c) return { ok: false, reason: "this consist was not handed over from service" };
    const where = sh._cutOf(consistId); if (!where) return { ok: false, reason: "the consist is not on a yard track" };
    if (where.track.id !== rec.track && !where.track.id) return { ok: false, reason: "unknown track" };
    if (c.cut || (c.stock === "via" && !c.permanent)) return { ok: false, reason: "the consist is not whole (still a cut): couple it first" };
    if (where.track.outermost !== where.cut) return { ok: false, reason: "another cut stands between it and the ladder" };
    if (sh.moves.some((m) => m.consist === consistId)) return { ok: false, reason: "a shunting move is under way" };
    const trip = rec.trip; if (!trip || trip.state === "complete") return { ok: false, reason: "no pending trip for this set" };
    const track = where.track.id, E = this.net.edges[track];
    if ([...this.trains.values()].some((o) => o.phase !== "gone" && o.coverage().has(track))) return { ok: false, reason: "a train occupies the track" };
    const L = where.cut.lengthM, s = E.length - where.cut.s0;                          // front end toward the dead end
    const tr = this.makeTrain({ id: rec.id, label: rec.label, steps: [[track, 1]], s, facing: 1, stock: rec.stock });
    where.track.cuts.splice(where.track.cuts.indexOf(where.cut), 1); sh._relayout(where.track);
    tr.ma = tr.s; tr.phase = "standing"; tr.stage = "line_idle"; tr.sim.setBrake(1); tr.line = true; tr.set = rec.set; tr.tripIdx = rec.tripIdx; tr.consistId = consistId;
    this._beginTrip(tr, trip); tr.waitUntil = 0; tr.pax = 0;
    tr.yv = { yard: rec.yard, steps: [], i: 0, done: true, phase: "out", track, log: [], visitAt: this.t };
    f.enterNetwork(consistId, tr.id); f.settle(consistId, rec.yard, { track, trainId: tr.id, state: "stored", role: "stabling" });
    delete this._handed[consistId]; this.emit("spawn", { train: tr.id, cp: rec.yard, from: "shunting" });
    return { ok: true, train: tr.id, lengthM: L };
  },
};

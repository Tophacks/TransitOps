// Yard operations of the unified network: a train physically leaves the line over a yard lead, runs through the ladder (switches set by the
// interlocking, authority granted by the same requestHop as on the line) to the track of the next servicing step, stands there for the work,
// moves on to the next step or to a stabling track, is prepared for its next departure and drives back out to a platform of the trip's
// destination. It is the same Train object, the same consist (fleet registry) and the same movement-authority machinery throughout.
//
// A yard visit is a roster trip of kind "yard": { kind: "yard", yard, after, dep, arr, work?: [{role, dwell}], heavy? }.
//   dep = when the set leaves its platform, arr = when it is planned back at the destination platform.
// Work programmes (ASSUMED durations, configurable on the trip): fuelling 15 min, wash 20 min, inspection 45 min, heavy maintenance 4 h,
// then stabling (the set waits, prepared 15 min before the planned release). Steps whose track role the yard does not have are skipped.
export const WORK = { fuelling: 900, wash: 1200, inspection: 2700, maintenance: 4 * 3600 };
export const PREP_S = 900, TRAVEL_BACK_S = 1500;

export const yardOps = {
  yardRec(id) { return this.D.yardGraph?.yards?.[id] ?? null; },
  /** Platform tracks of the trip's origin control point from which the yard lead can be reached by some facing (cached). */
  _yardReach(yardId) {
    this._yr ??= {};
    if (this._yr[yardId]) return this._yr[yardId];
    const y = this.yardRec(yardId), out = new Set(); if (!y) return (this._yr[yardId] = out);
    const info = this.cps[y.cp], goal = y.tracks[0].id;
    for (const tid of info.platformTracks) {                              // from the platform position, standing either way round (the set can change ends)
      const doc = this.D.cps[y.cp], face = doc.faces.find((f) => `${y.cp}.T${f.track}` === tid), tk = doc.tracks[tid]; if (!face) continue;
      const sc = (face.s0 + face.s1) / 2, edge = tk.edges.find((p) => sc >= p.s0 && sc <= p.s1)?.edge; if (!edge) continue;
      if ([1, -1].some((d) => this.net.route([edge, d], goal, 1))) out.add(tid);
    }
    return (this._yr[yardId] = out);
  },
  /** A yard track a line train must not be given: a train stands on it, or shunted stock / a parked shunter does. */
  _yardBlocked(trackId, exceptId) { return this._yardOccupant(trackId, exceptId) || (this._bookedTrackSet?.has(trackId) ? { id: "reserved" } : null) || (this._shunting?.tracks.get(trackId)?.cuts.length ? { id: "shunting" } : null); },
  _yardOccupant(trackId, exceptId) {
    for (const o of this.trains.values()) {
      if (o.id === exceptId || o.phase === "gone") continue;
      if (o.yv?.track === trackId || o.coverage().has(trackId) || o.coverage().has(trackId.replace(/\.b$/, ""))) return o;
    }
    return null;
  },
  /** A free track of `role` in the yard (the first free one outward from the lead), or null. */
  _yardTrack(tr, yardId, role) {
    const y = this.yardRec(yardId); if (!y) return null;
    return y.tracks.find((t) => t.role === role && !this._yardBlocked(t.id, tr.id)) ?? null;
  },
  _yardWant(tr, track) {
    const E = this.net.edges[track.id];
    return { type: "cpberth", purpose: "yard", cp: this.yardRec(tr.yv.yard).cp, yard: tr.yv.yard, track: track.id, edge: E.id, dir: 1, local: Math.max(5, E.length - 8) };
  },
  /** Make sure a route to the want exists from the way the set faces; reverse it (only standing) when it does not. false = no route at all. */
  _ensureFacing(tr, want) {
    const [, st] = this._frontEdge(tr);
    if (this.net.route(st, want.edge, want.dir)) return true;
    if (tr.moving || Math.abs(tr.v) > 0.05) return false;
    if (!this.changeEnds(tr)) return false;
    const [, st2] = this._frontEdge(tr);
    return !!this.net.route(st2, want.edge, want.dir);
  },
  /** The platform want at the trip's destination from inside a yard (tries both arrival directions). */
  _yardExitWant(tr) {
    const info = this.cps[tr.trip.dest], first = info.platformTracks.filter((t) => this._trackFree(t, tr.id));
    const tracks = [...first, ...info.platformTracks.filter((t) => !first.includes(t))];
    for (const flip of [false, true]) {
      if (flip && !this.changeEnds(tr)) break;
      const [, st] = this._frontEdge(tr);
      for (const t of tracks) for (const d of [1, -1]) {
        const w = this._stopWant(tr, { ...info, platformTracks: [t] }, d); if (!w) continue;
        if (this.net.route(st, w.edge, d)) return w;
      }
    }
    return null;
  },
  _yardPlan(tr, trip) {
    const y = this.yardRec(trip.yard), steps = [];
    const prog = trip.work ?? ["fuelling", "wash", "inspection", ...(trip.heavy ? ["maintenance"] : [])].map((role) => ({ role, dwell: WORK[role] }));
    for (const w of prog) if (y.roles.includes(w.role)) steps.push({ role: w.role, dwell: w.dwell });
    steps.push(trip.store ? { role: "stabling", dwell: Infinity, store: true } : { role: "stabling", dwell: PREP_S, release: true });
    return steps;
  },
  /** A yard trip starts: choose the first track and walk the set there. */
  _yardBegin(tr) {
    const trip = tr.trip, y = this.yardRec(trip.yard);
    if (!y) { this.emit("YARD_FAIL", { train: tr.id, why: `unknown yard ${trip.yard}` }); return null; }
    const c = this.nfleet?.consists.get(tr.consistId);
    if (!tr.yv && c && !this.nfleet._fits(trip.yard, c.vehicles.length)) { tr.yvFull ??= this.t; if (!tr.yvFullReported && this.t - tr.yvFull > 300) { tr.yvFullReported = true; this.emit("YARD_FULL", { train: tr.id, yard: trip.yard }); } return null; }
    tr.yv ??= { yard: trip.yard, steps: this._yardPlan(tr, trip), i: 0, phase: "in", track: null, want: null, visitAt: null, log: [] };
    return this._yardNextWant(tr);
  },
  _yardNextWant(tr) {
    const yv = tr.yv, step = yv.steps[yv.i];
    if (!step) return null;
    const track = this._yardTrack(tr, yv.yard, step.role) ?? (step.role !== "stabling" ? null : null);
    if (!track) { yv.blockedSince ??= this.t; if (this.t - yv.blockedSince > 900 && !yv.reported) { yv.reported = true; this.emit("YARD_BLOCKED", { train: tr.id, yard: yv.yard, role: step.role }); } return null; }
    yv.blockedSince = null; yv.track = track.id; yv.want = this._yardWant(tr, track); return yv.want;
  },
  _yardArrive(tr, goal) {
    const yv = tr.yv, step = yv.steps[yv.i]; tr.phase = "standing"; tr.lineLeg = false; tr.stage = "yard_work"; tr.sim.setBrake(1);
    yv.at = this.t; if (step.store) { tr.trip.state = "complete"; tr.waitUntil = Infinity; }
    yv.until = this.t + (step.release ? Math.max(step.dwell, (tr.trip.arr ?? 0) - TRAVEL_BACK_S - this.t) : step.dwell); yv.visitAt ??= this.t;
    this.nfleet?.settle(tr.consistId, yv.yard, { track: yv.track, trainId: tr.id, state: step.role === "stabling" ? "stored" : "servicing", role: step.role });
    this.stats.yardMoves = (this.stats.yardMoves ?? 0) + 1;
    this.comms.say("yard", `${this.yardRec(yv.yard).name} yard operator`, `${tr.label} (${tr.consistId ?? tr.id}) on ${yv.track.split(".").pop()} (${step.role}) for ${Math.round((yv.until - this.t) / 60)} min.`, { train: tr.label });
    this.emit("yard_in", { train: tr.id, yard: yv.yard, track: yv.track, role: step.role });
  },
  _yardTick() {
    for (const tr of this.trains.values()) {
      const yv = tr.yv; if (!yv || tr.phase === "gone") continue;
      if (tr.stage === "yard_work" && this.t >= yv.until && !(tr.holdDep && yv.steps[yv.i]?.release)) {
        const step = yv.steps[yv.i];
        if (step.role !== "stabling") { const c = this.nfleet?.consists.get(tr.consistId); if (c) for (const vid of c.vehicles) this.nfleet.vehicles.get(vid).services++; }
        yv.log.push({ role: step.role, track: yv.track, from: yv.at, to: this.t });
        if (step.release) { this._yardRelease(tr); continue; }
        yv.i++; yv.sub = null; tr.stage = "line_idle"; tr.waitUntil = 0; tr.want = null; tr.goal = null; yv.want = null; tr.nextTry = 0; yv.moving = true;
      }
    }
  },
  _yardRelease(tr) {
    const yv = tr.yv, trip = tr.trip;
    this.nfleet?.enterNetwork(tr.consistId, tr.id);
    tr.visitLog = yv.log; this.emit("yard_out", { train: tr.id, yard: yv.yard, stay: Math.round(this.t - yv.visitAt) });
    this.comms.say("yard", `${this.yardRec(yv.yard).name} yard operator`, `${tr.label} (${tr.consistId ?? tr.id}) serviced and prepared; leaving the yard for ${this.stations[trip.dest]?.name ?? trip.dest}.`, { train: tr.label });
    yv.phase = "out"; yv.want = null; tr.yv = { ...yv, done: true, phase: "out", track: null }; tr.stage = "line_idle"; tr.waitUntil = 0; tr.want = null; tr.goal = null; tr.nextTry = 0;
  },
  /** Pull-out goal: the whole set clear of the ladder, standing on the lead (so it can change ends and shunt into another track). */
  _yardPullWant(tr, yardId) {
    const y = this.yardRec(yardId), E = this.net.edges[y.lead], p = Math.max(8, E.length - tr.L - 25);
    return { type: "cpberth", purpose: "yardpull", cp: y.cp, yard: yardId, track: y.lead, edge: y.lead, dir: -1, local: E.length - p };
  },
  _onLadder(tr) { const [, st] = this._frontEdge(tr), E = this.net.edges[st[0]]; return E?.line === "yard" && E.role !== "lead" && E.role !== "spine"; },
  /** Called by NetWorld._planLeg for a set on a yard trip. */
  _yardPlanLeg(tr) {
    const yv = tr.yv;
    if (yv && !yv.done && yv.i > 0 && yv.sub !== "pulled" && this._onLadder(tr)) {          // between two yard tracks: pull out, change ends, shunt in
      const w = this._yardPullWant(tr, yv.yard);
      if (!this._ensureFacing(tr, w)) return null; yv.sub = "pulling"; return w;
    }
    if (yv?.sub === "pulled" && !yv.done && !yv.want && !tr.moving && Math.abs(tr.v) < 0.05 && yv.turned !== yv.i) { if (this.changeEnds(tr)) yv.turned = yv.i; }
    if (yv?.done) {                                                         // leaving: drive to a platform of the destination
      const w = this._yardExitWant(tr); if (w) { yv.want = w; if (!yv.left) { yv.left = true; this.nfleet?.enterNetwork(tr.consistId, tr.id); } return w; } return null;
    }
    const w = yv?.want ?? this._yardBegin(tr); if (!w) return null;
    if (!this._ensureFacing(tr, w)) { if (!tr.yv.noRoute) { tr.yv.noRoute = true; this.emit("YARD_FAIL", { train: tr.id, why: `no route to ${w.track}` }); } return null; }
    return w;
  },
};

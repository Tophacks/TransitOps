// A station visit = one RailwayAssets PassengerSim (viewer/js/passengers.js, unmodified) for one train stopping at one platform track.
// The PassengerSim is built from a scenario (arrival/departure times known up front). TransitOps trains arrive and leave when the
// simulation says so, so the visit is built at platform assignment with estimated times and then RE-TIMED on the real stop:
// the scheduled `open`/`close` entries are rewritten (the sim's own `sched` list), nothing else in the engine is touched.
export class Visit {
  constructor(world, tr, trackNum, { board, alight, dwell }) {
    const { RA } = world, { PassengerSim } = RA.modules.passengers;
    this.world = world; this.train = tr; this.track = trackNum; this.board = board; this.alight = alight;
    const eta = 100, depart = eta + dwell + 60;
    const sc = { schema: "railwayassets.passenger-scenario/1.0.0", id: `ottawa.${tr.id}.${Math.round(world.t)}`, station: "corridor.OTT", seed: world.nextSeed(), status: "assumed",
      trains: [{ id: tr.id, track: trackNum, arrive_s: eta, depart_s: depart, doors: [], board, alight, consist: "via-rail.venture-standard-6", front_x: 0, heading: 1 }] };
    this.sim = new PassengerSim(world.navNow(), sc, RA.data.pparams.params);
    this.tr = this.sim.trains[0];
    this.state = "waiting";           // waiting (train not here yet) | open | closed
    this.counted = { boarded: 0, alighted: 0, missed: 0 };
    this.eventIdx = 0; this.reported50 = false; this.openedAt = null; this.dwell = dwell;
    this.done = false;
    this._rewrite("open", 1e9); this._rewrite("close", 1e9);        // the doors open when the train really stops, not on the estimate
  }
  _rewrite(kind, at) {
    const s = this.sim;
    s.sched = s.sched.filter((e, i) => i < s.si || e[2] !== kind || e[3] !== 0);
    s.sched.push([at, 1e6 + s.sched.length, kind, 0]);
    const head = s.sched.slice(0, s.si), tail = s.sched.slice(s.si).sort((a, b) => a[0] - b[0] || a[1] - b[1]);
    s.sched = head.concat(tail);
  }
  /** The train has stopped: tell the sim where its doors are and when they open. */
  trainStopped(doorsU, delay = 5) {
    this.tr.doors = doorsU; this.tr.arrive_s = this.sim.t; this.state = "opening"; this.stoppedAt = this.sim.t;
    this._rewrite("open", this.sim.t + delay + this.world.doorOpenS);
    this._rewrite("close", 1e9);
  }
  /** Doors are closing (by plan, by completed boarding, or by the user). */
  closeNow() {
    if (this.state === "closed") return;
    const s = this.sim;
    if (this.tr.doors_open) s.closeDoors(0);
    this._rewrite("close", 1e9); this._rewrite("open", 1e9);
    this.state = "closed";
  }
  openNow() {                                   // user opened the doors (or re-opened them)
    const s = this.sim;
    if (!this.tr.doors_open) { this.tr.doors = this.tr.doors.filter((x) => !this.world.lockedDoorX(this.train, x)); s.openDoors(0); }
    this._rewrite("open", 1e9);
    if (this.state !== "open") this.state = "open";
  }
  get doorsOpen() { return !!this.tr.doors_open; }
  stats() {
    const a = this.sim.agents; let boarded = 0, missed = 0, alighted = 0, boardingNow = 0, waiting = 0;
    for (const x of a) {
      if (x.kind === "board") { if (x.state === "boarded") boarded++; else if (x.state === "missed" || x.state === "to_concourse_missed") missed++; else boardingNow++; if (x.state === "waiting" || x.state === "queueing") waiting++; }
      else if (x.kind === "alight") alighted++;
    }
    return { boarded, missed, alighted, planned: this.board, alightPlanned: this.alight, waiting, boardingNow };
  }
  boardingDone() { const st = this.stats(); return st.boarded + st.missed >= this.board - 0 && st.boardingNow - st.waiting <= 0 || (this.board === 0); }
  /** All boarding agents have either boarded or been left behind. */
  allBoarded() { return this.sim.agents.every((a) => a.kind !== "board" || ["boarded", "missed", "to_concourse_missed", "no_accessible_route"].includes(a.state)); }
  /** Advance by dt of world time; returns new simulation events (for staff reports). */
  advance(dt) {
    this._acc = (this._acc ?? 0) + dt;
    const step = this.sim.p.dt_s;
    while (this._acc >= step - 1e-9) { this.sim.step(); this._acc -= step; }
    const ev = this.sim.events.slice(this.eventIdx); this.eventIdx = this.sim.events.length;
    return ev;
  }
}

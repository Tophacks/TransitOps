// A user-directed service: put specific equipment — a consist the user built and reserved, or a set standing idle — to work on a chosen line at a
// chosen time, independently of the autonomous timetable. It is NOT a second planner: it builds one trip from the line's own definition (stops,
// express pattern, dwell) and gives it to the fleet-mobilization commissioning that autonomous planning already uses (`_commission`), with the
// chosen equipment as the source. The consist is then stood up from its yard track, released onto the mainline, positioned to the origin and run
// under the same signalling, interlocking and movement authority as every other train. With `hold` the train waits at its stand until the user
// authorizes departure ("resume" / "release"), so nothing leaves without the user's word.
import { DEFAULT_LINES, fmtHM, lineStops } from "./lines.js";
import { makeTrip, STOPS } from "./services.js";
import { PREP_S, TRAVEL_BACK_S } from "./yardops.js";
import { cpName, serviceLabel } from "./labels.js";

const READY_BEFORE_S = 300, up = (t) => Math.ceil(t / 60) * 60;
const refuse = (reason) => ({ ok: false, reason });

export const customOps = {
  get _custom() { return (this._customState ??= { seq: 0, auth: new Set() }); },

  /** Plan (without doing anything) a custom service. Returns { ok, trip, s, earliest, steps } or the reason it cannot be done. */
  _planService({ consist = null, train = null, lineId, when = { mode: "now" }, reverse = false } = {}) {
    const line = (this._lines ?? DEFAULT_LINES).find((l) => l.id === lineId); if (!line) return refuse("choose a line");
    const f = this.nfleet, service = line.service; let s;
    if (consist) {
      const c = f.consists.get(consist); if (!c) return refuse(`no such consist ${consist}`);
      if (c.trainId && this.trains.get(c.trainId)?.phase !== "gone") return refuse(`${consist} is already working as train ${this.trains.get(c.trainId).label}; use the train instead`);
      if ((c.stock === "go") !== (service === "go")) return refuse(`${consist} is ${c.stock === "go" ? "GO" : "VIA"} stock; ${line.name} is a ${service === "go" ? "GO" : "VIA"} line`);
      if (c.stock === "go") {
        const where = this.shunting._cutOf(consist); if (!where) return refuse(`${consist} is not standing on a yard track`);
        if (c.cut) return refuse(`${consist} is not whole (still a cut): couple it first`);
        if (this.shunting.moves.some((m) => m.consist === consist)) return refuse(`${consist} is being moved by a shunter`);
        const y = this.yardRec(this.shunting.yardOf(where.track.id).id);
        if (!this._mobYards("go").some((q) => q.id === y.id)) return refuse(`${y.name} has no route to the main line`);
        s = { kind: "booked", yard: y.id, cp: y.cp, consist };
      } else {
        const y = this.yardRec(c.loc?.node); if (!y || !this._mobYards("via").some((q) => q.id === y.id)) return refuse(`${consist} is not stored in a yard connected to the main line`);
        s = { kind: "stored-consist", yard: y.id, cp: y.cp, consist };
      }
    } else if (train) {
      const tr = this.trains.get(train); if (!tr || tr.phase === "gone") return refuse("no such train");
      if (((tr.set?.service ?? "via") === "go") !== (service === "go")) return refuse(`${tr.label} cannot work a ${service === "go" ? "GO" : "VIA"} line`);
      if (tr.stage !== "line_idle" || tr.moving || !tr.stopCp) return refuse(`${tr.label} is ${String(tr.stage).replace(/_/g, " ")}; it must be standing idle at a station`);
      const rest = tr.set.trips.slice(this._nextSlot(tr).idx).filter((t) => t.state !== "cancelled" && (!t.kind || t.kind === "service" || t.kind === "positioning" || (t.kind === "yard" && !t.store)));
      if (rest.length) return refuse(`${tr.label} already has work booked (${serviceLabel(rest[0], { train: tr, trips: this.trips }).primary}); change its line instead, or wait until it is free`);
      s = { kind: "idle-train", tr, cp: tr.stopCp, consist: tr.consistId };
    } else return refuse("choose the equipment: a consist or a train");

    const from = reverse ? line.dest : line.origin, to = reverse ? line.origin : line.dest, originCp = STOPS.find((x) => x.key === from)?.cp;
    const pt = this._posTime(s.cp, originCp, service); if (pt == null) return refuse(`no route from ${cpName(s.cp)} to ${cpName(originCp)}`);
    const fromYard = s.kind !== "idle-train";
    const earliest = up(this.t + (fromYard ? PREP_S + TRAVEL_BACK_S : READY_BEFORE_S) + (pt ? pt + 2 * READY_BEFORE_S : 0) + READY_BEFORE_S + 60);
    const w = this._whenToT(when); if (!w.ok) return w;
    let dep = when.mode === "now" ? earliest : w.at;
    if (dep < earliest) return refuse(`the earliest this equipment can depart from ${cpName(originCp)} is ${fmtHM(earliest)} (preparation and positioning take time)`);
    const skip = STOPS.map((x) => x.key).filter((k) => !lineStops(line).some((x) => x.key === k));
    const trip = makeTrip(`U${this._custom.seq + 1}`, from, to, dep, { skip, dwell: line.dwellS, service }); trip.lineId = line.id; trip.stock = line.stock; trip.custom = true;
    const steps = [];
    if (fromYard) steps.push({ text: `Prepare and release from ${this.yardRec(s.yard).name}`, at: dep - TRAVEL_BACK_S - PREP_S - (pt ? pt + 2 * READY_BEFORE_S : 0) });
    if (pt) steps.push({ text: `Position to ${cpName(originCp)}`, at: dep - pt - READY_BEFORE_S });
    steps.push({ text: `${serviceLabel(trip, { trips: this.trips }).primary}${trip.stops.length ? ` — ${trip.stops.filter((x) => x.call).length} intermediate stop(s)` : ""}`, at: dep, arrive: trip.arr });
    return { ok: true, line, trip, s, earliest, dep, originCp, steps: steps.map((x) => ({ ...x, clock: fmtHM(x.at), arriveClock: x.arrive != null ? fmtHM(x.arrive) : null })) };
  },
  previewService(req) { const p = this._planService(req); return p.ok ? { ok: true, title: "Run a service", earliest: fmtHM(p.earliest), steps: p.steps } : p; },

  /** Commission the service. With `hold` (default) the train will not leave its stand until the user releases it. */
  createService(req = {}) {
    const p = this._planService(req); if (!p.ok) return p;
    const { trip, s } = p, service = p.line.service; this._custom.seq++;
    const x = { s, at: trip.dest, free: trip.arr, trips: [trip], firstAt: p.dep - READY_BEFORE_S };
    const r = this._commission(service, x); if (!r.ok) return refuse(r.reason);
    (this.mobilizations ??= []).push(r.rec);
    const setId = r.rec.set;
    if (req.hold !== false) { if (s.kind === "idle-train") s.tr.holdDep = "awaiting departure authorization"; else this._custom.auth.add(setId); }
    for (const b of this.bookings()) if (b.ids.includes(s.consist) || (s.tr && b.ids.includes(s.tr.id))) { const bb = this._book.list.find((o) => o.id === b.id); bb.service = serviceLabel(trip, { trips: this.trips }).primary; if (!bb.ids.includes(setId)) bb.ids.push(setId); this._mobHold.add(setId); }
    this.emit("custom_service", { set: setId, trip: trip.id, line: p.line.id });
    return { ok: true, trip, set: setId, dep: p.dep, rec: r.rec, held: req.hold !== false };
  },
  /** Apply the departure hold to a user-dispatched set once its Train exists (called from the dispatch tick). */
  _customTick() {
    const st = this._customState; if (!st?.auth.size) return;
    for (const id of [...st.auth]) {
      const tr = this.trains.get(id); if (tr && tr.phase !== "gone") { tr.holdDep ??= "awaiting departure authorization"; st.auth.delete(id); }
      else if (!this.ros.sets.some((x) => x.id === id)) st.auth.delete(id);              // the mobilization was abandoned
    }
  },
  /** A booked consist standing on a yard track becomes the Train of its set: the same hand-over the fleet mobilization uses for assembled consists. */
  _mobStandBooked(item, y) {
    const { rec, set, s } = item, f = this.nfleet, sh = this.shunting, trip = set.trips[0], c = f.consists.get(s.consist), where = sh._cutOf(s.consist);
    if (!c || !where) return this._mobAbandon(item, `${y.name}: the consist is no longer on a yard track`);
    if (c.cut || where.track.outermost !== where.cut || sh.moves.some((m) => m.consist === s.consist) || [...this.trains.values()].some((o) => o.phase !== "gone" && o.coverage().has(where.track.id))) {
      if (this.t > (trip.dep ?? Infinity)) this._mobAbandon(item, `${y.name}: the consist could not be released before ${trip.id} was due`); return;
    }
    const tr = this._spawnOnStabling(set, trip, { id: where.track.id }, { s0: where.cut.s0 });
    if (!tr) return this._mobAbandon(item, `${y.name}: could not stand the set on ${where.track.id}`);
    where.track.cuts.splice(where.track.cuts.indexOf(where.cut), 1); sh._relayout(where.track);
    tr.consistId = s.consist; f.settle(s.consist, s.yard, { track: where.track.id, trainId: tr.id, state: "preparing", role: "stabling" });
    rec.consist = s.consist; rec.stoodUp = this.t; rec.track = where.track.id; this._mobHold.delete(s.consist); this._mobQueue.splice(this._mobQueue.indexOf(item), 1);
    this.emit("fleet_stood_up", { set: set.id, consist: s.consist, yard: s.yard, track: where.track.id, user: true });
  },
};

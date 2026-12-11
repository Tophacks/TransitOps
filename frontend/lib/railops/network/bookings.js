// User equipment reservations, alongside autonomous fleet management. A reservation is a claim the user places on a vehicle, a consist, a running set
// or a yard stabling track for a stated window. It owns no equipment and moves nothing: it writes into the exclusion sets the autonomous planners ALREADY
// consult (`_mobHold`: fleet mobilization, assembly pool, hand-over; `_bookedTracks`: yard track choice), so the traffic manager sees the reduced
// capacity instead of being overridden, and explains it (`bookingImpact`). Every reservation expires (default 2 h, at most 8 h) so nothing can be
// blocked indefinitely, and a reservation is refused when it would starve a yard or take the last free track.
import { yardName } from "./labels.js";
import { fmtHM } from "./lines.js";

export const BOOKING_MAX_S = 8 * 3600, BOOKING_DEFAULT_S = 2 * 3600, BOOKING_LIMIT = 24;
const refuse = (reason) => ({ ok: false, reason });
const trackNo = (id) => (String(id).match(/T\d+/) ?? [String(id).split(".").at(-1)])[0];

export const bookingOps = {
  get _book() { return (this._bookState ??= { seq: 0, list: [] }); },
  get _bookedTracks() { return (this._bookedTrackSet ??= new Set()); },

  /** Active (and recent) reservations, newest last, each with the time left. */
  bookings({ all = false } = {}) {
    return this._book.list.filter((b) => all || b.state === "active").map((b) => ({ ...b, leftMin: b.state === "active" ? Math.max(0, Math.round((b.until - this.t) / 60)) : 0, untilClock: fmtHM(b.until) }));
  },
  /** Is this equipment id (vehicle / consist / set / track) reserved by the user? */
  isReserved(id) { return this._book.list.some((b) => b.state === "active" && b.ids.includes(id)); },

  /**
   * Reserve equipment.  { kind: "vehicle"|"consist"|"train"|"track", id, hours?, purpose?, note? }
   * Vehicles and consists are excluded from autonomous assignment; a train (a running set) is excluded from re-use after its working; a track is
   * excluded from autonomous track choice (assembly, stabling, yard visits).
   */
  reserve({ kind, id, hours = BOOKING_DEFAULT_S / 3600, purpose = "reserved for a custom service", note = "" } = {}) {
    const f = this.nfleet, st = this._book, secs = Math.round(Number(hours) * 3600);
    if (!(secs >= 600 && secs <= BOOKING_MAX_S)) return refuse(`a reservation lasts 10 minutes to ${BOOKING_MAX_S / 3600} hours; choose a window in that range so nothing stays blocked indefinitely`);
    if (st.list.filter((b) => b.state === "active").length >= BOOKING_LIMIT) return refuse(`at most ${BOOKING_LIMIT} reservations can be active; release one first`);
    if (this.isReserved(id)) return refuse(`${id} is already reserved; release that reservation first`);
    const b = { id: `RSV${++st.seq}`, kind, ref: id, ids: [], label: "", where: null, purpose, note, created: this.t, until: this.t + secs, state: "active", owner: "user", service: null };
    if (kind === "vehicle") {
      const v = f.vehicles.get(id); if (!v) return refuse(`no such vehicle ${id}`);
      if (v.consist) return refuse(`${id} is coupled into ${v.consist}; reserve the whole consist instead`);
      if (v.condition !== "serviceable") return refuse(`${id} is not serviceable (${v.condition})`);
      if (v.loc?.kind !== "node") return refuse(`${id} is not standing at a facility`);
      const guard = this._bookGuard(v.loc.node, [v]); if (guard) return refuse(guard);
      b.ids = [id]; b.where = v.loc.node; b.label = `${v.kind === "loco" ? "Locomotive" : v.kind === "cab" ? "Cab car" : "Coach"} ${id}`;
    } else if (kind === "consist") {
      const c = f.consists.get(id); if (!c) return refuse(`no such consist ${id}`);
      if (c.trainId && this.trains.get(c.trainId)?.phase !== "gone") return refuse(`${id} is working as train ${this.trains.get(c.trainId)?.label}; reserve the train instead`);
      if (c.loc?.kind !== "node") return refuse(`${id} is not standing at a facility`);
      if (c.vehicles.some((v) => f.vehicles.get(v)?.condition !== "serviceable")) return refuse(`${id} contains equipment that is not serviceable`);
      b.ids = [id, ...c.vehicles]; b.where = c.loc.node; b.label = `Consist ${id} (${c.vehicles.length} vehicles)`;
    } else if (kind === "train") {
      const tr = this.trains.get(id); if (!tr || tr.phase === "gone") return refuse(`no such train ${id}`);
      b.ids = [id, ...(tr.consistId ? [tr.consistId] : [])]; b.where = this._cpOfTrain?.(tr) ?? null; b.label = `Train ${tr.label}`;
    } else if (kind === "track") {
      const yard = this._yardOfTrack(id); if (!yard) return refuse(`${id} is not a yard track`);
      const t = yard.tracks.find((x) => x.id === id); if (t.role !== "stabling") return refuse(`${trackNo(id)} is a running / lead track and cannot be reserved`);
      const free = yard.tracks.filter((x) => x.role === "stabling" && !this._yardBlocked(x.id, null) && !this._bookedTracks.has(x.id));
      if (!free.some((x) => x.id === id)) return refuse(`track ${trackNo(id)} is occupied; reserve a free track`);
      if (free.length <= 1) return refuse(`${yard.name} would have no free stabling track left for autonomous services`);
      b.ids = [id]; b.where = yard.id; b.label = `${yardName(yard.id)} track ${trackNo(id)}`;
    } else return refuse(`cannot reserve a "${kind}" yet (vehicle, consist, train or yard track)`);
    st.list.push(b); this._applyBooking(b);
    this.emit("reservation_made", { id: b.id, kind, ref: id });
    this.comms.say("control", "Fleet control", `${b.label} is reserved until ${fmtHM(b.until)} (${purpose}). Autonomous assignment will not use it until released or expired.`);
    return { ok: true, booking: b, note: `until ${fmtHM(b.until)}` };
  },
  _applyBooking(b) {
    const hold = (this._mobHold ??= new Set());
    for (const x of b.ids) { if (b.kind === "track") this._bookedTracks.add(x); else hold.add(x); }
  },
  /** A yard may keep a reservation only if autonomous services still have enough: never more than half of its loose locomotives / cab cars / coaches. */
  _bookGuard(yardId, vehicles) {
    const f = this.nfleet, loose = [...f.vehicles.values()].filter((v) => !v.consist && v.loc?.kind === "node" && v.loc.node === yardId && v.condition === "serviceable");
    for (const kind of ["loco", "cab", "coach"]) {
      const total = loose.filter((v) => v.kind === kind).length, held = loose.filter((v) => v.kind === kind && this.isReserved(v.id)).length + vehicles.filter((v) => v.kind === kind).length;
      if (total > 0 && held > Math.max(1, Math.floor(total / 2))) return `reserving that would hold ${held} of the ${total} ${kind === "loco" ? "locomotives" : kind === "cab" ? "cab cars" : "coaches"} at ${yardName(yardId)}; autonomous services must keep at least half`;
    }
    return null;
  },
  _yardOfTrack(trackId) { for (const y of Object.values(this.D.yardGraph?.yards ?? {})) if (y.tracks.some((t) => t.id === trackId)) return this.yardRec(y.id); return null; },

  /** Release a reservation: the equipment returns to autonomous fleet management at once. */
  releaseBooking(id, why = "released by you") {
    const b = this._book.list.find((x) => x.id === id || x.ref === id && x.state === "active"); if (!b || b.state !== "active") return refuse("no such active reservation");
    this._endBooking(b, "released", why); return { ok: true, booking: b, note: "returned to autonomous fleet management" };
  },
  _endBooking(b, state, why) {
    b.state = state; b.endedAt = this.t; b.endNote = why;
    for (const x of b.ids) { if (b.kind === "track") this._bookedTracks.delete(x); else if (!this._book.list.some((o) => o !== b && o.state === "active" && o.ids.includes(x))) this._mobHold?.delete(x); }
    this.emit(state === "expired" ? "reservation_expired" : "reservation_released", { id: b.id });
    this.comms.say("control", "Fleet control", `${b.label}: reservation ${state === "expired" ? "expired" : "released"}; back with autonomous fleet management.`);
  },
  /** Called every second from the dispatch tick. */
  _bookTick() {
    const st = this._bookState; if (!st?.list.length) return;
    for (const b of st.list) {
      if (b.state !== "active") continue;
      if (this.t >= b.until) { this._endBooking(b, "expired", "window ended"); continue; }
      this._applyBooking(b);                                                                  // other planners release their own holds; ours stay
      if (b.kind === "consist" && !this.nfleet.consists.has(b.ref)) this._endBooking(b, "released", "the consist no longer exists");
    }
    if (st.list.length > 80) st.list = st.list.filter((b) => b.state === "active").concat(st.list.filter((b) => b.state !== "active").slice(-30));
  },

  /** What the reservations cost autonomous service: per yard, the consists that could be assembled with and without them, and the plain-language consequence. */
  bookingImpact() {
    const f = this.nfleet, rows = [], GO = 9;
    const per = {};
    for (const b of this._book.list.filter((x) => x.state === "active" && x.where && x.kind !== "track")) (per[b.where] ??= []).push(b);
    for (const [yardId, list] of Object.entries(per)) {
      const loose = [...f.vehicles.values()].filter((v) => !v.consist && v.stock === "go" && v.loc?.kind === "node" && v.loc.node === yardId && v.condition === "serviceable");
      const cnt = (pred) => { const n = { loco: 0, coach: 0, cab: 0 }; for (const v of loose.filter(pred)) n[v.kind]++; return Math.min(n.loco, n.cab, Math.floor(n.coach / GO)); };
      const without = cnt(() => true), withR = cnt((v) => !this.isReserved(v.id));
      const name = this.yardRec(yardId)?.name ?? yardId, held = list.map((b) => b.label);
      rows.push({ where: yardId, name, held, assemblable: withR, assemblableWithout: without, text: loose.length ? `${name}: ${held.join(", ")} reserved. Autonomous services can assemble ${withR} GO consist${withR === 1 ? "" : "s"} there (${without} without the reservation).` : `${name}: ${held.join(", ")} reserved.` });
    }
    for (const b of this._book.list.filter((x) => x.state === "active" && x.kind === "track")) rows.push({ where: b.where, name: yardName(b.where), held: [b.label], text: `${b.label} is reserved; autonomous services will use the other stabling tracks.` });
    for (const b of this._book.list.filter((x) => x.state === "active" && x.kind === "train")) rows.push({ where: b.where, name: b.label, held: [b.label], text: `${b.label} will not be re-used by autonomous planning after its current working.` });
    const late = (this.unserved ?? []).filter((u) => /reserved/i.test(u.reason ?? "")).map((u) => u.reason);
    return { rows, unservedBecauseReserved: late, active: this.bookings().length };
  },
};

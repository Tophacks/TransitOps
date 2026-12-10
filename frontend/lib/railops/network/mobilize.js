// Dynamic fleet allocation: a frequency change becomes physical rolling-stock movements.
//
// When a service plan leaves departures without a set (lineOps.applyLines -> `unserved`), `mobilize` looks for REAL stock that can work them,
// in this order: a set of the right service that has nothing left to do (idle at a platform, or stored on a yard track), a VIA trainset the
// fleet registry has stored in a yard connected to the graph, a GO consist assembled from the loose locomotive / coach / cab-car pool of
// such a yard. The chosen set gets a prelude of non-revenue moves (yard release -> positioning to the departure station if the yard is
// elsewhere) and then the departures. A new set is a new simulation Train standing on a free stabling track of the yard the registry says its
// vehicles are in: stock is never invented, duplicated or moved without a train movement, and every movement goes through the interlocking.
//
// When a plan needs fewer sets, `retireSurplus` lets each set that has no revenue work left finish what it is doing and sends it to storage:
// a yard of its service at its last stop, a positioning move to the nearest one, or a siding of the same place if that is all there is.
//
// Times are ASSUMED planning values (not VIA / Metrolinx procedures): GO consist assembly (coupling, brake test) 20 min, preparation 15 min,
// yard to platform 25 min.
import { yardTrip, stopByCp } from "./services.js";
import { deadhead } from "./control.js";
import { fmtHM } from "./lines.js";
import { PREP_S, TRAVEL_BACK_S } from "./yardops.js";

export const ASSEMBLY_S = 1200, TURN_S = 25 * 60, READY_BEFORE_S = 300;
const GO_COACHES = 9;
const ASSEMBLY_LATE_GRACE_S = 0;
const revenue = (t) => !t.kind || t.kind === "service";
const svcOf = (x) => x?.service ?? "via";
const up = (t) => Math.ceil(t / 60) * 60;

/** Longest positioning move worth making just to store a set (s): beyond it the set stays at its last stop (on a siding if there is one). */
export const MAX_STORE_POSITIONING_S = 2 * 3600;

export const mobilizeOps = {
  /** GO consist assembly time at a yard: physical (shunting over the ladder, from the real track lengths) where a shunter is assigned, else the planning value. */
  _assemblySeconds(yardId, { selecting = false } = {}) { const a = this._shunting ? this.assembly : null; if (!a?.shunted(yardId)) return ASSEMBLY_S;
    const ahead = (this._mobQueue ?? []).filter((q) => q.s.kind === "assemble" && q.s.yard === yardId).length + (selecting ? (this._asmBatch?.[yardId] ?? 0) : 0);       // one shunter crew builds one consist at a time (selecting: also those booked earlier in this batch)
    return Math.max(ASSEMBLY_S, a.estimateAssembly(yardId)) * (1 + ahead); },
  /** Index in its set's roster of the trip a train does next, and where it will be when it starts it. A current trip withdrawn by a plan change
   *  is no longer in the roster: the next one then sits at the train's own index. */
  _nextSlot(tr) {
    const set = tr.set, p = set.trips.indexOf(tr.trip);
    if (p >= 0) return { idx: p + 1, at: tr.trip.dest, busyUntil: tr.trip.state === "complete" ? this.t : (tr.trip.arr ?? this.t) };
    return { idx: Math.min(tr.tripIdx ?? 0, set.trips.length), at: this._cpOfTrain(tr) ?? tr.stopCp ?? set.at, busyUntil: this.t };
  },
  /** The control point a train physically stands at (station / loop / yard's control point), or null between control points. */
  _cpOfTrain(tr) {
    let st; try { [, st] = this._frontEdge(tr); } catch { return null; }
    const E = this.net.edges[st?.[0]]; if (!E) return null;
    if (E.line === "yard") return this._yardCpOf(E);
    if (E.cp && this.cps[E.cp]) return E.cp;
    if (st[0].startsWith("OTT.")) return "OTT";
    return null;
  },
  _wake(tr, idx) {
    const nx = tr.set.trips[idx]; if (!nx) return false;
    tr.tripIdx = idx; tr.parked = false; this._beginTrip(tr, nx); tr.plan = this._planFor(nx, "service"); tr.waitUntil = nx.kind === "yard" ? nx.dep : nx.dep - READY_BEFORE_S; tr.stage = "line_idle"; tr.want = null; tr.goal = null; tr.nextTry = 0; return true;
  },
  /** Yards attached to the graph that hold stock of `service` (GO yards "go.*", VIA "via.*"), with a route from a stabling track to a platform. */
  _mobYards(service) {
    const out = [];
    for (const y of Object.values(this.D.yardGraph?.yards ?? {})) {
      if (!y.id.startsWith(service === "go" ? "go." : "via.")) continue;
      if (!y.tracks.some((t) => t.role === "stabling")) continue;
      if (!this._yardReach(y.id).size) continue;
      out.push(y);
    }
    return out;
  },
  _freeStabling(y, reserved) { return y.tracks.filter((t) => t.role === "stabling" && !reserved.has(t.id) && !this._yardBlocked(t.id, null)); },
  /** What `service` stock could be put to work now, with where it is and when it could be at a platform of its own control point. */
  _mobSources(service, reserved) {
    const f = this.nfleet, now = this.t, out = [], why = [], hold = (this._mobHold ??= new Set());
    // 1. sets with nothing left to do (same Train object: no new stock at all)
    for (const tr of this.trains.values()) {
      if (tr.phase === "gone" || svcOf(tr.set) !== service || reserved.has(tr.id) || hold.has(tr.id) || !tr.set) continue;
      const rest = tr.set.trips.slice(this._nextSlot(tr).idx), busy = rest.some((t) => t.state !== "cancelled" && (revenue(t) || t.kind === "positioning" || (t.kind === "yard" && !t.store)));
      if (busy) continue;
      const stored = tr.stage === "yard_work" && tr.yv?.steps?.[tr.yv.i]?.store;
      if (stored) out.push({ kind: "stored-train", tr, yard: tr.yv.yard, cp: this.yardRec(tr.yv.yard).cp, ready: up(now + PREP_S) + TRAVEL_BACK_S, consist: tr.consistId });
      else if (tr.stage === "line_idle" && (tr.waitUntil === Infinity || rest.every((t) => t.kind === "yard" && t.store)) && tr.stopCp && !tr.moving) out.push({ kind: "idle-train", tr, cp: tr.stopCp, ready: now + READY_BEFORE_S, consist: tr.consistId });
    }
    // 2. stock the registry holds in connected yards
    for (const y of this._mobYards(service)) {
      // the stock is already in this yard: a track is chosen when the set is stood up (just in time), not now
      if (service === "via") {
        const sets = [...f.consists.values()].filter((c) => c.stock === "via" && c.loc?.kind === "node" && c.loc.node === y.id && !c.trainId && !reserved.has(c.id) && !hold.has(c.id) && c.vehicles.every((v) => f.vehicles.get(v).condition === "serviceable"));
        if (!sets.length) continue;
        out.push({ kind: "stored-consist", yard: y.id, cp: y.cp, consist: sets[0].id, ready: up(now + PREP_S) + TRAVEL_BACK_S });
      } else {
        const pool = [...f.vehicles.values()].filter((v) => !v.consist && v.stock === "go" && v.loc?.kind === "node" && v.loc.node === y.id && v.condition === "serviceable" && !reserved.has(v.id) && !hold.has(v.id));
        const n = { loco: 0, coach: 0, cab: 0 }; for (const v of pool) n[v.kind]++;
        if (!n.loco || !n.cab || n.coach < GO_COACHES) { const kept = [...f.vehicles.values()].filter((v) => !v.consist && v.stock === "go" && v.loc?.node === y.id && this.isReserved?.(v.id)).length; if (kept) why.push(`${y.name}: ${kept} vehicle${kept === 1 ? "" : "s"} reserved by the controller`); if (pool.length) why.push(`${y.name}: incomplete consist (${n.loco} locomotives, ${n.coach} coaches, ${n.cab} cab cars)`); continue; }
        out.push({ kind: "assemble", yard: y.id, cp: y.cp, ready: up(now + this._assemblySeconds(y.id, { selecting: true }) + PREP_S) + TRAVEL_BACK_S });
      }
    }
    return { sources: out, why };
  },
  /** Run time of a positioning move between two control points (0 when the same place), or null when there is no such move. */
  _posTime(fromCp, toCp, service) {
    if (fromCp === toCp) return 0; const d = deadhead("probe", fromCp, toCp, 0, service); return d ? d.arr - d.dep : null;
  },
  /**
   * Give unserved departures to real stock. `unserved` = [{ trip, reason }]. Returns { mobilized: [...records], unserved: [{ trip, reason }] }.
   * Departures that share a new set are chained (same rules as the roster: same place, 25 min turnaround, no overlap).
   */
  mobilize(unserved, { dryRun = false } = {}) {
    const now = this.t, reserved = new Set(), made = [], left = [];
    this._asmBatch = {};
    this.mobilizations ??= [];
    const bySvc = { via: [], go: [] }; for (const u of unserved) (bySvc[svcOf(u.trip)] ??= []).push(u);
    for (const [service, list] of Object.entries(bySvc)) {
      const sets = [];                                                          // sets mobilized in this call: { at, free, rec }
      for (const u of [...list].sort((a, b) => a.trip.dep - b.trip.dep)) {
        const trip = u.trip;
        const chain = sets.filter((s) => s.at === trip.origin && s.free <= trip.dep - TURN_S).sort((a, b) => b.free - a.free)[0];
        if (chain) { chain.trips.push(trip); chain.at = trip.dest; chain.free = trip.arr; continue; }
        const { sources, why } = this._mobSources(service, reserved);
        let best = null, late = null;
        for (const s of sources) {
          const pt = this._posTime(s.cp, trip.origin, service); if (pt == null) { why.push(`no positioning move from ${s.cp} to ${trip.origin}`); continue; }
          const at = s.ready + (pt ? READY_BEFORE_S + pt : 0);
          if (at > trip.dep - READY_BEFORE_S) { if (!late || at < late.at) late = { s, at }; continue; }
          const cost = at + (s.kind.endsWith("train") ? -1e5 : 0);                  // use a set that is already out before taking more stock out of storage
          if (!best || cost < best.cost) best = { s, at, cost };
        }
        if (!best) {
          const label = service === "go" ? "GO" : "VIA";
          const reason = late ? `too late to mobilize: the nearest ${label} set (${late.s.consist ?? `a consist assembled at ${this.yardRec(late.s.yard)?.name}`}) could be at ${this.stations[trip.origin]?.name ?? trip.origin} by ${fmtHM(late.at)}; departure ${fmtHM(trip.dep)}`
            : sources.length ? `no ${label} set can reach ${this.stations[trip.origin]?.name ?? trip.origin}` : `no serviceable ${label} stock in a connected yard${why.length ? ` (${[...new Set(why)].slice(0, 3).join("; ")})` : ""}`;
          left.push({ trip, reason }); continue;
        }
        const s = best.s;
        if (s.tr) reserved.add(s.tr.id); if (s.consist) reserved.add(s.consist); if (s.track) reserved.add(s.track);
        if (s.kind === "assemble") {                                                // book the vehicles this consist will take (assembled for real when it is stood up)
          const f = this.nfleet, hold = this._mobHold, pool = [...f.vehicles.values()].filter((v) => !v.consist && v.stock === "go" && v.loc?.kind === "node" && v.loc.node === s.yard && v.condition === "serviceable" && !reserved.has(v.id) && !hold.has(v.id));
          s.vehicles = [pool.find((x) => x.kind === "loco"), ...pool.filter((x) => x.kind === "coach").slice(0, GO_COACHES), pool.find((x) => x.kind === "cab")].map((v) => v.id);
          for (const id of s.vehicles) reserved.add(id); (this._asmBatch ??= {})[s.yard] = (this._asmBatch[s.yard] ?? 0) + 1;
        }
        sets.push({ s, at: trip.dest, free: trip.arr, trips: [trip], firstAt: best.at });
      }
      if (dryRun) { for (const x of sets) made.push({ service, source: x.s.kind, yard: x.s.yard ?? null, trips: x.trips.map((t) => t.id) }); continue; }
      for (const x of sets) { const rec = this._commission(service, x); if (rec.ok) made.push(rec.rec); else for (const t of x.trips) left.push({ trip: t, reason: rec.reason }); }
    }
    if (!dryRun) { this.mobilizations.push(...made); if (made.length) this.emit("fleet_mobilized", { sets: made.map((m) => m.set), trips: made.reduce((a, m) => a + m.trips.length, 0) }); }
    return { mobilized: made, unserved: left };
  },
  /** Physically put a chosen source to work: prelude moves + departures on its set; spawn a Train on a stabling track for stock in storage. */
  _commission(service, x) {
    const s = x.s, now = this.t, first = x.trips[0], uid = `${service === "go" ? "MG" : "MV"}${(this._mobN = (this._mobN ?? 0) + 1)}`, prelude = [];
    const pt = this._posTime(s.cp, first.origin, service) ?? 0, needAt = first.dep - READY_BEFORE_S - (pt ? pt + READY_BEFORE_S : 0);   // at a platform of the yard's control point by then
    const fromYard = s.kind !== "idle-train", earliest = up(now + (s.kind === "assemble" ? this._assemblySeconds(s.yard) : 0) + (fromYard ? PREP_S : 0));
    // just in time: leave the yard (or the siding) as late as the timetable allows, so sets do not crowd the platforms for hours
    const releaseAt = Math.max(earliest, Math.floor((needAt - (fromYard ? TRAVEL_BACK_S : 0)) / 60) * 60);
    if (fromYard) prelude.push(yardTrip(`${uid}.out`, null, { yard: s.yard, cp: s.cp, dep: releaseAt, back: releaseAt + TRAVEL_BACK_S, service, startYard: true }));
    if (s.cp !== first.origin) {
      const t0 = fromYard ? releaseAt + TRAVEL_BACK_S + READY_BEFORE_S : Math.max(now + READY_BEFORE_S, needAt - READY_BEFORE_S), d = deadhead(`${uid}.pos`, s.cp, first.origin, up(t0), service);
      if (!d) return { ok: false, reason: `no positioning move from ${s.cp} to ${first.origin}` };
      prelude.push(d);
    }
    for (const t of x.trips) { t.state = "assigned"; t.mobilization = uid; }
    const hold = (this._mobHold ??= new Set());
    const rec = { id: uid, service, source: s.kind, yard: s.yard ?? null, fromCp: s.cp, consist: s.consist ?? null, created: now, releaseAt: fromYard ? releaseAt : null,
      prepAt: fromYard ? releaseAt - PREP_S : null, assembleAt: s.kind === "assemble" ? releaseAt - PREP_S - this._assemblySeconds(s.yard) : null, platformAt: x.firstAt, firstTrip: first.id, firstDep: first.dep, line: first.lineId ?? null, trips: x.trips.map((t) => t.id), vehicles: s.vehicles ?? null };
    let tr = s.tr ?? null, set;
    if (tr) {                                                                      // a set already out: append to its roster and wake it
      set = tr.set; const slot = this._nextSlot(tr); for (const t of set.trips.slice(slot.idx)) if (t.kind === "yard" && t.store) t.state = "cancelled";
      set.trips = [...set.trips.slice(0, slot.idx), ...set.trips.slice(slot.idx).filter((t) => t.state !== "cancelled"), ...prelude, ...x.trips];
      if (s.kind === "stored-train") { const yv = tr.yv; tr.yv = { yard: yv.yard, steps: [], i: 0, done: true, phase: "out", track: yv.track, log: yv.log ?? [], visitAt: yv.visitAt ?? now }; this.nfleet?.settle(tr.consistId, yv.yard, { track: yv.track, trainId: tr.id, state: "preparing", role: "stabling" }); }
      if (s.kind === "stored-train" || (tr.stage === "line_idle" && !tr.moving)) this._wake(tr, slot.idx);
      rec.train = tr.id; rec.consist = tr.consistId ?? null; rec.stoodUp = now;
    } else {                                                                       // stock in storage: booked now, stood up on a stabling track when its preparation starts
      const ids = this.ros.sets.map((q) => q.id), pre = service === "go" ? "G" : "S"; let n = ids.filter((i) => i.startsWith(pre)).length + 1; while (ids.includes(`${pre}${n}`)) n++;
      set = { id: `${pre}${n}`, service: service === "via" ? undefined : service, home: s.cp, at: x.at, free: x.free, trips: [...prelude, ...x.trips], mobilized: uid };
      this.ros.sets.push(set); rec.train = set.id;
      if (s.consist) hold.add(s.consist); for (const v of s.vehicles ?? []) hold.add(v);
      (this._mobQueue ??= []).push({ rec, set, s, standAt: rec.assembleAt ?? rec.prepAt });
      this._mobTick(true);
    }
    rec.set = set.id; this.trips = this.ros.sets.flatMap((q) => q.trips);
    this.comms.say("control", "Fleet control", `${set.id} (${rec.consist ?? (s.kind === "assemble" ? "GO consist to be assembled" : "set")}) assigned from ${s.yard ? this.yardRec(s.yard).name : this.stations[s.cp]?.name ?? s.cp} to ${first.id} at ${fmtHM(first.dep)}${fromYard ? `; leaves the yard at ${fmtHM(releaseAt)}` : ""}${s.cp !== first.origin ? `, positioning to ${this.stations[first.origin]?.name ?? first.origin}` : ""}.`, { train: set.id });
    return { ok: true, rec };
  },
  /** Stand up queued mobilizations whose time has come: assemble (GO), put the set on a free stabling track of its yard. Called every second. */
  _mobTick(force = false) {
    const q = this._mobQueue; if (!q?.length) return;
    const now = this.t, f = this.nfleet, hold = this._mobHold;
    for (const item of [...q]) {
      const { rec, set, s } = item; if (!force && now < item.standAt) continue; if (now < item.standAt) continue;
      const y = this.yardRec(s.yard);
      if (s.kind === "assemble" && this._shunting && this.assembly.shunted(s.yard)) { this._mobPhysical(item, y); continue; }      // a shunter works there: the consist is built by shunting
      if (s.kind === "booked") { this._mobStandBooked(item, y); continue; }                              // a consist the user built and reserved: stood up where it stands
      const track = this._freeStabling(y, new Set())[0];
      if (!track) {
        if (!rec.waitingTrack) { rec.waitingTrack = now; this.emit("MOBILIZE_WAIT", { set: set.id, yard: s.yard, why: "no free stabling track" }); }
        if (now > rec.releaseAt) this._mobAbandon(item, `${y.name}: no free stabling track to prepare the set on`);
        continue;
      }
      let consist = s.consist;
      if (s.kind === "assemble") {
        consist = `GC-${rec.id}`; for (const v of s.vehicles) hold.delete(v);
        const r = f.assembleFrom ? f.assembleFrom(consist, s.yard, s.vehicles) : f.assemble(consist, s.yard, { coaches: GO_COACHES });
        if (!r.ok) { this._mobAbandon(item, `${y.name}: ${r.reason}`); continue; }
      } else hold.delete(consist);
      const tr = this._spawnOnStabling(set, set.trips[0], track);
      if (!tr) { if (s.kind === "assemble") f.dissolve(consist); this._mobAbandon(item, `${y.name}: could not stand the set on ${track.id}`); continue; }
      tr.consistId = consist; f.settle(consist, s.yard, { track: track.id, trainId: tr.id, state: s.kind === "assemble" ? "assembling" : "preparing", role: "stabling" });
      rec.consist = consist; rec.stoodUp = now; rec.track = track.id; q.splice(q.indexOf(item), 1);
      this.emit("fleet_stood_up", { set: set.id, consist, yard: s.yard, track: track.id });
    }
  },
  /** Physical assembly of a booked GO consist: the planner builds it on a build track with the yard's shunter; the set stands up when it is whole. */
  _mobPhysical(item, y) {
    const { rec, set, s } = item, pl = this.assembly, f = this.nfleet, trip = set.trips[0], hold = this._mobHold;
    if (!item.job) {
      try { item.job = pl.requestAssembly({ yard: s.yard, coaches: GO_COACHES, readyBy: rec.releaseAt - PREP_S, id: `GC-${rec.id}`, vehicles: s.vehicles }); rec.assembly = item.job.id; rec.physical = true; }
      catch (e) { this._mobAbandon(item, `${y.name}: ${e.message}`); }
      return;
    }
    const job = item.job;
    if (job.state === "failed" || job.state === "cancelled") return this._mobAbandon(item, `${y.name}: assembly ${job.state}: ${job.reasons.join("; ")}`);
    if (job.state !== "done") { if (this.t > (trip.dep ?? Infinity)) { pl.cancel(job, "the departure it was for has passed"); this._mobAbandon(item, `${y.name}: consist not assembled before ${trip.id} was due`); } return; }
    const consist = job.rakes.loco, where = this.shunting._cutOf(consist), track = where?.track.id;
    if (!where) return this._mobAbandon(item, `${y.name}: assembled consist is not on a track`);
    if ([...this.trains.values()].some((o) => o.phase !== "gone" && o.coverage().has(track))) return;      // wait for the track to be free of line trains
    const tr = this._spawnOnStabling(set, trip, { id: track }, { s0: where.cut.s0 });
    if (!tr) return this._mobAbandon(item, `${y.name}: could not stand the set on ${track}`);
    where.track.cuts.splice(where.track.cuts.indexOf(where.cut), 1); this.shunting._relayout(where.track);   // the Train owns it now: one owner at a time
    tr.consistId = consist; f.settle(consist, s.yard, { track, trainId: tr.id, state: "assembling", role: "stabling" });
    rec.consist = consist; rec.stoodUp = this.t; rec.track = track; hold.delete(consist); this._mobQueue.splice(this._mobQueue.indexOf(item), 1);
    this.emit("fleet_stood_up", { set: set.id, consist, yard: s.yard, track, physical: true });
  },
  /** A booked mobilization that cannot be stood up: its departures go back to `unserved` with the reason; the booked stock is released. */
  _mobAbandon(item, reason) {
    const { rec, set, s } = item, q = this._mobQueue; q.splice(q.indexOf(item), 1);
    if (s.consist) this._mobHold.delete(s.consist); for (const v of s.vehicles ?? []) this._mobHold.delete(v);
    for (const t of set.trips) { t.state = "cancelled"; if (rec.trips.includes(t.id)) (this.unserved ??= []).push({ trip: t, reason }); }
    this.ros.sets.splice(this.ros.sets.indexOf(set), 1); rec.abandoned = reason; this.trips = this.ros.sets.flatMap((x) => x.trips);
    this.emit("MOBILIZE_FAIL", { set: set.id, reason });
  },
  /** A Train for set `set` standing on yard track `track` (nose to the dead end), waiting for its release `trip`. */
  _spawnOnStabling(set, trip, track, { s0 = 8 } = {}) {
    const E = this.net.edges[track.id]; if (!E) return null;
    const tr = this.makeTrain({ id: set.id, label: trip.id, steps: [[track.id, 1]], s: E.length - s0, facing: 1, stock: set.service === "go" ? "go" : "via" });
    tr.ma = tr.s; tr.phase = "standing"; tr.stage = "line_idle"; tr.sim.setBrake(1); tr.line = true; tr.set = set; tr.tripIdx = 0; tr.pax = 0;
    this._beginTrip(tr, trip); tr.waitUntil = trip.dep; tr.yv = { yard: trip.yard, steps: [], i: 0, done: true, phase: "out", track: track.id, log: [], visitAt: this.t };
    this.emit("spawn", { train: tr.id, cp: trip.yard, mobilized: true }); return tr;
  },
  /** Where a set with nothing left to do should go: a connected yard of its service (same place first, else the nearest), or null (stay / siding). */
  _storageFor(service, cp) {
    const ys = this._mobYards(service), room = ys.filter((y) => y.tracks.some((t) => t.role === "stabling" && !this._yardBlocked(t.id, null)));
    const here = room.find((y) => y.cp === cp); if (here) return here;
    const info = this.cps[cp]; if (info?.tracks && info.platformTracks && info.tracks.length > info.platformTracks.length) return null;   // sidings of its own: stays (parks) there
    const near = room.map((y) => ({ y, s: this._posTime(cp, y.cp, service) })).filter((o) => o.s != null && o.s <= MAX_STORE_POSITIONING_S).sort((a, b) => a.s - b.s)[0];
    return near?.y ?? null;
  },
  /**
   * After a plan change: every set's remaining roster is made consistent (a non-revenue move that no longer starts where the set will be is
   * removed), and a set left without revenue work is sent to storage after what it is doing now. Nothing is removed from the network.
   */
  retireSurplus() {
    const out = [];
    for (const set of this.ros.sets) {
      const tr = [...this.trains.values()].find((t) => t.set === set && t.phase !== "gone"); if (!tr) continue;
      const slot = this._nextSlot(tr), head = set.trips.slice(0, slot.idx), rest = [];
      let at = slot.at;
      for (const t of set.trips.slice(slot.idx)) {
        if (t.state === "cancelled") continue;
        if (!revenue(t) && t.origin !== at) { t.state = "cancelled"; continue; }           // orphaned yard / positioning move
        rest.push(t); at = t.dest;
      }
      set.trips = [...head, ...rest];
      const idleNow = tr.stage === "line_idle" && tr.waitUntil === Infinity && !tr.moving;
      if (rest.some(revenue) || rest.some((t) => t.kind === "yard" && t.store)) { if (idleNow && rest.length) this._wake(tr, slot.idx); continue; }
      if (tr.stage === "yard_work" && tr.yv?.steps?.[tr.yv.i]?.store) continue;          // already stored
      if (set.trips.some((t) => t.mobilization && !["complete", "cancelled"].includes(t.state))) continue;
      const service = svcOf(set), y = this._storageFor(service, at), lastArr = Math.max(this.t, rest.at(-1)?.arr ?? slot.busyUntil), add = [];
      if (!y) continue;                                                               // nothing reachable: it stands at its last stop (parks on a siding if there is one)
      const uid = `R${(this._retN = (this._retN ?? 0) + 1)}`;
      let t0 = up(lastArr + 600), cp = at;
      if (y.cp !== at) { const d = deadhead(`${uid}.pos`, at, y.cp, t0, service); if (!d) continue; add.push(d); t0 = up(d.arr + 600); cp = y.cp; }
      add.push(yardTrip(`${uid}.store`, null, { yard: y.id, cp, dep: t0, back: t0 + 2400, service, store: true }));
      set.trips.push(...add); out.push({ set: set.id, train: tr.id, yard: y.id, via: add.map((q) => q.id) });
      if (idleNow) this._wake(tr, slot.idx);
    }
    if (out.length) { this.trips = this.ros.sets.flatMap((q) => q.trips); this.emit("fleet_retired", { sets: out.map((o) => o.set) }); }
    return out;
  },
  /** Stage of a mobilization, from where its set physically is. */
  mobilizationStage(m) {
    if (m.abandoned) return "abandoned";
    const tr = this.trains.get(m.train); if (!tr) return m.stoodUp ? "ended" : (m.assembleAt != null ? "booked: consist to be assembled" : "booked: stock in yard"); if (tr.phase === "gone") return "ended";
    const trip = tr.trip, firstIdx = tr.set.trips.findIndex((t) => t.id === m.firstTrip);
    if (tr.tripIdx > firstIdx || (tr.tripIdx === firstIdx && trip?.state === "running")) return "in service";
    if (tr.tripIdx === firstIdx) return "ready at platform";
    if (trip?.kind === "positioning") return "positioning";
    if (trip?.kind === "yard") { if (m.assembleAt != null && this.t < m.prepAt) return "assembling"; if (tr.stage === "line_idle" && this.t < (m.releaseAt ?? 0)) return "preparing"; return "leaving yard"; }
    return "assigned";
  },
  /** Fleet picture for the panels: required, assigned, reserves, mobilizations in progress, next departures, unserved with reasons. */
  fleetStatus({ analysis = null, next = 8 } = {}) {
    const f = this.nfleet, now = this.t, out = { services: {}, mobilizations: [], departures: [], unserved: [] };
    for (const service of ["via", "go"]) {
      const sets = this.ros.sets.filter((s) => svcOf(s) === service);
      const working = sets.filter((s) => s.trips.some((t) => revenue(t) && t.dep >= now - 3600 && !["complete", "cancelled"].includes(t.state)));
      const yards = this._mobYards(service);
      let reserves;
      if (service === "via") reserves = [...f.consists.values()].filter((c) => c.stock === "via" && !c.trainId && c.loc?.kind === "node" && yards.some((y) => y.id === c.loc.node)).length;
      else { reserves = 0; for (const y of yards) { const n = { loco: 0, coach: 0, cab: 0 }; for (const v of f.vehicles.values()) if (!v.consist && v.stock === "go" && v.loc?.node === y.id && v.condition === "serviceable") n[v.kind]++; reserves += Math.min(n.loco, n.cab, Math.floor(n.coach / GO_COACHES)); } }
      const idle = [...this.trains.values()].filter((t) => t.phase !== "gone" && svcOf(t.set) === service && !t.set?.trips.slice((t.tripIdx ?? 0) + 1).some(revenue)).length;
      out.services[service] = { required: analysis?.services?.[service]?.setsNeeded ?? null, assigned: working.length, idleSets: idle, reservesInConnectedYards: reserves, reserveUnit: service === "via" ? "stored trainsets" : `assemblable consists (1 loco + ${GO_COACHES} coaches + cab)` };
    }
    out.mobilizations = (this.mobilizations ?? []).map((m) => ({ ...m, stage: this.mobilizationStage(m), firstDep: fmtHM(m.firstDep), releaseAt: m.releaseAt != null ? fmtHM(m.releaseAt) : null, assembleAt: m.assembleAt != null ? fmtHM(m.assembleAt) : null, platformAt: fmtHM(m.platformAt) }));
    out.departures = this.ros.sets.flatMap((s) => s.trips.filter((t) => revenue(t) && t.dep >= now && t.state !== "cancelled").map((t) => ({ trip: t.id, line: t.lineId ?? null, dep: t.dep, set: s.id, mobilized: !!t.mobilization }))).sort((a, b) => a.dep - b.dep).slice(0, next).map((d) => ({ ...d, dep: fmtHM(d.dep) }));
    out.unserved = (this.unserved ?? []).map((u) => ({ trip: u.trip.id, line: u.trip.lineId ?? null, dep: fmtHM(u.trip.dep), reason: u.reason, missed: u.trip.dep <= now }));
    return out;
  },
};

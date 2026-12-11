// Operational commands for the interface: the one place where "reposition / change line / turn around / hold / resume / maintenance / return to
// storage / shunting request" are validated, previewed, scheduled for a chosen time and tracked until done. Every command is carried out by the SAME
// operations the control-room panels already use (controlOps, lineOps, shunting, assembly): this module only orders, times and reports them, it never
// moves a train or a vehicle itself and never restarts anything. A refusal always carries its reason.
//
// Scheduling. `when` = { mode: "now" } | { mode: "in", minutes } | { mode: "at", clock: "HH:MM" }. Commands wait in `world.ops.queue` and are
// executed from the dispatch tick once the simulated clock reaches them. A command that cannot run yet because of the train's state (a turnaround
// while the train is moving) is retried until it succeeds or its window (30 simulated minutes) closes; one that is refused for a structural reason fails
// at once, with the reason, instead of silently waiting.
import { deadhead } from "./control.js";
import { cpName, serviceLabel, yardName } from "./labels.js";
import { fmtHM, parseHM } from "./lines.js";

export const COMMANDS = {
  hold: { name: "Hold", movement: false, retry: false },
  resume: { name: "Resume", movement: false, retry: false },
  turnaround: { name: "Turn around", movement: false, retry: true },
  reposition: { name: "Reposition", movement: true, retry: false },
  changeLine: { name: "Change line", movement: true, retry: false },
  maintenance: { name: "Send to maintenance", movement: true, retry: false },
  storage: { name: "Return to storage", movement: true, retry: false },
  shunting: { name: "Shunting request", movement: true, retry: true },
};
const WINDOW_S = 30 * 60, SERVICE_LIGHT_S = 3 * 3600 + 900, SERVICE_HEAVY_S = 3 * 3600 + 900 + 14400;
const trackNo = (id) => (String(id).match(/T\d+/) ?? [String(id).split(".").at(-1)])[0];
const refuse = (reason) => ({ ok: false, reason });
const live = (w, id) => { const tr = w.trains.get(id); return tr && tr.phase !== "gone" ? tr : null; };

export const opsOps = {
  get ops() { return (this._ops ??= { seq: 0, queue: [] }); },

  /** Time a `when` selects, in world seconds (never in the past: a clock time already gone today means tomorrow). */
  _whenToT(when = { mode: "now" }) {
    if (when.mode === "in") { const m = Number(when.minutes); if (!(m >= 0 && m <= 24 * 60)) return refuse("choose 0 to 1440 minutes"); return { ok: true, at: this.t + m * 60 }; }
    if (when.mode === "at") {
      if (!/^\d{1,2}:\d{2}$/.test(String(when.clock ?? ""))) return refuse("enter a time as HH:MM");
      let at = parseHM(when.clock); while (at < this.t) at += 86400; return { ok: true, at };
    }
    return { ok: true, at: this.t };
  },

  /** What a train would do for a reposition command, without doing it. */
  _planReposition(tr, toCp) {
    const set = tr.set, cur = tr.trip; if (!set || !cur) return refuse(`${tr.label} has no working to leave`);
    const service = set.service ?? "via";
    const idleBefore = (tr.stage === "line_idle" || tr.stage === "stabled") && cur.state === "assigned", idx = idleBefore ? tr.tripIdx : tr.tripIdx + 1;
    const fromCp = idleBefore ? (set.at ?? cur.origin) : cur.dest;
    if (fromCp === toCp) return refuse(`${tr.label} will already be at ${cpName(toCp)}`);
    const t0 = Math.max(this.t + 900, idleBefore ? this.t + 900 : (cur.arr ?? this.t) + 900), uid = `${Math.round(this.t)}.${tr.id}`;
    const p = deadhead(`P${uid}`, fromCp, toCp, t0, service); if (!p) return refuse(`no route from ${cpName(fromCp)} to ${cpName(toCp)}`);
    const ins = [p], next = set.trips[idx];
    if (next && next.origin !== toCp) { const r = deadhead(`R${uid}`, toCp, next.origin, p.arr + 300, service); if (!r) return refuse(`no route back to ${cpName(next.origin)} for ${serviceLabel(next, { train: tr }).primary}`); ins.push(r); }
    const free = ins.at(-1).arr + 300;
    if (next && next.dep < free) return refuse(`${serviceLabel(next, { train: tr }).primary} (${fmtHM(next.dep)}) would be late: the move takes until ${fmtHM(free)}`);
    return { ok: true, idx, ins, idleBefore, fromCp };
  },

  /** Movement-plan preview: the legs a command would create, with scheduled clock times, or the reason it cannot be done. Changes nothing. */
  previewCommand(trainId, cmd, args = {}) {
    const tr = live(this, trainId); if (!tr) return refuse("no such train");
    if (!COMMANDS[cmd]) return refuse(`unknown command ${cmd}`);
    const label = serviceLabel(tr.trip, { train: tr, trips: this.trips }).primary, steps = [];
    switch (cmd) {
      case "hold": steps.push({ text: `Hold ${label} at ${this.placeNameAt?.(this._frontEdge(tr)[1]?.[0]) ?? "its position"}; it will not leave until resumed.` }); break;
      case "resume": if (!tr.holdDep) return refuse(`${label} is not held`); steps.push({ text: `Release the hold; ${label} departs when its route and authority are clear.` }); break;
      case "turnaround": {
        if (tr.moving) steps.push({ text: `${label} is moving: the turnaround will run when it next stands (within 30 min).` });
        steps.push({ text: `Change ends at ${cpName(tr.stopCp ?? tr.trip?.dest)} (about 3 min).` }); break;
      }
      case "reposition": {
        if (!args.cp) return refuse("choose a station to reposition to");
        const p = this._planReposition(tr, args.cp); if (!p.ok) return p;
        steps.push({ text: `Leave ${cpName(p.fromCp)} after ${p.idleBefore ? "now" : "its current working"}`, at: p.ins[0].dep });
        for (const x of p.ins) steps.push({ text: `${serviceLabel(x, { train: tr }).primary} (${cpName(x.origin)} → ${cpName(x.dest)})`, at: x.dep, arrive: x.arr });
        break;
      }
      case "changeLine": {
        const u = this._unservedOfLine?.(args.lineId, tr) ?? null;
        if (!args.lineId) return refuse("choose a line");
        if (!u) return refuse(`no departure of that line is waiting for a train that ${label} could take`);
        steps.push({ text: `Take ${serviceLabel(u.trip, { train: tr, trips: this.trips }).primary} departing ${fmtHM(u.trip.dep)} from ${cpName(u.trip.origin)}`, at: u.trip.dep });
        break;
      }
      case "maintenance": case "storage": {
        const y = cmd === "storage" ? this._storageFor(tr.set?.service ?? "via", this._cpOfTrain(tr) ?? tr.trip?.dest) : this.yardRec(args.yard);
        if (!y) return refuse(cmd === "storage" ? "no reachable storage yard with a free track" : `unknown facility ${args.yard}`);
        const set = tr.set, cur = tr.trip; if (!set || !cur) return refuse(`${label} has no working to leave`);
        const fromCp = (tr.stage === "line_idle" || tr.stage === "stabled") && cur.state === "assigned" ? (set.at ?? cur.origin) : cur.dest, t0 = Math.max(this.t + 900, (cur.arr ?? this.t) + 900);
        let t = t0; if (fromCp !== y.cp) { const p = deadhead("probe", fromCp, y.cp, t, set.service ?? "via"); if (!p) return refuse(`no route from ${cpName(fromCp)} to ${cpName(y.cp)}`); steps.push({ text: `Positioning to ${cpName(y.cp)}`, at: p.dep, arrive: p.arr }); t = p.arr + 300; }
        const work = cmd === "storage" ? 2400 : args.heavy ? SERVICE_HEAVY_S : SERVICE_LIGHT_S;
        steps.push({ text: cmd === "storage" ? `Stable in ${yardName(y.id)}` : `${args.heavy ? "Heavy maintenance" : "Fuel, wash and inspection"} — ${yardName(y.id)}`, at: t, arrive: t + work });
        break;
      }
      case "shunting": {
        const yv = tr.yv; if (!yv?.track) return refuse(`${label} is not standing on a yard track`);
        steps.push({ text: `Hand ${label} (${tr.consistId}) over to the yard shunter on track ${trackNo(yv.track)}. It stays where it is and becomes a cut you can move, split or assemble.` }); break;
      }
    }
    return { ok: true, title: COMMANDS[cmd].name, steps: steps.map((s) => ({ ...s, clock: s.at != null ? fmtHM(s.at) : null, arriveClock: s.arrive != null ? fmtHM(s.arrive) : null })) };
  },

  /** The earliest unserved departure of `lineId` that this train's set could take (same service). */
  _unservedOfLine(lineId, tr) {
    const svc = tr.set?.service ?? "via", list = (this.unserved ?? []).filter((u) => u.trip.lineId === lineId && (u.trip.service ?? "via") === svc).sort((a, b) => a.trip.dep - b.trip.dep);
    return list[0] ?? null;
  },

  /** Queue a command for `when`. The command is previewed now so an impossible one is refused at once with its reason. */
  scheduleCommand(trainId, cmd, args = {}, when = { mode: "now" }) {
    const pv = this.previewCommand(trainId, cmd, args); if (!pv.ok) return pv;
    const t = this._whenToT(when); if (!t.ok) return t;
    const tr = live(this, trainId), q = this.ops;
    if (q.queue.filter((e) => e.state === "pending").length >= 200) return refuse("too many scheduled commands");
    const e = { id: `CMD${++q.seq}`, train: trainId, trainLabel: serviceLabel(tr.trip, { train: tr, trips: this.trips }).primary, cmd, args: { ...args }, at: t.at, created: this.t, state: "pending", expires: t.at + (COMMANDS[cmd].retry ? WINDOW_S : 60), trips: [], note: "", steps: pv.steps };
    q.queue.push(e); this.emit("command_scheduled", { id: e.id, train: trainId, cmd, at: e.at });
    if (e.at <= this.t) this._runCommand(e);
    return { ok: true, id: e.id, entry: e };
  },
  cancelCommand(id) { const e = this.ops.queue.find((x) => x.id === id); if (!e || e.state !== "pending") return refuse("only a waiting command can be cancelled"); e.state = "cancelled"; e.note = "cancelled by you"; return { ok: true }; },
  commandsFor(trainId) { return this.ops.queue.filter((e) => e.train === trainId).slice(-8); },

  _runCommand(e) {
    const tr = live(this, e.train); let r;
    if (!tr) { e.state = "failed"; e.note = "the train has left the network"; return; }
    try {
      switch (e.cmd) {
        case "hold": r = this.holdDeparture(e.train, true, "held by control"); break;
        case "resume": r = this.holdDeparture(e.train, false); if (r.ok && ["wait_route", "line_hold", "line_idle", "line_stop"].includes(tr.stage)) this.requestRoute(e.train); break;
        case "turnaround": r = this.commandChangeEnds(e.train); if (r && r.ok === false && !r.reason) r.reason = "the train is not able to change ends here"; break;
        case "reposition": { const p = this._planReposition(tr, e.args.cp); if (!p.ok) { r = p; break; } this._insertTrips(tr, p.idx, p.ins, p.idleBefore); e.trips = p.ins.map((x) => x.id); r = { ok: true }; break; }
        case "changeLine": { const u = this._unservedOfLine(e.args.lineId, tr); r = u ? this.assignService(e.train, u.trip.id) : refuse("no suitable departure is waiting"); if (r.ok) e.trips = [u.trip.id]; break; }
        case "maintenance": r = this.sendToMaintenance(e.train, e.args.yard, { heavy: !!e.args.heavy }); if (r.ok) e.trips = r.trips; break;
        case "storage": { const y = this._storageFor(tr.set?.service ?? "via", this._cpOfTrain(tr) ?? tr.trip?.dest); r = y ? this.sendToMaintenance(e.train, y.id, { store: true }) : refuse("no reachable storage yard with a free track"); if (r.ok) e.trips = r.trips; break; }
        case "shunting": r = this.handOverToShunting(e.train); if (r.ok) e.note = `${r.consist} on ${trackNo(r.track)} is under shunting control`; break;
      }
    } catch (err) { r = refuse(err.message); }
    if (r?.ok) { e.state = "done"; e.doneAt = this.t; e.note ||= "accepted"; this.emit("command_done", { id: e.id, cmd: e.cmd, train: e.train }); }
    else if (COMMANDS[e.cmd].retry && this.t < e.expires) { e.state = "pending"; e.note = `waiting: ${r?.reason ?? "not possible yet"}`; e.retryAt = this.t + 15; }
    else { e.state = "refused"; e.note = r?.reason ?? "refused"; this.emit("command_refused", { id: e.id, cmd: e.cmd, train: e.train, reason: e.note }); }
  },
  _insertTrips(tr, idx, ins, idleBefore) {
    const set = tr.set; set.trips.splice(idx, 0, ...ins);
    if (idleBefore) { tr.tripIdx = idx; this._beginTrip(tr, ins[0]); tr.waitUntil = Math.max(this.t, ins[0].dep - 300); tr.plan = this._planFor(ins[0], "service"); }
    this.trips = this.ros.sets.flatMap((s) => s.trips);
    this.emit("positioning_booked", { train: tr.id, trips: ins.map((x) => x.id) });
    this.comms.say("control", "Control", `${tr.label}: positioning to ${cpName(ins[0].dest)}.`, { train: tr.label });
  },
  /** Called from the dispatch tick. */
  _opsTick() {
    const q = this._ops; if (!q?.queue.length) return;
    for (const e of q.queue) if (e.state === "pending" && e.at <= this.t && (e.retryAt ?? 0) <= this.t) this._runCommand(e);
    if (q.queue.length > 300) q.queue = q.queue.filter((e) => e.state === "pending").concat(q.queue.filter((e) => e.state !== "pending").slice(-100));
  },
  /** Progress of a command: its own state plus the state of each trip it created (assigned → running → complete), read from the live roster. */
  commandProgress(e) {
    const tr = this.trains.get(e.train), set = tr?.set, rows = [];
    for (const id of e.trips ?? []) { const t = set?.trips.find((x) => x.id === id) ?? this.trips?.find((x) => x.id === id); rows.push({ id, text: t ? serviceLabel(t, { train: tr, trips: this.trips }).primary : id, state: t?.state ?? "unknown", clock: t ? fmtHM(t.dep) : "" }); }
    const total = rows.length, done = rows.filter((r) => r.state === "complete").length;
    return { state: e.state, note: e.note, rows, fraction: e.state === "done" ? (total ? (rows.filter((r) => r.state === "complete").length + rows.filter((r) => r.state === "running").length * 0.5) / total : 1) : e.state === "pending" ? 0 : 0, done, total };
  },

  // --------------------------------------------------------------------------------------------------------------------- overview
  /** Position of a train along the corridor in control-point index units (fractional between two points), or null when it cannot be placed. */
  chainOf(tr) {
    let e; try { e = this._frontEdge(tr)[1]?.[0]; } catch { return null; }
    const E = this.net.edges[e]; if (!E) return null;
    if (E.line === "yard") { const cp = this._yardCpOf(E); return this.cps[cp]?.idx ?? null; }
    if (E.cp && this.cps[E.cp]) return this.cps[E.cp].idx;
    if (this.sectionOf[e] !== undefined) return this.sectionOf[e] + 0.5;
    return null;
  },
  /** The compact network overview: stations in line order with every live train placed between them. */
  networkOverview() {
    const stations = this.order.map((id) => this.cps[id]).filter((c) => c && ["station", "hub"].includes(c.kind) || (c && this.stations?.[c.id])).map((c) => ({ id: c.id, name: c.name, idx: c.idx }));
    const trains = [];
    for (const tr of this.trains.values()) { if (tr.phase === "gone") continue; const idx = this.chainOf(tr); if (idx == null) continue; const l = serviceLabel(tr.trip, { train: tr, trips: this.trips }); trains.push({ id: tr.id, idx, label: l.primary, color: l.color ?? "#9fb3c8", revenue: l.revenue, held: !!tr.holdDep }); }
    return { stations, trains };
  },

  // ------------------------------------------------------------------------------------------------------------------------- yards
  /** Everything the yard panel shows about one facility, read from the real registries (no shadow data). */
  yardView(yardId) {
    const y = this.yardRec(yardId); if (!y) return null;
    const f = this.nfleet, sh = this.shunting, asm = this.assembly;
    const loose = { loco: 0, coach: 0, cab: 0 }, consists = [];
    for (const v of f.vehicles.values()) if (!v.consist && v.loc?.kind === "node" && v.loc.node === yardId) loose[v.kind]++;
    for (const c of f.consists.values()) if (c.loc?.kind === "node" && c.loc.node === yardId) {
      const r = sh._cutOf(c.id), tr = c.trainId ? this.trains.get(c.trainId) : null;
      consists.push({ id: c.id, stock: c.stock, cars: c.vehicles.length, track: r?.track.id ?? c.loc.track ?? null, state: c.loc.state ?? c.state ?? "stored", train: tr && tr.phase !== "gone" ? tr.id : null, whole: !c.cut });
    }
    const tracks = y.tracks.map((t) => { const yt = sh.tracks.get(t.id); return { id: t.id, n: trackNo(t.id), role: t.role, length: t.length, usedM: yt ? Math.round(yt.usedM) : 0, cuts: yt ? yt.cuts.filter((c) => !c.shunter).map((c) => c.consist ?? c.id) : [], free: yt ? Math.max(0, Math.round(t.length - yt.bufferM - yt.usedM)) : t.length }; });
    const maintenance = [...this.trains.values()].filter((t) => t.phase !== "gone" && t.yv?.yard === yardId && t.stage === "yard_work").map((t) => ({ train: t.id, consist: t.consistId, label: serviceLabel(t.trip, { train: t }).primary, step: t.yv?.sub ?? t.yv?.phase ?? "working" }));
    const pending = sh.moves.filter((m) => sh.yardOf(m.from)?.id === yardId).map((m) => ({ id: m.id, consist: m.consist, from: trackNo(m.from), to: trackNo(m.to), couple: m.couple, shunter: m.shunter, leg: m.legs?.[m.i]?.label ?? "waiting", cab: sh.cab(m.id), i: m.i, legs: m.legs?.length ?? 6, wait: m.wait?.reasons?.[0] ?? null }));
    const jobs = asm.jobs.filter((j) => j.yard === yardId).map((j) => ({ id: j.id, kind: j.kind, phase: j.phase, step: j.step, late: !!j.late, readyBy: j.readyBy, eta: j.eta ?? null, state: j.state, reasons: j.reasons }));
    const staged = consists.filter((c) => c.train && ["line_idle", "yard_work"].includes(this.trains.get(c.train)?.stage)).map((c) => ({ ...c, next: this.nextRevenueOf?.(this.trains.get(c.train)) ?? null }));
    const upcoming = this.ros.sets.flatMap((s) => s.trips.filter((t) => !t.kind && t.origin === y.cp && t.dep >= this.t - 600 && !["cancelled", "complete"].includes(t.state)).map((t) => ({ set: s.id, trip: t.id, label: serviceLabel(t, { trips: this.trips }).primary, dep: t.dep, clock: fmtHM(t.dep) }))).sort((a, b) => a.dep - b.dep).slice(0, 4);
    return { id: yardId, name: y.name, operator: y.operator, cp: y.cp, status: y.status, loose, consists, tracks, maintenance, pending, jobs, staged, upcoming, shunters: [...sh.shunters.values()].filter((s) => s.yard === yardId).map((s) => ({ id: s.id, type: s.type, state: s.state })), done: asm.done.filter((j) => j.yard === yardId).slice(-4).map((j) => ({ id: j.id, kind: j.kind, state: j.state, reasons: j.reasons })) };
  },
  nextRevenueOf(tr) { const n = tr?.set?.trips.slice((tr.tripIdx ?? 0)).find((t) => !t.kind && t.state !== "cancelled"); return n ? serviceLabel(n, { trips: this.trips }).primary : null; },

  /** A yard works only with a switcher: station one on its last empty stabling track the first time a request needs it (ASSUMED: one per yard; it is a real cut on a real track). */
  ensureShunter(yardId) {
    const sh = this.shunting, y = this.yardRec(yardId); if (!y) return refuse(`unknown facility ${yardId}`);
    if ([...sh.shunters.values()].some((s) => s.yard === yardId)) return { ok: true, existing: true };
    const track = [...y.tracks].reverse().find((t) => t.role === "stabling" && !this._yardOccupant(t.id, null) && !sh.tracks.get(t.id).cuts.length);
    if (!track) return refuse(`${y.name} has no empty stabling track for a switcher`);
    try { const s = sh.assignShunter(`SW-${yardId.replace(/^(via|go)\./, "")}`, "emd-mp15dc", yardId, track.id); return { ok: true, shunter: s.id, track: trackNo(track.id) }; } catch (e) { return refuse(e.message); }
  },
  /** Yard requests. They go to the physical shunting subsystem and report its refusal verbatim: no animation stands in for a move. */
  requestYardOperation(yardId, op, args = {}) {
    try {
      if (["assemble", "disassemble", "move"].includes(op)) { const e = this.ensureShunter(yardId); if (!e.ok) return e; }
      if (op === "assemble") { const coaches = Math.max(1, Math.min(12, Math.round(args.coaches ?? 9))); const j = this.assembly.requestAssembly({ yard: yardId, coaches, readyBy: args.readyBy ?? Infinity }); return { ok: true, job: j.id, late: j.late, eta: j.eta }; }
      if (op === "disassemble") { const j = this.assembly.requestDisassembly({ consist: args.consist, readyBy: args.readyBy ?? Infinity }); return { ok: true, job: j.id }; }
      if (op === "move") { const m = this.shunting.planMove(args.consist, args.toTrack, { couple: !!args.couple, driven: !!args.driven }); return { ok: true, move: m.id }; }
      if (op === "drive") { this.shunting.takeControl(args.move); return { ok: true }; }
      if (op === "lever") { this.shunting.setLever(args.move, args); return { ok: true }; }
      if (op === "handback") { this.shunting.handBack(args.move); return { ok: true }; }
      if (op === "handover") return this.handOverToShunting(args.train);
      if (op === "return") return this.returnToService(args.consist);
    } catch (e) { return { ok: false, reason: e.message, code: e.code }; }
    return refuse(`unknown yard operation ${op}`);
  },
};

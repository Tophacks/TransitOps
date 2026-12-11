// The ONE front door for operational requests. The vehicle card, the station / yard panels and the radio all call `world.command(...)`; nothing
// else decides whether a request is accepted, so a movement asked for over the radio behaves exactly like the same movement asked for on a panel.
// It does not move anything itself: it validates, records the request in the shared ledger (`world.ops.queue`) and hands it to the operation that
// already exists (opscmd.scheduleCommand / requestYardOperation / bookings). The stage of a request is DERIVED from the live simulation each time it
// is read (trip states, train stage, shunting job), so a "completed" never appears for a movement that has not happened.
//
// Stages: requested -> accepted -> queued -> preparing -> awaiting movement authority -> executing -> completed, or refused / cancelled.
import { fmtHM } from "./lines.js";

export const STAGES = {
  requested: "Requested", accepted: "Accepted", queued: "Queued", preparing: "Preparing", authority: "Awaiting movement authority",
  executing: "Executing", completed: "Completed", refused: "Refused", cancelled: "Cancelled",
};
const TRAIN_OPS = new Set(["hold", "resume", "turnaround", "reposition", "changeLine", "maintenance", "storage", "shunting"]);
const YARD_OPS = new Set(["assemble", "disassemble", "move", "handover", "return"]);
const BOOK_OPS = new Set(["reserve", "release"]);
const SERVICE_OPS = new Set(["service"]);
const NAMES = { service: "Run a service", assemble: "Assemble a consist", disassemble: "Disassemble a consist", move: "Move rolling stock", handover: "Hand over to shunting", return: "Release onto the mainline", reserve: "Reserve equipment", release: "Release a reservation" };
const refuse = (reason, alternatives = []) => ({ ok: false, reason, alternatives });

export const commandOps = {
  /**
   * @param {{source?: "gui"|"radio", op: string, target?: {train?: string, yard?: string}, args?: object, when?: object}} req
   * @returns {{ok: boolean, id?: string, reason?: string, alternatives?: string[], entry?: object, result?: object}}
   */
  command(req) {
    const { source = "gui", op, target = {}, args = {}, when = { mode: "now" } } = req ?? {};
    let r;
    try {
      if (TRAIN_OPS.has(op)) {
        if (!target.train) r = refuse("no train was named");
        else { r = this.scheduleCommand(target.train, op, args, when); if (r.ok) r.entry.source = source; }
      } else if (YARD_OPS.has(op)) r = this._yardCommand(op, target, args, source);
      else if (SERVICE_OPS.has(op)) r = this._serviceCommand(args, when, source);
      else if (BOOK_OPS.has(op)) r = this._bookCommand(op, args, source);
      else r = refuse(`unknown request "${op}"`);
    } catch (e) { r = refuse(e.message); }
    if (!r.ok) {
      const e = this._ledger({ cmd: op, kind: TRAIN_OPS.has(op) ? "train" : "yard", train: target.train ?? null, yard: target.yard ?? null, args, source, state: "refused", note: r.reason ?? "refused" });
      r.id = e.id; r.entry = e; r.alternatives ??= this._alternatives(op, target, r.reason);
    }
    return r;
  },

  _ledger(fields) {
    const q = this.ops, e = { id: `CMD${++q.seq}`, at: this.t, created: this.t, trips: [], note: "", state: "done", log: [{ t: this.t, stage: "requested" }], ...fields };
    q.queue.push(e); return e;
  },
  _bookCommand(op, args, source) {
    const r = op === "reserve" ? this.reserve(args) : this.releaseBooking(args.id);
    if (!r.ok) return r;
    const e = this._ledger({ cmd: op, kind: "booking", args, source, state: "done", note: r.note ?? "", booking: r.booking?.id ?? args.id, label: r.booking?.label });
    return { ok: true, id: e.id, entry: e, result: r };
  },
  _serviceCommand(args, when, source) {
    const r = this.createService({ ...args, when }); if (!r.ok) return r;
    const e = this._ledger({ cmd: "service", kind: "train", train: r.set, yard: r.rec.yard ?? null, args, source, state: "done", trips: [r.trip.id], note: r.held ? "held for your departure authorization" : "", label: `${r.trip.id}` });
    return { ok: true, id: e.id, entry: e, result: r };
  },
  _yardCommand(op, target, args, source) {
    const yard = target.yard ?? args.yard; if (!yard) return refuse("no facility was named");
    const r = this.requestYardOperation(yard, op, args); if (!r.ok) return r;
    const e = this._ledger({ cmd: op, kind: "yard", yard, args, source, state: "done", job: r.job ?? null, move: r.move ?? null, note: r.late ? "will be late" : "", etaT: r.eta ?? null, result: r });
    return { ok: true, id: e.id, entry: e, result: r };
  },
  /** Options a refused request can be tried with instead (read from the same state that refused it). */
  _alternatives(op, target, reason = "") {
    const out = [];
    if (op === "turnaround" && /moving/.test(reason)) out.push("Schedule it for after the train next stands, or hold it first.");
    if (op === "assemble" && /no-stock|coaches|locomotive|cab/.test(reason)) out.push("Pick another yard, or ask for fewer coaches.");
    if (op === "service" && /earliest/.test(reason)) out.push("Choose a later departure time, or use Now for the earliest possible one.");
    if (op === "reserve" && /already reserved/.test(reason)) out.push("Release the existing reservation first.");
    if (op === "reposition" && /late/.test(reason)) out.push("Schedule the move after the next departure.");
    return out;
  },

  /** Entry by id with its derived stage. */
  commandEntry(id) { const e = this.ops.queue.find((x) => x.id === id); return e ? { ...e, ...this.commandStage(e) } : null; },
  /** The stage of one ledger entry, derived from live state: { stage, label, detail }. */
  commandStage(e) {
    const mk = (stage, detail = "") => ({ stage, label: STAGES[stage], detail });
    if (e.state === "refused" || e.state === "failed") return mk("refused", e.note);
    if (e.state === "cancelled") return mk("cancelled", e.note);
    if (e.state === "pending") return e.at > this.t ? mk("queued", `runs at ${fmtHM(e.at)}`) : mk("preparing", e.note || "waiting for the train to be able to do it");
    if (e.kind === "booking") return mk("completed", e.note);
    if (e.kind === "yard") {
      if (e.job) {
        const j = this.assembly.jobs.find((x) => x.id === e.job);
        if (!j) { const d = this.assembly.done.find((x) => x.id === e.job); return !d ? mk("completed") : d.state === "done" ? mk("completed") : mk("refused", (d.reasons ?? []).join("; ")); }
        if (j.queued) return mk("queued", "another job is being worked at this yard first");
        if (j.phase === "place" && !j.mv) return mk("preparing", "placing stock on tracks");
        return mk("executing", `${j.kind === "assemble" ? ["placing stock", "locomotive", "coaches", "cab car", "coupling"][Math.min(4, j.step + 1)] : j.phase}`);
      }
      if (e.move) {
        const m = this.shunting.moves.find((x) => x.id === e.move);
        if (!m) return mk("completed"); return /wait|block/i.test(String(m.wait ?? "")) ? mk("authority", String(m.wait)) : mk("executing", m.legs?.[m.i]?.label ?? "moving");
      }
      return mk("completed", e.note);
    }
    const tr = this.trains.get(e.train);
    if (e.trips?.length) {
      const set = tr?.set, rows = e.trips.map((id) => set?.trips.find((x) => x.id === id) ?? this.trips?.find((x) => x.id === id)).filter(Boolean);
      if (rows.length && rows.every((t) => t.state === "complete")) return mk("completed");
      if (rows.some((t) => t.state === "running")) return tr?.stage === "wait_route" ? mk("authority", (tr.lastReasons ?? [])[0] ?? "waiting for the interlocking") : mk("executing");
      return tr?.stage === "wait_route" ? mk("authority", (tr.lastReasons ?? [])[0] ?? "") : mk("preparing", "accepted; leaves when its working starts");
    }
    return mk("completed", e.note);
  },
  /** Ledger entries newest first, with stages; optionally for one train or one facility. */
  commandLedger({ train = null, yard = null, limit = 12 } = {}) {
    return this.ops.queue.filter((e) => (!train || e.train === train) && (!yard || e.yard === yard)).slice(-limit).reverse().map((e) => ({ ...e, ...this.commandStage(e) }));
  },
  /** Record stage changes (called from the dispatch tick) so each request keeps its own history. */
  _stageLog() {
    for (const e of this.ops.queue) {
      if (e.finalStage) continue;
      e.log ??= [{ t: e.created ?? this.t, stage: "requested" }];
      const s = this.commandStage(e).stage, last = e.log?.at(-1)?.stage;
      if (s !== last) { if (last === "requested" && s !== "refused") e.log.push({ t: this.t, stage: "accepted" }); if (s !== "accepted") e.log.push({ t: this.t, stage: s }); }
      if (["completed", "refused", "cancelled"].includes(s)) e.finalStage = s;
    }
  },
  commandName(e) { return NAMES[e.cmd] ?? e.cmd; },
};

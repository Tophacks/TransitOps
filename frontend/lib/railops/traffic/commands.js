// Equipment commands: operational instructions to trains and sets (never manual driving). A command is a record with a trigger, a status, a
// movement-plan preview and, when refused, a reason. Execution only edits the set's roster (trips), exactly like control.sendToMaintenance:
// the same physical set and consist keep running, nothing is created, copied, teleported or deleted, and every physical movement that
// follows is still done by the dispatcher, the interlocking and (in yards) the shunting engine.
//
// kinds    : reposition | reassign | reassign_after | terminate | turnaround | reverse | begin_service | hold | resume | maintenance | storage | stage
// triggers : { type: "now" | "next_station" | "after_service" | "when_available" | "at_time", t }
// statuses : scheduled -> executed | refused | cancelled   (a refused command keeps its reason)
import { deadhead } from "../network/control.js";
import { makeTrip, stopByCp, STOPS } from "../network/services.js";

const IDLE = new Set(["line_idle", "stabled", "yard_work"]);
const fmt = (s) => { const t = Math.round(s + 4 * 3600), h = Math.floor(t / 3600) % 24, m = Math.floor((t % 3600) / 60); return `${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}`; };

export class CommandCentre {
  constructor(world, { cap = 500 } = {}) { this.w = world; this.cap = cap; this.list = []; this.n = 0; }

  // ------------------------------------------------------------------ public API
  /** Preview only: the movement plan the command would produce, or the reason it would be refused. Changes nothing. */
  preview(spec) { const r = this._build(spec, false); return r.ok ? { ok: true, steps: r.steps, note: r.note ?? null } : { ok: false, reason: r.reason }; }
  /** Issue a command. Triggers other than "now" wait in the ledger until they fire. */
  issue(spec) {
    const w = this.w, cmd = { id: `C${++this.n}`, t: Math.round(w.t), spec: { ...spec }, trigger: spec.trigger ?? { type: "now" }, status: "scheduled", reason: null, steps: null, base: w.trains.get(spec.train)?.trip?.id ?? null };
    this.list.push(cmd); if (this.list.length > this.cap) this.list.splice(0, this.list.length - this.cap);
    const pre = this._build(spec, false);
    if (!pre.ok && cmd.trigger.type === "now") { this._finish(cmd, "refused", pre.reason); return cmd; }
    if (!pre.ok && !["after_service", "when_available", "at_time"].includes(cmd.trigger.type)) { this._finish(cmd, "refused", pre.reason); return cmd; }
    cmd.steps = pre.ok ? pre.steps : null;
    this.w.emit("command_issued", { id: cmd.id, kind: spec.kind, train: spec.train, trigger: cmd.trigger.type });
    this._fire(cmd); return cmd;
  }
  cancel(id) { const c = this.list.find((x) => x.id === id); if (!c || c.status !== "scheduled") return { ok: false, reason: c ? `already ${c.status}` : "no such command" }; this._finish(c, "cancelled", "cancelled by control"); return { ok: true }; }
  status(id) { const c = this.list.find((x) => x.id === id); return c ? { id: c.id, kind: c.spec.kind, train: c.spec.train, trigger: c.trigger, status: c.status, reason: c.reason, steps: c.steps, issuedAt: c.t } : null; }
  all() { return this.list.map((c) => this.status(c.id)); }
  /** Called every dispatcher period. */
  tick() { for (const c of this.list) if (c.status === "scheduled") this._fire(c); }

  // ------------------------------------------------------------------ triggers
  _fire(c) {
    const w = this.w, tr = w.trains.get(c.spec.train), t = c.trigger;
    if (c.spec.kind !== "reassign" && (!tr || tr.phase === "gone")) { if (t.type === "now") this._finish(c, "refused", "no such train"); return; }
    const ready = t.type === "now" || t.type === "next_station" ? true
      : t.type === "at_time" ? w.t >= (t.t ?? 0)
      : t.type === "after_service" ? (!!tr && (tr.trip?.id !== c.base || tr.trip?.state === "complete"))
      : t.type === "when_available" ? (!!tr && IDLE.has(tr.stage) && tr.trip?.state !== "running") : true;
    if (!ready) return;
    const r = this._build(c.spec, true);
    this._finish(c, r.ok ? "executed" : "refused", r.ok ? null : r.reason, r.steps);
  }
  _finish(c, status, reason, steps) { c.status = status; c.reason = reason; if (steps) c.steps = steps; c.doneAt = Math.round(this.w.t); this.w.emit("command_" + status, { id: c.id, kind: c.spec.kind, train: c.spec.train, reason }); }

  // ------------------------------------------------------------------ planning / execution
  /** Where the set is free next: index to insert at, location and earliest time. */
  _anchor(tr) {
    const w = this.w, set = tr.set, cur = tr.trip; if (!set || !cur) return null;
    const idleBefore = IDLE.has(tr.stage) && cur.state === "assigned" || tr.stage === "yard_work" && cur.state === "complete";
    const idx = idleBefore ? (cur.state === "complete" ? (tr.tripIdx ?? 0) + 1 : tr.tripIdx) : (tr.tripIdx ?? 0) + 1;
    const at = idleBefore && cur.state !== "complete" ? cur.origin : cur.dest;
    const free = idleBefore && cur.state !== "complete" ? w.t : Math.max(w.t, cur.arr ?? w.t);
    return { set, cur, idx, at, free, idleBefore, service: set.service ?? "via" };
  }
  _build(spec, commit) {
    const w = this.w, tr = w.trains.get(spec.train), k = spec.kind;
    if (k === "reassign") return this._reassign(spec, tr, commit);
    if (!tr || tr.phase === "gone") return { ok: false, reason: "no such train" };
    if (k === "hold" || k === "resume") {
      if (!w.holdDeparture) return { ok: false, reason: "this world has no departure holds" };
      if (!commit) return { ok: true, steps: [{ do: k === "hold" ? "hold departure" : "release departure", train: tr.label }] };
      const r = w.holdDeparture(tr.id, k === "hold", spec.reason ?? "held by command"); return r.ok ? { ok: true, steps: [{ do: k, train: tr.label }] } : { ok: false, reason: r.reason };
    }
    if (k === "maintenance" || k === "storage" || k === "stage") return this._yard(spec, tr, commit);
    const a = this._anchor(tr); if (!a) return { ok: false, reason: `${tr.label} has no working to change` };
    const { set, cur } = a, ins = [], uid = `${Math.round(w.t)}.${tr.id}.${this.n}`; let t = a.free + 300, at = a.at;
    const move = (to, tag) => { if (!to || to === at) return true; const p = deadhead(`${tag}${uid}`, at, to, t, a.service); if (!p) return false; ins.push(p); t = p.arr + 300; at = to; return true; };
    if (k === "reposition") {
      if (!spec.to || !w.cps[spec.to]) return { ok: false, reason: `unknown place ${spec.to}` };
      if (at === spec.to) return { ok: false, reason: `${tr.label} will already be at ${w.cps[spec.to].name ?? spec.to}` };
      if (!move(spec.to, "P")) return { ok: false, reason: `no positioning move from ${at} to ${spec.to} for ${a.service.toUpperCase()} stock` };
    } else if (k === "terminate") {
      if (cur.state === "complete") return { ok: false, reason: `${tr.label} is not in service` };
      const from = Math.max(tr.stopIdx ?? 0, 0) + 1, cand = cur.stops.slice(from).filter((s, i, arr) => (s.call || s.cp === cur.dest) && (i < arr.length - 1 || false));
      const want = spec.at ?? cand.find((s) => w.cps[s.cp]?.platformTracks?.length)?.cp;
      const i = cur.stops.findIndex((s, j) => j >= from && s.cp === want);
      if (!want || i < 0) return { ok: false, reason: `${tr.label} does not call at ${spec.at ?? "any suitable station"} ahead of it` };
      if (!w.cps[want].platformTracks?.length) return { ok: false, reason: `${want} has no platform to terminate at` };
      if (i === cur.stops.length - 1) return { ok: false, reason: `${tr.label} already terminates at ${want}` };
      const cut = cur.stops[i];
      const steps = [{ do: "terminate", train: tr.label, at: want, arr: fmt(cut.arr), skipped: cur.stops.slice(i + 1).map((s) => s.cp) }];
      if (commit) { cur.stops = cur.stops.slice(0, i + 1).map((s, j, arr) => j === arr.length - 1 ? { ...s, dep: null, call: false, board: 0 } : s); cur.dest = want; cur.arr = cut.arr; tr.terminal = tr.stopCp === want; cur.shortTurn = true; at = want; t = cut.arr + 300; }
      else at = want;
      const nx = set.trips[a.idx]; if (nx && nx.origin !== at && nx.kind !== "yard") { const f0 = at; if (commit && !move(nx.origin, "R")) return { ok: false, reason: `no positioning move from ${at} to ${nx.origin}` }; steps.push({ do: "reposition", from: f0, to: nx.origin }); }
      if (commit && ins.length) set.trips.splice(a.idx, 0, ...ins);
      return { ok: true, steps };
    } else if (k === "turnaround" || k === "reverse") {
      const lastRev = [...set.trips.slice(0, a.idx)].reverse().find((x) => !x.kind), from = at, to = k === "reverse" ? (lastRev?.origin ?? cur.origin) : (spec.to ?? cur.origin);
      const back = stopByCp[to]; if (!stopByCp[from] || !back) return { ok: false, reason: `no service pattern between ${from} and ${to}` };
      if (from === to) return { ok: false, reason: `${tr.label} is already at ${to}` };
      ins.push(makeTrip(`${k === "reverse" ? "V" : "T"}${uid}`, stopByCp[from].key, back.key, t + 600, { service: a.service })); t = ins.at(-1).arr; at = to;
    } else if (k === "begin_service") {
      const to = spec.to, a2 = stopByCp[to]; if (!a2) return { ok: false, reason: `unknown destination ${to}` };
      if (!move(spec.from ?? at, "P")) return { ok: false, reason: `no positioning move to ${spec.from}` };
      const dep = Math.max(spec.dep ?? t + 600, t + 300); if (!stopByCp[at]) return { ok: false, reason: `${at} is not a passenger station` };
      if (at === to) return { ok: false, reason: "origin and destination are the same" };
      const skip = (spec.skip ?? []).map((cp) => stopByCp[cp]?.key).filter(Boolean);
      ins.push(makeTrip(`N${uid}`, stopByCp[at].key, a2.key, dep, { service: a.service, skip })); at = to; t = ins.at(-1).arr;
    } else return { ok: false, reason: `unknown command ${k}` };
    const nx = set.trips[a.idx]; if (nx && nx.kind !== "yard" && nx.origin !== at && !move(nx.origin, "R")) return { ok: false, reason: `the following working starts at ${nx.origin}, which this set cannot reach from ${at}` };
    const steps = ins.map((x) => ({ do: x.kind === "positioning" ? "position" : "run", trip: x.id, from: x.origin, to: x.dest, dep: fmt(x.dep), arr: fmt(x.arr), stops: x.stops.filter((s) => s.call).length }));
    if (commit) { set.trips.splice(a.idx, 0, ...ins); if (a.idleBefore && ins[0]) { tr.tripIdx = a.idx; w._beginTrip(tr, ins[0]); tr.waitUntil = Math.max(w.t, ins[0].dep - 300); tr.plan = w._planFor(ins[0], "service"); } }
    return { ok: true, steps };
  }
  _yard(spec, tr, commit) {
    const w = this.w; if (!w.sendToMaintenance) return { ok: false, reason: "this world has no maintenance facilities" };
    const a = this._anchor(tr); if (!a) return { ok: false, reason: `${tr.label} has no working to leave` };
    let yard = spec.yard;
    if (!yard && spec.kind === "storage") yard = w._storageFor?.(a.service, a.at)?.id;
    if (!yard && spec.kind !== "storage") yard = spec.yard ?? (a.service === "via" ? "via.toronto-maintenance-centre" : null);
    if (!yard) return { ok: false, reason: "no compatible facility with room" };
    const y = w.yardRec?.(yard); if (!y) return { ok: false, reason: `unknown facility ${yard}` };
    if (!commit) return { ok: true, steps: [{ do: spec.kind, train: tr.label, yard: y.name, after: a.cur.id }], note: "the positioning move and yard work are planned on execution" };
    const r = w.sendToMaintenance(tr.id, yard, { heavy: !!spec.heavy, store: spec.kind === "storage" });
    return r.ok ? { ok: true, steps: r.trips.map((id) => ({ do: "trip", trip: id, yard: r.yard })) } : { ok: false, reason: r.reason };
  }
  _reassign(spec, tr, commit) {
    const w = this.w; if (!tr?.set) return { ok: false, reason: "no such train" };
    const pick = spec.trip ?? (w.unserved ?? []).filter((u) => (!spec.line || u.trip.lineId === spec.line) && (u.trip.service ?? "via") === (tr.set.service ?? "via")).sort((x, y) => x.trip.dep - y.trip.dep)[0]?.trip.id;
    if (!pick) return { ok: false, reason: spec.line ? `no unserved ${spec.line} departure for ${(tr.set.service ?? "via").toUpperCase()} stock` : "no unserved departure" };
    if (!commit) return { ok: true, steps: [{ do: "assign", train: tr.label, trip: pick }] };
    const r = w.assignService(tr.id, pick); return r.ok ? { ok: true, steps: [{ do: "assign", train: tr.label, trip: pick }] } : { ok: false, reason: r.reason };
  }
}
export function attachCommands(world, o) {
  if (world.commands) return world.commands; const cc = new CommandCentre(world, o); world.commands = cc;
  const orig = world.dispatch; world.dispatch = function () { cc.tick(); return orig.call(this); };
  return cc;
}

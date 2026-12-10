// Communications: messages come from simulation events only. Operator requests are decisions the controller (the user, or the
// automated controller when the user does not act) answers; staff messages are reports. Nothing here is random.
export const ROLES = {
  operator: { label: "Train operator", tone: "op" },
  station: { label: "Station staff", tone: "st" },
  platform: { label: "Platform attendant", tone: "pl" },
  maintenance: { label: "Maintenance", tone: "mt" },
  yard: { label: "Yard operator", tone: "yd" },
  control: { label: "Control", tone: "ct" },
};

export class Comms {
  constructor(world) { this.world = world; this.messages = []; this.nextId = 1; this.listeners = new Set(); this.auto = true; this.autoDelay = 12; }
  on(fn) { this.listeners.add(fn); return () => this.listeners.delete(fn); }
  emit(m) { this.world.tagMessage?.(m); this.messages.push(m); if (this.messages.length > 300) this.messages.shift(); for (const f of this.listeners) f(m); return m; }
  say(role, from, text, extra = {}) {
    return this.emit({ id: this.nextId++, t: this.world.t, role, from, text, status: "info", unread: true, ...extra });
  }
  /** A request needs a decision: options = [{id, label, hint?}], resolve(optionId, by) is called once. */
  request(role, from, text, options, resolve, extra = {}) {
    const m = this.emit({ id: this.nextId++, t: this.world.t, role, from, text, status: "open", options, unread: true, urgent: true, autoAt: this.world.t + this.autoDelay, ...extra });
    this.world.requests.set(m.id, { m, resolve, autoPick: extra.autoPick });
    return m;
  }
  /** Answer from the user (by = "controller") or the automated controller (by = "auto"). */
  answer(id, optionId, by = "controller") {
    const r = this.world.requests.get(id);
    if (!r || r.m.status !== "open") return false;
    const opt = r.m.options.find((o) => o.id === optionId);
    if (!opt) return false;
    r.m.status = by === "auto" ? "auto" : "answered"; r.m.answer = opt.label; r.m.answeredAt = this.world.t; r.m.by = by;
    this.world.requests.delete(id);
    this.say("control", by === "auto" ? "Control (automated)" : "Control", `${r.m.train ? r.m.train + ": " : ""}${opt.say ?? opt.label}`, { re: id, outgoing: true, unread: false });
    r.resolve(optionId, by);
    for (const f of this.listeners) f(r.m);
    return true;
  }
  /** Called each second: the automated controller answers requests the user has not, when automatic control is on. */
  tick() {
    if (!this.auto) return;
    for (const [id, r] of [...this.world.requests]) if (r.m.status === "open" && this.world.t >= r.m.autoAt) {
      const pick = r.autoPick ? r.autoPick() : r.m.options[0]?.id;
      if (pick) this.answer(id, pick, "auto");
    }
  }
  unread() { return this.messages.filter((m) => m.unread && !m.outgoing).length; }
  open() { return this.messages.filter((m) => m.status === "open"); }
}

// Interfaces to the two neighbouring workstreams. No export from either exists in this repository yet (searched all branches on
// 2026-12-10), so RailOps defines the contract it consumes and ships an in-process default for each. When the upstream agent
// publishes its own implementation it only has to satisfy these shapes; nothing in the simulation changes.
//
//  VehicleStateProvider (vehicle-lifecycle agent): persistent per-vehicle record, keyed by set id.
//     { id, consist, odometerM, engineHours, fuel, maintenance:{due, state}, assignments:[tripId...], location:{cp|edge} }
//  OperationalCommands (operational-control agent): commands that act on the running simulation through the interlocking.
//     { type: "hold_train"|"release_train"|"set_switch"|"tag_switch"|"hold_signal"|"depart_train"|"assign_platform", ... }
//
// Every command goes through the same checks as the autonomous traffic (interlocking, stretch lock, occupancy); a command that
// cannot be done is answered { ok:false, reason } and changes nothing.
export class InProcessVehicleState {
  constructor(world) { this.world = world; this.odo = new Map(); this._last = new Map(); }
  /** Called once a second by the runtime; integrates distance so odometers persist while a vehicle is outside any view. */
  tick() {
    for (const tr of this.world.trains.values()) {
      if (tr.phase === "gone") continue;
      const last = this._last.get(tr.id), s = tr.sim.t ? tr.s : tr.s;
      // distance moved = integral of |v| dt (path chainage is rebased, so integrate speed instead)
      this.odo.set(tr.id, (this.odo.get(tr.id) ?? 0) + Math.abs(tr.v) * 1.0);
      this._last.set(tr.id, s);
    }
  }
  get(id) {
    const tr = this.world.trains.get(id); if (!tr) return null;
    return { id, consist: "via-rail.venture-standard-6", odometerM: Math.round(this.odo.get(id) ?? 0), assignments: (tr.set?.trips ?? []).map((t) => t.id), assignmentIndex: tr.tripIdx ?? 0, stage: tr.stage, pax: tr.pax ?? 0, location: this.world.placeNameAt(tr.path.steps?.[tr.path.index(Math.min(Math.max(tr.s, 0), tr.path.length - 1e-6))]?.[0]) };
  }
  all() { return [...this.world.trains.keys()].map((id) => this.get(id)); }
}

export class OperationalCommands {
  constructor(world) { this.world = world; }
  submit(cmd) {
    const w = this.world;
    switch (cmd?.type) {
      case "hold_train": { const tr = w.trains.get(cmd.train); if (!tr) return { ok: false, reason: "no such train" }; tr.commandHold = true; tr.notBefore = Math.max(tr.notBefore ?? 0, w.t + (cmd.seconds ?? 300)); return { ok: true }; }
      case "release_train": { const tr = w.trains.get(cmd.train); if (!tr) return { ok: false, reason: "no such train" }; tr.commandHold = false; tr.notBefore = w.t; return { ok: true }; }
      case "depart_train": return w.commandDepart(cmd.train);
      case "set_switch": return w.throwSwitch(cmd.node, cmd.position);
      case "tag_switch": w.tagSwitch(cmd.node, cmd.reason ?? null); return { ok: true };
      case "hold_signal": w.holdSignal(cmd.id, !!cmd.on); return { ok: true };
      default: return { ok: false, reason: `unknown command ${cmd?.type}` };
    }
  }
}

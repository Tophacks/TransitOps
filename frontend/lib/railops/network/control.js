// Operational control of the running network: directories (stations, facilities, trains) and commands (hold a departure, request a route,
// send a set to a maintenance facility). Everything here is a client of the one NetWorld: it changes plans and holds, never teleports a
// train, never restarts the simulation, and every refusal carries its reason. Camera moves are view state and live in the view.
import { yardTrip, makeTrip, STOPS, stopByCp } from "./services.js";

const norm = (s) => String(s ?? "").toLowerCase().normalize("NFD").replace(/[̀-ͯ]/g, "").replace(/[^a-z0-9 ]+/g, " ").replace(/\s+/g, " ").trim();
const STATION_KINDS = new Set(["station", "hub", "boundary"]);

/** Directory of places for navigation: stations, loops, yards. `q` filters by name (all words must match a prefix of a word, ranked by position). */
export function searchPlaces(places, q = "", { kinds = null } = {}) {
  const words = norm(q).split(" ").filter(Boolean);
  const rows = places.filter((p) => !kinds || kinds.includes(p.kind));
  if (!words.length) return rows;
  const scored = [];
  for (const p of rows) {
    const hay = norm(`${p.name} ${p.kind} ${p.operator ?? ""} ${p.facility ?? ""}`), parts = hay.split(" ");
    if (!words.every((w) => parts.some((x) => x.startsWith(w)) || hay.includes(w))) continue;
    const first = norm(p.name).startsWith(words[0]) ? 0 : 1; scored.push([first, hay.indexOf(words[0]), p]);
  }
  return scored.sort((a, b) => a[0] - b[0] || a[1] - b[1]).map((x) => x[2]);
}
/** The next/previous passenger station along the line (chain order grows towards Ottawa), or null at the ends. */
export function neighbourStation(places, id, step) {
  const st = places.filter((p) => STATION_KINDS.has(p.kind)).sort((a, b) => a.chain - b.chain), i = st.findIndex((p) => p.id === id);
  if (i < 0) { return step > 0 ? st[0] : st.at(-1); }
  return st[i + step] ?? null;
}
export const stationsOf = (places) => places.filter((p) => STATION_KINDS.has(p.kind)).sort((a, b) => a.chain - b.chain);
export const facilitiesOf = (places) => places.filter((p) => p.kind === "yard");

export const deadhead = (id, fromCp, toCp, dep, service) => {
  const a = stopByCp[fromCp], b = stopByCp[toCp]; if (!a || !b || a.key === b.key) return null;
  const zero = Object.fromEntries(STOPS.map((s) => [s.key, { board: 0, alight: 0 }]));
  const t = makeTrip(id, a.key, b.key, dep, { service, loads: zero, skip: STOPS.map((s) => s.key).filter((k) => k !== a.key && k !== b.key) });
  return { ...t, kind: "positioning" };
};
const SERVICE_S = { light: 3 * 3600 + 900, heavy: 3 * 3600 + 900 + 14400 };

export const controlOps = {
  /** Rich train directory for the panels. */
  trainDirectory() {
    const out = [];
    for (const t of this.trains.values()) {
      if (t.phase === "gone") continue;
      let place = null; try { const [, st] = this._frontEdge(t); place = this.placeNameAt(st[0]); } catch { /* off graph */ }
      const trip = t.trip, next = trip?.stops?.slice((t.stopIdx ?? 0) + 1).find((s) => s.call || s.cp === trip.dest);
      out.push({ id: t.id, label: t.label, service: trip?.id ?? null, kind: trip?.kind ?? "service", stock: t.stock ?? "via", origin: trip?.origin ?? null, dest: trip?.dest ?? null, stage: t.stage, kmh: Math.round(t.speedKmh()), place,
        next: next ? (this.stations[next.cp]?.name ?? next.cp) : null, lateMin: t.lateS != null ? Math.round(t.lateS / 60) : 0, consist: t.consistId ?? null, pax: t.pax ?? 0, held: !!t.holdDep, setId: t.set?.id ?? null, tripNo: (t.tripIdx ?? 0) + 1, trips: t.set?.trips?.length ?? 0 });
    }
    return out;
  },
  /** Do not let `trainId` leave its stop / yard / terminal until released. */
  holdDeparture(trainId, on = true, reason = "held by control") {
    const tr = this.trains.get(trainId); if (!tr || tr.phase === "gone") return { ok: false, reason: "no such train" };
    tr.holdDep = on ? reason : null; this.emit(on ? "hold_departure" : "release_departure", { train: tr.id, reason });
    this.comms.say("control", "Control", `${tr.label}: ${on ? `departure held (${reason})` : "departure released"}.`, { train: tr.label });
    return { ok: true, held: !!tr.holdDep };
  },
  /** Ask for a route now (a train waiting for authority, held at a loop, or idle before its time). Returns what the interlocking says. */
  requestRoute(trainId) {
    const tr = this.trains.get(trainId); if (!tr || tr.phase === "gone") return { ok: false, reason: "no such train" };
    if (tr.holdDep) return { ok: false, reason: `departure is held (${tr.holdDep}); release it first` };
    if (!["wait_route", "line_hold", "line_idle", "line_stop", "line_depart"].includes(tr.stage)) return { ok: false, reason: `${tr.label} is ${String(tr.stage).replace(/_/g, " ")}` };
    if (tr.stage === "line_idle") { tr.waitUntil = 0; tr.nextTry = 0; }
    else if (tr.stage === "line_stop") { const call = tr.trip.stops.find((s) => s.cp === tr.stopCp); if (call) call.dep = Math.min(call.dep ?? this.t, this.t); }
    else { tr.nextTry = 0; this._startLeg(tr, true); }
    return { ok: true, stage: tr.stage, reasons: tr.stage === "wait_route" ? (tr.lastReasons ?? []).slice(0, 3) : [] };
  },
  /**
   * Send the set working `trainId` to a maintenance yard after its current trip: a non-revenue positioning move to the yard's control point
   * if needed, the yard visit (fuel / wash / inspection [/ heavy maintenance] / stabling or release), and a positioning move to where its next
   * working starts. Same physical set and consist throughout; no stock is created.
   */
  sendToMaintenance(trainId, yardId, { heavy = false, store = false } = {}) {
    const tr = this.trains.get(trainId), y = this.yardRec(yardId);
    if (!tr || tr.phase === "gone") return { ok: false, reason: "no such train" };
    if (!y) return { ok: false, reason: `unknown facility ${yardId}` };
    const set = tr.set; if (!set || !tr.trip) return { ok: false, reason: `${tr.label} has no working to leave` };
    const service = set.service ?? "via", stockOk = (service === "go") === (y.operator === "GO Transit" || y.id.startsWith("go."));
    if (!stockOk) return { ok: false, reason: `${y.name} does not take ${service === "go" ? "GO" : "VIA"} stock` };
    if (y.status === "unverified") return { ok: false, reason: `${y.name} is unverified` };
    if (set.trips.some((t) => t.kind === "yard" && t.state !== "complete" && t.yard === y.id && set.trips.indexOf(t) > (tr.tripIdx ?? 0))) return { ok: false, reason: `${tr.label} is already booked into ${y.name}` };
    const cur = tr.trip, idleBefore = (tr.stage === "line_idle" || tr.stage === "stabled") && cur.state === "assigned", idx = idleBefore ? tr.tripIdx : tr.tripIdx + 1;
    const fromCp = idleBefore ? (set.at ?? cur.origin) : cur.dest, t0 = Math.max(this.t + 900, idleBefore ? this.t + 900 : (cur.arr ?? this.t) + 900);
    const uid = `${Math.round(this.t)}.${trainId}`, ins = [];
    let t = t0;
    if (fromCp !== y.cp) { const p = deadhead(`P${uid}`, fromCp, y.cp, t, service); if (!p) return { ok: false, reason: `no positioning move from ${fromCp} to ${y.cp}` }; ins.push(p); t = p.arr + 300; }
    const wk = heavy ? SERVICE_S.heavy : SERVICE_S.light, yt = yardTrip(`M${uid}`, null, { yard: y.id, cp: y.cp, dep: t, back: t + wk, heavy, service, store });
    ins.push(yt);
    const next = set.trips[idx];
    if (!store && next && next.origin !== y.cp) { const r = deadhead(`R${uid}`, y.cp, next.origin, yt.arr + 300, service); if (r) ins.push(r); }
    set.trips.splice(idx, 0, ...ins);
    if (idleBefore) { tr.tripIdx = idx; this._beginTrip(tr, ins[0]); tr.waitUntil = Math.max(this.t, ins[0].dep - 300); tr.plan = this._planFor(ins[0], "service"); }
    this.emit("maintenance_booked", { train: tr.id, yard: y.id, trips: ins.map((x) => x.id) });
    this.comms.say("control", "Control", `${tr.label} (${tr.consistId ?? tr.id}) booked into ${y.name}${heavy ? " (heavy maintenance)" : ""}${store ? " for storage" : ""} after ${idleBefore ? "its stand" : `trip ${cur.id}`}.`, { train: tr.label });
    return { ok: true, trips: ins.map((x) => x.id), yard: y.name };
  },
};

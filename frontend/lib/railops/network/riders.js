// Station passenger flows of the line stations (the ones with permanent platform records, network/stations.js).
//
// These are the visible, individually-routed passengers of a station: they enter through the station building's door, walk to the platform of the
// service they wait for (over the footbridge where the platform is across a track), wait there, queue at the doors that actually open (platform side
// of a vehicle that is beside the deck), let the alighting passengers off first, board, and alighting passengers walk to the exit or transfer.
// The aggregate ledger of the line layer (tr.flow, station boarded / alighted counts, tr.pax) stays the authority for the numbers; the agents are the
// bodies those numbers are made of, paced by `tr.flow.done`, and their settling is part of the departure condition (see settled()).
//
// This is movement along fixed polylines (building door - apron - deck, or over the footbridge) at a constant walking speed: nothing here is physics of
// the vehicle or of passengers in the vehicle, nothing is added to train mass or load. Agents are created only for stations with a train due soon.
import { toStation, isRevenueTrip } from "./doorside.js";

const TRANSFER_SHARE = { hub: 35, terminal: 20, major: 25, halt: 12 }, SILL = 0.9, WALK = 1.3, RUSH = 2.1, LEAD_S = 420, LATE_BOARD_S = 30, MAX_BOARDERS = 80, MAX_ALIGHT = 80, DOOR_OPEN = 0.8;
const rng = (seed) => { let a = seed >>> 0; return () => { a = (a + 0x6d2b79f5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; };
const hash = (s) => { let h = 2166136261; for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619); return h >>> 0; };

/** Walking geometry of a station record: door, apron, footbridge, deck rectangles. All in station frame (x chainage, lat lateral). */
export function layout(rec) {
  const b = rec.building, door = { x: b.x, lat: b.lat + b.dep / 2 }, apron = door.lat + 1.2, sp = rec.trackSpacing ?? 4.5;
  const fbX = rec.footbridge?.x ?? b.x, fbH = rec.footbridge?.deckHeight ?? 5.2;
  const platforms = rec.platforms.map((p) => ({ ...p, needsBridge: p.lat0 > 0, z: p.heightM ?? 1.0, board0: Math.min(...p.boarding.map((b) => b.x0)), board1: Math.max(...p.boarding.map((b) => b.x1)) }));
  return { door, apron, fbX, fbH, sp, platforms, building: { x0: b.x - b.len / 2, x1: b.x + b.len / 2, lat0: b.lat - b.dep / 2, lat1: b.lat + b.dep / 2 } };
}

/** Edge (toward the track) of a platform for a track: the lateral of the deck edge. */
const edgeLat = (L, p, trackKey) => { const k = Number(trackKey.split(".T")[1]), tl = (k - 1) * L.sp, mid = (p.lat0 + p.lat1) / 2; return mid >= tl ? p.lat0 : p.lat1; };
const sideOf = (L, p, trackKey) => { const k = Number(trackKey.split(".T")[1]), tl = (k - 1) * L.sp; return (p.lat0 + p.lat1) / 2 >= tl ? 1 : -1; };

const clampX = (p, x, m = 1) => Math.min(Math.max(x, p.x0 + m), p.x1 - m);
const midOf = (p) => (p.lat0 + p.lat1) / 2;
/** Where a person is: the building, the apron / ramps (ground), the footbridge, or a platform deck (its id). */
export function locate(L, a) {
  const B = L.building;
  if (a.x >= B.x0 - 0.3 && a.x <= B.x1 + 0.3 && a.lat >= B.lat0 - 0.3 && a.lat <= B.lat1 + 0.3) return "building";
  for (const p of L.platforms) if (a.x >= p.x0 - 0.3 && a.x <= p.x1 + 0.3 && a.lat >= p.lat0 - 0.3 && a.lat <= p.lat1 + 0.3 && a.z <= p.z + 0.3 && !(a.z > p.z + 0.3)) return p.id;
  return a.z > 0.3 ? "bridge" : "apron";
}
/** From a deck point to the apron (ground, level with the building front). Returns the points after the start. */
function toApron(L, A, pt) {
  if (!A.needsBridge) return [{ x: pt.x, lat: A.lat0 + 0.4, z: A.z }, { x: pt.x, lat: A.lat0 - 0.5, z: 0 }, { x: pt.x, lat: L.apron, z: 0 }];
  const m = midOf(A), sx = clampX(A, L.fbX + 4);
  return [{ x: sx, lat: m, z: A.z }, { x: L.fbX, lat: m, z: L.fbH }, { x: L.fbX, lat: L.apron + 4, z: L.fbH }, { x: L.fbX, lat: L.apron, z: 0 }];
}
/** From the apron (at x) to a point on a deck. */
function fromApron(L, B, x, to) {
  if (!B.needsBridge) { const xb = clampX(B, x, 2); return [{ x: xb, lat: L.apron, z: 0 }, { x: xb, lat: B.lat0 - 0.5, z: 0 }, { x: xb, lat: B.lat0 + 0.4, z: B.z }, { x: to.x, lat: to.lat, z: B.z }]; }
  const m = midOf(B), sx = clampX(B, L.fbX + 4);
  return [{ x: L.fbX, lat: L.apron, z: 0 }, { x: L.fbX, lat: L.apron + 4, z: L.fbH }, { x: L.fbX, lat: m, z: L.fbH }, { x: sx, lat: m, z: B.z }, { x: to.x, lat: to.lat, z: B.z }];
}
/** Path (points after the current position) from where agent `a` is to deck point `to` of platform B. Never crosses a track except over the footbridge. */
export function routeTo(L, a, B, to) {
  const here = locate(L, a), pt = { x: a.x, lat: a.lat, z: a.z };
  if (here === "building") return [{ x: L.door.x, lat: L.door.lat, z: 0 }, ...fromApron(L, B, L.door.x, to)];
  if (here === B.id) return [{ x: to.x, lat: to.lat, z: B.z }];
  if (here === "apron") return fromApron(L, B, a.x, to);
  if (here === "bridge") {
    if (B.needsBridge) { const m = midOf(B), sx = clampX(B, L.fbX + 4); return [{ x: L.fbX, lat: m, z: L.fbH }, { x: sx, lat: m, z: B.z }, { x: to.x, lat: to.lat, z: B.z }]; }
    return [{ x: L.fbX, lat: L.apron + 4, z: L.fbH }, { x: L.fbX, lat: L.apron, z: 0 }, ...fromApron(L, B, L.fbX, to)];
  }
  const A = L.platforms.find((p) => p.id === here);
  if (A.needsBridge && B.needsBridge) { const mA = midOf(A), mB = midOf(B); return [{ x: clampX(A, L.fbX + 4), lat: mA, z: A.z }, { x: L.fbX, lat: mA, z: L.fbH }, { x: L.fbX, lat: mB, z: L.fbH }, { x: clampX(B, L.fbX + 4), lat: mB, z: B.z }, { x: to.x, lat: to.lat, z: B.z }]; }
  return [...toApron(L, A, pt), ...fromApron(L, B, L.fbX, to)];
}
/** Path from where `a` stands (a deck) to the building and inside it. */
export function routeOut(L, a) {
  const here = locate(L, a), inside = { x: L.door.x, lat: L.door.lat - 2.2, z: 0 }, door = { x: L.door.x, lat: L.door.lat, z: 0 };
  if (here === "building") return [door, inside];
  if (here === "apron") return [{ x: L.door.x, lat: L.apron, z: 0 }, door, inside];
  if (here === "bridge") return [{ x: L.fbX, lat: L.apron + 4, z: L.fbH }, { x: L.fbX, lat: L.apron, z: 0 }, { x: L.door.x, lat: L.apron, z: 0 }, door, inside];
  const A = L.platforms.find((p) => p.id === here);
  return [...toApron(L, A, { x: a.x, lat: a.lat, z: a.z }), { x: L.door.x, lat: L.apron, z: 0 }, door, inside];
}

/** Whether an agent position is somewhere a person may be: the building, the apron, a deck, the footbridge and its stairs. Never a track, never the train body. */
export function walkable(L, x, lat, z, tol = 0.6) {
  const B = L.building;
  if (x >= B.x0 - tol && x <= B.x1 + tol && lat >= B.lat0 - tol && lat <= B.lat1 + tol) return true;
  for (const p of L.platforms) if (x >= p.x0 - tol && x <= p.x1 + tol && lat >= p.lat0 - tol - SILL && lat <= p.lat1 + tol + SILL) return true;     // SILL: the doorway threshold between deck edge and car side
  if (z > 0.15 && Math.abs(x - L.fbX) <= tol + 0.2 && lat >= B.lat1 - tol) return true;                         // ramp and bridge deck (elevated or rising)
  const front = Math.min(...L.platforms.map((p) => p.lat0));
  if (z <= 0.2 && lat >= B.lat1 - tol && lat <= front + tol) return true;                                         // the ground between the building front and the first deck
  return false;
}

export class Riders {
  constructor(world, o = {}) {
    this.w = world; this.crowds = new Map(); this.reserved = new Set(); this.nextId = 1; this.maxAgents = o.maxAgents ?? 900;
    this.stats = { spawned: 0, boarded: 0, alighted: 0, exited: 0, transferred: 0, missed: 0, wrongTrain: 0, closedDoorBoard: 0, maxActive: 0 };
    this.lastTrack = {}; this.log = [];
  }
  rec(cp) { const env = this.w.D.stationEnv; return env?.stations?.[env?.byCp?.[cp]]; }
  crowd(cp) {
    let c = this.crowds.get(cp); if (c) return c;
    const rec = this.rec(cp); if (!rec || rec.visual !== "procedural") return null;
    c = { cp, rec, L: layout(rec), agents: [], pending: [], trains: new Map() }; this.crowds.set(cp, c); return c;
  }
  /** Agents of one station for the view. */
  agents(cp) { return this.crowds.get(cp)?.agents ?? []; }
  get count() { let n = 0; for (const c of this.crowds.values()) n += c.agents.length; return n; }

  // ---------------------------------------------------------------- planning (1 Hz)
  plan() {
    const w = this.w, t = w.t;
    for (const tr of w.trains.values()) {
      if (tr.phase === "gone" || !tr.trip || !isRevenueTrip(tr.trip) || !tr.trip.stops) continue;
      const stops = tr.trip.stops;
      for (let i = 0; i < stops.length; i++) {
        const call = stops[i]; if (!call.call || call.board <= 0 || call.arr == null) continue;
        const key = `${tr.trip.id}@${call.cp}`; if (this.reserved.has(key)) continue;
        const eta = call.arr + Math.max(0, tr.lateS ?? 0); if (eta - t > LEAD_S || eta < t - 60) continue;
        const c = this.crowd(call.cp); if (!c) continue;
        this.reserved.add(key);
        const r = rng(hash(key)), n = Math.min(call.board, MAX_BOARDERS), downstream = stops.slice(i + 1).filter((s) => s.call || s.cp === tr.trip.dest);
        for (let k = 0; k < n; k++) c.pending.push({ at: t + r() * Math.max(10, eta - t - 25), trip: tr.trip.id, dest: (downstream[Math.floor(r() * downstream.length)] ?? { cp: tr.trip.dest }).cp, seed: Math.floor(r() * 4294967296), dir: tr.trip.direction ?? "x" });
      }
    }
    // platform announcements: a train heading for a station with a berth names its track; passengers for that train go to that platform
    for (const tr of w.trains.values()) {
      const g = tr.goal; if (tr.phase === "gone" || !g || g.type !== "cpberth" || typeof g.track !== "string" || !tr.trip) continue;
      const c = this.crowds.get(g.cp); if (!c) continue;
      let sig = c.trains.get(tr.trip.id); if (sig?.track === g.track) continue;
      c.trains.set(tr.trip.id, { track: g.track });
      for (const a of c.agents) if (a.trip === tr.trip.id && (a.state === "wait" || a.state === "walk")) this._sendToPlatform(c, a, g.track);
    }
    // quiet crowds go away once nothing is due and no agent is left
    for (const [cp, c] of this.crowds) if (!c.agents.length && !c.pending.length && ![...w.trains.values()].some((x) => x.stopCp === cp && x.stage === "line_stop")) this.crowds.delete(cp);
  }

  _newAgent(c, o) {
    const r = rng(o.seed ?? this.nextId * 7919), a = { id: this.nextId++, cp: c.cp, x: c.L.door.x + (r() - 0.5) * 3, lat: c.L.door.lat - 1.2 - r() * 1.6, z: 0, yaw: 0, speed: WALK + (r() - 0.5) * 0.3, path: [], pi: 0, state: "walk", rel: null, walking: false,
      trip: o.trip ?? null, dest: o.dest ?? null, plat: null, track: null, slot: null, door: null, assigned: null, queued: false, released: false, missed: false, luggage: r() < 0.28, pack: r() < 0.2, seed: o.seed ?? 0, born: this.w.t };
    c.agents.push(a); this.stats.spawned++; this.stats.maxActive = Math.max(this.stats.maxActive, this.count); return a;
  }
  _platformFor(c, trackKey) { return c.L.platforms.find((p) => p.tracks.includes(trackKey)) ?? null; }
  /** A standing place on the deck of platform p for track trackKey: behind the yellow line, spread along the boarding length, denser near the stairs. */
  _deckPoint(c, p, trackKey, seed) {
    const r = rng(seed + 17), e = edgeLat(c.L, p, trackKey), side = sideOf(c.L, p, trackKey), w = p.lat1 - p.lat0, back = Math.min(1.2, w / 2 - 0.05);
    const lat = w < 2.4 ? midOf(p) : Math.min(Math.max(e + side * (back + r() * Math.max(0, w - 2 * back) * 0.6), p.lat0 + 0.3), p.lat1 - 0.3);
    const x = r() < 0.5 ? c.L.fbX + (r() - 0.5) * 60 : p.board0 + r() * (p.board1 - p.board0);
    return { x: Math.min(Math.max(x, p.board0), p.board1), lat };
  }
  _go(a, pts, rel) { a.path = pts; a.pi = 0; a.state = "walk"; a.rel = rel; }
  _sendToPlatform(c, a, trackKey) {
    const p = this._platformFor(c, trackKey); if (!p) return;
    if (a.plat === p.id && a.track === trackKey && a.pi >= a.path.length) return;
    a.plat = p.id; a.track = trackKey; a.slot = this._deckPoint(c, p, trackKey, a.seed);
    this._go(a, routeTo(c.L, a, p, a.slot), "wait");
  }

  // ---------------------------------------------------------------- stepping
  /** Called every simulation step. */
  tick(dt) {
    const w = this.w;
    if (Math.floor(w.t) !== this._lastPlan) { this._lastPlan = Math.floor(w.t); this.plan(); }
    for (const c of this.crowds.values()) {
      c.pending.sort((p, q) => p.at - q.at);
      while (c.pending.length && c.pending[0].at <= w.t && this.count < this.maxAgents) {          // arrivals appear inside the building and come out of its door
        const o = c.pending.shift(), a = this._newAgent(c, o), tr = this._trainOf(a), g = tr?.goal;
        const track = g?.type === "cpberth" && g.cp === c.cp && typeof g.track === "string" ? g.track : (this.lastTrack[c.cp + "|" + o.dir] ?? c.L.platforms[0].tracks[0]);
        this._sendToPlatform(c, a, track);
      }
      for (const tr of w.trains.values()) if (tr.stopCp === c.cp && tr.stage === "line_stop") this._atStop(c, tr);
      for (const a of c.agents) this._step(a, dt);
      c.agents = c.agents.filter((a) => a.state !== "gone");
    }
  }
  _step(a, dt) {
    if (a.pi >= a.path.length) {
      a.walking = false;
      if (a.state === "walk") a.state = a.rel ?? "wait";
      else if (a.state === "exit") { a.state = "gone"; this.stats.exited++; }
      else if (a.state === "board") { a.state = "gone"; a.boarded = true; this.stats.boarded++; const d = a.doorRef; if (d && (d.tr.doorPs?.[d.car]?.[d.local] ?? 0) < 0.5) this.stats.closedDoorBoard++; }
      return;
    }
    let left = a.speed * dt;
    while (left > 1e-9 && a.pi < a.path.length) {
      const q = a.path[a.pi], dx = q.x - a.x, dl = q.lat - a.lat, d = Math.hypot(dx, dl);
      if (d <= left) { if (d > 1e-6) a.yaw = Math.atan2(dl, dx); a.x = q.x; a.lat = q.lat; a.z = q.z; a.pi++; left -= d; }
      else { const k = left / d; a.z += (q.z - a.z) * k; a.x += dx * k; a.lat += dl * k; a.yaw = Math.atan2(dl, dx); left = 0; }
    }
    a.walking = true;
  }
  _trainOf(a) { for (const tr of this.w.trains.values()) if (tr.trip?.id === a.trip && tr.phase !== "gone") return tr; return null; }

  // ---------------------------------------------------------------- train at the platform
  _atStop(c, tr) {
    const flow = tr.flow, plan = tr.doorPlan; if (!flow || flow.nonRevenue || !plan || !tr.doorsOpened) return;
    const st = tr.riders ??= { setup: false, alight: [], board: [], leaves: [], plat: null, track: null };
    const open = (lf) => (tr.doorPs?.[lf.car]?.[lf.leaf] ?? 0) >= DOOR_OPEN;
    if (!st.setup) {
      st.setup = true; st.track = tr.stopTrack; st.plat = this._platformFor(c, tr.stopTrack); st.leaves = plan.leaves.filter((l) => l.open);
      this.lastTrack[c.cp + "|" + (tr.trip.direction ?? "x")] = tr.stopTrack;
      const L = c.L, p = st.plat, leaves = st.leaves; if (!p || !leaves.length) return;
      const nA = Math.min(flow.alight, MAX_ALIGHT), nB = Math.min(flow.board, MAX_BOARDERS), r = rng(hash(tr.id + c.cp + Math.floor(this.w.t)));
      for (let k = 0; k < nA; k++) st.alight.push({ k, leaf: leaves[k % leaves.length], agent: null, seed: Math.floor(r() * 4294967296) });
      // boarders: people already waiting for this service, then waiting people whose destination this train serves, then late arrivals running in
      const stops = tr.trip.stops, i = stops.findIndex((s) => s.cp === c.cp), down = new Set(stops.slice(i + 1).filter((s) => s.call || s.cp === tr.trip.dest).map((s) => s.cp));
      const free = (x) => !x.assigned && (x.state === "wait" || x.state === "walk") && x.rel !== "exit";
      const mine = c.agents.filter((a) => free(a) && a.trip === tr.trip.id), other = c.agents.filter((a) => free(a) && a.trip !== tr.trip.id && a.dest && down.has(a.dest) && !this._trainOf(a));
      const chosen = [...mine, ...other].slice(0, nB);
      while (chosen.length < nB) { const a = this._newAgent(c, { trip: tr.trip.id, dest: tr.trip.dest, seed: Math.floor(r() * 4294967296) }); a.speed = RUSH; a.late = true; chosen.push(a); }
      const load = new Map(), e = edgeLat(L, p, tr.stopTrack), side = sideOf(L, p, tr.stopTrack);
      chosen.forEach((a, j) => {
        a.assigned = tr.id; a.trip = tr.trip.id;
        let best = null, bc = Infinity;
        for (const lf of leaves) { const cost = Math.abs(lf.x - a.x) + 5 * (load.get(lf) ?? 0); if (cost < bc) { bc = cost; best = lf; } }
        const q = load.get(best) ?? 0; load.set(best, q + 1);
        a.door = best; const rows = Math.max(1, Math.floor((p.lat1 - p.lat0 - 1.7) / 0.7)), rk = Math.floor(q / 2), blk = Math.floor(rk / rows);   // deep queues spill sideways along the platform, never past its back edge
        a.queue = { x: best.x + (q % 2 ? 0.55 : -0.55) + (blk % 2 ? 1 : -1) * Math.ceil(blk / 2) * 1.1, lat: e + side * (1.15 + (rk % rows) * 0.7), z: p.z }; a.entry = { x: best.x, lat: best.lat, z: p.z };
        a.plat = p.id; a.track = tr.stopTrack; a.queued = true; this._go(a, routeTo(L, a, p, a.queue), "queue");
        st.board.push({ j, agent: a });
      });
    }
    const p = st.plat; if (!p) return;
    // pace the bodies by the aggregate flow: alighters first (indices below flow.alight), then boarders
    const stops2 = tr.trip.stops, i2 = stops2.findIndex((x) => x.cp === c.cp), down = new Set(stops2.slice(i2 + 1).filter((x) => x.call || x.cp === tr.trip.dest).map((x) => x.cp));
    const done = flow.done, L = c.L, e = edgeLat(L, p, st.track), side = sideOf(L, p, st.track);
    for (const al of st.alight) {
      if (al.agent || done <= al.k || !open(al.leaf)) continue;
      const a = this._newAgent(c, { seed: al.seed }), lf = al.leaf; al.agent = a;
      a.x = lf.x; a.lat = lf.lat; a.z = p.z; a.plat = p.id; a.track = st.track; a.fromTrain = tr.id; st.lastAlightAt = this.w.t; a.yaw = Math.atan2(-side, 0);
      this.stats.alighted++;
      if (!this._maybeTransfer(c, a, tr)) { a.state = "exit"; a.path = [{ x: lf.x, lat: e + side * 1.1, z: p.z }, ...routeOut(L, { x: lf.x, lat: e + side * 1.1, z: p.z })]; a.pi = 0; }
    }
    for (const b of st.board) {
      const a = b.agent; if (a.released || a.state === "gone") continue;
      if (done > Math.min(flow.alight, MAX_ALIGHT) + b.j && a.state === "queue" && open(a.door)) { a.released = true; a.releasedAt = this.w.t; a.doorRef = { tr, car: a.door.car, local: a.door.leaf }; if (a.dest && !down.has(a.dest)) this.stats.wrongTrain++; st.firstBoardAt ??= this.w.t; a.state = "board"; a.path = [{ x: a.entry.x, lat: a.entry.lat, z: p.z }]; a.pi = 0; a.speed = 1.6; }
    }
  }
  /** A share of alighting passengers at stations with other services transfers: they wait on the platform of another train calling here soon. */
  _maybeTransfer(c, a, tr) {
    if (a.seed % 100 >= (TRANSFER_SHARE[c.rec.class] ?? 12)) return false;           // share of alighters who change here: more at hubs and major stations (ASSUMED)
    const t = this.w.t; let pick = null;
    for (const o of this.w.trains.values()) {
      if (o === tr || o.phase === "gone" || !o.trip || !isRevenueTrip(o.trip) || o.trip.id === tr.trip.id) continue;
      const stops = o.trip.stops, i = stops.findIndex((s) => s.cp === c.cp && s.call); if (i < 0) continue;
      const dep = stops[i].dep ?? stops[i].arr; if (dep == null || dep < t + 180 || dep > t + 2400) continue;
      const down = stops.slice(i + 1).filter((s) => s.call || s.cp === o.trip.dest); if (!down.length) continue;
      if (!pick || dep < pick.dep) pick = { tr: o, dep, dest: down[a.seed % down.length].cp };
    }
    if (!pick) return false;
    const track = this.lastTrack[c.cp + "|" + (pick.tr.trip.direction ?? "x")] ?? c.L.platforms.at(-1).tracks[0];
    a.trip = pick.tr.trip.id; a.dest = pick.dest; a.transfer = true; this.stats.transferred++; this._sendToPlatform(c, a, track); return true;
  }
  /** Boarding of this train is complete: every body released for it has gone through its door and no assigned passenger is still walking in (bounded by the caller). */
  settled(tr) {
    const st = tr.riders; if (!st?.setup) return true;
    const flowOver = tr.flow.done >= Math.min(tr.flow.total, tr.flow.alight + MAX_BOARDERS);
    return st.board.every((b) => b.agent.state === "gone") && st.alight.every((x) => x.agent || !flowOver);
  }
  /** Doors have closed: whoever did not make it stays on the platform and waits for the next service. */
  doorsClosed(tr) {
    const st = tr.riders; if (!st?.setup) return; const c = this.crowds.get(tr.stopCp); if (!c) return;
    for (const b of st.board) {
      const a = b.agent; if (a.state === "gone" || a.released) continue;
      a.missed = true; a.assigned = null; a.queued = false; a.trip = null; a.door = null; this.stats.missed++;
      const p = c.L.platforms.find((q) => q.id === a.plat); if (p) { a.slot = this._deckPoint(c, p, a.track, a.seed + 5); this._go(a, routeTo(c.L, a, p, a.slot), "wait"); }
    }
    this.log.push({ train: tr.id, cp: tr.stopCp, alighters: st.alight.filter((x) => x.agent).length, boarders: st.board.length, boarded: st.board.filter((b) => b.agent.boarded).length, missed: st.board.filter((b) => b.agent.missed).length, lastAlightAt: st.lastAlightAt ?? null, firstBoardAt: st.firstBoardAt ?? null });
    if (this.log.length > 600) this.log.splice(0, this.log.length - 600);
    tr.riders = null;
  }
}

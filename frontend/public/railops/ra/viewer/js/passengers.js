// SPDX-License-Identifier: CC-BY-NC-SA-4.0
// Copyright (c) 2026 Tophacks - see NOTICE (attribution required; commercial use needs a licence)
// Passengers at a station: a line-by-line port of passengers/sim.py (docs/PASSENGERS.md). Pure JS, no three.js.
// nav = passengers/data/stations/<id>.nav.json, scenario = railwayassets.passenger-scenario/1.0.0,
// params = passengers/data/params.json "params" (values only are used). tests/passengers/test_js_passengers.py checks
// that the events are identical to the Python ones for the same scenario and seed.

/** mulberry32, identical to passengers.sim.Rng. */
export class Rng {
  constructor(seed) { this.a = seed >>> 0; }
  next() {
    this.a = (this.a + 0x6D2B79F5) >>> 0;
    const a = this.a;
    let t = Math.imul(a ^ (a >>> 15), 1 | a) >>> 0;
    t = ((t + (Math.imul(t ^ (t >>> 7), 61 | t) >>> 0)) >>> 0) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  }
}

function dist(ax, ay, az, bx, by, bz) {
  const dx = bx - ax, dy = by - ay, dz = bz - az;
  return Math.sqrt(dx * dx + dy * dy + dz * dz);
}

export function paramValues(params, overrides) {
  const p = {};
  for (const [k, v] of Object.entries(params)) p[k] = (v && typeof v === "object" && "value" in v) ? v.value : v;
  return Object.assign(p, overrides || {});
}

const GONE = new Set(["boarded", "exited", "missed", "no_accessible_route", "lost"]);
const DONE_BOARD = new Set(["boarded", "missed", "to_concourse_missed", "no_accessible_route"]);

export class PassengerSim {
  constructor(nav, scenario, params) {
    this.nav = nav; this.sc = scenario;
    this.p = paramValues(params, scenario.params);
    this.rng = new Rng(scenario.seed ?? 1);
    this.t = 0; this.stepNo = 0;
    this.nodes = nav.nodes;
    this.nidx = new Map(this.nodes.map((n, i) => [n.id, i]));
    this.adj = this.nodes.map(() => []);
    for (const e of nav.edges) {
      const a = this.nidx.get(e.a), b = this.nidx.get(e.b);
      this.adj[a].push([b, e]); this.adj[b].push([a, e]);
    }
    this.plats = new Map(nav.platforms.map((p) => [p.id, p]));
    this.platOrder = nav.platforms.map((p) => p.id);
    this.access = nav.access;
    const dev = nav.devices;
    this.boards = dev.filter((d) => d.kind === "departure_board");
    this.pids = dev.filter((d) => d.kind === "platform_display");
    this.paZones = dev.filter((d) => d.kind === "pa_zone");
    const staff = dev.filter((d) => d.kind === "staff_post" && (d.staffed ?? true));
    this.staff = staff.length ? staff[0] : null;
    this.staffQueue = []; this.staffBusyUntil = 0; this.staffServing = null;
    this.trains = scenario.trains.map((tr) => {
      const t = { ...tr, track_now: tr.track };
      if (t.announce_s == null) t.announce_s = tr.depart_s - this.p.announce_lead_s;
      t.open_s = tr.arrive_s + this.p.door_open_delay_s + (tr.door_opening_s ?? this.p.door_opening_s);
      t.close_s = tr.depart_s - this.p.door_close_lead_s;
      t.doors_open = false; t.servers = [];
      return t;
    });
    this.tidx = new Map(this.trains.map((t, i) => [t.id, i]));
    this.agents = []; this.events = [];
    this.schedule();
  }

  schedule() {
    const p = this.p, rng = this.rng, sched = [], spawns = [];
    let k = 0;
    this.trains.forEach((tr, ti) => {
      for (let i = 0; i < (tr.board | 0); i++) {
        let ts = tr.depart_s - p.arrive_early_s + rng.next() * (p.arrive_early_s - p.arrive_late_s);
        ts = Math.floor(ts / p.dt_s) * p.dt_s;
        spawns.push([Math.max(0, ts), ti, i]);
      }
    });
    spawns.sort((a, b) => a[0] - b[0] || a[1] - b[1] || a[2] - b[2]);
    for (const [ts, ti] of spawns) sched.push([ts, k++, "spawn", ti]);
    this.trains.forEach((tr, ti) => {
      for (let t = tr.announce_s; t < tr.depart_s; t += p.pa_repeat_s) sched.push([Math.max(0, t), k++, "pa", ti]);
      for (const ch of this.sc.track_changes || []) if (ch.train === tr.id) sched.push([ch.at_s, k++, "change", [ti, ch.track]]);
      sched.push([tr.open_s, k++, "open", ti]);
      sched.push([tr.close_s, k++, "close", ti]);
    });
    sched.sort((a, b) => a[0] - b[0] || a[1] - b[1]);
    this.sched = sched; this.si = 0;
  }

  log(kind, agent, kw) {
    const e = { t: this.t, event: kind };
    if (agent) e.agent = agent.id;
    Object.assign(e, kw || {});
    this.events.push(e);
  }

  spawn(ti, kind, x, y, z, plat) {
    const p = this.p, rng = this.rng, tr = this.trains[ti];
    const r1 = rng.next(), r2 = rng.next(), r3 = rng.next(), r4 = rng.next();
    const rm = r1 < p.reduced_mobility_share, lug = r2 < p.luggage_share;
    let v = rm ? p.reduced_mobility_speed : p.walk_speed_mean + (2 * r3 - 1) * p.walk_speed_spread;
    if (lug) v = v * p.luggage_speed_factor;
    const a = { id: this.agents.length, train: tr.id, ti, kind, v, rm, luggage: lug, familiar: kind === "board" && r4 < p.familiar_share,
                state: "new", legs: [], leg: 0, leg_t: 0, x: 0, y: 0, z: 0, track: null, plat: null, face: null, server: null,
                read_until: null, t0: this.t, look: rng.next(), info: null, missed: false, plat_next: null, slot: null };
    this.agents.push(a);
    if (kind === "board") {
      const n = this.nodes[this.nidx.get("entrance")];
      a.x = n.x; a.y = n.y; a.z = n.z;
      if (a.familiar) { a.track = tr.track; a.info = "familiar"; }
      this.log("enter", a, { train: tr.id, reduced_mobility: rm, luggage: lug, familiar: a.familiar });
      this.go(a, { node: "concourse" }, "to_concourse");
    } else {
      a.x = x; a.y = y; a.z = z; a.plat = plat;
      this.log("alight", a, { train: tr.id, platform: plat });
      this.go(a, { node: "entrance" }, "exiting");
    }
    return a;
  }

  edgeTime(a, e) {
    if (e.kind === "elevator") return this.p.elevator_dwell_s + e.rise / this.p.elevator_speed;
    const f = e.kind === "stairs" ? this.p.stairs_speed_factor : (e.kind === "ramp" ? this.p.ramp_speed_factor : 1.0);
    return e.length / (a.v * f);
  }

  dijkstra(a, src) {
    const n = this.nodes.length, d = new Array(n).fill(Infinity), prev = new Array(n).fill(-1), pe = new Array(n).fill(null);
    const done = new Array(n).fill(false);
    d[src] = 0;
    for (let it = 0; it < n; it++) {
      let u = -1, best = Infinity;
      for (let i = 0; i < n; i++) if (!done[i] && d[i] < best) { u = i; best = d[i]; }
      if (u < 0) break;
      done[u] = true;
      for (const [v, e] of this.adj[u]) {
        if (a.rm && !e.accessible) continue;
        const nd = d[u] + this.edgeTime(a, e);
        if (nd < d[v]) { d[v] = nd; prev[v] = u; pe[v] = e; }
      }
    }
    return [d, prev, pe];
  }

  go(a, dst, state) {
    const srcNodes = a.plat !== null ? this.access[a.plat].map((n) => this.nidx.get(n)) : [this.nearestNode(a)];
    const dstNodes = "node" in dst ? [this.nidx.get(dst.node)] : this.access[dst.plat].map((n) => this.nidx.get(n));
    let best = null;
    for (const s of srcNodes) {
      const sn = this.nodes[s];
      const c0 = dist(a.x, a.y, a.z, sn.x, sn.y, sn.z) / a.v;
      const [d, prev, pe] = this.dijkstra(a, s);
      for (const t of dstNodes) {
        if (d[t] === Infinity) continue;
        const tn = this.nodes[t];
        let c1 = 0;
        if (dst.pt) c1 = dist(tn.x, tn.y, tn.z, dst.pt[0], dst.pt[1], dst.pt[2]) / a.v;
        const c = c0 + d[t] + c1;
        if (best === null || c < best[0]) best = [c, s, t, prev, pe];
      }
    }
    if (best === null) {
      a.state = "no_accessible_route"; a.legs = []; a.leg = 0; a.leg_t = 0;
      this.log("no_accessible_route", a, { to: dst.node ?? dst.plat });
      return false;
    }
    const [, s, t, prev, pe] = best, chain = [];
    for (let u = t; u !== s; u = prev[u]) chain.push([prev[u], u, pe[u]]);
    chain.reverse();
    const legs = [], sn = this.nodes[s];
    leg(legs, a.x, a.y, a.z, sn.x, sn.y, sn.z, dist(a.x, a.y, a.z, sn.x, sn.y, sn.z) / a.v, "walk");
    for (const [u, v, e] of chain) {
      const nu = this.nodes[u], nv = this.nodes[v];
      leg(legs, nu.x, nu.y, nu.z, nv.x, nv.y, nv.z, this.edgeTime(a, e), e.kind);
    }
    if (dst.pt) {
      const tn = this.nodes[t], [px, py, pz] = dst.pt;
      leg(legs, tn.x, tn.y, tn.z, px, py, pz, dist(tn.x, tn.y, tn.z, px, py, pz) / a.v, "walk");
      a.plat_next = dst.plat;
    } else a.plat_next = null;
    a.legs = legs; a.leg = 0; a.leg_t = 0; a.state = state;
    return true;
  }

  nearestNode(a) {
    let best = Infinity, bi = 0;
    this.nodes.forEach((n, i) => { const d = dist(a.x, a.y, a.z, n.x, n.y, n.z); if (d < best) { best = d; bi = i; } });
    return bi;
  }

  walkTo(a, x, y, z, state) {
    const legs = [];
    leg(legs, a.x, a.y, a.z, x, y, z, dist(a.x, a.y, a.z, x, y, z) / a.v, "walk");
    a.legs = legs; a.leg = 0; a.leg_t = 0; a.state = state;
  }

  move(a, dt) {
    if (!a.legs.length) return false;
    a.leg_t += dt;
    while (a.leg < a.legs.length && a.leg_t >= a.legs[a.leg][6]) { a.leg_t -= a.legs[a.leg][6]; a.leg += 1; }
    if (a.leg >= a.legs.length) {
      const L = a.legs[a.legs.length - 1];
      a.x = L[3]; a.y = L[4]; a.z = L[5]; a.legs = []; a.leg = 0; a.leg_t = 0;
      return true;
    }
    const L = a.legs[a.leg], f = a.leg_t / L[6];
    a.x = L[0] + (L[3] - L[0]) * f; a.y = L[1] + (L[4] - L[1]) * f; a.z = L[2] + (L[5] - L[2]) * f;
    return false;
  }

  /** Current leg kind ("walk", "stairs", "ramp", "elevator") or null when standing; for animation. */
  activity(a) { return a.legs.length ? a.legs[a.leg][7] : null; }

  /** Heading (rad, CCW from +x) of the current leg, or null when standing. */
  heading(a) {
    if (!a.legs.length) return null;
    const L = a.legs[a.leg], dx = L[3] - L[0], dy = L[4] - L[1];
    return dx * dx + dy * dy > 1e-12 ? Math.atan2(dy, dx) : null;
  }

  facesFor(track) {
    const out = [];
    for (const pid of this.platOrder) for (const f of this.plats.get(pid).faces) if (f.track === track) out.push([pid, f]);
    return out;
  }

  waitSpot(a, pid, f) {
    const tr = this.trains[a.ti], P = this.plats.get(pid);
    const xs = tr.doors && tr.doors.length ? tr.doors : [0.5 * (P.x0 + P.x1)];
    let lo = Math.max(P.x0 + 2, Math.min(...xs) - 5), hi = Math.min(P.x1 - 2, Math.max(...xs) + 5);
    if (hi < lo) { lo = P.x0 + 2; hi = P.x1 - 2; }
    const x = lo + (hi - lo) * a.look, width = P.y_hi - P.y_lo, back = this.p.wait_back_m;
    const room = P.kind === "side" ? width - back - 0.5 : 0.5 * width - back - 0.3;
    const y = f.edge_y + f.side * (back + Math.max(0, room) * 0.5 * a.look);
    return [x, y, P.z];
  }

  goPlatform(a) {
    let best = null, bd = 0;
    for (const [pid, f] of this.facesFor(a.track)) {
      const spot = this.waitSpot(a, pid, f);
      if (a.plat === pid) { best = [pid, f, spot]; break; }
      let d = Infinity;
      for (const nid of this.access[pid]) { const n = this.nodes[this.nidx.get(nid)]; d = Math.min(d, dist(a.x, a.y, a.z, n.x, n.y, n.z)); }
      if (best === null || d < bd) { best = [pid, f, spot]; bd = d; }
    }
    if (best === null) { this.log("unknown_track", a, { track: a.track }); a.state = "lost"; return; }
    const [pid, f, spot] = best;
    a.face = f.id;
    if (a.plat === pid) { this.walkTo(a, spot[0], spot[1], spot[2], "to_platform"); a.plat_next = pid; }
    else this.go(a, { plat: pid, pt: spot }, "to_platform");
  }

  announced(tr) { return this.t >= tr.announce_s; }

  inPa(a) {
    for (const z of this.paZones) {
      const s = z.zone;
      if (s.shape === "circle") {
        const dx = a.x - s.x, dy = a.y - s.y;
        if (dx * dx + dy * dy <= s.r * s.r && a.z > -1) return true;
      } else if (s.x0 <= a.x && a.x <= s.x1 && s.y0 <= a.y && a.y <= s.y1 && a.z > -1) return true;
    }
    return false;
  }

  near(a, devs, platform) {
    for (const d of devs) {
      if (platform !== undefined && d.platform !== platform) continue;
      const dx = a.x - d.x, dy = a.y - d.y;
      if (dx * dx + dy * dy <= d.range * d.range) return true;
    }
    return false;
  }

  learn(a, source) {
    const tr = this.trains[a.ti], old = a.track;
    a.track = tr.track_now; a.info = source;
    this.log("info", a, { source, track: a.track });
    if (a.state === "wait_info") this.goPlatform(a);
    else if (a.state === "waiting" && old !== a.track) this.goPlatform(a);
  }

  openDoors(ti) {
    const tr = this.trains[ti], p = this.p, servers = [];
    tr.doors_open = true;
    for (const [pid, f] of this.facesFor(tr.track_now)) {
      const P = this.plats.get(pid);
      for (const x of tr.doors || []) {
        if (P.x0 <= x && x <= P.x1) {
          servers.push({ plat: pid, face: f.id, x, y: f.edge_y + f.side * 0.5, z: P.z, side: f.side, edge_y: f.edge_y,
                         pax_s: f.level === "standard" ? p.pax_s_level : p.pax_s_step, queue: [], alight: 0, busy: 0, n: servers.length });
        }
      }
    }
    tr.servers = servers;
    this.log("doors_open", null, { train: tr.id, track: tr.track_now, doors: servers.length });
    if (servers.length) for (let i = 0; i < (tr.alight | 0); i++) servers[i % servers.length].alight += 1;
  }

  chooseDoor(a) {
    const tr = this.trains[a.ti];
    let best = null, bc = 0;
    for (const s of tr.servers) {
      if (s.face !== a.face) continue;
      const c = dist(a.x, a.y, 0, s.x, s.y, 0) / a.v + (s.queue.length + s.alight) * s.pax_s;
      if (best === null || c < bc) { best = s; bc = c; }
    }
    if (best === null) { this.log("no_door", a, { face: a.face }); a.state = "waiting_no_door"; return; }
    best.queue.push(a.id);
    a.server = best.n;
    this.toSlot(a, best, best.queue.length - 1);
  }

  toSlot(a, s, k) {
    const q = this.p.queue_spacing_m;
    const x = s.x + (k % 2 ? 0.3 : 0) * (Math.floor(k / 2) % 2 ? 1 : -1);
    const y = s.y + s.side * k * q;
    this.walkTo(a, x, y, s.z, "queueing");
    a.slot = k;
  }

  closeDoors(ti) {
    const tr = this.trains[ti];
    tr.doors_open = false;
    let left = 0;
    for (const a of this.agents) {
      if (a.ti === ti && a.kind === "board" && !DONE_BOARD.has(a.state)) {
        left += 1;
        this.log("missed", a, { state: a.state });
        if (a.state === "waiting" || a.state === "queueing" || a.state === "waiting_no_door") this.go(a, { node: "concourse" }, "to_concourse_missed");
        else a.missed = true;
      }
    }
    for (const s of tr.servers) s.queue = [];
    this.log("doors_closed", null, { train: tr.id, left_behind: left });
  }

  step() {
    const p = this.p, dt = p.dt_s;
    while (this.si < this.sched.length && this.sched[this.si][0] <= this.t + 1e-9) {
      const [, , kind, pl] = this.sched[this.si++];
      if (kind === "spawn") this.spawn(pl, "board");
      else if (kind === "pa") this.pa(pl);
      else if (kind === "change") {
        const [ti, track] = pl;
        this.trains[ti].track_now = track;
        this.log("track_change", null, { train: this.trains[ti].id, track });
        this.pa(ti);
      } else if (kind === "open") this.openDoors(pl);
      else if (kind === "close") this.closeDoors(pl);
    }
    const n = this.agents.length;
    for (let i = 0; i < n; i++) this.update(this.agents[i], dt);
    for (const tr of this.trains) if (tr.doors_open) for (const s of tr.servers) this.serve(tr, s);
    if (this.staff !== null) this.serveStaff();
    this.stepNo += 1;
    this.t = this.stepNo * dt;
  }

  pa(ti) {
    const tr = this.trains[ti];
    if (this.t < tr.announce_s) return;
    this.log("pa", null, { train: tr.id, track: tr.track_now });
    for (const a of this.agents) {
      if (a.ti !== ti || a.kind !== "board" || DONE_BOARD.has(a.state)) continue;
      if (!this.inPa(a)) continue;
      if (this.rng.next() < this.p.pa_hear_p && a.track !== tr.track_now) this.learn(a, "pa");
    }
  }

  serve(tr, s) {
    if (this.t < s.busy) return;
    if (s.alight > 0) {
      s.alight -= 1;
      const a = this.spawn(this.tidx.get(tr.id), "alight", s.x, s.y, s.z, s.plat);
      s.busy = this.t + s.pax_s * (a.luggage ? this.p.luggage_door_factor : 1.0);
      return;
    }
    if (s.queue.length) {
      const a = this.agents[s.queue[0]];
      if (a.state === "queueing" && !a.legs.length && a.slot === 0) {
        s.queue.shift();
        a.state = "boarded";
        this.log("board", a, { train: tr.id, wait_s: this.t - a.t0, door: s.n, face: s.face, platform: s.plat, info: a.info });
        s.busy = this.t + s.pax_s * (a.luggage ? this.p.luggage_door_factor : 1.0);
        s.queue.forEach((i, k) => this.toSlot(this.agents[i], s, k));
      }
    }
  }

  serveStaff() {
    if (this.staffServing !== null && this.t >= this.staffBusyUntil) {
      const a = this.agents[this.staffServing];
      this.staffServing = null;
      a.state = "wait_info";
      this.learn(a, "staff");
    }
    if (this.staffServing === null && this.staffQueue.length) {
      const a = this.agents[this.staffQueue[0]];
      if (a.state === "at_staff") {
        this.staffQueue.shift();
        this.staffServing = a.id;
        this.staffBusyUntil = this.t + this.p.staff_service_s;
      }
    }
  }

  update(a, dt) {
    let st = a.state;
    if (GONE.has(st)) return;
    const arrived = this.move(a, dt), tr = this.trains[a.ti];
    if (arrived) {
      if (st === "to_concourse") this.atConcourse(a);
      else if (st === "to_platform") {
        a.plat = a.plat_next; a.state = "waiting";
        this.log("on_platform", a, { platform: a.plat, face: a.face });
        const serves = this.plats.get(a.plat).faces.some((f) => f.track === a.track && f.id === a.face);
        if (a.missed) this.go(a, { node: "concourse" }, "to_concourse_missed");
        else if (!serves) this.goPlatform(a);
        else if (tr.doors_open && a.track === tr.track_now) this.chooseDoor(a);
      } else if (st === "to_wait_info") a.state = "wait_info";
      else if (st === "to_staff") { a.state = "at_staff"; this.staffQueue.push(a.id); }
      else if (st === "exiting") { a.state = "exited"; this.log("exit", a); }
      else if (st === "to_concourse_missed") { a.state = "missed"; a.plat = null; }
    }
    st = a.state;
    if (st === "wait_info") {
      if (a.missed) { this.log("missed_arrived_late", a); a.state = "missed"; return; }
      if (a.read_until !== null) {
        if (this.t >= a.read_until) { a.read_until = null; this.learn(a, "board"); }
        return;
      }
      if (this.announced(tr) && this.near(a, this.boards)) a.read_until = this.t + this.p.board_read_s;
      else if (this.staff !== null && this.announced(tr) && this.t >= tr.depart_s - this.p.staff_ask_before_s) this.goStaff(a);
    } else if (st === "waiting") {
      if (a.missed) return;
      if (a.read_until !== null) {
        if (this.t >= a.read_until) { a.read_until = null; if (a.track !== tr.track_now) this.learn(a, "platform_display"); }
        return;
      }
      if (a.track !== tr.track_now && this.announced(tr) && this.near(a, this.pids, a.plat)) a.read_until = this.t + this.p.board_read_s;
      else if (tr.doors_open && a.track === tr.track_now) this.chooseDoor(a);
    }
  }

  atConcourse(a) {
    a.plat = null;
    if (a.missed) { a.state = "missed"; this.log("missed_arrived_late", a); return; }
    if (a.track !== null) { this.goPlatform(a); return; }
    const c = this.nodes[this.nidx.get("concourse")];
    const [bx, by] = this.boards.length ? [this.boards[0].x, this.boards[0].y] : [c.x, c.y];
    const r = 2 + 4 * a.look;
    this.walkTo(a, bx + r * (2 * this.rng.next() - 1), by - 2 - 0.5 * r, c.z, "to_wait_info");
  }

  goStaff(a) {
    const s = this.staff, k = this.staffQueue.length;
    this.walkTo(a, s.x, s.y - 1 - 0.6 * k, 0, "to_staff");
  }

  horizon() { return this.sc.horizon_s ?? Math.max(...this.trains.map((t) => t.depart_s)) + 900; }

  run(until) {
    const end = until ?? this.horizon();
    while (this.t <= end + 1e-9) this.step();
    return this.events;
  }

  /** Agents present in the station now (not boarded, not gone out), for drawing. */
  visible() { return this.agents.filter((a) => a.state !== "boarded" && a.state !== "exited"); }
}

function leg(legs, x0, y0, z0, x1, y1, z1, dur, kind) {
  if (dur > 0) legs.push([x0, y0, z0, x1, y1, z1, dur, kind]);
}

/** Map a nav-frame point to world (x, y) for corridor stations (frame.ref_samples [u, X, Y, h]); model frames pass through. */
export function navToWorld(nav, x, y) {
  const rs = nav.frame.ref_samples;
  if (!rs) return [x, y];
  let i = Math.min(rs.length - 2, Math.max(0, Math.floor((x - rs[0][0]) / (rs[1][0] - rs[0][0]))));
  const a = rs[i], b = rs[i + 1], f = (x - a[0]) / (b[0] - a[0]);
  const X = a[1] + (b[1] - a[1]) * f, Y = a[2] + (b[2] - a[2]) * f, h = a[3] + (b[3] - a[3]) * f;
  return [X - y * Math.sin(h), Y + y * Math.cos(h)];
}

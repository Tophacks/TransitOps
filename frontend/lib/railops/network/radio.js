// Network-wide radio (text). A directory of every operator the network models — central control, two regional dispatchers, a controller at every
// station, an operator at every yard and maintenance facility, and the crew of every live train — each with its OWN channel and message history.
//
// Replies are never invented. A request is parsed deterministically (keywords, no randomness, no model) into one of the operations of the unified
// command interface (`world.command`, the same one the panels use) and the operator answers with what that interface actually returned: the
// accepted request with its id and stage, or the refusal with its reason. Information requests are answered from the live simulation (platform
// occupancy, yard stock, a train's next stop). Voice can be added later by feeding recognised text to `radioSend` and reading `reply.text`; nothing
// in the railway engine depends on how the text was produced.
import { cpName, serviceLabel, stopsAhead, yardName, PUBLIC_NAME } from "./labels.js";
import { DEFAULT_LINES, fmtHM } from "./lines.js";
import { STAGES } from "./command.js";

const norm = (s) => String(s ?? "").toLowerCase().normalize("NFD").replace(/[̀-ͯ]/g, "").replace(/[^a-z0-9: ]+/g, " ").replace(/\s+/g, " ").trim();
const num = { one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10, eleven: 11, twelve: 12 };
const KIND_ORDER = { control: 0, dispatcher: 1, station: 2, yard: 3, maintenance: 4, crew: 5 };

export const radioOps = {
  get _radio() { return (this._radioState ??= { seq: 0, hist: new Map(), unread: new Map() }); },

  /** Every operator that can be called. `q` filters by words in the name / kind. Trains are the live ones only. */
  radioDirectory(q = "") {
    const out = [{ id: "control", kind: "control", name: "Network Control", sub: "central control · whole network" }];
    const uni = this.cps["UNI.union"]?.idx ?? 0;
    out.push({ id: "disp.east", kind: "dispatcher", name: "Eastern Dispatcher", sub: "Union – Kingston – Ottawa" }, { id: "disp.west", kind: "dispatcher", name: "Western Dispatcher", sub: "Union – Kitchener – London – Sarnia" });
    const seen = new Set();
    for (const [cp, s] of Object.entries(this.stations ?? {})) { if (seen.has(s.name)) continue; seen.add(s.name); out.push({ id: `stn.${cp}`, kind: "station", name: `${PUBLIC_NAME[stationKey(cp)] ?? s.name} station`, sub: "station controller", cp }); }
    for (const y of Object.values(this.D.yardGraph?.yards ?? {})) {
      const yr = this.yardRec(y.id), mx = y.kind === "maintenance";
      out.push({ id: `yard.${y.id}`, kind: mx ? "maintenance" : "yard", name: `${yardName(y.id)} ${mx ? "maintenance controller" : "yard operator"}`, sub: `${yr?.operator ?? ""} · ${this.stations[y.cp]?.name ?? y.cp}`, yard: y.id });
    }
    for (const t of this.trains.values()) if (t.phase !== "gone") { const l = serviceLabel(t.trip, { train: t, trips: this.trips }); out.push({ id: `crew.${t.id}`, kind: "crew", name: `${l.primary} crew`, sub: l.revenue ? l.secondary : "non-revenue move", train: t.id }); }
    const words = norm(q).split(" ").filter(Boolean);
    const rows = words.length ? out.filter((r) => { const h = norm(`${r.name} ${r.sub} ${r.kind}`); return words.every((w) => h.includes(w)); }) : out;
    void uni; return rows.sort((a, b) => KIND_ORDER[a.kind] - KIND_ORDER[b.kind]);
  },
  radioHistory(channel) { return this._radio.hist.get(channel) ?? []; },
  radioUnreadTotal() { let n = 0; for (const v of this._radio.unread.values()) n += v; return n; },
  radioUnread(channel) { return this._radio.unread.get(channel) ?? 0; },
  radioMarkRead(channel) { this._radio.unread.delete(channel); },
  _radioPush(channel, m) {
    const h = this._radio.hist.get(channel) ?? []; h.push({ id: ++this._radio.seq, t: this.t, ...m }); if (h.length > 120) h.shift(); this._radio.hist.set(channel, h); return h.at(-1);
  },
  /** An operator speaks unprompted (a real event: a refusal, a completion). Counts as unread until the channel is opened. */
  radioNotify(channel, text, extra = {}) { this._radioPush(channel, { dir: "in", text, ...extra }); this._radio.unread.set(channel, (this._radio.unread.get(channel) ?? 0) + 1); },

  /** The user transmits `text` on `channel`; the operator replies from simulation state. Returns the reply message. */
  radioSend(channel, text, { source = "radio" } = {}) {
    const dir = this.radioDirectory().find((d) => d.id === channel); if (!dir) return { ok: false, reason: "no such operator" };
    text = String(text ?? "").slice(0, 240).trim(); if (!text) return { ok: false, reason: "say something" };
    this._radioPush(channel, { dir: "out", text });
    let r; try { r = this._radioHandle(dir, text, source); } catch (e) { r = { text: `Say again, that request could not be processed (${e.message}).`, status: "refused" }; }
    const m = this._radioPush(channel, { dir: "in", text: r.text, status: r.status ?? "info", cmd: r.cmd ?? null, options: r.options ?? null });
    this._radio.unread.delete(channel);
    return { ok: true, reply: m };
  },

  /** Everything a station controller can tell you, read from the live world: platforms, arrivals, departures, upcoming services, staged equipment, pending requests, restrictions. */
  stationView(cp) {
    const info = this.cps[cp]; if (!info) return null;
    const lab = (t) => serviceLabel(t.trip, { train: t, trips: this.trips }), live = [...this.trains.values()].filter((t) => t.phase !== "gone");
    const platforms = (info.platformTracks ?? []).map((t) => { const o = this._yardOccupant(t, null); return { track: t, n: t.split(".T").pop(), train: o?.id ?? null, label: o ? lab(o).primary : null, state: o ? String(o.stage).replace(/_/g, " ") : "free" }; });
    const here = (t) => t.stopCp === cp || (t.stage === "line_idle" && (t.set?.at ?? t.trip?.origin) === cp && !t.moving);
    const arriving = live.filter((t) => !here(t) && (t.trip?.stops ?? []).slice((t.stopIdx ?? 0) + 1).find((s) => s.call || s.cp === t.trip.dest)?.cp === cp).map((t) => { const a = stopsAhead(t, { t: this.t }); return { train: t.id, label: lab(t).primary, eta: a.next?.etaClock ?? "", held: !!t.holdDep }; });
    const atStop = live.filter((t) => here(t));
    const departing = atStop.filter((t) => t.trip?.origin === cp || t.stage === "line_stop").map((t) => ({ train: t.id, label: lab(t).primary, dep: fmtHM(t.trip?.dep ?? this.t), held: t.holdDep ?? null, stage: String(t.stage).replace(/_/g, " ") }));
    const staged = atStop.filter((t) => t.stage === "line_idle").map((t) => ({ train: t.id, label: lab(t).primary, next: this.nextRevenueOf(t) ?? "no further working", held: t.holdDep ?? null }));
    const upcoming = this.ros.sets.flatMap((s) => s.trips.filter((t) => !t.kind && t.origin === cp && t.dep >= this.t - 300 && !["cancelled", "complete"].includes(t.state)).map((t) => ({ trip: t.id, label: serviceLabel(t, { trips: this.trips }).primary, dep: t.dep, clock: fmtHM(t.dep), state: t.state }))).sort((a, b) => a.dep - b.dep).slice(0, 5);
    const ids = new Set([...arriving, ...departing, ...staged].map((x) => x.train));
    const pending = this.ops.queue.filter((e) => e.train && ids.has(e.train) && !["refused", "cancelled", "failed"].includes(e.state)).map((e) => ({ id: e.id, ...this.commandStage(e), name: this.commandName(e), train: e.train })).filter((e) => e.stage !== "completed");
    const restrictions = [...departing, ...staged].filter((x) => x.held).map((x) => `${x.label}: departure held (${x.held})`);
    return { cp, name: this.stations[cp]?.name ?? cpName(cp), platforms, arriving, departing, staged, upcoming, pending, restrictions, free: platforms.filter((p) => !p.train).length };
  },

  // ----------------------------------------------------------------------------------------------------------------- understanding
  _radioHandle(dir, text, source) {
    const q = norm(text), speaker = this._speaker(dir);
    const train = this._radioTrain(dir, q), place = this._radioPlace(q), yard = dir.yard ?? this._radioYard(q) ?? (dir.cp ? this._yardAt(dir.cp) : null);
    const has = (...re) => re.some((r) => r.test(q));
    const nCoach = (() => { const m = q.match(/(\d{1,2})\s*(?:coach|car|bilevel)/) ?? q.match(/(one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve)\s*(?:coach|car)/); return m ? (num[m[1]] ?? Number(m[1])) : null; })();
    const when = this._radioWhen(q);
    const ask = (op, target, args, w = when) => this._radioCommand(speaker, source, { op, target, args, when: w });

    if (has(/^(help|what can)/, /\bwhat can i\b/)) return { text: `${speaker}: you can ask me for status, platform availability, ${dir.kind === "crew" ? "to hold, release, turn around, reposition, change line or head for maintenance" : dir.kind === "yard" || dir.kind === "maintenance" ? "to assemble a consist (e.g. \"assemble 9 coaches\"), disassemble one, stage a train, reserve stock, or send a train to maintenance" : "to hold or release a train, request a turnaround, reposition equipment, stage a train or an extra service"}.`, status: "info" };
    // ---- reservations
    if (has(/\breserve\b|\bbook\b/)) {
      const tr = train ?? (dir.train ? this.trains.get(dir.train) : null), cid = this._radioConsist(q) ?? tr?.consistId;
      if (!cid && !tr) return { text: `${speaker}: say what to reserve: "reserve consist <id>", or name a train.`, status: "refused" };
      const kind = this.nfleet.consists.has(cid) && !tr ? "consist" : "train", id = kind === "consist" ? cid : tr.id, hours = (q.match(/(\d+(?:\.\d+)?)\s*(?:h|hour)/) ?? [])[1] ?? 2;
      return ask("reserve", {}, { kind, id, hours: Number(hours), purpose: has(/express/) ? "reserved for a Kitchener express" : "reserved by controller" }, null);
    }
    if (has(/\b(release|return)\b.*(reserv|autonom)/, /\bunreserve\b/, /\bhand back\b/)) {
      const b = this.bookings().find((x) => (train && x.ids.includes(train.id)) || (x.ids.some((i) => q.includes(norm(i)))) ) ?? (this.bookings().length === 1 ? this.bookings()[0] : null);
      if (!b) return { text: `${speaker}: which reservation? Active: ${this.bookings().map((x) => `${x.id} ${x.label}`).join("; ") || "none"}.`, status: "refused" };
      return ask("release", {}, { id: b.id }, null);
    }
    // ---- information
    if (has(/platform/) && has(/avail|free|open|occup|which|status|clear|use/) && !has(/reposition|stage|send|move/)) return this._infoPlatforms(speaker, dir, place);
    if (has(/\bstatus\b|\breport\b|\bwhere\b|\binformation\b|\bsitrep\b|\bupdate\b/) || (has(/\bwhat\b.*\b(doing|next)\b/))) return this._infoStatus(speaker, dir, train);
    if (has(/\b(next|remaining)\b.*\bstop/, /\beta\b/) && (train || dir.train)) return this._infoStatus(speaker, dir, train);
    // ---- yard work
    if (has(/\bassembl|\bbuild\b|\bmake up\b|\bconsist\b.*\b(from|at)\b/) && !has(/disassembl/)) {
      if (!yard) return { text: `${speaker}: which yard should build it? Try "assemble 9 coaches at Willowbrook".`, status: "refused", options: this._yardOptions() };
      return ask("assemble", { yard }, { coaches: nCoach ?? 9 }, null);
    }
    if (has(/disassembl|break up|split the/)) { const cid = this._radioConsist(q) ?? train?.consistId; if (!cid) return { text: `${speaker}: name the consist to disassemble.`, status: "refused" }; return ask("disassemble", { yard: yard ?? this.shunting.yardOf(this.shunting._cutOf(cid)?.track.id)?.id }, { consist: cid }, null); }
    if (has(/\bcouple\b|\buncouple\b/)) return { text: `${speaker}: couplings are done by the shunter inside an assembly or move request; ask me to assemble or disassemble a consist.`, status: "refused" };
    if (has(/shunt/) && (train || dir.train)) return ask("shunting", { train: (train ?? this.trains.get(dir.train)).id }, {});
    if (has(/release.*(main ?line|service)|send.*mainline/) && this._radioConsist(q)) return ask("return", { yard }, { consist: this._radioConsist(q) }, null);
    // ---- train requests
    const tr = train ?? (dir.train ? this.trains.get(dir.train) : null);
    if (has(/\bhold\b|stand fast|stay put|do not depart|don t depart/)) { if (!tr) return this._needTrain(speaker); return ask("hold", { train: tr.id }, {}); }
    if (has(/\b(release|resume|proceed|continue|go ahead)\b|authori[sz]e.*depart|clear to depart/)) { if (!tr) return this._needTrain(speaker); return ask("resume", { train: tr.id }, {}); }
    if (has(/prepare.*depart|ready.*depart|get ready/)) {
      if (!tr) return this._needTrain(speaker);
      const held = !!tr.holdDep, next = this.nextRevenueOf(tr) ?? "its next working";
      return { text: `${speaker}: ${tr.label} (${next}) ${held ? `is held (${tr.holdDep}). Say "release" when you want it to go; it will then leave when its route and authority are clear.` : `is not held; it will depart on time when its route and authority are clear.`}`, status: "info" };
    }
    if (has(/turn ?around|turnaround|change ends|reverse/)) { if (!tr) return this._needTrain(speaker); return ask("turnaround", { train: tr.id }, {}); }
    if (has(/maintenance|\bservic(e|ing)\b.*\b(yard|tmc|rmf)|inspect/) && !has(/extra service/)) { if (!tr) return this._needTrain(speaker); const y = yard ?? this._maintFor(tr); if (!y) return { text: `${speaker}: no maintenance facility is available for ${tr.label}.`, status: "refused" }; return ask("maintenance", { train: tr.id }, { yard: y, heavy: has(/heavy/) }); }
    if (has(/storage|stable|store\b/) && !has(/stage/)) { if (!tr) return this._needTrain(speaker); return ask("storage", { train: tr.id }, {}); }
    if (has(/reposition|move .* to|send .* to|position|deadhead|\bstage\b|staging/)) {
      if (!tr) return this._needTrain(speaker);
      const cp = place?.cp; if (!cp) return { text: `${speaker}: where to? Name a station, e.g. "reposition to Union Station".`, status: "refused", options: this._stationOptions() };
      return ask("reposition", { train: tr.id }, { cp });
    }
    if (has(/\b(run|operate|start|dispatch|put|use)\b.*\b(service|express|kitchener|oshawa|lakeshore|line)\b|custom service|extra service|additional service|\bextra\b/) && !has(/change line|different line/)) {
      const lineId = this._radioLine(q); if (!lineId) return { text: `${speaker}: which line should it run? ${((this._lines ?? DEFAULT_LINES)).filter((l) => l.enabled !== false).map((l) => l.name).join("; ")}.`, status: "refused" };
      let cid = this._radioConsist(q), tr2 = train ?? (dir.train ? this.trains.get(dir.train) : null);
      if (!cid && !tr2) { const mine = this.bookings().filter((b) => b.kind === "consist" && (!yard || b.where === yard)); if (mine.length === 1) cid = mine[0].ref; }
      if (!cid && !tr2) return { text: `${speaker}: which equipment? Name a consist ("run consist GC-A1 as a Kitchener express") or call the train's crew.`, status: "refused" };
      const hold = !/(without|no) hold|immediately|right away/.test(q);
      return ask("service", {}, cid && !(tr2 && !this.nfleet.consists.has(cid)) ? { consist: cid, lineId, hold, reverse: /reverse|opposite/.test(q) } : { train: tr2.id, lineId, hold, reverse: /reverse|opposite/.test(q) }, when);
    }
    if (has(/change line|different line|reassign|assign.*line/)) {
      if (!tr) return this._needTrain(speaker);
      const lineId = this._radioLine(q); if (!lineId) return { text: `${speaker}: which line? ${((this._lines ?? DEFAULT_LINES)).map((l) => l.name).join(", ")}.`, status: "refused" };
      return ask("changeLine", { train: tr.id }, { lineId });
    }
    return { text: `${speaker}: I did not understand that. ${dir.kind === "crew" ? "Try: status, hold, release, turn around, reposition to Union Station, go to maintenance." : dir.kind === "station" ? "Try: platform availability, hold the <train>, release the <train>, status." : "Try: status, assemble 9 coaches, reserve consist <id>, hold the <train>."} (Say "help" for the list.)`, status: "refused" };
  },
  _needTrain(speaker) { return { text: `${speaker}: which train? Name it as on the board (for example "KI — Kitchener Express" or "VIA 50") or call its crew directly.`, status: "refused" }; },
  _speaker(dir) { return dir.kind === "crew" ? "Crew" : dir.kind === "control" ? "Network Control" : dir.kind === "dispatcher" ? dir.name : dir.name.replace(/ (station|yard operator|maintenance controller)$/, "") + (dir.kind === "station" ? " controller" : dir.kind === "maintenance" ? " maintenance" : " yard"); },

  /** Send the request through the unified command interface and phrase what it returned. */
  _radioCommand(speaker, source, req) {
    const when = req.when ?? { mode: "now" }, r = this.command({ source, op: req.op, target: req.target, args: req.args, when });
    if (!r.ok) return { text: `${speaker}: Unable — ${r.reason}.${r.alternatives?.length ? ` ${r.alternatives.join(" ")}` : ""}`, status: "refused", cmd: r.id };
    const e = r.entry, what = this._describe(req, e, r);
    return { text: `${speaker}: Accepted ${r.id} — ${what}`, status: "accepted", cmd: r.id };
  },
  _describe(req, e, r) {
    const a = req.args ?? {}, tr = req.target?.train ? this.trains.get(req.target.train) : null, who = tr ? serviceLabel(tr.trip, { train: tr, trips: this.trips }).primary : "";
    switch (req.op) {
      case "hold": return `${who} will not depart until released.`;
      case "resume": return `${who} released; it departs when route and authority are clear.`;
      case "turnaround": return `${who} will change ends${e.at > this.t ? ` at ${fmtHM(e.at)}` : " when it next stands"}.`;
      case "reposition": return `${who} positions to ${cpName(a.cp)}${e.at > this.t ? ` from ${fmtHM(e.at)}` : ""}.`;
      case "service": return `${a.consist ?? who} will run ${serviceLabel(r.result.trip, { trips: this.trips }).primary} departing ${fmtHM(r.result.dep)}${r.result.held ? "; it will wait for your departure authorization" : ""}.`;
      case "changeLine": return `${who} takes the next waiting departure of that line.`;
      case "maintenance": return `${who} goes to ${yardName(a.yard)} after its current working.`;
      case "storage": return `${who} returns to storage after its current working.`;
      case "shunting": return `${who} is handed to the yard shunter.`;
      case "assemble": return `${a.coaches ?? 9} coaches, a locomotive and a cab car are being assembled at ${yardName(req.target.yard)}${r.result?.late ? " (it will be late)" : ""}.`;
      case "disassemble": return `${a.consist} is being broken up.`;
      case "reserve": return `${r.result?.booking?.label} reserved ${r.result?.note}.`;
      case "release": return "reservation released; equipment is back with autonomous fleet management.";
      default: return "request recorded.";
    }
  },
  /** Live stage of a radio message's request, for the panel. */
  radioCommandStage(cmdId) { const e = this.commandEntry(cmdId); return e ? { stage: e.stage, label: e.label, detail: e.detail } : null; },

  // ----------------------------------------------------------------------------------------------------------------- answers from state
  _infoPlatforms(speaker, dir, place) {
    const cp = place?.cp ?? dir.cp; if (!cp || !this.cps[cp]) return { text: `${speaker}: which station? Say "platform availability at Oshawa".`, status: "refused", options: this._stationOptions() };
    const info = this.cps[cp], rows = (info.platformTracks ?? []).map((t) => { const o = this._yardOccupant(t, null); return `track ${t.split(".T").pop()}: ${o ? `${serviceLabel(o.trip, { train: o, trips: this.trips }).primary} (${o.stage === "line_stop" ? "at the platform" : String(o.stage).replace(/_/g, " ")})` : "free"}`; });
    const next = this.ros.sets.flatMap((s) => s.trips.filter((t) => !t.kind && t.origin === cp && t.dep >= this.t && t.state !== "cancelled")).sort((a, b) => a.dep - b.dep)[0];
    return { text: `${this.stations[cp]?.name ?? cpName(cp)}: ${rows.join("; ") || "no platform data"}.${next ? ` Next departure ${serviceLabel(next, { trips: this.trips }).primary} at ${fmtHM(next.dep)}.` : ""}`, status: "info" };
  },
  _infoStatus(speaker, dir, train) {
    const tr = train ?? (dir.train ? this.trains.get(dir.train) : null);
    if (tr && tr.phase !== "gone") {
      const l = serviceLabel(tr.trip, { train: tr, trips: this.trips }), d = this.trainDirectory().find((x) => x.id === tr.id), later = d?.lateMin ? `${d.lateMin} min late` : "on time";
      return { text: `${l.primary}: ${String(tr.stage).replace(/_/g, " ")}${d?.place ? ` at ${d.place}` : ""}${d?.next ? `, next stop ${d.next}` : ""}, ${later}${tr.holdDep ? `, departure held (${tr.holdDep})` : ""}. Next working: ${this.nextRevenueOf(tr) ?? "none booked"}.`, status: "info" };
    }
    if (dir.kind === "yard" || dir.kind === "maintenance") {
      const v = this.yardView(dir.yard); if (!v) return { text: `${speaker}: no data.`, status: "refused" };
      const free = v.tracks.filter((t) => t.role === "stabling" && !t.cuts.length).length;
      return { text: `${v.name}: ${v.loose.loco} locomotives, ${v.loose.coach} coaches, ${v.loose.cab} cab cars loose; ${v.consists.length} consists; ${free} free stabling tracks; ${v.pending.length} shunting moves and ${v.jobs.length} assembly jobs active; ${v.maintenance.length} in maintenance. Reserved by you: ${this.bookings().filter((b) => b.where === dir.yard).length}.`, status: "info" };
    }
    if (dir.kind === "station") return this._infoPlatforms(speaker, dir, null);
    const live = [...this.trains.values()].filter((t) => t.phase !== "gone"), late = live.filter((t) => (t.lateS ?? 0) > 300).length, held = live.filter((t) => t.holdDep).length;
    return { text: `${speaker}: ${live.length} trains on the network, ${late} more than 5 min late, ${held} held, ${this.bookings().length} reservations, ${this.ops.queue.filter((e) => e.state === "pending").length} requests queued.`, status: "info" };
  },

  // ----------------------------------------------------------------------------------------------------------------- matching helpers
  _radioTrain(dir, q) {
    if (dir.train) return this.trains.get(dir.train) ?? null;
    let best = null;
    for (const t of this.trains.values()) {
      if (t.phase === "gone") continue;
      const l = serviceLabel(t.trip, { train: t, trips: this.trips });
      const keys = [norm(l.primary), norm(t.label), norm(t.id), norm(t.set?.id ?? ""), norm(t.consistId ?? "")].filter(Boolean);
      const full = keys.find((k) => k.length > 1 && q.includes(k)); if (full) { const sc = full.length; if (!best || sc > best.sc) best = { t, sc }; continue; }
      const m = l.number != null ? new RegExp(`\\b(via )?${l.number}\\b`).test(q) : false; if (m && (!best || best.sc < 3)) best = { t, sc: 3 };
    }
    return best?.t ?? null;
  },
  _radioConsist(q) { for (const c of this.nfleet.consists.keys()) if (q.includes(norm(c))) return c; return null; },
  _radioPlace(q) {
    let best = null;
    for (const [cp, s] of Object.entries(this.stations ?? {})) {
      const names = [norm(s.name), norm(PUBLIC_NAME[stationKey(cp)] ?? ""), norm(stationKey(cp).replace(/-/g, " "))].filter(Boolean);
      for (const n of names) if (n && new RegExp(`\\b${n}\\b`).test(q) && (!best || n.length > best.n)) best = { cp, n: n.length };
    }
    if (!best && /\bunion\b|\btoronto\b/.test(q)) return { cp: "UNI.union" };
    return best;
  },
  _radioYard(q) {
    for (const y of Object.values(this.D.yardGraph?.yards ?? {})) { const n = norm(yardName(y.id)); if (n && q.includes(n)) return y.id; }
    if (/willowbrook/.test(q)) return "go.willowbrook-rmf"; if (/\btmc\b|toronto maintenance/.test(q)) return "via.toronto-maintenance-centre"; return null;
  },
  _yardAt(cp) { const ys = Object.values(this.D.yardGraph?.yards ?? {}).filter((y) => y.cp === cp); return ys.length === 1 ? ys[0].id : null; },
  _maintFor(tr) { const svc = tr.set?.service ?? "via"; const y = Object.values(this.D.yardGraph?.yards ?? {}).find((x) => x.kind === "maintenance" && (svc === "go") === x.id.startsWith("go.")); return y?.id ?? null; },
  _radioLine(q) { const ls = (this._lines ?? DEFAULT_LINES); let best = null; for (const l of ls) { const hit = [norm(l.name), norm(l.code ?? "")].filter((x) => x.length > 1).some((n) => q.includes(n)); if (hit && (!best || l.name.length > best.name.length)) best = l; } if (!best && /kitchener|\bki\b/.test(q)) best = ls.find((l) => /kitchener/i.test(l.name)); if (!best && /oshawa|lakeshore|\ble\b/.test(q)) best = ls.find((l) => /lakeshore/i.test(l.name)); return best?.id ?? null; },
  _radioWhen(q) {
    const at = q.match(/\bat (\d{1,2}):?(\d{2})\b/); if (at) return { mode: "at", clock: `${at[1]}:${at[2]}` };
    const inn = q.match(/\bin (\d{1,3}) ?(?:min|minute)/); if (inn) return { mode: "in", minutes: Number(inn[1]) };
    if (/after (the )?(current|this) (service|trip|working)|after service/.test(q)) return { mode: "now" };
    return { mode: "now" };
  },
  _stationOptions() { return Object.values(this.stations ?? {}).slice(0, 8).map((s) => s.name); },
  _yardOptions() { return Object.values(this.D.yardGraph?.yards ?? {}).map((y) => yardName(y.id)); },
};
const stationKey = (cp) => String(cp).split(".").pop().toLowerCase();
export { STAGES };

// The operations menu opened by right click / press-and-hold: what you can do with the thing under the pointer, built from the live world.
// Every action goes through the SAME paths as the panels (the unified command system `world.command`, the radio channels, the camera);
// nothing here moves a vehicle or touches the interlocking directly, and a refusal's reason is shown instead of an action being forced.
//   item: { id, label, hint?, disabled?, why?, run?(api), info?(): string[], children?: item[] }
//   api : { view, say, callOperator(channel), open?(what) }
import { serviceLabel, yardName, stageText } from "../network/labels.js";
import { explainTrain } from "../network/explain.js";
import { DEFAULT_LINES } from "../network/lines.js";
import { COMMANDS } from "../network/opscmd.js";

const send = (w, api, op, train, args = {}, ok = null) => { const r = w.command({ source: "gui", op, target: { train }, args, when: { mode: "now" } }); api.say(r.ok ? (ok ?? `${COMMANDS[op]?.name ?? op}: ordered`) : (r.reason ?? "Not possible right now")); return r; };
/** One command as a menu entry: disabled with the simulation's own reason when a preview says it cannot be done. */
function cmdItem(w, id, label, op, train, args = {}, hint) {
  const pv = w.previewCommand(train, op, args), bad = pv && pv.ok === false;
  return { id, label, hint, disabled: !!bad, why: bad ? pv.reason : undefined, run: (api) => send(w, api, op, train, args) };
}

export function trainMenu(world, rt, t) {
  const w = world, tr = w.trains.get(t.train); if (!tr || tr.phase === "gone") return [{ id: "gone", label: "This train has left the network", disabled: true }];
  const lab = serviceLabel(tr.trip, { train: tr, trips: w.trips }), service = tr.set?.service ?? "via", held = !!tr.holdDep, ex = explainTrain(w, tr);
  const stations = rt.places.filter((p) => ["station", "hub"].includes(p.kind)), yards = rt.places.filter((p) => p.kind === "yard" && p.yard && p.layout !== "unverified" && (service === "go") === String(p.yard).startsWith("go."));
  const lines = (w._lines ?? DEFAULT_LINES).filter((l) => l.enabled && l.service === service && l.id !== tr.trip?.lineId);
  const auth = tr.maDistance?.();
  return [
    { id: "follow", label: "Follow this train", hint: "F", run: (api) => { api.view.follow(tr.id); api.setFollow?.(tr.id); } },
    { id: "inspect", label: "Inspect train and status", info: () => [`${lab.primary}${lab.secondary ? ` · ${lab.secondary}` : ""}`, ex.state, ex.why, ex.waitingFor ? `Waiting for: ${ex.waitingFor}` : "", ex.next ?? ""].filter(Boolean) },
    { id: "authority", label: "Movement authority and status", info: () => [`Status: ${held ? `held (${tr.holdDep})` : stageText(tr.stage)}`, `Speed: ${Math.round(tr.speedKmh())} km/h`, Number.isFinite(auth) ? `Authority ahead: ${Math.max(0, Math.round(auth))} m (set by the signalling system)` : "Authority: none issued", `Current working: ${lab.primary}`, `Late: ${Math.round((tr.lateS ?? 0) / 60)} min`] },
    { id: "radio", label: "Contact the train crew", run: (api) => api.callOperator(`crew.${tr.id}`) },
    held ? cmdItem(w, "release", "Release the departure", "resume", tr.id) : cmdItem(w, "hold", "Hold the departure", "hold", tr.id),
    { id: "reassign", label: "Reassign service…", disabled: !lines.length, why: lines.length ? undefined : "No other line is running for this operator", children: lines.map((l) => cmdItem(w, `line.${l.id}`, `${l.code} · ${l.name}`, "changeLine", tr.id, { lineId: l.id })) },
    { id: "reposition", label: "Request repositioning…", children: stations.map((p) => cmdItem(w, `rp.${p.id}`, p.name, "reposition", tr.id, { cp: p.cp })) },
    { id: "maintenance", label: "Request maintenance…", disabled: !yards.length, why: yards.length ? undefined : "No maintenance facility available for this operator", children: yards.map((y) => cmdItem(w, `mx.${y.id}`, yardName(y.yard), "maintenance", tr.id, { yard: y.yard })) },
    cmdItem(w, "shunting", "Request shunting", "shunting", tr.id),
    cmdItem(w, "turn", "Turn the train around", "turnaround", tr.id),
    cmdItem(w, "store", "Return to storage", "storage", tr.id),
  ];
}
export function placeMenu(world, rt, p) {
  const w = world, isYard = p.kind === "yard", items = [{ id: "look", label: isYard ? "Look at this yard" : "Look at this station", run: (api) => { api.view.goTo(p, { dist: 90 }); rt.setFocus("place", p.id); api.setFollow?.(null); } }];
  if (isYard && p.yard) {
    items.push({ id: "radio", label: "Contact the yard operator", run: (api) => api.callOperator(`yard.${p.yard}`) });
    items.push({ id: "yard", label: "Yard contents and work", info: () => { const v = w.yardView?.(p.yard); if (!v) return ["No information for this yard"]; return [`${v.name} · ${v.operator}`, `${v.consists.length} consists on ${v.tracks.length} tracks`, `Loose vehicles: ${Object.entries(v.loose).map(([k, n]) => `${n} ${k}`).join(", ")}`, `${v.jobs.length} assembly jobs · ${v.pending.length} planned moves · ${v.maintenance.length} in maintenance`, ...v.upcoming.slice(0, 3).map((u) => `Next departure ${u.label ?? u.trip}`)]; } });
  } else if (p.cp) {
    items.push({ id: "radio", label: "Contact the station controller", run: (api) => api.callOperator(`stn.${p.cp}`) });
    items.push({ id: "occupancy", label: "Platform occupancy and reservations", info: () => { const v = w.stationView?.(p.cp); if (!v) return ["No information for this station"]; return [`${v.name}: ${v.free} of ${v.platforms.length} platforms free`, ...v.platforms.map((x) => `Platform ${x.n}: ${x.label ? `${x.label} (${x.state})` : "free"}`), ...v.arriving.slice(0, 3).map((a) => `Arriving: ${a.label} ${a.eta ?? ""}`), ...v.departing.slice(0, 3).map((d) => `Departing: ${d.label} ${d.dep}${d.held ? ` (held: ${d.held})` : ""}`), ...v.restrictions]; } });
  }
  return items;
}
export function platformMenu(world, rt, t) {
  const p = t.place, items = [{ id: "info", label: `Platform ${t.id} occupancy`, info: () => { const cp = p?.cp; const v = cp ? world.stationView?.(cp) : null; const pl = v?.platforms.find((x) => String(x.n) === String(t.id)); return [pl?.label ? `${pl.label} is at this platform (${pl.state})` : "This platform is free", ...(v ? [`${v.free} of ${v.platforms.length} platforms free at ${v.name}`] : [])]; } }];
  return p ? [...items, ...placeMenu(world, rt, p)] : items;
}
export function signalMenu(world, rt, t) {
  const sg = world.signalById?.(t.id); if (!sg) return [{ id: "none", label: "Signal not available", disabled: true }];
  const held = world.heldSignals?.has(t.id), a = held ? 0 : world.aspectOf(sg), name = ["Stop", "Restricting", "Approach", "Advance approach", "Clear"][a] ?? "";
  return [
    { id: "aspect", label: `Signal ${String(sg.label).replace(" (home)", "")}: ${name}`, info: () => [`Showing: ${name}`, held ? "Held at danger by control" : "Set automatically by the interlocking", "A signal only clears when the route ahead is free and locked for the train."] },
    { id: "hold", label: held ? "Release the signal" : "Hold at danger", run: (api) => { world.holdSignal(t.id, !held); api.say(held ? "Signal released" : "Signal held at danger"); } },
    { id: "radio", label: "Contact the dispatcher", run: (api) => api.callOperator("disp.east") },
  ];
}
export function switchMenu(world, rt, t) {
  const sw = world.net.switches[t.node]; if (!sw) return [{ id: "none", label: "Turnout not available", disabled: true }];
  return [
    { id: "status", label: `Turnout ${String(t.node).replace(/^[A-Z]+\./, "")}: ${sw.blocked ? "out of service" : sw.position}`, info: () => [sw.blocked ? `Out of service: ${sw.blocked}` : `Set ${sw.position}`, "Turnouts are locked by the interlocking while a route is set over them."] },
    { id: "throw", label: `Throw to ${sw.position === "normal" ? "reverse" : "normal"}`, run: (api) => { const r = world.throwSwitch(t.node, sw.position === "normal" ? "reverse" : "normal"); api.say(r?.ok === false ? r.reason : "Turnout thrown"); } },
    { id: "inspect", label: "Send an inspection", run: (api) => { const r = world.inspectSwitch(t.node); api.say(r?.ok === false ? r.reason : "Technician dispatched"); } },
    { id: "tag", label: sw.blocked ? "Return to service" : "Tag out of service", run: () => world.tagSwitch(t.node, sw.blocked ? null : "tagged out by control") },
  ];
}
export function groundMenu() {
  const items = [{ id: "reset", label: "Reset camera", hint: "R", run: (api) => api.view.resetCamera() }];
  return items;
}
/** The menu for whatever was picked (null = open ground). */
export function menuFor(world, rt, t) {
  if (!t || t.kind === "ground") return { title: "Camera", items: groundMenu() };
  switch (t.kind) {
    case "car": { const tr = world.trains.get(t.train); const l = tr ? serviceLabel(tr.trip, { train: tr, trips: world.trips }) : null; return { title: l?.primary ?? "Train", sub: l?.secondary, items: trainMenu(world, rt, t) }; }
    case "platform": return { title: `Platform ${t.id}`, sub: t.place?.name, items: platformMenu(world, rt, t) };
    case "place": return { title: t.place.name, sub: t.place.kind === "yard" ? "Yard" : "Station", items: placeMenu(world, rt, t.place) };
    case "signal": return { title: "Signal", items: signalMenu(world, rt, t) };
    case "switch": return { title: "Turnout", items: switchMenu(world, rt, t) };
    case "track": return { title: t.place ? `Track at ${t.place.name}` : "Track", items: t.place ? placeMenu(world, rt, t.place) : [{ id: "reset", label: "Reset camera", run: (api) => api.view.resetCamera() }] };
    default: return { title: "Object", items: groundMenu() };
  }
}

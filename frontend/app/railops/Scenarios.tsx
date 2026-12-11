"use client";
/* eslint-disable @typescript-eslint/no-explicit-any */
import { useEffect, useState } from "react";
import { PRESETS, BASIS_TEXT, presetById } from "../../lib/railops/network/presets.js";
import { validateCheckpoint, MAX_CHECKPOINT_BYTES } from "../../lib/railops/network/session.js";
import { fmtClock } from "../../lib/railops/network/labels.js";

const IDX = "railops.checkpoints.v1", KEY = (n: string) => `railops.checkpoint.v1.${n}`;
const b64 = (s: string) => btoa(unescape(encodeURIComponent(s))), unb64 = (s: string) => decodeURIComponent(escape(atob(s)));
export const sharedFromHash = () => { try { const m = /^#cp=([\w+/=-]+)$/.exec(window.location.hash); if (!m) return null; const v = validateCheckpoint(unb64(m[1].replace(/-/g, "+"))); return v.ok ? v.checkpoint : null; } catch { return null; } };

/** Ready-to-play scenarios, and checkpoints you can save, restore and share. A checkpoint stores what you did and the clock, never vehicle positions:
 *  restoring rebuilds the railway and replays your actions, and is refused if the result does not match what was saved. */
export default function Scenarios({ rt, onLaunch, onRestore, onClose, say, shared }: any) {
  const [saved, setSaved] = useState<{ name: string; at: string; t: number }[]>([]);
  const [name, setName] = useState("");
  const [msg, setMsg] = useState("");
  useEffect(() => { try { setSaved(JSON.parse(localStorage.getItem(IDX) ?? "[]")); } catch { setSaved([]); } }, []);
  const cur = rt.preset ? presetById(rt.preset) : null;
  const persist = (list: any[]) => { setSaved(list); localStorage.setItem(IDX, JSON.stringify(list)); };
  const save = () => {
    const n = (name || `Checkpoint ${fmtClock(rt.world.t)}`).replace(/[^\w .,'()&+-]/g, "").trim().slice(0, 60) || "Checkpoint", cp = rt.checkpoint(n, { mode: "free", focus: rt.focus?.id ?? null }), text = JSON.stringify(cp);
    if (text.length > MAX_CHECKPOINT_BYTES) { setMsg("This session has too many recorded actions to save as a checkpoint."); return; }
    try { localStorage.setItem(KEY(n), text); } catch { setMsg("Browser storage is full or blocked: use Download instead."); return; }
    persist([{ name: n, at: cp.savedAt, t: cp.t }, ...saved.filter((x) => x.name !== n)].slice(0, 20)); setName(""); setMsg(`Saved “${n}” at ${fmtClock(cp.t)}.`);
  };
  const load = (text: string | null) => { if (!text) { setMsg("That checkpoint is no longer in this browser."); return; } const v = validateCheckpoint(text); if (!v.ok) { setMsg(`Cannot restore: ${v.errors[0]}`); return; } onRestore(v.checkpoint); };
  const dl = (cp: any, n: string) => { const a = document.createElement("a"); a.href = URL.createObjectURL(new Blob([JSON.stringify(cp)], { type: "application/json" })); a.download = `railops-${n.replace(/\W+/g, "-").toLowerCase()}.json`; a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 3000); };
  const link = async () => { const text = JSON.stringify(rt.checkpoint(name || "Shared scenario", { mode: "free", focus: rt.focus?.id ?? null })), enc = b64(text).replace(/\+/g, "-"); if (enc.length > 7000) { setMsg("Too long for a link: use Download and send the file."); return; } const url = `${window.location.origin}${window.location.pathname}#cp=${enc}`; try { await navigator.clipboard.writeText(url); setMsg("Link copied. Anyone opening it gets this scenario rebuilt and verified."); } catch { setMsg(url); } };
  return (
    <div className="roModal" role="dialog" aria-label="Scenarios" onClick={onClose}>
      <div className="roCard wide" onClick={(e) => e.stopPropagation()}>
        <header><strong>Scenarios</strong><button className="roBtn sm" onClick={onClose} aria-label="Close">✕</button></header>
        {shared && <div className="roBanner"><b>Shared scenario “{shared.name}”</b> at {fmtClock(shared.t)}. <button className="roBtn sm primary" onClick={() => onRestore(shared)}>Open it</button></div>}
        {cur && <p className="sub">Now running: <b>{cur.name}</b> <span className={`chip ${cur.basis === "hypothetical" ? "warn" : "on"}`}>{BASIS_TEXT[cur.basis as keyof typeof BASIS_TEXT]}</span></p>}
        <div className="roPresets">
          {PRESETS.map((p: any) => (
            <article key={p.id} className={rt.preset === p.id ? "now" : ""}>
              <h5>{p.name}</h5>
              <span className={`chip ${p.basis === "hypothetical" ? "warn" : "on"}`} title={p.basis === "hypothetical" ? "A what-if. It is not a service that operates." : "Follows published service patterns, simplified."}>{BASIS_TEXT[p.basis as keyof typeof BASIS_TEXT]}</span>
              <p>{p.blurb}</p>
              <button className="roBtn sm primary" onClick={() => onLaunch(p.id)}>Play from {p.clock}</button>
            </article>
          ))}
        </div>
        <h4>Your scenarios</h4>
        <div className="roRow"><input type="text" maxLength={60} placeholder="Name this moment" value={name} onChange={(e) => setName(e.target.value)} aria-label="Checkpoint name" /><button className="roBtn sm primary" onClick={save}>Save checkpoint</button><button className="roBtn sm" onClick={link}>Copy share link</button><button className="roBtn sm" onClick={() => dl(rt.checkpoint(name || "Checkpoint", { mode: "free", focus: rt.focus?.id ?? null }), name || "checkpoint")}>Download</button>
          <label className="roBtn sm" style={{ cursor: "pointer" }}>Open file<input type="file" accept="application/json,.json" hidden onChange={async (e) => { const f = e.target.files?.[0]; e.target.value = ""; if (!f) return; if (f.size > MAX_CHECKPOINT_BYTES) { setMsg("That file is too large to be a checkpoint."); return; } load(await f.text()); }} /></label></div>
        {saved.length > 0 && <ul className="roSaved">{saved.map((x) => <li key={x.name}><span className="grow"><b>{x.name}</b><small>{fmtClock(x.t)} · {x.at.slice(0, 16).replace("T", " ")}</small></span><button className="roBtn sm" onClick={() => load(localStorage.getItem(KEY(x.name)))}>Restore</button><button className="roBtn sm danger" aria-label={`Delete ${x.name}`} onClick={() => { localStorage.removeItem(KEY(x.name)); persist(saved.filter((y) => y.name !== x.name)); }}>✕</button></li>)}</ul>}
        {msg && <p className="roNote" role="status">{msg}</p>}
        <p className="sub">Restoring rebuilds the railway and replays what you did, so trains are always where the simulation puts them. If a saved state cannot be reproduced exactly it is refused and your current simulation is left alone.</p>
      </div>
    </div>
  );
}

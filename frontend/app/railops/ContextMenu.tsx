"use client";
/* eslint-disable @typescript-eslint/no-explicit-any */
import { useEffect, useRef, useState } from "react";

/** Operations menu at the pointer. Sub-lists open inline (works the same with a mouse or a finger); information items open a short readout. */
export default function ContextMenu({ menu, api, onClose }: { menu: any; api: any; onClose: () => void }) {
  const ref = useRef<HTMLDivElement>(null);
  const [open, setOpen] = useState<string | null>(null);
  const [info, setInfo] = useState<{ title: string; lines: string[] } | null>(null);
  const [pos, setPos] = useState({ x: menu.x, y: menu.y });
  useEffect(() => {                                                      // keep the menu on screen
    const el = ref.current; if (!el) return; const r = el.getBoundingClientRect(), vw = window.innerWidth, vh = window.innerHeight;
    setPos({ x: Math.max(8, Math.min(menu.x, vw - r.width - 8)), y: Math.max(8, Math.min(menu.y, vh - r.height - 8)) });
  }, [menu, open, info]);
  useEffect(() => {
    const off = (e: PointerEvent) => { if (ref.current && !ref.current.contains(e.target as Node)) onClose(); };
    const t = window.setTimeout(() => window.addEventListener("pointerdown", off, true), 0);
    return () => { window.clearTimeout(t); window.removeEventListener("pointerdown", off, true); };
  }, [onClose]);
  const run = (it: any) => { if (it.disabled) return; if (it.info) { setInfo({ title: it.label, lines: it.info() }); return; } if (it.children) { setOpen(open === it.id ? null : it.id); return; } it.run?.(api); onClose(); };
  return (
    <div ref={ref} className="roMenu" style={{ transform: `translate(${pos.x}px, ${pos.y}px)` }} role="menu" aria-label={`Operations for ${menu.title}`}>
      <header><b>{menu.title}</b>{menu.sub && <small>{menu.sub}</small>}</header>
      {info ? (
        <div className="roMenuInfo">
          <button className="roLink" onClick={() => setInfo(null)}>‹ Back</button>
          <h5>{info.title}</h5>
          {info.lines.map((l, i) => <p key={i}>{l}</p>)}
        </div>
      ) : (
        <ul>
          {menu.items.map((it: any) => (
            <li key={it.id}>
              <button role="menuitem" className={`roMenuItem ${it.disabled ? "off" : ""}`} aria-disabled={it.disabled || undefined} aria-expanded={it.children ? open === it.id : undefined} title={it.why} onClick={() => run(it)}>
                <span>{it.label}</span>{it.hint && <kbd>{it.hint}</kbd>}{it.children && <i>{open === it.id ? "▾" : "▸"}</i>}
              </button>
              {it.disabled && it.why && <small className="roMenuWhy">{it.why}</small>}
              {open === it.id && it.children && (
                <ul className="roSub">
                  {it.children.map((c: any) => <li key={c.id}><button role="menuitem" className={`roMenuItem ${c.disabled ? "off" : ""}`} aria-disabled={c.disabled || undefined} title={c.why} onClick={() => run(c)}><span>{c.label}</span></button>{c.disabled && c.why && <small className="roMenuWhy">{c.why}</small>}</li>)}
                </ul>
              )}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

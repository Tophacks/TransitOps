"use client";
import type { EngineSnapshot } from "../../../lib/railops/engine.ts";

const STATE_COLOR: Record<string, string> = { free: "#233340", reserved: "#e8c274", occupied: "#f08e8e", closed: "#8a5cf0" };

/** Linear track-occupancy diagram: every block, coloured by state; single-track blocks are drawn thinner. */
export default function OccupancyStrip({ snap, length, onSelectTrain }: { snap: EngineSnapshot | null; length: number; onSelectTrain: (id: string) => void }) {
  if (!snap) return null;
  const W = 1000;
  const x = (s: number) => (s / length) * W;
  // labels of trains close together go on separate rows so they never print over each other
  const rows = new Map<string, number>(), lastX: number[] = [];
  for (const t of [...snap.trains].sort((a, b) => a.noseS - b.noseS)) {
    const lx = x(t.noseS); let r = 0;
    while (lastX[r] !== undefined && lx - lastX[r] < 52) r++;
    lastX[r] = lx; rows.set(t.id, r);
  }
  const H = 64 + 11 * Math.max(0, lastX.length - 1);
  return (
    <svg className="roStrip" viewBox={`0 0 ${W} ${H}`} role="img" aria-label="Track occupancy by block">
      {snap.blocks.map((b) => (
        <g key={b.id}>
          <rect x={x(b.s0) + 0.5} y={b.tracks === 2 ? 16 : 24} width={Math.max(1, x(b.s1) - x(b.s0) - 1)} height={b.tracks === 2 ? 20 : 12} fill={STATE_COLOR[b.state]} rx="1.5">
            <title>{`${b.id} (${b.kind}, ${b.tracks === 1 ? "single" : "double"} track): ${b.state}${b.trainIds.length ? " — " + b.trainIds.join(", ") : ""}`}</title>
          </rect>
          {b.kind !== "plain" && <text x={(x(b.s0) + x(b.s1)) / 2} y={11} textAnchor="middle" fontSize="9" fill="#8ea0ac">{b.id}</text>}
        </g>
      ))}
      {snap.trains.map((t) => (
        <g key={t.id} onClick={() => onSelectTrain(t.id)} style={{ cursor: "pointer" }}>
          <rect x={Math.min(x(t.noseS), x(t.tailS))} y={40} width={Math.max(3, Math.abs(x(t.noseS) - x(t.tailS)))} height={6} fill="#75e0bd" />
          <text x={x(t.noseS)} y={58 + 11 * (rows.get(t.id) ?? 0)} textAnchor="middle" fontSize="10" fill="#edf4f7">{t.dir > 0 ? `${t.serviceId} ▸` : `◂ ${t.serviceId}`}</text>
        </g>
      ))}
    </svg>
  );
}

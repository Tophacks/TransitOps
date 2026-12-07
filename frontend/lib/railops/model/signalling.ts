// Simplified fixed-block reservation system (TEMPORARY ABSTRACTION, UR-08).
//
// What it models: a train must hold a reservation for every block it occupies or is about to enter. A block is
// granted if (a) it is free in the train's direction (2-track blocks have one track per direction; single-track blocks
// are exclusive), (b) no train running the opposite way holds any block of the same single-track section, and
// (c) it is not closed. Station blocks are limited by platform availability instead.
// What it does not model: aspects, interlocking routes, switch positions, overlaps, train detection, ETCS/CTC.
import type { BlockDef, Dir, StationDef } from "../core/types.ts";

export interface Holder { trainId: string; dir: Dir; occupied: boolean; platformId?: string }
export type Denial = { reason: "closed" | "occupied" | "opposing_in_section" | "no_platform" | "platform_requested_busy"; by?: string };

export class BlockSystem {
  readonly blocks: BlockDef[];
  readonly byId = new Map<string, BlockDef>();
  readonly holders = new Map<string, Holder[]>();
  readonly closed = new Set<string>();
  private readonly stations: Map<string, StationDef>;
  private readonly sections = new Map<string, BlockDef[]>();
  /** Accumulated seconds each block was occupied by at least one train (for utilisation analytics). */
  readonly occupiedSeconds = new Map<string, number>();

  constructor(blocks: BlockDef[], stations: Map<string, StationDef>) {
    this.blocks = blocks;
    this.stations = stations;
    for (const b of blocks) {
      this.byId.set(b.id, b);
      this.holders.set(b.id, []);
      this.occupiedSeconds.set(b.id, 0);
      if (b.sectionId) {
        if (!this.sections.has(b.sectionId)) this.sections.set(b.sectionId, []);
        this.sections.get(b.sectionId)!.push(b);
      }
    }
  }

  holdersOf(blockId: string): Holder[] { return this.holders.get(blockId) ?? []; }
  holds(blockId: string, trainId: string): Holder | undefined { return this.holdersOf(blockId).find((h) => h.trainId === trainId); }

  canReserve(block: BlockDef, trainId: string, dir: Dir, preferredPlatform?: string | null, strictPlatform = false): Denial | null {
    if (this.closed.has(block.id)) return { reason: "closed" };
    const hs = this.holdersOf(block.id).filter((h) => h.trainId !== trainId);
    if (block.kind === "station") {
      const st = this.stations.get(block.stationId ?? "");
      const free = (st?.platforms ?? []).filter((p) => !hs.some((h) => h.platformId === p.id));
      if (!free.length) return { reason: "no_platform", by: hs[0]?.trainId };
      if (strictPlatform && preferredPlatform && !free.some((p) => p.id === preferredPlatform))
        return { reason: "platform_requested_busy", by: hs.find((h) => h.platformId === preferredPlatform)?.trainId };
      return null;
    }
    if (block.tracks === 1) {
      if (hs.length) return { reason: "occupied", by: hs[0].trainId };
    } else if (hs.some((h) => h.dir === dir)) {
      return { reason: "occupied", by: hs.find((h) => h.dir === dir)!.trainId };
    }
    if (block.sectionId) {
      for (const b of this.sections.get(block.sectionId) ?? []) {
        const opp = this.holdersOf(b.id).find((h) => h.trainId !== trainId && h.dir !== dir);
        if (opp) return { reason: "opposing_in_section", by: opp.trainId };
      }
    }
    return null;
  }

  /** Reserve (idempotent). For station blocks a platform is assigned: the preferred one if free, else the first free. */
  reserve(block: BlockDef, trainId: string, dir: Dir, preferredPlatform?: string | null): Holder {
    const existing = this.holds(block.id, trainId);
    if (existing) return existing;
    let platformId: string | undefined;
    if (block.kind === "station") {
      const st = this.stations.get(block.stationId ?? "")!;
      const taken = new Set(this.holdersOf(block.id).map((h) => h.platformId));
      platformId = (preferredPlatform && !taken.has(preferredPlatform) ? preferredPlatform : st.platforms.find((p) => !taken.has(p.id))?.id);
    }
    const h: Holder = { trainId, dir, occupied: false, platformId };
    this.holders.get(block.id)!.push(h);
    return h;
  }

  release(blockId: string, trainId: string) {
    const arr = this.holders.get(blockId);
    if (!arr) return;
    const i = arr.findIndex((h) => h.trainId === trainId);
    if (i >= 0) arr.splice(i, 1);
  }

  heldBlockIds(trainId: string): string[] {
    const out: string[] = [];
    for (const b of this.blocks) if (this.holds(b.id, trainId)) out.push(b.id);
    return out;
  }

  /** Re-assign a platform to a holder (dispatcher override). Returns false if the platform is taken. */
  reassignPlatform(blockId: string, trainId: string, platformId: string): boolean {
    const hs = this.holdersOf(blockId);
    if (hs.some((h) => h.trainId !== trainId && h.platformId === platformId)) return false;
    const me = hs.find((h) => h.trainId === trainId);
    if (!me) return false;
    me.platformId = platformId;
    return true;
  }

  tick(dt: number) {
    for (const b of this.blocks) {
      const hs = this.holdersOf(b.id);
      if (hs.some((h) => h.occupied)) this.occupiedSeconds.set(b.id, (this.occupiedSeconds.get(b.id) ?? 0) + dt);
    }
  }

  state(blockId: string): "closed" | "occupied" | "reserved" | "free" {
    if (this.closed.has(blockId)) return "closed";
    const hs = this.holdersOf(blockId);
    if (hs.some((h) => h.occupied)) return "occupied";
    return hs.length ? "reserved" : "free";
  }
}

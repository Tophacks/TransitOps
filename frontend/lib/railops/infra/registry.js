// RailwayAssets registry reader for RailOps. Pure data (no three.js), so it runs in the browser and under node.
//
// The registry is RailwayAssets' own `assets/manifest.json` (vendored byte-for-byte). This module never invents an asset: it
// answers "what exists upstream, how far has it been reviewed, and is it actually vendored into this build (which LODs)".
// Classification axes are kept separate, as upstream requires (docs/INTERFACE.md section 1): visual review, approval digest,
// engineering status, empirical validation. `tier` is a presentation summary of the visual axis only.

export const TIER = Object.freeze({
  APPROVED: "approved",          // visual FOUNDER APPROVED and the approval digest matches the exported files
  PROVISIONAL: "provisional",    // AWAITING VISUAL REVIEW: usable, labelled
  SCHEMATIC: "schematic",        // IN PROGRESS (schematic): placeholder-grade by upstream's own description
  GENERATED: "generated",        // GENERATED, no visual review requested (e.g. platform segment, track segment, Union-style terminal)
  UNAVAILABLE: "unavailable",    // registered upstream but no model files, or none vendored into this build
});

export const DEFAULT_LOD_DISTANCES = [500, 1500];   // upstream guidance (TRANSITOPS_INTERFACE 8.4): LOD0 within ~500 m, LOD2 beyond; LOD1 between

const lodOf = (p) => { const m = /\.lod(\d)\.glb$/.exec(p); return m ? Number(m[1]) : null; };

export class AssetRegistry {
  /** @param manifest RailwayAssets assets/manifest.json @param vendor railops MANIFEST.json (files actually shipped) */
  constructor(manifest, vendor) {
    this.manifest = manifest;
    this.pin = vendor?.pin ?? null;
    this.vendored = new Set(Object.keys(vendor?.files ?? {}));
    this.byId = new Map(manifest.assets.map((a) => [a.id, a]));
  }
  /** @param io {readText(rel)} over the vendored tree (browserIO / node file reads) */
  static async load(io) {
    const [manifest, vendor] = (await Promise.all([io.readText("assets/manifest.json"), io.readText("MANIFEST.json")])).map((t) => JSON.parse(t));
    return new AssetRegistry(manifest, vendor);
  }

  has(id) { return this.byId.has(id); }
  get(id) { const a = this.byId.get(id); if (!a) throw new Error(`unknown RailwayAssets asset: ${id}`); return a; }
  list({ kind, tier, vendored } = {}) {
    return this.manifest.assets.filter((a) => (!kind || a.kind === kind) && (!tier || this.tier(a.id).tier === tier) && (vendored === undefined || this.availability(a.id).vendored === vendored));
  }
  kinds() { return [...new Set(this.manifest.assets.map((a) => a.kind))]; }

  /** GLB files of an asset (optionally of a variant such as "doors"), each flagged with whether it is shipped in this build. */
  files(id, { variant } = {}) {
    const a = this.get(id), src = variant ? a.variants?.[variant]?.glb : a.glb;
    return (src ?? []).map((path) => ({ path, lod: lodOf(path), vendored: this.vendored.has(path) }));
  }
  /** LODs shipped for an asset: { lods:[0,1,2]|[null], vendored, partial, missing:[] }. A single-file asset has lod null. */
  availability(id, { variant } = {}) {
    const fs = this.files(id, { variant }), have = fs.filter((f) => f.vendored);
    return { total: fs.length, vendored: have.length > 0, partial: have.length > 0 && have.length < fs.length, lods: have.map((f) => f.lod), missing: fs.filter((f) => !f.vendored).map((f) => f.path) };
  }

  /** Visual tier plus the separate axes, and a one-line honesty label that screens must keep (docs/DOWNSTREAM_GUIDE.md section 6). */
  tier(id) {
    const a = this.get(id), c = a.classification ?? {}, vis = c.visual ?? a.status ?? "";
    let tier;
    if (!a.glb?.length) tier = TIER.UNAVAILABLE;
    else if (/^FOUNDER APPROVED/.test(vis) && c.approval_digest === "MATCH") tier = TIER.APPROVED;
    else if (/schematic/i.test(vis)) tier = TIER.SCHEMATIC;
    else if (/^GENERATED/.test(vis)) tier = TIER.GENERATED;
    else tier = TIER.PROVISIONAL;
    if (tier !== TIER.UNAVAILABLE && !this.availability(id).vendored && !(this.get(id).variants?.doors && this.availability(id, { variant: "doors" }).vendored)) tier = TIER.UNAVAILABLE;   // RailOps ships the doors variant of rolling stock instead of the closed model
    const label = {
      [TIER.APPROVED]: "founder-approved model (generic, illustrative; engineering provisional)",
      [TIER.PROVISIONAL]: "awaiting visual review (generic, illustrative; engineering provisional)",
      [TIER.SCHEMATIC]: "schematic placeholder, in progress upstream (assumed geometry)",
      [TIER.GENERATED]: "generated, no visual review requested (generic, illustrative)",
      [TIER.UNAVAILABLE]: this.get(id).glb?.length ? "not vendored into this build" : "no model exists upstream",
    }[tier];
    return { tier, label, visual: vis, approval_digest: c.approval_digest ?? null, dimension_checks: c.mathematical_verification ?? null, engineering: c.engineering ?? null, empirical: c.empirical_validation ?? null };
  }

  /** The best shipped GLB for a requested LOD: the requested one, else the nearest shipped (lower detail first), flagged `degraded`. */
  glb(id, { lod = 1, variant } = {}) {
    const have = this.files(id, { variant }).filter((f) => f.vendored);
    if (!have.length) return null;
    if (have.length === 1 && have[0].lod === null) return { path: have[0].path, lod: null, requested: lod, degraded: false };
    const pick = have.filter((f) => f.lod !== null).sort((x, y) => Math.abs(x.lod - lod) - Math.abs(y.lod - lod) || y.lod - x.lod)[0];
    return pick ? { path: pick.path, lod: pick.lod, requested: lod, degraded: pick.lod !== lod } : null;
  }
  /** LOD to show at a camera distance (m). Falls back to what is shipped. */
  lodForDistance(id, distance, { variant, distances = DEFAULT_LOD_DISTANCES } = {}) {
    const want = distance < distances[0] ? 0 : distance < distances[1] ? 1 : 2;
    return this.glb(id, { lod: want, variant });
  }
  /** Shipped LOD ladder, most detailed first, for building a THREE.LOD or a distance switch. */
  lodLadder(id, { variant } = {}) {
    return this.files(id, { variant }).filter((f) => f.vendored && f.lod !== null).sort((a, b) => a.lod - b.lod);
  }

  /** Surroundings (equipment, signage, concourse furniture) asset for a station id, or null. `corridor.FF`, `gta.guildwood`, `terminal.generic-union-style`. */
  surroundingsFor(stationKey) { return this.byId.get(`surroundings.${stationKey}`) ?? null; }
  consists() { return this.manifest.consists ?? []; }

  /** Asset ids by kind with tier and shipped LODs, for reports and pickers. */
  summary() {
    return this.manifest.assets.map((a) => ({ id: a.id, kind: a.kind, ...this.tier(a.id), lods: this.availability(a.id).lods }));
  }
}

/** Tier counts by kind, e.g. { station: { approved: 1, provisional: 11, ... } }. */
export function tally(reg, predicate = () => true) {
  const out = {};
  for (const a of reg.manifest.assets) { if (!predicate(a)) continue; const t = reg.tier(a.id).tier; ((out[a.kind] ??= {})[t] = (out[a.kind][t] ?? 0) + 1); }
  return out;
}

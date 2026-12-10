// Corridor modules: the interface through which railway corridors join the one continuous simulation. A corridor is DATA exported by
// RailwayAssets (never invented here). Phase 1 (Ottawa - Brockville) is active. Brockville - Toronto Union and Toronto Union - Sarnia
// are registered as awaiting-upstream: their geometry does not exist yet and RailOps does not make any up.
//
// What an upstream corridor export must provide (checked by validateCorridorExport):
//   id, name, schema, frame{origin_lonlat}, order[] (control points), cps{id:{kind,s0,length,origin,heading}}, edges{id:{length,...}},
//   endpoints{ start:{node, pose:{x,y,heading}}, end:{...} }, alignment (elements), source{repo,commit}, status
// Joining two corridors is a rigid transform that carries the new corridor's end pose onto the existing corridor's end pose
// (poseTransform); node identity (a shared junction id such as TOR-UNION) is what makes it one graph, so no earth-curvature error enters.
export const CONTRACT_VERSION = "railops.corridor-module/1";

export const REGISTRY = [
  { id: "ottawa-brockville", name: "Ottawa – Brockville", status: "active", km: 110.6, source: { repo: "Tophacks/RailwayAssets", commit: "673e5bf" },
    endpoints: { start: { node: "BRK", note: "model boundary" }, end: { node: "OTT", note: "terminus" } }, joins: [{ junction: "BRK-EAST", to: "brockville-toronto" }] },
  { id: "brockville-toronto", name: "Brockville – Toronto Union", status: "awaiting-upstream", source: { repo: "Tophacks/RailwayAssets", note: "no corridor export yet (docs/EXPANSION_UNION_SARNIA.md is a plan only)" },
    endpoints: { start: { node: "BRK" }, end: { node: "TOR-UNION" } } },
  { id: "toronto-sarnia", name: "Toronto Union – Sarnia", status: "awaiting-upstream", source: { repo: "Tophacks/RailwayAssets", note: "no corridor export yet" },
    endpoints: { start: { node: "TOR-UNION" }, end: { node: "SARNIA" } } },
];
/** Junctions are shared environments: Toronto Union is ONE node referenced by both Toronto corridors. */
export const JUNCTIONS = [{ id: "TOR-UNION", name: "Toronto Union", status: "awaiting-upstream", corridors: ["brockville-toronto", "toronto-sarnia"], upstream: "gta.toronto-union is a schematic GLB without placement or track data" }];

export function corridorStatus() { return { contract: CONTRACT_VERSION, corridors: REGISTRY.map((c) => ({ ...c })), junctions: JUNCTIONS.map((j) => ({ ...j })) }; }

const REQUIRED = ["id", "name", "schema", "frame", "order", "cps", "edges", "endpoints", "alignment", "source", "status"];
/** Validate an incoming corridor export. Returns { ok, problems[] } - a module with problems is refused, never repaired. */
export function validateCorridorExport(doc) {
  const problems = [];
  for (const k of REQUIRED) if (!(k in (doc ?? {}))) problems.push(`missing "${k}"`);
  if (problems.length) return { ok: false, problems };
  if (!doc.frame.origin_lonlat) problems.push("frame.origin_lonlat missing");
  for (const e of ["start", "end"]) if (!doc.endpoints[e]?.node || !doc.endpoints[e]?.pose) problems.push(`endpoints.${e} needs node and pose`);
  for (const id of doc.order) if (!doc.cps[id]) problems.push(`order lists unknown control point ${id}`);
  for (const [id, e] of Object.entries(doc.edges)) if (!(e.length > 0)) problems.push(`edge ${id} has no length`);
  if (/estimated|assumed/i.test(JSON.stringify(doc.status)) === false && !doc.status) problems.push("status must label estimated / assumed data");
  return { ok: problems.length === 0, problems };
}
/** Rigid 2D transform that moves pose `from` onto pose `to` (translation + rotation). Apply with applyPose. */
export function poseTransform(from, to) {
  const dh = to.heading - from.heading, c = Math.cos(dh), s = Math.sin(dh);
  return { dh, tx: to.x - (c * from.x - s * from.y), ty: to.y - (s * from.x + c * from.y) };
}
export function applyPose(T, p) { const c = Math.cos(T.dh), s = Math.sin(T.dh); return { x: c * p.x - s * p.y + T.tx, y: s * p.x + c * p.y + T.ty, heading: p.heading + T.dh }; }

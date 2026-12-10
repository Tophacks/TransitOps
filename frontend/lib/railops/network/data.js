// Loads the vendored rail-network export (railwayassets.rail-network/1.0.0) plus the existing corridor data. Pure data; browser and node.
import { loadCorridorData } from "../region/data.js";
import { NET_FILE, NET_OVERLAY_FILE, SPEEDS_FILE } from "./build.js";

/** The 19 yard specifications of the pinned RailwayAssets revision (specifications/stations/yards). */
export const YARD_IDS = ["go.barrie-layover", "go.bathurst-north-yard", "go.bradford-layover", "go.don-yard", "go.georgetown-layover", "go.hamilton-go-centre-layover", "go.heritage-road-layover", "go.kitchener-park-street-layover", "go.kitchener-shirley-layover", "go.lakeshore-east-layover-planned", "go.lewis-road-layover", "go.milton-yard", "go.richmond-hill-storage-planned", "go.stouffville-yard", "go.whitby-layover-yard", "go.whitby-rmf", "go.willowbrook-rmf", "up.express-storage-track", "via.toronto-maintenance-centre"];
/** The network export: the sourced-corrections overlay when present (default), else the pinned RailwayAssets export. */
async function readNetwork(io, overlay) {
  if (overlay) { try { return JSON.parse(await io.readText(NET_OVERLAY_FILE)); } catch { /* not served: fall back to the pinned export */ } }
  return JSON.parse(await io.readText(NET_FILE));
}
export async function loadNetworkData(io, RA, { overlay = true } = {}) {
  const [D, N, S, ys] = await Promise.all([loadCorridorData(io, RA), readNetwork(io, overlay), io.readText(SPEEDS_FILE).then(JSON.parse), Promise.all(YARD_IDS.map((id) => io.readText(`specifications/stations/yards/${id}.json`).then(JSON.parse)))]);
  const Y = Object.fromEntries(YARD_IDS.map((id, i) => [id, ys[i]]));
  return { D, N, S, Y };
}

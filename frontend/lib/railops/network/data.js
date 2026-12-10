// Loads the vendored rail-network export (railwayassets.rail-network/1.0.0) plus the existing corridor data. Pure data; browser and node.
import { loadCorridorData } from "../region/data.js";
import { NET_FILE, SPEEDS_FILE } from "./build.js";

export async function loadNetworkData(io, RA) {
  const [D, N, S] = await Promise.all([loadCorridorData(io, RA), io.readText(NET_FILE).then(JSON.parse), io.readText(SPEEDS_FILE).then(JSON.parse)]);
  return { D, N, S };
}

// Operator registry. RailOps is operator-agnostic: an operator is data (fleet + corridor scenarios + presentation).
// Only VIA Rail has rolling stock upstream today; the others are placeholders so the architecture is exercised
// from day one. They become selectable when RailwayAssets commits the corresponding vehicles (UR-11).
import { SCENARIOS } from "../scenarios/via-toronto-kitchener.ts";

export interface OperatorDef {
  id: string; name: string; status: "experimental" | "planned";
  fleet: string; note: string; accent: string;
  scenarios: { id: string; title: string; blurb: string }[];
}

export const OPERATORS: OperatorDef[] = [
  { id: "via", name: "VIA Rail (illustrative)", status: "experimental", accent: "#e8c274",
    fleet: "Siemens Charger SCV-42 + Venture coaches/cab car (RailwayAssets)", note: "Toronto-Kitchener corridor, assumed operating parameters only.", scenarios: SCENARIOS },
  { id: "go-transit", name: "GO Transit", status: "planned", accent: "#75e0bd",
    fleet: "MP40PH-3C + BiLevel (planned upstream, UR-11)", note: "Waiting for upstream rolling stock.", scenarios: [] },
  { id: "ontario-northland", name: "Ontario Northland", status: "planned", accent: "#8ecbf0",
    fleet: "Northlander (SC-42 / Venture-based, planned upstream, UR-11)", note: "Waiting for upstream rolling stock.", scenarios: [] },
  { id: "freight", name: "Freight railways", status: "planned", accent: "#f08e8e",
    fleet: "Freight reference consists (planned upstream, UR-11)", note: "Waiting for upstream freight specifications and L2 coupler use.", scenarios: [] },
];

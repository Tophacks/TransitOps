// All RailOps scenarios, grouped by line. The page and controls use this registry.
import type { Scenario } from "../core/types.ts";
import { buildScenario as buildKitchener, SCENARIOS as KITCHENER, type ScenarioId as KitchenerId } from "./via-toronto-kitchener.ts";
import { buildCorridorDispatchScenario, buildCorridorScenario, CORRIDOR_DAYS, type CorridorDay } from "./via-brockville-ottawa.ts";
import { getCorridorData } from "../upstream/corridorBundle.ts";

export type AnyScenarioId = KitchenerId | `corridor-${CorridorDay}` | "corridor-dispatch";

/** Shown on the page. The timetable scenarios are hidden for now (still built and tested; reachable with ?scenario=). */
export const VISIBLE_SCENARIOS: AnyScenarioId[] = ["corridor-dispatch"];
export const DEFAULT_SCENARIO: AnyScenarioId = "corridor-dispatch";

export const SCENARIO_GROUPS: { line: string; items: { id: AnyScenarioId; title: string }[] }[] = [
  { line: "Brockville – Ottawa", items: [{ id: "corridor-dispatch", title: "You dispatch" }] },
  { line: "Toronto – Kitchener (illustrative)", items: KITCHENER.map((s) => ({ id: s.id, title: s.title })) },
  { line: "Brockville – Ottawa (VIA timetable)", items: CORRIDOR_DAYS.map((d) => ({ id: `corridor-${d.day}` as AnyScenarioId, title: d.label })) },
];
export const ALL_SCENARIO_IDS = SCENARIO_GROUPS.flatMap((g) => g.items.map((i) => i.id));

export function buildAnyScenario(id: AnyScenarioId): Scenario {
  if (id === "corridor-dispatch") return buildCorridorDispatchScenario(getCorridorData());
  if (id.startsWith("corridor-")) return buildCorridorScenario(getCorridorData(), id.slice("corridor-".length) as CorridorDay);
  return buildKitchener(id as KitchenerId);
}

// TransitOps-owned type shim for the VERBATIM upstream module ./doors.js (RailwayAssets door animation contract 1.0.0).
export interface DoorLeafMeta {
  node: string; side: "L" | "R"; index: number; socket: string;
  x_range: [number, number]; z_range: [number, number];
  rest_translation_gltf: [number, number, number]; plug_delta_gltf: [number, number, number]; open_delta_gltf: [number, number, number];
}
export interface DoorsMeta {
  contract_version: string; glb: string[]; plug_phase_fraction: number;
  nominal_open_time_s: number; nominal_close_time_s: number;
  clear_width: number; sill_height_above_rail: number; leaf_height: number; leaves: DoorLeafMeta[];
}
export function doorTranslation(doors: DoorsMeta, leaf: DoorLeafMeta, p: number): [number, number, number];
export function stepDoor(doors: DoorsMeta, p: number, target: number, dt: number): number;

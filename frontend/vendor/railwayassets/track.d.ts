// TransitOps-owned type shim for the VERBATIM upstream module ./track.js (RailwayAssets alignment port).
export interface TrackElement { kind: "straight" | "arc" | "clothoid"; s0: number; length: number; k0: number; k1: number; x0: number; y0: number; h0: number }
export interface TrackDef { name: string; length: number; closed: boolean; elements: TrackElement[] }
export interface TrackSample { x: number; y: number; heading: number; curvature: number }
export class Track {
  constructor(def: TrackDef);
  name: string; length: number; closed: boolean; elements: TrackElement[];
  at(s: number): TrackSample;
}
export interface VehiclePose { x: number; y: number; yaw: number; bogieYaw: [number, number] }
export function vehiclePose(track: Track, sCentre: number, tc: number): VehiclePose;
export function drawStations(track: Track, curveStep?: number, straightStep?: number): number[];

import type tracks from "./tracks.json";

export class Track {
  constructor(definition: typeof tracks.tracks.straight);
}

export function vehiclePose(track: Track, centre: number, pivotSpacing: number): {
  x: number;
  y: number;
  yaw: number;
  bogieYaw: [number, number];
};

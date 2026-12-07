// Consumer declarations for the subset of the pinned browser API used by RailOps.
export class TrainL1JS {
  constructor(data: { vehicles: unknown[] }, options?: { dt?: number });
  readonly t: number;
  readonly velocity: number;
  readonly position: number;
  setThrottle(value: number): void;
  setBrake(value: number): void;
  step(): void;
}

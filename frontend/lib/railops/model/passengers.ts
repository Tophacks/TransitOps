// Passenger and dwell model (ASSUMED, deterministic fluid model). No randomness: the same run always gives the
// same numbers. All rates are scenario assumptions, not VIA Rail data.
export interface PaxAssumptions {
  /** Pax / s through all doors combined while boarding or alighting. */
  flowPerSecond: number;
  /** Fixed door-open/close and door-cycle time [s]. */
  fixedDwellS: number;
  /** Minimum dwell regardless of passenger numbers [s]. */
  minDwellS: number;
  seatsPerCar: number;
  passengerCars: number;
}

/** Waiting passengers per station and travel direction, filled at the demand rate; fractional accumulator keeps totals exact. */
export class Demand {
  private readonly acc = new Map<string, number>();
  private readonly lastT = new Map<string, number>();
  private readonly ratePerHour: Map<string, { out: number; in: number }>;
  constructor(ratePerHour: Map<string, { out: number; in: number }>) { this.ratePerHour = ratePerHour; }
  private key(stationId: string, out: boolean) { return `${stationId}|${out ? "o" : "i"}`; }
  /** Passengers that have arrived at (stationId, direction) up to time t and have not boarded. */
  waiting(stationId: string, out: boolean, t: number): number {
    const k = this.key(stationId, out);
    const rate = (this.ratePerHour.get(stationId)?.[out ? "out" : "in"] ?? 0) / 3600;
    const last = this.lastT.get(k) ?? 0;
    this.acc.set(k, (this.acc.get(k) ?? 0) + rate * Math.max(0, t - last));
    this.lastT.set(k, t);
    return Math.floor(this.acc.get(k) ?? 0);
  }
  take(stationId: string, out: boolean, n: number) {
    const k = this.key(stationId, out);
    this.acc.set(k, Math.max(0, (this.acc.get(k) ?? 0) - n));
  }
}

export interface DwellResult { alight: number; board: number; dwellNeededS: number }

/** Onboard passengers by destination station id. */
export type Onboard = Map<string, number>;

export function onboardTotal(o: Onboard): number { let n = 0; for (const v of o.values()) n += v; return n; }

/** Alight everyone destined here, board up to seat capacity, distribute boarders over the remaining stops equally. */
export function boardAndAlight(
  stationId: string, downstream: string[], onboard: Onboard, waiting: number, a: PaxAssumptions,
): DwellResult {
  const alight = onboard.get(stationId) ?? 0;
  onboard.delete(stationId);
  const capacity = a.seatsPerCar * a.passengerCars;
  const space = Math.max(0, capacity - onboardTotal(onboard));
  const board = downstream.length ? Math.min(waiting, space) : 0;
  if (board > 0) {
    const base = Math.floor(board / downstream.length);
    let rem = board - base * downstream.length;
    for (const d of downstream) {                       // deterministic: remainder goes to the nearest stops first
      const n = base + (rem > 0 ? 1 : 0);
      if (rem > 0) rem--;
      if (n > 0) onboard.set(d, (onboard.get(d) ?? 0) + n);
    }
  }
  const dwellNeededS = Math.max(a.minDwellS, a.fixedDwellS + (alight + board) / a.flowPerSecond);
  return { alight, board, dwellNeededS };
}

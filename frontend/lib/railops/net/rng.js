// Small seeded PRNG (mulberry32) whose whole state is one integer, so a simulation can be snapshotted and resumed exactly.
export class RNG {
  constructor(seed = 1) { this.a = seed >>> 0; }
  next() {
    this.a = (this.a + 0x6D2B79F5) >>> 0;
    let t = this.a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  }
  int(n) { return Math.floor(this.next() * n); }
  pick(xs) { return xs[this.int(xs.length)]; }
  /** Poisson draw (Knuth); fine for the small rates used here. */
  poisson(lambda) { if (lambda <= 0) return 0; const L = Math.exp(-lambda); let k = 0, p = 1; do { k++; p *= this.next(); } while (p > L && k < 200); return k - 1; }
  get state() { return this.a; }
  set state(v) { this.a = v >>> 0; }
}

// Seedable RNG. core/ and sim/ must NEVER use Math.random — inject one of these
// so every run is byte-reproducible for a given seed.

export interface Rng {
  next(): number; // float in [0,1)
  int(lo: number, hi: number): number; // integer in [lo,hi] inclusive (like py randint)
  gauss(mean: number, sd: number): number;
}

// mulberry32 — small, fast, deterministic 32-bit PRNG.
export function mulberry32(seed: number): Rng {
  let a = seed >>> 0;
  const next = (): number => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };

  // Box–Muller (polar form), stateless: each call consumes fresh deviates so the
  // RNG stream stays a simple function of call order — no hidden carry state.
  const gauss = (mean: number, sd: number): number => {
    let u = 0;
    let v = 0;
    let s = 0;
    do {
      u = next() * 2 - 1;
      v = next() * 2 - 1;
      s = u * u + v * v;
    } while (s >= 1 || s === 0);
    const mul = Math.sqrt((-2 * Math.log(s)) / s);
    return mean + sd * (u * mul);
  };

  return {
    next,
    // inclusive both ends, matching python's random.randint
    int: (lo: number, hi: number) => lo + Math.floor(next() * (hi - lo + 1)),
    gauss,
  };
}

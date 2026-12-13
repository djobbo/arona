/**
 * A deterministic pseudo-random generator for benchmark fixtures.
 *
 * Benchmarks must be reproducible: the same seed has to produce the same ids,
 * texts and sizes on every machine, otherwise a delta between two runs is as
 * likely to be a fixture change as a code change.
 *
 * This is the public-domain `mulberry32` generator: small, fast, and stable
 * forever because the whole state transition is written out below.
 */
export interface SeededRandom {
  /** The next float in `[0, 1)`. */
  next(): number;
  /** The next integer in `[0, maxExclusive)`. */
  int(maxExclusive: number): number;
  /** The next float in `[min, max)`. */
  between(min: number, max: number): number;
}

export const seededRandom = (seed: number): SeededRandom => {
  let state = seed >>> 0;

  const next = (): number => {
    state = (state + 0x6d2b79f5) >>> 0;
    let value = state;
    value = Math.imul(value ^ (value >>> 15), value | 1);
    value ^= value + Math.imul(value ^ (value >>> 7), value | 61);
    return ((value ^ (value >>> 14)) >>> 0) / 4_294_967_296;
  };

  return {
    next,
    int: (maxExclusive) => Math.floor(next() * maxExclusive),
    between: (min, max) => min + next() * (max - min),
  };
};

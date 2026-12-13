import { Duration, Effect, Predicate } from "effect";
import { makeSingleFlight, type SingleFlightOptions } from "./single-flight";

const FNV_OFFSET = 0xcbf29ce484222325n;
const FNV_PRIME = 0x100000001b3n;
const MASK_64 = 0xffffffffffffffffn;

const hashText = (value: string): string => {
  let hash = FNV_OFFSET;
  for (let index = 0; index < value.length; index += 1) {
    hash ^= BigInt(value.charCodeAt(index));
    hash = (hash * FNV_PRIME) & MASK_64;
  }
  return hash.toString(16).padStart(16, "0");
};

const canonical = (value: unknown, seen: ReadonlySet<unknown>): string => {
  if (value === undefined) return "u";
  if (value === null) return "n";
  switch (typeof value) {
    case "string":
      return `s:${value.length}:${value}`;
    case "number":
    case "boolean":
      return `${typeof value}:${String(value)}`;
    case "bigint":
      return `i:${value.toString()}`;
    case "function":
      return `f:${value.name}`;
    case "symbol":
      return `y:${String(value)}`;
    case "object": {
      if (seen.has(value)) return "cycle";
      const next = new Set(seen);
      next.add(value);
      if (Array.isArray(value)) {
        return `[${value.map((item) => canonical(item, next)).join(",")}]`;
      }
      if (!Predicate.isObject(value)) return `o:${String(value)}`;
      const keys = Object.keys(value).sort();
      return `{${keys
        .map((key) => `s:${key.length}:${key}=${canonical(value[key], next)}`)
        .join(",")}}`;
    }
    default:
      return String(value);
  }
};

/**
 * A deterministic digest of arbitrary input.
 *
 * Uses 64-bit FNV-1a over a canonical encoding, so `{a: 1, b: 2}` and
 * `{b: 2, a: 1}` hash the same and the digest needs no Node crypto (Workers
 * included). It is a dedupe key, not a signature: a caller that needs
 * collision resistance should supply its own identifier.
 */
export const stableDigest = (value: unknown): string => hashText(canonical(value, new Set()));

/**
 * A provider-facing idempotency key.
 *
 * The scope names the operation (`discord.editMessage`) and the parts identify
 * the attempt (session id, message id, payload revision). Reuse the same key
 * for every retry of the same logical effect so a provider can dedupe it.
 */
export const idempotencyKey = (scope: string, ...parts: ReadonlyArray<unknown>): string =>
  `arona:${scope}:${stableDigest(parts)}`;

/** An in-process idempotent runner: one execution per live key. */
export interface Idempotency<A, E> {
  readonly once: <R>(key: string, work: Effect.Effect<A, E, R>) => Effect.Effect<A, E, R>;
  readonly size: Effect.Effect<number>;
}

export interface IdempotencyOptions {
  readonly capacity?: number | undefined;
  readonly timeToLive?: Duration.Input | undefined;
  readonly now?: (() => number) | undefined;
}

/**
 * Coalesces concurrent work sharing one key and reuses a successful result for
 * the TTL. Failures propagate to everyone waiting and are not cached, so the
 * next attempt can retry.
 */
export const makeIdempotency = <A, E = never>(
  options: IdempotencyOptions = {},
): Effect.Effect<Idempotency<A, E>> =>
  Effect.map(
    makeSingleFlight<string, A, E>({
      capacity: options.capacity ?? 1_000,
      timeToLive: options.timeToLive ?? Duration.minutes(5),
      ...(options.now === undefined ? {} : { now: options.now }),
    }),
    (flight) => ({
      once: flight.run,
      size: flight.size,
    }),
  );

export type { SingleFlightOptions };

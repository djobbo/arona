import { Effect, Ref, Schema, Semaphore } from "effect";
import { CodedErrorFields } from "../error";

/** Work was refused because the process already admitted its capacity. */
export class GateOverflow extends Schema.TaggedError<
  GateOverflow,
  { readonly brand: unique symbol }
>()("GateOverflow", {
  message: Schema.String,
  capacity: Schema.Int,
  ...CodedErrorFields,
}) {}

/** Options for a bounded admission gate. */
export interface GateOptions {
  /** Work allowed to execute at once. */
  readonly concurrency: number;
  /**
   * Work allowed to be executing or queued. A caller beyond this is rejected
   * immediately so the pressure reaches the producer instead of growing a
   * backlog.
   */
  readonly capacity: number;
}

/** A bounded admission gate. */
export interface Gate {
  /**
   * Admits one piece of work, waiting for a permit. Fails with `GateOverflow`
   * when the gate is full so the caller can shed or retry the work.
   */
  readonly run: <A, E, R>(work: Effect.Effect<A, E, R>) => Effect.Effect<A, E | GateOverflow, R>;
  /** Work currently executing or queued. */
  readonly inFlight: Effect.Effect<number>;
}

/**
 * A semaphore plus a hard admission count.
 *
 * A semaphore alone only bounds concurrent execution; unbounded callers would
 * still queue without limit. The counter adds the ceiling that lets a chat
 * endpoint answer `429`/`503` instead of accepting work it cannot finish.
 */
export const makeGate = (options: GateOptions): Effect.Effect<Gate> =>
  Effect.gen(function* () {
    const concurrency = Math.max(1, Math.floor(options.concurrency));
    const capacity = Math.max(concurrency, Math.floor(options.capacity));
    const permits = Semaphore.makeUnsafe(concurrency);
    const admitted = yield* Ref.make(0);

    const run = <A, E, R>(work: Effect.Effect<A, E, R>): Effect.Effect<A, E | GateOverflow, R> =>
      Effect.gen(function* () {
        const accepted = yield* Ref.modify(admitted, (current) =>
          current < capacity ? ([true, current + 1] as const) : ([false, current] as const),
        );
        if (!accepted) {
          return yield* new GateOverflow({
            message: `Backpressure gate is full (${capacity} admitted); shed or retry this work`,
            capacity,
            code: "arona/backpressure",
            repair: "Retry after the caller drains, or raise capacity if the bound is wrong.",
          });
        }
        return yield* permits
          .withPermits(1)(work)
          .pipe(Effect.ensuring(Ref.update(admitted, (current) => current - 1)));
      });

    return {
      run,
      inFlight: Ref.get(admitted),
    };
  });

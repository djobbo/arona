import { Deferred, Duration, Effect, Ref, Schema } from "effect";
import { CodedErrorFields } from "../error";

/** New work was offered after the drain began. */
export class DrainClosed extends Schema.TaggedError<
  DrainClosed,
  { readonly brand: unique symbol }
>()("DrainClosed", {
  message: Schema.String,
  ...CodedErrorFields,
}) {}

/** Options for a graceful drain. */
export interface DrainOptions {
  /** How long `drain` waits for in-flight work before giving up. */
  readonly timeout?: Duration.Input | undefined;
}

/** A process-lifetime tracker for outliving work. */
export interface Drain {
  /**
   * Registers work until it settles. Fails with `DrainClosed` once draining
   * started, so a shutdown stops admitting new work instead of racing it.
   */
  readonly track: <A, E, R>(work: Effect.Effect<A, E, R>) => Effect.Effect<A, E | DrainClosed, R>;
  /** Refuses new work and waits for the registered work to settle. */
  readonly drain: Effect.Effect<void>;
  /** Work that has been registered and not settled. */
  readonly inFlight: Effect.Effect<number>;
  readonly closed: Effect.Effect<boolean>;
}

interface State {
  readonly active: number;
  readonly closed: boolean;
}

/**
 * Tracks in-flight work and drains it on shutdown.
 *
 * A timeout stops the wait, not the work: a request handler that must finish
 * inside a platform deadline should shorten the deadline and treat the rest as
 * best-effort. The tracker does not persist anything, so work that must survive
 * the process belongs in a store instead.
 */
export const makeDrain = (options: DrainOptions = {}): Effect.Effect<Drain> =>
  Effect.gen(function* () {
    const timeout = options.timeout ?? Duration.seconds(30);
    const state = yield* Ref.make<State>({ active: 0, closed: false });
    const settled = yield* Deferred.make<void>();

    const finishIfIdle = (current: State): Effect.Effect<void> =>
      current.closed && current.active === 0
        ? Deferred.succeed(settled, undefined).pipe(Effect.asVoid)
        : Effect.void;

    const track = <A, E, R>(work: Effect.Effect<A, E, R>): Effect.Effect<A, E | DrainClosed, R> =>
      Effect.gen(function* () {
        const accepted = yield* Ref.modify(state, (current) =>
          current.closed
            ? ([false, current] as const)
            : ([true, { ...current, active: current.active + 1 }] as const),
        );
        if (!accepted) {
          return yield* new DrainClosed({
            message: "The process is draining; new work is not admitted",
            code: "arona/drain-closed",
            repair: "Stop producing work and retry after the next process starts.",
          });
        }

        return yield* work.pipe(
          Effect.ensuring(
            Effect.gen(function* () {
              const current = yield* Ref.updateAndGet(state, (value) => ({
                ...value,
                active: Math.max(0, value.active - 1),
              }));
              yield* finishIfIdle(current);
            }),
          ),
        );
      });

    const drain = Effect.gen(function* () {
      const current = yield* Ref.updateAndGet(state, (value) => ({ ...value, closed: true }));
      yield* finishIfIdle(current);
      if (current.active === 0) return;
      yield* Deferred.await(settled).pipe(
        Effect.timeoutOrElse({
          duration: timeout,
          orElse: () =>
            Effect.logWarning(
              `Graceful drain timed out with ${current.active} piece(s) of work still running`,
            ),
        }),
        Effect.annotateLogs({ "arona.drain.timeout": Duration.toMillis(timeout) }),
      );
    });

    return {
      track,
      drain,
      inFlight: Ref.get(state).pipe(Effect.map((current) => current.active)),
      closed: Ref.get(state).pipe(Effect.map((current) => current.closed)),
    };
  });

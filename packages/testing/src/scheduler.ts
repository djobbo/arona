import { Context, Effect, Layer, Ref } from "effect";

interface ScheduledTask {
  readonly label: string;
  readonly run: Effect.Effect<void>;
}

/**
 * A deterministic task queue.
 *
 * Fibers started by the renderer should use Effect's scheduler. This queue is
 * for application code that wants to defer work and for tests that need to see
 * exactly which deferred jobs are pending and in which order they run.
 */
export class FakeScheduler extends Context.Service<
  FakeScheduler,
  {
    readonly schedule: (label: string, run: Effect.Effect<void>) => Effect.Effect<void>;
    readonly pending: Effect.Effect<ReadonlyArray<string>>;
    readonly runNext: Effect.Effect<boolean>;
    readonly runAll: Effect.Effect<number>;
  }
>()("@arona/testing/FakeScheduler") {
  static readonly layer = (
    options: { readonly maxSteps?: number } = {},
  ): Layer.Layer<FakeScheduler> =>
    Layer.effect(
      FakeScheduler,
      Effect.gen(function* () {
        const queue = yield* Ref.make<ReadonlyArray<ScheduledTask>>([]);
        const maxSteps = options.maxSteps ?? 1_000;

        const runNext = Effect.gen(function* () {
          const next = yield* Ref.modify(
            queue,
            (current): readonly [ScheduledTask | undefined, ReadonlyArray<ScheduledTask>] => {
              const [head, ...rest] = current;
              return [head, rest];
            },
          );
          if (next === undefined) return false;
          yield* next.run;
          return true;
        });

        const runAll = Effect.gen(function* () {
          let ran = 0;
          while (ran < maxSteps) {
            const didRun = yield* runNext;
            if (!didRun) return ran;
            ran += 1;
          }
          return yield* Effect.die(
            new Error(
              `FakeScheduler ran more than ${maxSteps} tasks; a task probably reschedules itself`,
            ),
          );
        });

        return {
          schedule: (label, run) => Ref.update(queue, (current) => [...current, { label, run }]),
          pending: Ref.get(queue).pipe(Effect.map((current) => current.map((task) => task.label))),
          runNext,
          runAll,
        };
      }),
    );
}

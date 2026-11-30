import fc from "fast-check";
import { Deferred, Effect } from "effect";
import { describe, expect, it } from "vite-plus/test";
import { type BotMessageTarget, MessageTargetError, makeBotMessageTarget } from "./target";

interface RecorderState {
  attempts: number[];
  sent: number[];
  failNext: number;
  active: number;
  maxActive: number;
}

interface Recorder extends BotMessageTarget<number, number> {
  readonly attempts: ReadonlyArray<number>;
  readonly sent: ReadonlyArray<number>;
  failNext: number;
  readonly active: number;
  readonly maxActive: number;
}

/** Creates a target whose requests run in the Effect runtime and can fail. */
const makeRecorder = (seed?: {
  readonly message: number;
  readonly skipInitial?: boolean;
}): Recorder => {
  const state: RecorderState = {
    attempts: [],
    sent: [],
    failNext: 0,
    active: 0,
    maxActive: 0,
  };

  const target = makeBotMessageTarget<number, number>({
    platform: "test",
    fingerprint: (snapshot) => String(snapshot),
    ...(seed === undefined ? {} : { seed }),
    send: (snapshot) =>
      Effect.suspend(() => {
        state.active++;
        state.maxActive = Math.max(state.maxActive, state.active);
        state.attempts.push(snapshot);
        const failed = state.failNext > 0;
        if (failed) state.failNext--;
        return Effect.sync(() => {
          state.active--;
        }).pipe(
          Effect.andThen(
            failed
              ? Effect.fail(
                  new MessageTargetError({
                    message: "platform failure",
                    cause: new Error("platform failure"),
                  }),
                )
              : Effect.sync(() => {
                  state.sent.push(snapshot);
                  return snapshot;
                }),
          ),
        );
      }),
  });

  return {
    platform: target.platform,
    get ready() {
      return target.ready;
    },
    get run() {
      return target.run;
    },
    get message() {
      return target.message;
    },
    get state() {
      return target.state;
    },
    get whenIdle() {
      return target.whenIdle;
    },
    queue: target.queue,
    fail: target.fail,
    close: target.close,
    get attempts() {
      return state.attempts;
    },
    get sent() {
      return state.sent;
    },
    get failNext() {
      return state.failNext;
    },
    set failNext(value) {
      state.failNext = value;
    },
    get active() {
      return state.active;
    },
    get maxActive() {
      return state.maxActive;
    },
  };
};

const withTarget = <A, E>(
  run: (target: Recorder) => Effect.Effect<A, E>,
  seed?: { readonly message: number; readonly skipInitial?: boolean },
): Effect.Effect<A, E> =>
  Effect.scoped(
    Effect.gen(function* () {
      const target = makeRecorder(seed);
      yield* Effect.forkScoped(target.run);
      return yield* run(target);
    }),
  );

describe("message target machine", () => {
  it("stays busy until the in-flight send finishes", () =>
    Effect.runPromise(
      Effect.gen(function* () {
        const release = yield* Deferred.make<void>();
        const target = makeBotMessageTarget<number, number>({
          platform: "test",
          fingerprint: (snapshot) => String(snapshot),
          send: () => Deferred.await(release).pipe(Effect.as(1)),
        });
        yield* Effect.forkChild(target.run);
        target.queue(1);
        yield* Effect.yieldNow;
        expect(target.state).toBe("sending");

        const pending = yield* Effect.race(
          target.whenIdle.pipe(Effect.as("idle" as const)),
          Effect.sleep("30 millis").pipe(Effect.as("busy" as const)),
        );
        expect(pending).toBe("busy");

        yield* Deferred.succeed(release, undefined);
        yield* target.whenIdle;
        expect(target.state).toBe("idle");
      }),
    ));

  it("never overlaps platform requests and never sends after close", () =>
    fc.assert(
      fc.asyncProperty(
        fc.array(
          fc.record({
            value: fc.nat({ max: 8 }),
            fail: fc.boolean(),
            close: fc.boolean(),
          }),
          { maxLength: 40 },
        ),
        (actions) =>
          Effect.runPromise(
            withTarget((target) =>
              Effect.gen(function* () {
                let closed = false;
                const queued = new Set<number>();

                for (const action of actions) {
                  if (closed) break;
                  if (action.fail) target.failNext++;
                  target.queue(action.value);
                  queued.add(action.value);
                  yield* target.whenIdle;
                  if (action.close) {
                    target.close();
                    closed = true;
                  }
                }

                expect(target.maxActive).toBeLessThanOrEqual(1);
                for (const value of target.sent) expect(queued.has(value)).toBe(true);
                if (closed) {
                  expect(target.state).toBe("closed");
                  const before = target.sent.length;
                  target.queue(999);
                  yield* target.whenIdle;
                  expect(target.sent.length).toBe(before);
                }
              }),
            ),
          ),
      ),
      { numRuns: 100, endOnFailure: true },
    ));

  it("sends the newest snapshot and skips an unchanged one", () =>
    Effect.runPromise(
      withTarget((target) =>
        Effect.gen(function* () {
          target.queue(1);
          yield* target.whenIdle;
          expect(yield* target.ready).toBe(1);
          expect(target.sent).toEqual([1]);

          target.queue(1);
          yield* target.whenIdle;
          expect(target.sent).toEqual([1]);

          target.queue(2);
          target.queue(3);
          yield* target.whenIdle;
          expect(target.sent.at(-1)).toBe(3);
        }),
      ),
    ));

  it("retries an identical snapshot after a failed send", () =>
    Effect.runPromise(
      withTarget((target) =>
        Effect.gen(function* () {
          target.queue(1);
          yield* target.whenIdle;
          expect(yield* target.ready).toBe(1);

          target.failNext = 1;
          target.queue(2);
          yield* target.whenIdle;
          expect(target.attempts.filter((value) => value === 2)).toHaveLength(1);
          expect(target.sent).toEqual([1]);

          // The old implementation advanced `lastSent` before the request, so
          // this retry was silently skipped and the message stayed stale.
          target.queue(2);
          yield* target.whenIdle;
          expect(target.attempts.filter((value) => value === 2)).toHaveLength(2);
          expect(target.sent).toEqual([1, 2]);
        }),
      ),
    ));

  it("rejects ready when closed before the first message", () =>
    Effect.runPromise(
      Effect.gen(function* () {
        const target = makeRecorder();
        target.close();
        const error = yield* Effect.flip(target.ready);
        expect(error).toBeInstanceOf(MessageTargetError);
        expect(error.message).toContain("closed before");
        expect(target.state).toBe("closed");
      }),
    ));

  it("drops the restored state on resume without sending it again", () =>
    Effect.runPromise(
      withTarget(
        (target) =>
          Effect.gen(function* () {
            target.queue(41);
            yield* target.whenIdle;
            expect(target.sent).toEqual([]);
            expect(yield* target.ready).toBe(41);

            target.queue(42);
            yield* target.whenIdle;
            expect(target.sent).toEqual([42]);
          }),
        { message: 41 },
      ),
    ));

  it("is idempotent when closed twice", () =>
    Effect.runPromise(
      Effect.gen(function* () {
        const target = makeRecorder();
        target.close();
        target.close();
        expect(target.state).toBe("closed");
      }),
    ));
});

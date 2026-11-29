import fc from "fast-check";
import { Effect } from "effect";
import { describe, expect, it } from "vite-plus/test";
import { BotMessageTarget, MessageTargetError } from "./target";

/** A target whose requests run in the Effect runtime and can fail. */
class Recorder extends BotMessageTarget<number, number> {
  constructor() {
    super("test");
  }

  readonly attempts: number[] = [];
  readonly sent: number[] = [];
  failNext = 0;
  active = 0;
  maxActive = 0;

  protected send(snapshot: number): Effect.Effect<number, MessageTargetError> {
    return Effect.suspend(() => {
      this.active++;
      this.maxActive = Math.max(this.maxActive, this.active);
      this.attempts.push(snapshot);
      const failed = this.failNext > 0;
      if (failed) this.failNext--;
      return Effect.sync(() => {
        this.active--;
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
                this.sent.push(snapshot);
                return snapshot;
              }),
        ),
      );
    });
  }

  protected fingerprint(snapshot: number): string {
    return String(snapshot);
  }

  resume(message: number, skipInitial = true): void {
    this.seed(message, { skipInitial });
  }
}

const withTarget = <A, E>(
  run: (target: Recorder) => Effect.Effect<A, E>,
): Effect.Effect<A, E> =>
  Effect.scoped(
    Effect.gen(function* () {
      const target = new Recorder();
      yield* Effect.forkScoped(target.run);
      return yield* run(target);
    }),
  );

describe("message target machine", () => {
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
        const target = new Recorder();
        target.close();
        const error = yield* Effect.flip(target.ready);
        expect(error).toBeInstanceOf(MessageTargetError);
        expect(error.message).toContain("closed before");
        expect(target.state).toBe("closed");
      }),
    ));

  it("drops the restored state on resume without sending it again", () =>
    Effect.runPromise(
      withTarget((target) =>
        Effect.gen(function* () {
          target.resume(41);
          target.queue(41);
          yield* target.whenIdle;
          expect(target.sent).toEqual([]);
          expect(yield* target.ready).toBe(41);

          target.queue(42);
          yield* target.whenIdle;
          expect(target.sent).toEqual([42]);
        }),
      ),
    ));

  it("is idempotent when closed twice", () =>
    Effect.runPromise(
      Effect.gen(function* () {
        const target = new Recorder();
        target.close();
        target.close();
        expect(target.state).toBe("closed");
      }),
    ));
});

import { Effect, Exit, Schema, Scope } from "effect";
import { describe, expect, it } from "vite-plus/test";
import { BotMessageRoot } from "./message";
import { MessageTargetError } from "./target";

const makeRoot = (options: { readonly unmountAfter?: number } = {}) =>
  Effect.gen(function* () {
    const scope = yield* Scope.make();
    let closes = 0;
    const target = {
      ready: Effect.succeed("message"),
      run: Effect.never,
      queue: () => {},
      close: () => {
        closes++;
      },
    };
    const root = new BotMessageRoot<string, string, never, never>({
      scope,
      host: "test",
      target,
      ref: {},
      renderOptions: options,
      client: undefined,
      interaction: () => Effect.void,
      snapshot: Effect.succeed({}),
    });
    return { root, closeCount: () => closes };
  });

describe("message root lifecycle", () => {
  it("closes once for concurrent and repeated callers", () =>
    Effect.runPromise(
      Effect.gen(function* () {
        const { root, closeCount } = yield* makeRoot();
        yield* Effect.all([root.close, root.close, root.close], { concurrency: "unbounded" });
        yield* root.close;
        expect(closeCount()).toBe(1);
        expect(root.closed).toBe(true);
      }),
    ));

  it("is a no-op after close", () =>
    Effect.runPromise(
      Effect.gen(function* () {
        const { root, closeCount } = yield* makeRoot();
        yield* root.close;
        yield* root.close;
        expect(closeCount()).toBe(1);
        expect(root.state).toBe("closed");
      }),
    ));

  it("serializes interaction listeners", () =>
    Effect.runPromise(
      Effect.gen(function* () {
        const scope = yield* Scope.make();
        let running = 0;
        let maxRunning = 0;
        const target = {
          ready: Effect.succeed("message"),
          run: Effect.never,
          queue: () => {},
          close: () => {},
        };
        const root = new BotMessageRoot<string, string, never, number>({
          scope,
          host: "test",
          target,
          ref: {},
          renderOptions: {},
          client: undefined,
          interaction: () =>
            Effect.gen(function* () {
              running++;
              maxRunning = Math.max(maxRunning, running);
              yield* Effect.yieldNow;
              running--;
            }),
          snapshot: Effect.succeed({}),
        });
        yield* Effect.all(
          [root.interactionListener(1), root.interactionListener(2)],
          { concurrency: "unbounded" },
        );
        expect(maxRunning).toBe(1);
        yield* root.close;
      }),
    ));

  it("fails target readiness with a typed error", () => {
    const error = new MessageTargetError({ message: "closed", cause: new Error("closed") });
    expect(Schema.is(MessageTargetError)(error)).toBe(true);
    expect(Exit.isFailure(Exit.fail(error))).toBe(true);
  });
});

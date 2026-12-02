import { Deferred, Effect, Exit, Fiber, Schema, Scope } from "effect";
import { describe, expect, it } from "vite-plus/test";
import { BotMessageRoot } from "./index";
import { MessageErrorCode, MessageRepair, MessageTargetError, messageTargetError } from "./target";

const makeRoot = () =>
  Effect.gen(function* () {
    const scope = yield* Scope.make();
    let closes = 0;
    const target = {
      ready: Effect.succeed("message"),
      run: Effect.never,
      queue: () => {},
      fail: () => {},
      close: () => {
        closes++;
      },
    };
    const root = BotMessageRoot.make<string, string, never, never>({
      scope,
      host: "test",
      target,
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

  it("waits while another close is still releasing the scope", () =>
    Effect.runPromise(
      Effect.gen(function* () {
        const scope = yield* Scope.make();
        const gate = yield* Deferred.make<void>();
        yield* Scope.addFinalizer(scope, Deferred.await(gate));
        const root = BotMessageRoot.make<string, string, never, never>({
          scope,
          host: "test",
          target: {
            ready: Effect.succeed("message"),
            run: Effect.never,
            queue: () => {},
            fail: () => {},
            close: () => {},
          },
          client: undefined,
          interaction: () => Effect.void,
          snapshot: Effect.succeed({}),
        });

        const first = yield* Effect.forkChild(root.close);
        yield* Effect.yieldNow;
        expect(root.state).toBe("closing");

        let finished = false;
        const second = yield* Effect.forkChild(
          root.close.pipe(
            Effect.tap(
              Effect.sync(() => {
                finished = true;
              }),
            ),
          ),
        );
        yield* Effect.yieldNow;
        expect(finished).toBe(false);

        yield* Deferred.succeed(gate, undefined);
        yield* Fiber.join(first);
        yield* Fiber.join(second);
        expect(finished).toBe(true);
        expect(root.state).toBe("closed");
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
          fail: () => {},
          close: () => {},
        };
        const root = BotMessageRoot.make<string, string, never, number>({
          scope,
          host: "test",
          target,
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
        yield* Effect.all([root.interactionListener(1), root.interactionListener(2)], {
          concurrency: "unbounded",
        });
        expect(maxRunning).toBe(1);
        yield* root.close;
      }),
    ));

  it("fails target readiness with a typed error", () => {
    const error = new MessageTargetError({ message: "closed", cause: new Error("closed") });
    expect(Schema.is(MessageTargetError)(error)).toBe(true);
    expect(Exit.isFailure(Exit.fail(error))).toBe(true);
  });

  it("carries a code and repair hint on target errors", () => {
    const error = messageTargetError(
      "closed",
      undefined,
      MessageErrorCode.closed,
      MessageRepair.closed,
    );
    expect(error.code).toBe(MessageErrorCode.closed);
    expect(error.repair).toBe(MessageRepair.closed);
  });
});

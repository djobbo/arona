import { Deferred, Effect, Exit, Fiber, Layer, Schema, Scope } from "effect";
import { Component, Renderer, UiSchema } from "effect/ui";
import * as MessageLog from "effect/ui/MessageLog";
import { describe, expect, it } from "vite-plus/test";
import { BotHost } from "../host";
import { BotMessageRoot } from "./index";
import { type Controllable, Controllables, Dispatched, toControllable } from "./control";
import { mountBotMessage } from "./mount";
import { makeBotMessageTarget } from "./target";

const Message = UiSchema.TaggedEnum({ Clicked: {} });

const Counter = Component.define({
  name: "Counter",
  model: Schema.Struct({ count: Schema.Finite }),
  message: Message,
}).make({
  init: () => ({ count: 0 }),
  update: {
    Clicked: ($) => $.evolve({ count: (count) => count + 1 }),
  },
  view: (h, model) =>
    h.el("button").on("click", Message.Clicked()).children(`count ${model.count}`),
});

describe("toControllable", () => {
  it("exposes an instance and dispatches through the mounted root", async () => {
    const result = await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const host = new BotHost({
            name: "test",
            interactiveTags: new Set(["button"]),
          });
          const root = yield* Renderer.mount(Counter, {}, host.container).pipe(
            Effect.provide(Layer.merge(Renderer.layer(host), MessageLog.memory())),
          );
          const control = toControllable(root);
          const instance = control.instance(0);
          if (instance === undefined) throw new Error("missing root instance");
          const outcome = yield* instance.dispatch({ _tag: "Clicked" });
          return {
            session: control.session,
            path: control.path,
            component: instance.component,
            outcome: Dispatched.$is("Updated")(outcome),
            model: root.model(),
          };
        }),
      ),
    );

    expect(result.session.length).toBeGreaterThan(0);
    expect(result.path).toBe("/Counter");
    expect(result.component).toBe("Counter");
    expect(result.outcome).toBe(true);
    expect(result.model).toEqual({ count: 1 });
  });

  it("registers a mounted message root and unregisters it on close", async () => {
    const registered: Array<Controllable> = [];
    const result = await Effect.runPromise(
      Effect.gen(function* () {
        const host = new BotHost({
          name: "test",
          interactiveTags: new Set(["button"]),
        });
        const target = {
          ready: Effect.succeed("message"),
          run: Effect.never,
          queue: () => {},
          fail: () => {},
          close: () => {},
        };
        const mounted = yield* mountBotMessage({
          component: Counter,
          props: {},
          host,
          target,
          container: host.container,
          layer: Layer.merge(Renderer.layer(host), MessageLog.memory()),
          onInteraction: () => Effect.void,
          renderOptions: {},
        }).pipe(
          Effect.provideService(Controllables, {
            enabled: true,
            register: (root) => {
              registered.push(root);
              return () => {
                const at = registered.indexOf(root);
                if (at >= 0) registered.splice(at, 1);
              };
            },
          }),
        );
        const control = registered[0];
        const instance = control?.instance(0);
        const outcome =
          instance === undefined ? undefined : yield* instance.dispatch({ _tag: "Clicked" });
        yield* mounted.root.close;
        return {
          registered: control !== undefined,
          outcome: outcome === undefined ? false : Dispatched.$is("Updated")(outcome),
          after: registered.length,
        };
      }),
    );

    expect(result.registered).toBe(true);
    expect(result.outcome).toBe(true);
    expect(result.after).toBe(0);
  });

  it("pauses live snapshots and paints a historical one", async () => {
    const sent: Array<number> = [];
    await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const target = makeBotMessageTarget<number, number>({
            platform: "test",
            send: (snapshot) =>
              Effect.sync(() => {
                sent.push(snapshot);
                return snapshot;
              }),
            fingerprint: String,
          });
          yield* Effect.forkScoped(target.run);
          target.queue(1);
          yield* target.whenIdle;
          target.pause?.();
          target.queue(2);
          yield* Effect.sleep("20 millis");
          expect(sent).toEqual([1]);
          const paint = target.paint;
          if (paint === undefined) throw new Error("missing paint");
          yield* paint(3);
          expect(sent).toEqual([1, 3]);
          target.resume?.();
          yield* target.whenIdle;
          expect(sent).toEqual([1, 3, 2]);
          target.close();
        }),
      ),
    );
  });

  it("waits for an in-flight live send before painting", async () => {
    const sent: Array<number> = [];
    await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const gate = Deferred.makeUnsafe<void>();
          const started = Deferred.makeUnsafe<void>();
          const target = makeBotMessageTarget<number, number>({
            platform: "test",
            send: (snapshot) =>
              snapshot === 1
                ? Effect.gen(function* () {
                    Deferred.doneUnsafe(started, Effect.void);
                    yield* Deferred.await(gate);
                    sent.push(snapshot);
                    return snapshot;
                  })
                : Effect.sync(() => {
                    sent.push(snapshot);
                    return snapshot;
                  }),
            fingerprint: String,
          });
          yield* Effect.forkScoped(target.run);
          target.queue(1);
          yield* Deferred.await(started);
          target.pause?.();
          target.queue(2);
          const paint = target.paint;
          if (paint === undefined) throw new Error("missing paint");
          const painting = yield* Effect.forkScoped(paint(3));
          yield* Effect.sleep("10 millis");
          expect(sent).toEqual([]);
          Deferred.doneUnsafe(gate, Effect.void);
          yield* Fiber.join(painting);
          expect(sent).toEqual([1, 3]);
          target.resume?.();
          yield* target.whenIdle;
          expect(sent).toEqual([1, 3, 2]);
          target.close();
        }),
      ),
    );
  });

  it("keeps whenIdle waiting while a paint is in flight", () =>
    Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const sent: Array<number> = [];
          const gate = Deferred.makeUnsafe<void>();
          const started = Deferred.makeUnsafe<void>();
          const target = makeBotMessageTarget<number, number>({
            platform: "test",
            send: (snapshot) =>
              Effect.gen(function* () {
                Deferred.doneUnsafe(started, Effect.void);
                yield* Deferred.await(gate);
                sent.push(snapshot);
                return snapshot;
              }),
            fingerprint: String,
          });
          const paint = target.paint;
          if (paint === undefined) throw new Error("missing paint");
          yield* Effect.forkScoped(target.run);
          const painting = yield* Effect.forkScoped(paint(1));
          yield* Deferred.await(started);
          const idle = yield* Effect.forkScoped(target.whenIdle);
          yield* Effect.sleep("10 millis");
          expect(sent).toEqual([]);
          expect(idle.pollUnsafe()).toBeUndefined();

          Deferred.doneUnsafe(gate, Effect.void);
          yield* Fiber.join(painting);
          yield* Fiber.join(idle);
          expect(sent).toEqual([1]);
          target.close();
        }),
      ),
    ));

  it("fails a paint that loses to close", () =>
    Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const gate = Deferred.makeUnsafe<void>();
          const started = Deferred.makeUnsafe<void>();
          const target = makeBotMessageTarget<number, number>({
            platform: "test",
            send: () =>
              Effect.gen(function* () {
                Deferred.doneUnsafe(started, Effect.void);
                yield* Deferred.await(gate);
                return 1;
              }),
            fingerprint: String,
          });
          const paint = target.paint;
          if (paint === undefined) throw new Error("missing paint");
          const painting = yield* Effect.forkScoped(paint(1));
          yield* Deferred.await(started);
          target.close();
          Deferred.doneUnsafe(gate, Effect.void);

          const painted = yield* Fiber.await(painting);
          expect(Exit.isFailure(painted)).toBe(true);
          const ready = yield* Effect.exit(target.ready);
          expect(Exit.isFailure(ready)).toBe(true);
        }),
      ),
    ));

  it("returns to the live snapshot on resume after a pause", async () => {
    const sent: Array<number> = [];
    const result = await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const target = makeBotMessageTarget<number, number>({
            platform: "test",
            send: (snapshot) =>
              Effect.sync(() => {
                sent.push(snapshot);
                return snapshot;
              }),
            fingerprint: String,
          });
          let live = 1;
          const host = {
            platform: "test",
            commit: () => target.queue(live),
          };
          const scope = yield* Scope.make();
          const root = BotMessageRoot.make<
            { readonly platform: string; readonly commit: () => void },
            number,
            number,
            number
          >({
            scope,
            host,
            target,
            client: undefined,
            interaction: () => Effect.void,
            snapshot: Effect.succeed({}),
            refresh: () => host.commit(),
          });
          yield* Effect.forkScoped(target.run);
          target.queue(live);
          yield* target.whenIdle;
          live = 2;
          root.pause();
          expect(sent).toEqual([1]);
          root.resume();
          yield* target.whenIdle;
          yield* root.close;
          return sent;
        }),
      ),
    );

    expect(result).toEqual([1, 2]);
  });

  it("drops interactions while paused", async () => {
    let interactions = 0;
    const result = await Effect.runPromise(
      Effect.gen(function* () {
        const scope = yield* Scope.make();
        const target = makeBotMessageTarget<number, number>({
          platform: "test",
          send: (snapshot) => Effect.succeed(snapshot),
          fingerprint: String,
        });
        const root = BotMessageRoot.make<string, number, number, number>({
          scope,
          host: "test",
          target,
          client: undefined,
          interaction: () =>
            Effect.sync(() => {
              interactions++;
            }),
          snapshot: Effect.succeed({}),
        });
        root.pause();
        yield* root.interactionListener(1);
        const paused = interactions;
        root.resume();
        yield* root.interactionListener(1);
        const resumed = interactions;
        yield* root.close;
        return { paused, resumed };
      }),
    );

    expect(result.paused).toBe(0);
    expect(result.resumed).toBe(1);
  });
});

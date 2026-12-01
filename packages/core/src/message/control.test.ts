import { Effect, Layer, Schema } from "effect";
import { Component, Renderer, UiSchema } from "effect/ui";
import * as MessageLog from "effect/ui/MessageLog";
import { describe, expect, it } from "vite-plus/test";
import { BotHost } from "../host";
import { type Controllable, Controllables, toControllable } from "./control";
import { mountBotMessage } from "./mount";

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
            outcome: outcome._tag,
            model: root.model(),
          };
        }),
      ),
    );

    expect(result.session.length).toBeGreaterThan(0);
    expect(result.path).toBe("/Counter");
    expect(result.component).toBe("Counter");
    expect(result.outcome).toBe("Updated");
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
          outcome: outcome?._tag,
          after: registered.length,
        };
      }),
    );

    expect(result.registered).toBe(true);
    expect(result.outcome).toBe("Updated");
    expect(result.after).toBe(0);
  });
});

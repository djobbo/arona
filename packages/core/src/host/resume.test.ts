import { Component, Renderer, UiSchema } from "effect/ui";
import { Effect, Schema } from "effect";
import { describe, expect, it } from "@effect/vitest";
import { BotHost } from "./index";

const CounterMessage = UiSchema.TaggedEnum({ Clicked: {} });

const Counter = Component.define({
  name: "Counter",
  model: Schema.Struct({ count: Schema.Finite }),
  message: CounterMessage,
}).make({
  init: () => ({ count: 0 }),
  update: ($, message) =>
    CounterMessage.match(message, {
      Clicked: () => $.evolve({ count: (count) => count + 1 }),
    }),
  view: (h, model) =>
    h.el("button").on("click", CounterMessage.Clicked()).children(`count ${model.count}`),
});

describe("message state snapshots", () => {
  it("rejects explicit keys in the auto-key namespace", () => {
    const host = new BotHost({
      name: "test",
      prefix: "p",
      interactiveTags: new Set(["button"]),
    });
    const button = host.createElement("button");
    host.insertBefore(host.container, button, undefined);
    host.setAttr(button, "customId", "a0");
    host.setSession({ id: "session", version: 0 });

    expect(host.prepareInteractionIds()).toContain("reserved");
  });

  it("rejects duplicate interaction keys", () => {
    const host = new BotHost({
      name: "test",
      prefix: "p",
      interactiveTags: new Set(["button"]),
    });
    for (const customId of ["same", "same"]) {
      const button = host.createElement("button");
      host.insertBefore(host.container, button, undefined);
      host.setAttr(button, "customId", customId);
    }
    host.setSession({ id: "session", version: 0 });

    expect(host.prepareInteractionIds()).toContain("Duplicate");
  });

  it("rejects duplicate ids without a session", () => {
    const host = new BotHost({
      name: "test",
      prefix: "p",
      interactiveTags: new Set(["button"]),
    });
    for (const customId of ["same", "same"]) {
      const button = host.createElement("button");
      host.insertBefore(host.container, button, undefined);
      host.setAttr(button, "customId", customId);
    }

    expect(host.prepareInteractionIds()).toContain("Duplicate");
  });

  it.effect("resumes a tree from a snapshot in a fresh mount", () =>
    Effect.gen(function* () {
      const result = yield* Effect.gen(function* () {
        const state = yield* Effect.scoped(
          Effect.gen(function* () {
            const host = new BotHost({ name: "test" });
            const root = yield* Renderer.mount(Counter, {}, host.container).pipe(
              Effect.provide(Renderer.layer(host)),
            );

            expect(root.model()).toEqual({ count: 0 });
            root.send(CounterMessage.Clicked());
            expect(root.model()).toEqual({ count: 1 });

            return yield* root.snapshot;
          }),
        );

        return yield* Effect.scoped(
          Effect.gen(function* () {
            const host = new BotHost({ name: "test" });
            const root = yield* Renderer.mount(Counter, {}, host.container, {
              state,
            }).pipe(Effect.provide(Renderer.layer(host)));

            const resumed = root.model();
            root.send(CounterMessage.Clicked());

            return { resumed, updated: root.model() };
          }),
        );
      });

      expect(result.resumed).toEqual({ count: 1 });
      expect(result.updated).toEqual({ count: 2 });
    }),
  );
});

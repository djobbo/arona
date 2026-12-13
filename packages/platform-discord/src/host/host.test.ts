import { Component, Renderer } from "effect/ui";
import { Data, Effect, Layer, Schema } from "effect";
import { describe, expect, it, vi } from "@effect/vitest";
import { createCapture, DiscordHost } from "./index";
import { makeDiscordMessageTarget, MessageTarget } from "./target";
import { FakeChannel, asDiscordInteraction } from "../testing";
import { Host } from "../vocabulary";
import { nodeWire } from "../wire/node";

type InteractionMessage = Data.TaggedEnum<{ Clicked: {} }>;

const InteractionMessage = Data.taggedEnum<InteractionMessage>();

const fakeInteraction = (customId: string) => {
  const interaction = {
    customId,
    replied: false,
    deferred: false,
    deferredUpdates: 0,
    isButton: () => true,
    isChatInputCommand: () => false,
    isStringSelectMenu: () => false,
    reply: () => Effect.undefined,
    isAnySelectMenu: () => false,
    isModalSubmit: () => false,
    isRepliable: () => true,
    deferUpdate: Effect.sync(() => {
      interaction.deferred = true;
      interaction.deferredUpdates++;
    }),
    showModal: vi.fn(() => Effect.void),
  };
  return interaction;
};

describe("DiscordHost", () => {
  it("emits a snapshot on every commit", () => {
    const onCommit = vi.fn();
    const host = new DiscordHost({ prefix: "test", onCommit });
    const text = host.createElement("text");
    host.setText(host.createText("hello"), "hello");
    // `createText` is not parented until inserted, as the renderer does.
    const textNode = host.createText("hello");
    host.insertBefore(text, textNode, undefined);
    host.insertBefore(host.container, text, undefined);
    host.commit();

    expect(onCommit).toHaveBeenCalledOnce();
    const snapshot = onCommit.mock.calls[0]?.[0] as {
      components: Array<{ type: number; content: string }>;
    };
    expect(snapshot.components[0]).toMatchObject({ type: 10, content: "hello" });
  });

  it("stamps a structural fingerprint computed on the commit walk", () => {
    const onCommit = vi.fn();
    const host = new DiscordHost({ prefix: "fingerprint", onCommit });
    const text = host.createElement("text");
    const child = host.createText("hello");
    host.insertBefore(text, child, undefined);
    host.insertBefore(host.container, text, undefined);
    host.commit();

    const snapshotAt = (index: number): { fingerprint?: string } => {
      const call = onCommit.mock.calls[index];
      if (call === undefined) throw new Error(`missing commit ${index}`);
      return call[0] as { fingerprint?: string };
    };

    const first = snapshotAt(0).fingerprint;
    expect(typeof first).toBe("string");

    host.setText(child, "goodbye");
    host.commit();
    const second = snapshotAt(1).fingerprint;
    expect(second).not.toBe(first);
  });

  it("snapshots the rendered tree without sending it", () => {
    const host = new DiscordHost({ prefix: "paint" });
    const text = host.createElement("text");
    host.insertBefore(text, host.createText("painted"), undefined);
    host.insertBefore(host.container, text, undefined);
    host.commit();

    const snapshot = host.snapshot();
    expect(snapshot.components[0]).toMatchObject({
      type: 10,
      content: "painted",
    });
  });

  it("renders a frozen snapshot with controls disabled", () => {
    const host = new DiscordHost({ prefix: "paint" });
    const row = host.createElement("actionRow");
    const button = host.createElement("button");
    host.setAttr(button, "label", "Tap");
    host.setEvents(button, { click: InteractionMessage.Clicked() }, () => true, {});
    host.insertBefore(row, button, undefined);
    host.insertBefore(host.container, row, undefined);
    host.commit();

    const snapshot = host.snapshot(true);

    expect(snapshot.components[0]).toMatchObject({ components: [{ disabled: true }] });
    expect(button.props["disabled"]).toBeUndefined();
  });

  it.effect("renders a historical state into a snapshot", () =>
    Effect.gen(function* () {
      const Painted = Component.define({
        name: "Painted",
        model: Schema.Struct({ text: Schema.String }),
        message: Schema.Never,
      }).make({
        init: () => ({ text: "live" }),
        update: ($) => $.model,
        view: (h, model) => h.el("text").children(model.text),
      });
      const result = yield* Effect.scoped(
        Effect.gen(function* () {
          const host = createCapture(nodeWire);
          yield* Renderer.mount(Painted, {}, host.container, {
            state: { "/Painted": { text: "history" } },
          }).pipe(Effect.provide(DiscordHost.layerFrom(host)));
          return host.snapshot().components[0];
        }),
      );

      expect(result).toMatchObject({ type: 10, content: "history" });
    }),
  );

  it("remembers the interaction that opened a new modal", () => {
    const host = new DiscordHost({ prefix: "test" });
    const modal = host.createElement("modal");
    host.setAttr(modal, "title", "Edit");
    const content = host.createElement("text");
    host.insertBefore(content, host.createText("Edit this"), undefined);
    host.insertBefore(modal, content, undefined);
    host.insertBefore(host.container, modal, undefined);

    const interaction = fakeInteraction("modal");
    host.interaction = asDiscordInteraction(interaction);
    host.commit();
    host.commit();

    expect(host.modalShownFor).toBe(interaction);
  });

  it.live("routes an interaction to the rendered handler and acknowledges it", () =>
    Effect.gen(function* () {
      const host = new DiscordHost({ prefix: "test" });
      const row = host.createElement("actionRow");
      const button = host.createElement("button");
      const message = InteractionMessage.Clicked();
      const dispatch = vi.fn(() => true);
      host.setEvents(button, { click: message }, dispatch, {});
      host.insertBefore(row, button, undefined);
      host.insertBefore(host.container, row, undefined);
      host.commit();

      if (typeof button.customId !== "string") throw new Error("Missing custom id");
      const interaction = fakeInteraction(button.customId);
      const handled = yield* host.dispatchInteraction(asDiscordInteraction(interaction));

      expect(handled).toBe(true);
      expect(dispatch).toHaveBeenCalledOnce();
      expect(interaction.deferredUpdates).toBe(1);
    }),
  );

  it.effect("ignores interactions with no rendered handler", () =>
    Effect.gen(function* () {
      const host = new DiscordHost({ prefix: "test" });
      host.commit();
      const interaction = fakeInteraction("missing");
      expect(yield* host.dispatchInteraction(asDiscordInteraction(interaction))).toBe(false);
      expect(interaction.deferredUpdates).toBe(0);
    }),
  );

  it("assigns deterministic session interaction ids in document order", () => {
    const render = (version: number) => {
      const host = new DiscordHost({ prefix: "random-prefix" });
      host.setSession({ id: "session", version });
      const first = host.createElement("button");
      const second = host.createElement("button");
      host.setAttr(first, "label", "First");
      host.setAttr(second, "label", "Second");
      host.insertBefore(host.container, first, undefined);
      host.insertBefore(host.container, second, undefined);
      host.commit();
      return { host, first, second };
    };

    const one = render(1);
    expect(one.first.customId).toBe("ar1.session.1.a0");
    expect(one.second.customId).toBe("ar1.session.1.a1");

    const again = render(1);
    expect(again.first.customId).toBe(one.first.customId);
    expect(again.second.customId).toBe(one.second.customId);

    const later = render(2);
    expect(later.first.customId).toBe("ar1.session.2.a0");
    expect(later.second.customId).toBe("ar1.session.2.a1");
  });

  it("keeps an author's custom id as the interaction id key", () => {
    const host = new DiscordHost({ prefix: "random-prefix" });
    host.setSession({ id: "session", version: 0 });
    const button = host.createElement("button");
    host.setAttr(button, "label", "Explicit");
    host.setAttr(button, "customId", "my.button");
    host.insertBefore(host.container, button, undefined);
    host.commit();
    expect(button.customId).toBe("ar1.session.0.my.button");
  });

  it("rejects custom ids longer than Discord's 100 character limit", () => {
    const onCommitError = vi.fn();
    const host = new DiscordHost({ prefix: "test", onCommitError });
    const button = host.createElement("button");
    host.setAttr(button, "label", "Too long");
    host.setAttr(button, "customId", "x".repeat(101));
    host.insertBefore(host.container, button, undefined);
    host.commit();
    expect(onCommitError).toHaveBeenCalledWith(expect.stringContaining("limit is 100"));
  });

  it("recomputes ordinals after a node leaves the tree", () => {
    const host = new DiscordHost({ prefix: "random-prefix" });
    host.setSession({ id: "session", version: 1 });
    const first = host.createElement("button");
    const second = host.createElement("button");
    host.setAttr(first, "label", "First");
    host.setAttr(second, "label", "Second");
    host.insertBefore(host.container, first, undefined);
    host.insertBefore(host.container, second, undefined);
    host.commit();
    expect(second.customId).toBe("ar1.session.1.a1");

    first.detach();
    host.commit();
    expect(second.customId).toBe("ar1.session.1.a0");
  });
});

describe("Discord layers", () => {
  it.effect("provides Host and Renderer from MessageTarget", () =>
    Effect.gen(function* () {
      const target = makeDiscordMessageTarget(new FakeChannel().asRef());
      const layers = DiscordHost.layer({}).pipe(
        Layer.provideMerge(MessageTarget.layerFrom(target)),
      );

      const services = yield* Effect.gen(function* () {
        const host = yield* Host;
        const renderer = yield* Renderer.Renderer;
        return { host, renderer };
      }).pipe(Effect.provide(layers));

      expect(services.host).toBeInstanceOf(DiscordHost);
      expect(services.renderer.host).toBe(services.host);
    }),
  );
});

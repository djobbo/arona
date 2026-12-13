import type { BotNode } from "@arona/core";
import { Data, Effect, Layer } from "effect";
import { Renderer } from "effect/ui";
import { describe, expect, it, vi } from "@effect/vitest";
import { TelegramHost } from "./index";
import { makeTelegramMessageTarget, MessageTarget } from "./target";
import { FakeTelegramTransport, fakeCallbackQuery, messageRef } from "../testing";
import { Host } from "../vocabulary";

type InteractionMessage = Data.TaggedEnum<{ Clicked: {} }>;

const InteractionMessage = Data.taggedEnum<InteractionMessage>();

const node = (h: TelegramHost, parent: BotNode, tag: string): BotNode => {
  const created = h.createElement(tag);
  h.insertBefore(parent, created, undefined);
  return created;
};

const button = (h: TelegramHost, parent: BotNode, label: string): BotNode => {
  const created = node(h, parent, "button");
  h.insertBefore(created, h.createText(label), undefined);
  return created;
};

describe("TelegramHost", () => {
  it("emits an encoded payload on every commit", () => {
    const onCommit = vi.fn();
    const host = new TelegramHost({ prefix: "test", onCommit });
    const message = node(host, host.container, "message");
    host.insertBefore(message, host.createText("hello"), undefined);
    const keyboard = node(host, message, "keyboard");
    const row = node(host, keyboard, "row");
    const plus = button(host, row, "+1");
    host.setAttr(plus, "customId", "inc");
    host.setEvents(plus, { click: InteractionMessage.Clicked() }, () => true, {});
    host.commit();

    expect(onCommit).toHaveBeenCalledOnce();
    expect(onCommit.mock.calls[0]?.[0]).toEqual({
      text: "hello",
      keyboard: [[{ text: "+1", callbackData: "tg1.test.inc" }]],
    });
  });

  it("indexes callback data by root and custom id", () => {
    const host = new TelegramHost({ prefix: "test" });
    const buttonNode = button(host, host.container, "retry");
    host.setAttr(buttonNode, "customId", "retry");
    host.setEvents(buttonNode, { click: InteractionMessage.Clicked() }, () => true, {});
    host.commit();

    expect(host.interactionIds()).toEqual(["tg1.test.retry"]);
    expect(host.handles("tg1.test.retry")).toBe(true);
    expect(host.handles("tg1.other.retry")).toBe(false);
  });

  it("rejects callback data over Telegram's 64-byte limit", () => {
    const onCommit = vi.fn();
    const onCommitError = vi.fn();
    const host = new TelegramHost({ prefix: "test", onCommit, onCommitError });
    const buttonNode = button(host, host.container, "too long");
    host.setAttr(buttonNode, "customId", "x".repeat(60));
    host.setEvents(buttonNode, { click: InteractionMessage.Clicked() }, () => true, {});
    host.commit();

    expect(onCommit).not.toHaveBeenCalled();
    expect(onCommitError).toHaveBeenCalledWith(expect.stringContaining("Telegram allows 64"));
    expect(host.interactionIds()).toEqual([]);
  });

  it("validates callback data on a button without a handler", () => {
    const onCommit = vi.fn();
    const onCommitError = vi.fn();
    const host = new TelegramHost({ prefix: "test", onCommit, onCommitError });
    const message = node(host, host.container, "message");
    const keyboard = node(host, message, "keyboard");
    const row = node(host, keyboard, "row");
    const buttonNode = button(host, row, "static");
    host.setAttr(buttonNode, "customId", "x".repeat(65));
    host.commit();

    expect(onCommit).not.toHaveBeenCalled();
    expect(onCommitError).toHaveBeenCalledWith(expect.stringContaining("url or callback data"));
  });

  it("rejects a button with neither a url nor callback data", () => {
    const onCommit = vi.fn();
    const onCommitError = vi.fn();
    const host = new TelegramHost({ prefix: "test", onCommit, onCommitError });
    const message = node(host, host.container, "message");
    const keyboard = node(host, message, "keyboard");
    const row = node(host, keyboard, "row");
    button(host, row, "static");
    host.commit();

    expect(onCommit).not.toHaveBeenCalled();
    expect(onCommitError).toHaveBeenCalledWith(expect.stringContaining("url or callback data"));
  });

  it("renders an inert snapshot without the keyboard", () => {
    const host = new TelegramHost({ prefix: "test" });
    const message = node(host, host.container, "message");
    host.insertBefore(message, host.createText("frozen"), undefined);
    const buttonNode = button(host, host.container, "+1");
    host.setEvents(buttonNode, { click: InteractionMessage.Clicked() }, () => true, {});
    host.commit();

    expect(host.snapshot(true)).toEqual({ text: "frozen", keyboard: [] });
    expect(host.snapshot().keyboard).toHaveLength(1);
  });

  it.live("routes a callback to the rendered handler and answers it", () =>
    Effect.gen(function* () {
      const host = new TelegramHost({ prefix: "test" });
      const buttonNode = button(host, host.container, "+");
      const message = InteractionMessage.Clicked();
      const dispatch = vi.fn(() => true);
      host.setEvents(buttonNode, { click: message }, dispatch, {});
      host.commit();

      const { query, answers } = fakeCallbackQuery(host.interactionIds()[0] ?? "missing");
      const handled = yield* host.dispatchInteraction(query);

      expect(handled).toBe(true);
      expect(dispatch).toHaveBeenCalledOnce();
      expect(answers).toHaveLength(1);
    }),
  );

  it.effect("answers a stale callback but does nothing else", () =>
    Effect.gen(function* () {
      const host = new TelegramHost({ prefix: "test" });
      host.commit();
      const { query, answers } = fakeCallbackQuery("tg1.test.missing");

      expect(host.handles(query.data)).toBe(false);
      expect(yield* host.dispatchInteraction(query)).toBe(false);
      expect(answers).toHaveLength(1);
    }),
  );

  it("does not index a button without a handler", () => {
    const host = new TelegramHost({ prefix: "test" });
    const buttonNode = button(host, host.container, "inert");
    host.setAttr(buttonNode, "customId", "inert");
    host.commit();

    expect(host.handles("tg1.test.inert")).toBe(false);
  });
});

describe("TelegramHost layers", () => {
  it.effect("provides Host and Renderer from MessageTarget", () =>
    Effect.gen(function* () {
      const target = makeTelegramMessageTarget(new FakeTelegramTransport(), messageRef());
      const layers = TelegramHost.layer().pipe(
        Layer.provideMerge(Layer.succeed(MessageTarget, target)),
      );

      const services = yield* Effect.gen(function* () {
        const host = yield* Host;
        const renderer = yield* Renderer.Renderer;
        return { host, renderer };
      }).pipe(Effect.provide(layers));

      expect(services.host).toBeInstanceOf(TelegramHost);
      expect(services.renderer.host).toBe(services.host);
    }),
  );
});

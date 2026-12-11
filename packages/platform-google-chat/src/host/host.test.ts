import { Effect, Layer } from "effect";
import { Renderer } from "effect/ui";
import { describe, expect, it, vi } from "@effect/vitest";
import { GoogleChatHost } from "./index";
import { makeGoogleChatMessageTarget, MessageTarget } from "./target";
import {
  actionIdOfButton,
  FakeGoogleChatTransport,
  fakeAction,
  firstButton,
  messageRef,
} from "../testing";
import { Host } from "../vocabulary";

const widgetsOf = (host: GoogleChatHost) => host.snapshot().cardsV2[0]?.card.sections[0]?.widgets;

describe("GoogleChatHost", () => {
  it("emits a Cards v2 payload on every commit", () => {
    const onCommit = vi.fn();
    const host = new GoogleChatHost({ prefix: "test", onCommit });
    const section = host.createElement("section");
    const text = host.createElement("text");
    host.insertBefore(text, host.createText("hello"), undefined);
    host.insertBefore(section, text, undefined);
    host.insertBefore(host.container, section, undefined);
    host.commit();

    expect(onCommit).toHaveBeenCalledOnce();
    expect(onCommit.mock.calls[0]?.[0]).toEqual({
      cardsV2: [
        {
          cardId: "test-root-card-1",
          card: {
            sections: [{ widgets: [{ textParagraph: { text: "hello" } }] }],
          },
        },
      ],
    });
  });

  it("renders a frozen snapshot with controls disabled", () => {
    const host = new GoogleChatHost({ prefix: "test" });
    const actions = host.createElement("actions");
    const button = host.createElement("button");
    host.insertBefore(button, host.createText("Tap"), undefined);
    host.setEvents(button, { click: "clicked" }, () => true, {});
    host.insertBefore(actions, button, undefined);
    host.insertBefore(host.container, actions, undefined);
    host.commit();

    const widgets = host.snapshot(true).cardsV2[0]?.card.sections[0]?.widgets;
    expect(widgets?.[0]).toMatchObject({
      buttonList: { buttons: [{ text: "Tap", disabled: true }] },
    });
  });

  it.live("routes an action to the rendered handler and acknowledges it", () =>
    Effect.gen(function* () {
      const host = new GoogleChatHost({ prefix: "test" });
      const button = host.createElement("button");
      host.insertBefore(button, host.createText("+"), undefined);
      const dispatch = vi.fn(() => true);
      host.setEvents(button, { click: "clicked" }, dispatch, {});
      host.insertBefore(host.container, button, undefined);
      host.commit();

      const actionId = actionIdOfButton(firstButton(host.snapshot()));
      expect(actionId).toBeDefined();
      if (actionId === undefined) return yield* Effect.die("missing action id");
      expect(host.handles(actionId)).toBe(true);

      const { payload, acks } = fakeAction(actionId);
      expect(yield* host.dispatchInteraction(payload)).toBe(true);
      expect(dispatch).toHaveBeenCalledOnce();
      expect(acks).toHaveLength(1);
    }),
  );

  it.effect("ignores a stale action id after the session advances", () =>
    Effect.gen(function* () {
      const host = new GoogleChatHost({ prefix: "test" });
      host.setSession({ id: "session-1", version: 0 });
      const button = host.createElement("button");
      host.insertBefore(button, host.createText("+"), undefined);
      const dispatch = vi.fn(() => true);
      host.setEvents(button, { click: "clicked" }, dispatch, {});
      host.insertBefore(host.container, button, undefined);
      host.commit();

      const staleId = button.customId;
      expect(staleId).not.toBeNull();
      if (staleId === null) return yield* Effect.die("missing custom id");

      host.setSession({ id: "session-1", version: 1 });
      host.commit();

      expect(host.handles(staleId)).toBe(false);
      const { payload, acks } = fakeAction(staleId);
      expect(yield* host.dispatchInteraction(payload)).toBe(false);
      expect(acks).toHaveLength(0);
      expect(dispatch).not.toHaveBeenCalled();
    }),
  );

  it.effect("ignores an action with no rendered handler", () =>
    Effect.gen(function* () {
      const host = new GoogleChatHost({ prefix: "test" });
      host.commit();
      const { payload, acks } = fakeAction("missing");

      expect(host.handles("missing")).toBe(false);
      expect(yield* host.dispatchInteraction(payload)).toBe(false);
      expect(acks).toHaveLength(0);
    }),
  );

  it("does not index a control without a handler", () => {
    const host = new GoogleChatHost({ prefix: "test" });
    const button = host.createElement("button");
    host.insertBefore(host.container, button, undefined);
    host.commit();

    expect(host.handles(button.customId ?? button.id)).toBe(false);
  });

  it("degrades an unsupported node to its text", () => {
    const host = new GoogleChatHost({ prefix: "test" });
    const section = host.createElement("section");
    const unknown = host.createElement("fancyGrid");
    host.insertBefore(unknown, host.createText("Fallback text"), undefined);
    const text = host.createElement("text");
    host.insertBefore(text, host.createText("Known"), undefined);
    host.insertBefore(section, unknown, undefined);
    host.insertBefore(section, text, undefined);
    host.insertBefore(host.container, section, undefined);
    host.commit();

    expect(widgetsOf(host)).toEqual([
      { textParagraph: { text: "Fallback text" } },
      { textParagraph: { text: "Known" } },
    ]);
  });

  it("degrades an unsupported wrapper to its supported children", () => {
    const host = new GoogleChatHost({ prefix: "test" });
    const section = host.createElement("section");
    const wrapper = host.createElement("unknownSection");
    const text = host.createElement("text");
    host.insertBefore(text, host.createText("Nested"), undefined);
    host.insertBefore(wrapper, text, undefined);
    host.insertBefore(section, wrapper, undefined);
    host.insertBefore(host.container, section, undefined);
    host.commit();

    expect(widgetsOf(host)).toEqual([{ textParagraph: { text: "Nested" } }]);
  });

  it("rejects action ids longer than Google Chat's parameter limit", () => {
    const onCommitError = vi.fn();
    const host = new GoogleChatHost({ prefix: "test", onCommitError });
    const actions = host.createElement("actions");
    const button = host.createElement("button");
    host.insertBefore(button, host.createText("Too long"), undefined);
    host.setEvents(button, { click: "clicked" }, () => true, {});
    host.setAttr(button, "customId", "x".repeat(1001));
    host.insertBefore(actions, button, undefined);
    host.insertBefore(host.container, actions, undefined);
    host.commit();

    expect(onCommitError).toHaveBeenCalledWith(expect.stringContaining("limit is 1000"));
  });
});

describe("Google Chat layers", () => {
  it.effect("provides Host and Renderer from MessageTarget", () =>
    Effect.gen(function* () {
      const target = makeGoogleChatMessageTarget(new FakeGoogleChatTransport(), messageRef());
      const layers = GoogleChatHost.layer().pipe(
        Layer.provideMerge(Layer.succeed(MessageTarget, target)),
      );

      const services = yield* Effect.gen(function* () {
        const host = yield* Host;
        const renderer = yield* Renderer.Renderer;
        return { host, renderer };
      }).pipe(Effect.provide(layers));

      expect(services.host).toBeInstanceOf(GoogleChatHost);
      expect(services.renderer.host).toBe(services.host);
    }),
  );
});

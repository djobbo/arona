import { Renderer } from "effect/ui";
import { Data, Effect, Layer } from "effect";
import { describe, expect, it, vi } from "@effect/vitest";
import { SlackHost } from "./index";
import { makeSlackMessageTarget, MessageTarget } from "./target";
import {
  FakeSlackClient,
  fakeAction,
  fakeOptions,
  fakeViewClosed,
  fakeViewSubmission,
  messageRef,
} from "../testing";
import { Host } from "../vocabulary";
import type { SlackModalView } from "../types";

type InteractionMessage = Data.TaggedEnum<{ Clicked: {} }>;

const InteractionMessage = Data.taggedEnum<InteractionMessage>();

describe("SlackHost", () => {
  it("emits Block Kit blocks on every commit", () => {
    const onCommit = vi.fn();
    const host = new SlackHost({ prefix: "test", onCommit });
    const section = host.createElement("section");
    const text = host.createElement("text");
    const content = host.createText("hello");
    host.setText(content, "hello");
    host.insertBefore(text, content, undefined);
    host.insertBefore(section, text, undefined);
    host.insertBefore(host.container, section, undefined);
    host.commit();

    expect(onCommit).toHaveBeenCalledOnce();
    expect(onCommit.mock.calls[0]?.[0]).toEqual([
      {
        type: "section",
        block_id: "test-1",
        text: { type: "plain_text", text: "hello", emoji: true },
      },
    ]);
  });

  it("renders a frozen snapshot with controls disabled", () => {
    const host = new SlackHost({ prefix: "test" });
    const actions = host.createElement("actions");
    const button = host.createElement("button");
    host.insertBefore(button, host.createText("Tap"), undefined);
    host.setEvents(button, { click: InteractionMessage.Clicked() }, () => true, {});
    host.insertBefore(actions, button, undefined);
    host.insertBefore(host.container, actions, undefined);
    host.commit();

    const blocks = host.snapshot(true);

    expect(blocks[0]).toMatchObject({ elements: [{ disabled: true }] });
  });

  it("rejects action ids longer than Slack's 255 character limit", () => {
    const onCommitError = vi.fn();
    const host = new SlackHost({ prefix: "test", onCommitError });
    const actions = host.createElement("actions");
    const button = host.createElement("button");
    host.insertBefore(button, host.createText("Too long"), undefined);
    host.setEvents(button, { click: InteractionMessage.Clicked() }, () => true, {});
    host.setAttr(button, "customId", "x".repeat(256));
    host.insertBefore(actions, button, undefined);
    host.insertBefore(host.container, actions, undefined);
    host.commit();
    expect(onCommitError).toHaveBeenCalledWith(expect.stringContaining("limit is 255"));
  });

  it.live("routes an action to the rendered handler and acknowledges it", () =>
    Effect.gen(function* () {
      const host = new SlackHost({ prefix: "test" });
      const actions = host.createElement("actions");
      const button = host.createElement("button");
      const text = host.createText("+");
      host.insertBefore(button, text, undefined);
      const message = InteractionMessage.Clicked();
      const dispatch = vi.fn(() => true);
      host.setEvents(button, { click: message }, dispatch, {});
      host.insertBefore(actions, button, undefined);
      host.insertBefore(host.container, actions, undefined);
      host.commit();

      expect(host.handles(button.customId as string)).toBe(true);

      const { payload, acks } = fakeAction(button.customId as string);
      const handled = yield* host.dispatchInteraction(payload);

      expect(handled).toBe(true);
      expect(dispatch).toHaveBeenCalledOnce();
      expect(acks).toHaveLength(1);
    }),
  );

  it.effect("ignores an action with no rendered handler", () =>
    Effect.gen(function* () {
      const host = new SlackHost({ prefix: "test" });
      host.commit();
      const { payload, acks } = fakeAction("missing");

      expect(host.handles("missing")).toBe(false);
      expect(yield* host.dispatchInteraction(payload)).toBe(false);
      expect(acks).toHaveLength(0);
    }),
  );

  it("does not index a button without a handler", () => {
    const host = new SlackHost({ prefix: "test" });
    const button = host.createElement("button");
    host.insertBefore(host.container, button, undefined);
    host.commit();

    expect(host.handles(button.customId as string)).toBe(false);
  });

  it.live("keeps the displayed index when a later commit fails", () =>
    Effect.gen(function* () {
      const errors: Array<string> = [];
      const host = new SlackHost({
        prefix: "test",
        onCommitError: (message) => errors.push(message),
      });
      const actions = host.createElement("actions");
      const first = host.createElement("button");
      host.insertBefore(first, host.createText("First"), undefined);
      const firstDispatch = vi.fn(() => true);
      host.setEvents(first, { click: InteractionMessage.Clicked() }, firstDispatch, {});
      host.insertBefore(actions, first, undefined);
      host.insertBefore(host.container, actions, undefined);
      host.commit();
      const id = first.customId as string;
      expect(host.handles(id)).toBe(true);

      const second = host.createElement("button");
      host.setAttr(second, "customId", id);
      host.insertBefore(second, host.createText("Second"), undefined);
      host.setEvents(second, { click: InteractionMessage.Clicked() }, () => true, {});
      host.insertBefore(actions, second, undefined);
      host.commit();
      expect(errors).toHaveLength(1);

      const { payload } = fakeAction(id);
      yield* host.dispatchInteraction(payload);
      expect(firstDispatch).toHaveBeenCalledOnce();
    }),
  );

  it.live("routes select changes to the change handler", () =>
    Effect.gen(function* () {
      const host = new SlackHost({ prefix: "test" });
      const actions = host.createElement("actions");
      const select = host.createElement("select");
      host.setAttr(select, "actionId", "character");
      const option = host.createElement("option");
      host.setAttr(option, "value", "a");
      host.insertBefore(option, host.createText("A"), undefined);
      host.insertBefore(select, option, undefined);
      const message = InteractionMessage.Clicked();
      const dispatch = vi.fn(() => true);
      host.setEvents(select, { change: message }, dispatch, {});
      host.insertBefore(actions, select, undefined);
      host.insertBefore(host.container, actions, undefined);
      host.commit();

      expect(host.handles("character")).toBe(true);

      const { payload, acks } = fakeAction("character", "static_select");
      expect(yield* host.dispatchInteraction(payload)).toBe(true);
      expect(dispatch).toHaveBeenCalledWith("change", message, payload);
      expect(acks).toHaveLength(1);
    }),
  );

  it.effect("opens a modal rendered by an interaction handler", () =>
    Effect.gen(function* () {
      const opened: Array<{ triggerId: string; view: SlackModalView }> = [];
      const host = new SlackHost({
        prefix: "test",
        openModal: (request) =>
          Effect.sync(() => {
            opened.push({ triggerId: request.triggerId, view: request.view });
          }),
      });
      const button = host.createElement("button");
      host.insertBefore(button, host.createText("Edit"), undefined);
      const actions = host.createElement("actions");
      host.insertBefore(actions, button, undefined);
      const dispatch = () => {
        const modal = host.createElement("modal");
        host.setAttr(modal, "title", "Edit profile");
        const input = host.createElement("input");
        host.setAttr(input, "label", "Name");
        const textInput = host.createElement("textInput");
        host.insertBefore(input, textInput, undefined);
        host.insertBefore(modal, input, undefined);
        host.insertBefore(host.container, modal, undefined);
        host.commit();
        return true;
      };
      host.setEvents(button, { click: InteractionMessage.Clicked() }, dispatch, {});
      host.insertBefore(host.container, actions, undefined);
      host.commit();

      const { payload, acks } = fakeAction(button.customId as string);
      expect(yield* host.dispatchInteraction(payload)).toBe(true);
      expect(acks).toHaveLength(1);
      expect(opened).toHaveLength(1);
      expect(opened[0]?.triggerId).toBe("trigger-1");
      expect(opened[0]?.view).toMatchObject({
        type: "modal",
        title: { text: "Edit profile" },
        blocks: [{ type: "input", label: { text: "Name" } }],
      });
    }),
  );

  it.live("routes a modal submission with its values", () =>
    Effect.gen(function* () {
      const host = new SlackHost({ prefix: "test" });
      const modal = host.createElement("modal");
      host.setAttr(modal, "title", "Profile");
      const message = InteractionMessage.Clicked();
      const dispatch = vi.fn(() => true);
      host.setEvents(modal, { submit: message }, dispatch, {});
      host.insertBefore(host.container, modal, undefined);
      host.commit();

      const callbackId = modal.customId as string;
      expect(host.handles(callbackId)).toBe(true);

      const { payload, acks } = fakeViewSubmission(callbackId, {
        "input-1": { name: { type: "plain_text_input", value: "Ada" } },
      });
      expect(yield* host.dispatchInteraction(payload)).toBe(true);
      expect(acks).toHaveLength(1);
      expect(dispatch).toHaveBeenCalledWith(
        "submit",
        message,
        expect.objectContaining({
          payload,
          values: { name: { type: "plain_text_input", value: "Ada" } },
        }),
      );
    }),
  );
  it.live("routes external-select options to the options handler", () =>
    Effect.gen(function* () {
      const host = new SlackHost({ prefix: "test" });
      const actions = host.createElement("actions");
      const select = host.createElement("externalSelect");
      host.setAttr(select, "actionId", "city");
      const message = InteractionMessage.Clicked();
      const dispatch = vi.fn(() => true);
      host.setEvents(select, { options: message }, dispatch, {});
      host.insertBefore(actions, select, undefined);
      host.insertBefore(host.container, actions, undefined);
      host.commit();

      const { payload, acks } = fakeOptions("city", "lon");
      expect(yield* host.dispatchInteraction(payload)).toBe(true);
      expect(acks).toHaveLength(1);
      expect(dispatch).toHaveBeenCalledWith("options", message, payload);
    }),
  );

  it.live("routes a modal close to the close handler", () =>
    Effect.gen(function* () {
      const host = new SlackHost({ prefix: "test" });
      const modal = host.createElement("modal");
      host.setAttr(modal, "title", "Profile");
      const message = InteractionMessage.Clicked();
      const dispatch = vi.fn(() => true);
      host.setEvents(modal, { close: message }, dispatch, {});
      host.insertBefore(host.container, modal, undefined);
      host.commit();

      const callbackId = modal.customId as string;
      const { payload, acks } = fakeViewClosed(callbackId);
      expect(yield* host.dispatchInteraction(payload)).toBe(true);
      expect(acks).toHaveLength(1);
      expect(dispatch).toHaveBeenCalledWith("close", message, { payload });
    }),
  );
});

describe("Slack layers", () => {
  it.effect("provides Host and Renderer from MessageTarget", () =>
    Effect.gen(function* () {
      const target = makeSlackMessageTarget(new FakeSlackClient(), messageRef());
      const layers = SlackHost.layer().pipe(
        Layer.provideMerge(Layer.succeed(MessageTarget, target)),
      );

      const services = yield* Effect.gen(function* () {
        const host = yield* Host;
        const renderer = yield* Renderer.Renderer;
        return { host, renderer };
      }).pipe(Effect.provide(layers));

      expect(services.host).toBeInstanceOf(SlackHost);
      expect(services.renderer.host).toBe(services.host);
    }),
  );
});

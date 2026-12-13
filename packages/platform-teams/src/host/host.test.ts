import { encodeInteractionId } from "@arona/core";
import { Data, Effect } from "effect";
import { describe, expect, it, vi } from "@effect/vitest";
import { TeamsHost } from "./index";
import { fakeInvoke } from "../transport/testing";

type InteractionMessage = Data.TaggedEnum<{ Pressed: {} }>;

const InteractionMessage = Data.taggedEnum<InteractionMessage>();

const addAction = (host: TeamsHost, actionId?: string) => {
  const actions = host.createElement("actions");
  const submit = host.createElement("submit");
  submit.append(host.createText("Run"));
  if (actionId !== undefined) host.setAttr(submit, "customId", actionId);
  host.setEvents(submit, { submit: InteractionMessage.Pressed() }, () => true, {});
  actions.append(submit);
  host.container.append(actions);
  return submit;
};

describe("TeamsHost", () => {
  it("emits an Adaptive Card on every commit", () => {
    const onCommit = vi.fn();
    const host = new TeamsHost({ prefix: "test", onCommit });
    const card = host.createElement("card");
    const text = host.createElement("text");
    text.append(host.createText("hello"));
    card.append(text);
    host.container.append(card);
    host.commit();

    expect(onCommit).toHaveBeenCalledOnce();
    expect(onCommit.mock.calls[0]?.[0]).toMatchObject({
      card: {
        type: "AdaptiveCard",
        body: [{ type: "TextBlock", text: "hello" }],
      },
    });
  });

  it("renders a frozen snapshot with actions disabled", () => {
    const host = new TeamsHost({ prefix: "test" });
    addAction(host);
    host.commit();

    const snapshot = host.snapshot(true);

    expect(snapshot.card.actions?.[0]).toMatchObject({
      type: "Action.Execute",
      isEnabled: false,
    });
  });

  it("reports unsupported nodes without failing the commit", () => {
    const onUnsupported = vi.fn();
    const onCommit = vi.fn();
    const host = new TeamsHost({ prefix: "test", onCommit, onUnsupported });
    host.container.append(host.createElement("carousel"));
    const text = host.createElement("text");
    text.append(host.createText("visible"));
    host.container.append(text);
    host.commit();

    expect(onUnsupported).toHaveBeenCalledWith(["carousel"]);
    expect(onCommit).toHaveBeenCalledOnce();
  });

  it.live("routes an invoke to the rendered action handler", () =>
    Effect.gen(function* () {
      const host = new TeamsHost({ prefix: "test" });
      addAction(host);
      host.commit();

      const actionId = host.interactionIds()[0];
      if (actionId === undefined) return yield* Effect.die("missing action id");
      const { payload, acks } = fakeInvoke(actionId);

      expect(host.handles(actionId)).toBe(true);
      expect(yield* host.dispatchInvoke(payload)).toBe("handled");
      expect(acks).toEqual([actionId]);
    }),
  );

  it.effect("rejects a stale invoke from an earlier session version", () =>
    Effect.gen(function* () {
      const host = new TeamsHost({ prefix: "test" });
      host.setSession({ id: "session", version: 1 });
      addAction(host);
      host.commit();
      host.setSessionVersion(2);

      const { payload, acks } = fakeInvoke(encodeInteractionId("session", 1, "a0"));

      expect(yield* host.dispatchInvoke(payload)).toBe("stale");
      expect(acks).toEqual([encodeInteractionId("session", 1, "a0")]);
    }),
  );

  it.effect("ignores an invoke with no rendered action", () =>
    Effect.gen(function* () {
      const host = new TeamsHost({ prefix: "test" });
      host.commit();
      const { payload, acks } = fakeInvoke("missing");

      expect(host.handles("missing")).toBe(false);
      expect(yield* host.dispatchInvoke(payload)).toBe("ignored");
      expect(acks).toEqual(["missing"]);
    }),
  );
});

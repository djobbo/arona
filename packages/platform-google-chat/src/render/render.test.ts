import { UiSchema } from "effect/ui";
import { Effect, Schema } from "effect";
import { describe, expect, it } from "@effect/vitest";
import {
  Actions,
  Button,
  Card,
  DecoratedText,
  Divider,
  Image,
  Section,
  SelectionInput,
  Text,
} from "../components";
import { mountMessage, mountMessageScoped } from "./index";
import type { GoogleChatMessageRoot } from "../host/root";
import type { GoogleChatMessagePayload } from "../schema";
import { GoogleChatTransport } from "../transport/transport";
import {
  actionIdOfButton,
  FakeGoogleChatTransport,
  fakeAction,
  firstButton,
  messageRef,
} from "../testing";
import * as GoogleChat from "../vocabulary";

const CounterMessage = UiSchema.TaggedEnum({
  ClickedIncrement: {},
  Selected: {},
});

const Counter = GoogleChat.component({
  name: "GoogleChatCounter",
  model: Schema.Struct({ count: Schema.Finite }),
  message: CounterMessage,
}).make({
  init: () => ({ count: 0 }),
  update: {
    ClickedIncrement: ($) => $.evolve({ count: (n) => n + 1 }),
    Selected: ($) => $.model,
  },
  view: (h, model) =>
    Card(h, {
      title: "Counter",
      children: [
        Section(h, {
          header: "Status",
          children: [
            Text(h, `Count: ${model.count}`),
            DecoratedText(h, {
              topLabel: "Total",
              bottomLabel: "Clicks",
              children: [String(model.count)],
            }),
            Image(h, { url: "https://example.test/counter.png", altText: "Counter" }),
            Actions(h, {
              children: [
                Button(h, {
                  onClick: CounterMessage.ClickedIncrement(),
                  children: ["+1"],
                }),
              ],
            }),
            SelectionInput(h, {
              type: "DROPDOWN",
              name: "step",
              label: "Step",
              items: [
                { text: "One", value: "1", selected: true },
                { text: "Two", value: "2" },
              ],
              onChange: CounterMessage.Selected(),
            }),
            Divider(h),
          ],
        }),
      ],
    }),
});

const widgetsOf = (payload: GoogleChatMessagePayload | undefined) =>
  payload?.cardsV2[0]?.card.sections[0]?.widgets;

const waitFor = (check: () => boolean) =>
  Effect.gen(function* () {
    for (let attempt = 0; attempt < 100; attempt++) {
      if (check()) return;
      yield* Effect.sleep("5 millis");
    }
    return yield* Effect.die(new Error("Timed out waiting for a Google Chat update"));
  });

const withTransport = <A, E, R>(
  effect: Effect.Effect<A, E, R>,
  transport: FakeGoogleChatTransport,
) => effect.pipe(Effect.provideService(GoogleChatTransport, transport));

describe("mountMessage", () => {
  it.effect("reads the GoogleChatTransport service from context", () =>
    Effect.gen(function* () {
      const transport = new FakeGoogleChatTransport();
      const { message } = yield* withTransport(mountMessage(messageRef(), Counter, {}), transport);

      expect(message.name).toBe("spaces/S1/messages/msg-1");
      expect(transport.sent).toHaveLength(1);
    }),
  );

  it.effect("renders Cards v2 text, media, buttons and selection inputs", () =>
    Effect.gen(function* () {
      const transport = new FakeGoogleChatTransport();
      const { message } = yield* withTransport(mountMessage(messageRef(), Counter, {}), transport);

      const request = transport.sent[0];
      expect(request?.space).toBe("spaces/S1");
      expect(request?.message.cardsV2[0]?.card.header?.title).toBe("Counter");

      const widgets = widgetsOf(request?.message);
      expect(widgets?.[0]).toEqual({ textParagraph: { text: "Count: 0" } });
      expect(widgets?.[1]).toMatchObject({
        decoratedText: {
          text: "0",
          topLabel: "Total",
          bottomLabel: "Clicks",
        },
      });
      expect(widgets?.[2]).toEqual({
        image: { imageUrl: "https://example.test/counter.png", altText: "Counter" },
      });
      expect(widgets?.[3]).toMatchObject({
        buttonList: { buttons: [{ text: "+1" }] },
      });
      expect(widgets?.[4]).toMatchObject({
        selectionInput: {
          type: "DROPDOWN",
          name: "step",
          label: "Step",
          items: [
            { text: "One", value: "1", selected: true },
            { text: "Two", value: "2" },
          ],
        },
      });
      expect(widgets?.[5]).toEqual({ divider: {} });

      const button = firstButton(request?.message);
      expect(button?.text).toBe("+1");
      expect(actionIdOfButton(button)).toBeTruthy();
      expect(message.cardsV2?.[0]?.card.sections[0]?.widgets).toHaveLength(6);
    }),
  );

  it.effect("routes a card action and edits the message in place", () =>
    Effect.gen(function* () {
      const transport = new FakeGoogleChatTransport();
      const { message, root } = yield* withTransport(
        mountMessage(messageRef(), Counter, {}),
        transport,
      );

      const actionId = actionIdOfButton(firstButton(transport.sent[0]?.message));
      expect(actionId).toBeDefined();
      if (actionId === undefined) return yield* Effect.die("missing action id");

      const { payload, acks } = fakeAction(actionId, { messageName: message.name });
      yield* root.interactionListener(payload);
      yield* waitFor(() => transport.updated.length === 1);

      expect(acks).toHaveLength(1);
      expect(transport.sent).toHaveLength(1);
      expect(transport.updated[0]?.messageName).toBe(message.name);
      expect(widgetsOf(transport.updated[0]?.message)?.[0]).toEqual({
        textParagraph: { text: "Count: 1" },
      });

      yield* root.close;
    }),
  );

  it.effect("replies in the thread when the ref names one", () =>
    Effect.gen(function* () {
      const transport = new FakeGoogleChatTransport();
      yield* withTransport(
        mountMessage(messageRef({ threadName: "spaces/S1/threads/T1" }), Counter, {}),
        transport,
      );

      expect(transport.sent[0]?.thread).toEqual({ name: "spaces/S1/threads/T1" });
      expect(transport.sent[0]?.messageReplyOption).toBe("REPLY_MESSAGE_FALLBACK_TO_NEW_THREAD");
    }),
  );

  it.effect("can post outside a thread", () =>
    Effect.gen(function* () {
      const transport = new FakeGoogleChatTransport();
      yield* withTransport(
        mountMessage(
          messageRef({ threadName: "spaces/S1/threads/T1" }),
          Counter,
          {},
          { replyInThread: false },
        ),
        transport,
      );

      expect(transport.sent[0]?.thread).toBeUndefined();
    }),
  );

  it.effect("closes a scoped message when its Scope ends", () =>
    Effect.gen(function* () {
      const transport = new FakeGoogleChatTransport();
      let handle: GoogleChatMessageRoot | undefined;

      yield* Effect.scoped(
        Effect.gen(function* () {
          const { root } = yield* withTransport(
            mountMessageScoped(messageRef(), Counter, {}),
            transport,
          );
          handle = root;
          expect(root.closed).toBe(false);
        }),
      );

      expect(handle?.closed).toBe(true);
    }),
  );

  it.effect("closes explicitly and idempotently", () =>
    Effect.gen(function* () {
      const transport = new FakeGoogleChatTransport();
      const { root } = yield* withTransport(mountMessage(messageRef(), Counter, {}), transport);

      expect(root.closed).toBe(false);
      yield* root.close;
      yield* root.close;
      expect(root.closed).toBe(true);
    }),
  );

  it.effect("requires a Google Chat transport", () =>
    Effect.gen(function* () {
      const error = yield* Effect.flip(mountMessage(messageRef(), Counter, {}));
      expect(String(error)).toMatch(/GoogleChatTransport/);
    }),
  );
});

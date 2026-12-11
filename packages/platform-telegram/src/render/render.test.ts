import { Controllables, type Controllable } from "@arona/core";
import { UiSchema } from "effect/ui";
import { Effect, Schema } from "effect";
import { describe, expect, it } from "@effect/vitest";
import { Button, Keyboard, Markdown, Message, Row, Text } from "../components";
import { mountMessage, mountMessageScoped } from "./index";
import type { TelegramMessageRoot } from "../host/root";
import { FakeTelegramTransport, fakeCallbackQuery, keyboardOf, messageRef } from "../testing";
import { TelegramTransport } from "../transport/transport";
import * as Telegram from "../vocabulary";

const CounterMessage = UiSchema.TaggedEnum({ ClickedIncrement: {} });

const Counter = Telegram.component({
  name: "TelegramCounter",
  model: Schema.Struct({ count: Schema.Finite }),
  message: CounterMessage,
}).make({
  init: () => ({ count: 0 }),
  update: {
    ClickedIncrement: ($) => $.evolve({ count: (n) => n + 1 }),
  },
  view: (h, model) =>
    Message(h, {
      children: [
        Text(h, `Count: ${model.count}`),
        Keyboard(h, {
          children: [
            Row(h, {
              children: [
                Button(h, {
                  onClick: CounterMessage.ClickedIncrement(),
                  children: ["+1"],
                }),
              ],
            }),
          ],
        }),
      ],
    }),
});

const waitFor = (check: () => boolean) =>
  Effect.gen(function* () {
    for (let attempt = 0; attempt < 100; attempt++) {
      if (check()) return;
      yield* Effect.sleep("5 millis");
    }
    return yield* Effect.die(new Error("Timed out waiting for a Telegram edit"));
  });

const withTransport = <A, E, R>(effect: Effect.Effect<A, E, R>, transport: FakeTelegramTransport) =>
  effect.pipe(Effect.provide(TelegramTransport.layerFrom(transport)));

describe("mountMessage", () => {
  it.effect("renders text and an inline keyboard through the transport", () =>
    Effect.gen(function* () {
      const transport = new FakeTelegramTransport();
      const { message } = yield* withTransport(mountMessage(messageRef(), Counter, {}), transport);

      expect(message).toEqual({ chatId: "4242", messageId: 1, text: "Count: 0" });
      expect(transport.sent).toHaveLength(1);
      expect(transport.sent[0]?.message.text).toBe("Count: 0");
      const keyboard = keyboardOf(transport.sent[0]);
      expect(keyboard).toHaveLength(1);
      expect(keyboard[0]?.[0]?.text).toBe("+1");
      expect(keyboard[0]?.[0]?.callbackData).toMatch(/^tg1\./);
    }),
  );

  it.effect("edits the message in place when its button is pressed", () =>
    Effect.gen(function* () {
      const transport = new FakeTelegramTransport();
      const { root } = yield* withTransport(mountMessage(messageRef(), Counter, {}), transport);

      const data = keyboardOf(transport.sent[0])[0]?.[0]?.callbackData ?? "";
      const { query, answers } = fakeCallbackQuery(data);
      yield* root.interactionListener(query);
      yield* waitFor(() => transport.edited.length === 1);

      expect(answers).toHaveLength(1);
      expect(transport.edited[0]?.chatId).toBe("4242");
      expect(transport.edited[0]?.messageId).toBe(1);
      expect(transport.edited[0]?.message.text).toBe("Count: 1");
      expect(keyboardOf(transport.edited[0])).toHaveLength(1);

      yield* root.close;
    }),
  );

  it.effect("answers a stale callback without editing", () =>
    Effect.gen(function* () {
      const transport = new FakeTelegramTransport();
      const { root } = yield* withTransport(mountMessage(messageRef(), Counter, {}), transport);

      const { query, answers } = fakeCallbackQuery("tg1.stale.a0");
      yield* root.interactionListener(query);

      expect(answers).toHaveLength(1);
      expect(transport.edited).toHaveLength(0);
      expect(transport.sent).toHaveLength(1);
    }),
  );

  it.effect("shows a typing action before the first send when asked", () =>
    Effect.gen(function* () {
      const transport = new FakeTelegramTransport();
      yield* withTransport(mountMessage(messageRef(), Counter, {}, { typing: true }), transport);

      expect(transport.actions).toEqual([{ chatId: "4242", action: "typing" }]);
    }),
  );

  it.effect("replies to an existing message when asked", () =>
    Effect.gen(function* () {
      const transport = new FakeTelegramTransport();
      yield* withTransport(
        mountMessage(messageRef({ replyToMessageId: 7 }), Counter, {}),
        transport,
      );

      expect(transport.sent[0]?.replyToMessageId).toBe(7);
    }),
  );

  it.effect("edits an existing message instead of sending a new one", () =>
    Effect.gen(function* () {
      const transport = new FakeTelegramTransport();
      const { message } = yield* withTransport(
        mountMessage(messageRef({ messageId: 9 }), Counter, {}),
        transport,
      );

      expect(transport.edited).toHaveLength(1);
      expect(transport.edited[0]?.messageId).toBe(9);
      expect(message.messageId).toBe(9);
    }),
  );

  it.effect("renders MarkdownV2 through the payload", () =>
    Effect.gen(function* () {
      const MarkdownApp = Telegram.component({
        name: "MarkdownApp",
        model: Schema.Struct({}),
        message: Schema.Never,
      }).make({
        init: () => ({}),
        update: ($) => $.model,
        view: (h) =>
          Message(h, {
            children: [Markdown(h, "*hello*")],
          }),
      });

      const transport = new FakeTelegramTransport();
      yield* withTransport(mountMessage(messageRef(), MarkdownApp, {}), transport);

      expect(transport.sent[0]?.message).toEqual({
        text: "*hello*",
        parseMode: "MarkdownV2",
        keyboard: [],
      });
    }),
  );

  it.effect("closes a scoped message when its Scope ends", () =>
    Effect.gen(function* () {
      const transport = new FakeTelegramTransport();
      let handle: TelegramMessageRoot | undefined;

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

  it.effect("drops the keyboard when painting a historical state", () =>
    Effect.gen(function* () {
      const transport = new FakeTelegramTransport();
      let control: Controllable | undefined;
      yield* withTransport(
        mountMessage(messageRef(), Counter, {}).pipe(
          Effect.provideService(Controllables, {
            enabled: true,
            register: (root) => {
              control = root;
              return () => {};
            },
          }),
        ),
        transport,
      );

      const paint = control?.paint;
      expect(paint).toBeDefined();
      if (paint === undefined) return yield* Effect.die("missing control paint");
      yield* paint(() => ({ model: { count: 7 } }));

      const painted = transport.edited.at(-1)?.message;
      expect(painted?.text).toBe("Count: 7");
      expect(painted?.keyboard).toEqual([]);
    }),
  );

  it.effect("closes explicitly and idempotently", () =>
    Effect.gen(function* () {
      const transport = new FakeTelegramTransport();
      const { root } = yield* withTransport(mountMessage(messageRef(), Counter, {}), transport);

      expect(root.closed).toBe(false);
      yield* root.close;
      yield* root.close;
      expect(root.closed).toBe(true);
    }),
  );
});

import { UiSchema } from "effect/ui";
import { Effect, Layer, Schema } from "effect";
import { describe, expect, it } from "@effect/vitest";
import { AronaTelegramClient } from "./index";
import { Button, Keyboard, Message, Row, Text } from "../components";
import { mountMessage } from "../render";
import { FakeTelegramTransport, fakeCallbackQuery, keyboardOf, messageRef } from "../testing";
import { TelegramTransport } from "../transport/transport";
import * as Telegram from "../vocabulary";

const ClickMessage = UiSchema.TaggedEnum({ Pressed: {} });

const PressOnce = Telegram.component({
  name: "PressOnce",
  model: Schema.Struct({ presses: Schema.Finite }),
  message: ClickMessage,
}).make({
  init: () => ({ presses: 0 }),
  update: { Pressed: ($) => $.evolve({ presses: (n) => n + 1 }) },
  view: (h, model) =>
    Message(h, {
      children: [
        Text(h, `Presses: ${model.presses}`),
        Keyboard(h, {
          children: [
            Row(h, {
              children: [Button(h, { onClick: ClickMessage.Pressed(), children: ["press"] })],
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

const clientLayer = (transport: FakeTelegramTransport) =>
  AronaTelegramClient.layerFromTransport().pipe(
    Layer.provide(TelegramTransport.layerFrom(transport)),
  );

describe("AronaTelegramClient", () => {
  it.effect("routes a callback query through the client to the matching root", () =>
    Effect.gen(function* () {
      const transport = new FakeTelegramTransport();
      yield* Effect.gen(function* () {
        const client = yield* AronaTelegramClient;
        yield* mountMessage(messageRef(), PressOnce, {});

        const data = keyboardOf(transport.sent[0])[0]?.[0]?.callbackData ?? "";
        const { query } = fakeCallbackQuery(data);
        yield* client.handleInteraction(query);
        yield* waitFor(() => transport.edited.length === 1);

        expect(transport.edited[0]?.message.text).toBe("Presses: 1");
      }).pipe(Effect.provide(clientLayer(transport)));
    }),
  );

  it.effect("answers a stale callback that matches no root", () =>
    Effect.gen(function* () {
      const transport = new FakeTelegramTransport();
      yield* Effect.gen(function* () {
        const client = yield* AronaTelegramClient;
        const { query, answers } = fakeCallbackQuery("tg1.gone.a0");
        yield* client.handleInteraction(query);

        expect(answers).toHaveLength(1);
        expect(transport.edited).toHaveLength(0);
      }).pipe(Effect.provide(clientLayer(transport)));
    }),
  );

  it.effect("sends a typing action through the transport", () =>
    Effect.gen(function* () {
      const transport = new FakeTelegramTransport();
      yield* Effect.gen(function* () {
        const client = yield* AronaTelegramClient;
        yield* client.chatAction("4242");
        yield* client.chatAction("4242", "upload_photo");
      }).pipe(Effect.provide(clientLayer(transport)));

      expect(transport.actions).toEqual([
        { chatId: "4242", action: "typing" },
        { chatId: "4242", action: "upload_photo" },
      ]);
    }),
  );

  it.effect("turns a Bot API callback query into a routable query", () =>
    Effect.gen(function* () {
      const transport = new FakeTelegramTransport();
      yield* Effect.gen(function* () {
        const client = yield* AronaTelegramClient;
        const query = client.callbackQuery({
          id: "cb-7",
          data: "tg1.abc.a0",
          from: { id: 11, is_bot: false, first_name: "Ada", username: "ada" },
          message: { message_id: 3, chat: { id: 4242 } },
        });

        expect(query).toMatchObject({
          id: "cb-7",
          data: "tg1.abc.a0",
          chatId: "4242",
          messageId: 3,
          from: { id: 11, isBot: false, firstName: "Ada", username: "ada" },
        });

        yield* query.answer;
        expect(transport.answered).toEqual([{ callbackQueryId: "cb-7" }]);
      }).pipe(Effect.provide(clientLayer(transport)));
    }),
  );

  it.effect("reports the webhook capability gaps", () =>
    Effect.gen(function* () {
      const transport = new FakeTelegramTransport();
      const client = yield* AronaTelegramClient.pipe(Effect.provide(clientLayer(transport)));

      expect(client.mode).toBe("webhook");
      expect(client.capabilities.inlineKeyboards).toBe(true);
      expect(client.capabilities.callbackQueries).toBe(true);
      expect(client.capabilities.ephemeralMessages).toBe(false);
      expect(client.capabilities.modals).toBe(false);
    }),
  );
});

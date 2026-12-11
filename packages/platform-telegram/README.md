# @arona/platform-telegram

A Telegram Bot API host for Arona. The same Effect UI component that renders a
Discord components-v2 message or a Slack Block Kit message renders here as
Telegram text plus an inline keyboard: one model, three surfaces. Arona owns the
message lifecycle, the callback routing, and the edits in place; Telegram only
supplies text, buttons, callbacks, and chat actions.

## Quick start

1. Talk to [@BotFather](https://t.me/BotFather), run `/newbot`, and copy the
   token (`123456789:AA...`).
2. Set the token in the environment. The bot needs no commands or scopes to
   render messages; inline keyboards and callback queries work for any bot.
3. Deliver updates by webhook or long polling (see below).

```ts
import {
  AronaTelegramClient,
  Button,
  Keyboard,
  Message,
  Row,
  Text,
  component,
  mountMessage,
} from "@arona/platform-telegram";
import { TelegramTransport } from "@arona/platform-telegram/transport";
import { NodeRuntime } from "@effect/platform-node";
import { Config, Effect, Layer, Schema } from "effect";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import { UiSchema } from "effect/ui";

const CounterMessage = UiSchema.TaggedEnum({ Pressed: {} });

/** One component: the same one a Discord or Slack host can mount. */
const Counter = component({
  name: "Counter",
  model: Schema.Struct({ count: Schema.Finite }),
  message: CounterMessage,
}).make({
  init: () => ({ count: 0 }),
  update: { Pressed: ($) => $.evolve({ count: (n) => n + 1 }) },
  view: (h, model) =>
    Message(h, {
      children: [
        Text(h, `Count: ${model.count}`),
        Keyboard(h, {
          children: [
            Row(h, {
              children: [Button(h, { onClick: CounterMessage.Pressed(), children: ["+1"] })],
            }),
          ],
        }),
      ],
    }),
});

const token = Effect.runSync(Config.Redacted("TELEGRAM_BOT_TOKEN"));

const Transport = TelegramTransport.layerBotApi({ token }).pipe(
  Layer.provide(FetchHttpClient.layer),
);

const App = AronaTelegramClient.layerFromTransport().pipe(Layer.provide(Transport));

const program = Effect.gen(function* () {
  const client = yield* AronaTelegramClient;
  yield* mountMessage({ chatId: "4242" }, Counter, { typing: true });
  yield* client.chatAction("4242"); // e.g. while a command runs
});

NodeRuntime.runMain(program.pipe(Effect.provide(App)));
```

`mountMessage` sends the first render, then edits the same message every time
the model changes. Pass `typing: true` to show "typing…" before the first send,
`messageId` in the ref to edit an existing message instead of sending one, and
`replyToMessageId` to post as a reply.

## Receiving callbacks

A Telegram bot receives updates by webhook or long polling. Arona does not own
that receiver, so a Worker, Node server, or poller stays in charge of transport
security and turns one update into one interaction:

```ts
import { TelegramUpdateSchema } from "@arona/platform-telegram/transport";
import { Schema } from "effect";

const handleUpdate = (body: unknown) =>
  Effect.gen(function* () {
    const client = yield* AronaTelegramClient;
    const update = yield* Schema.decodeUnknownEffect(TelegramUpdateSchema)(body);
    if (update.callback_query === undefined) return;
    yield* client.handleInteraction(client.callbackQuery(update.callback_query));
  });
```

`client.handleInteraction` finds the message root that produced the button,
answers the callback (stopping the client-side spinner), dispatches the click,
and edits the message. A button whose message is gone, or whose root was
closed, is answered and ignored: a stale callback never leaves a spinner
turning.

## Callback data encoding

Telegram limits `callback_data` to 64 bytes, and Arona must fit a message-root
key plus the interaction id into that budget. Every button carries:

```text
tg1.<root>.<key>
```

- `tg1` is the version, so a future encoding can ship without breaking old
  buttons.
- `root` is the message root's 8-character host key (`[A-Za-z0-9_-]`, 1-16).
- `key` is the interaction id Arona assigned (`[A-Za-z0-9_.:-]`, 1-58):
  `<root>-<n>` for a message without a session, or the core session id
  `ar1.<session>.<version>.<key>` when a session is bound, so a cold process can
  find the record before rendering anything.

`encodeCallbackData` returns a `Result`; a button whose data would exceed 64
bytes fails the commit with `Callback data is N bytes; Telegram allows 64`
instead of reaching the API and being rejected. `decodeCallbackData` returns
`undefined` for foreign or malformed data, so a tampered callback is ignored.
Custom ids must use the documented alphabet; put anything else in your model,
not in a button id.

## Components

Telegram is much smaller than Block Kit or components v2, so the vocabulary is
deliberately small: `Message`, `Text`, `Markdown`, `Keyboard`, `Row`, `Button`.

- `Text` is literal; the host escapes MarkdownV2 reserved characters.
- `Markdown` is passed through as MarkdownV2, switching the whole message to
  `parse_mode: "MarkdownV2"`.
- A `Button` is either a callback (`onClick`, optional `customId`) or a URL
  (`url`).

Trees written for another Arona host still render. A Slack `Blocks`/`Section`/
`Actions`/`Divider` tree flattens into text plus a keyboard; a Discord
`Container`/`Text`/`ActionRow` tree does the same; an unsupported leaf such as
a select or a modal contributes its text and drops what Telegram cannot show.
Nothing is silently mis-sent: the message body and keyboard are what the
vocabulary can express.

## Edit in place and stale callbacks

Telegram has no message blocks, so every render is one `editMessageText`. The
shared Arona target keeps only the newest snapshot, so a burst of model updates
coalesces into one edit. Telegram answers `message is not modified` for a no-op
edit; Arona treats that as success, so a repeated render does not fail the
message.

An edit replaces the keyboard, so a button from an earlier render no longer
exists. Pressing it delivers a callback whose data is absent from the live
root's index: it is answered and dropped. The same happens after a root closes.

## Transport

`@arona/platform-telegram/transport` is an Effect-native Bot API client with a
threadable interface:

- `TelegramTransportShape` is the interface the host depends on:
  `sendMessage`, `editMessage`, `answerCallbackQuery`, `sendChatAction`.
- `TelegramTransport` is the service key with `layerBotApi(options)` (requires
  `HttpClient`) and `layerFrom(transport)`.
- `makeTelegramBotApi` is the thin HTTP adapter. Requests and responses are
  encoded and decoded with Schema; errors become `TelegramError` with a stable
  code, a retryable flag, and a repair hint. Constructing it needs no live token
  and makes no network call.
- `FakeTelegramTransport` records every call and returns Bot API-shaped results.

Capabilities are honest rather than aspirational: `messageThreads`,
`ephemeralMessages`, `files`, `modals`, and `commandRegistration` are `false`,
because Telegram has no equivalent Arona can render through this host.

## Testing

`@arona/platform-telegram/testing` supplies the fake transport and helpers:

```ts
const transport = new FakeTelegramTransport();
const { root } =
  yield *
  mountMessage({ chatId: "42" }, Counter, {}).pipe(
    Effect.provide(TelegramTransport.layerFrom(transport)),
  );

const data = keyboardOf(transport.sent[0])[0]?.[0]?.callbackData ?? "";
const { query, answers } = fakeCallbackQuery(data);
yield * root.interactionListener(query);
expect(transport.edited[0]?.message.text).toBe("Count: 1");
```

## Gaps

- Updates are not consumed: bring a webhook or poller and decode with
  `TelegramUpdateSchema`. There is no `getUpdates` loop, no webhook secret-token
  check, and no file upload.
- No message deletion, pinning, reactions, media, polls, commands, or modals.
- Telegram has no disabled buttons; an inert/historical paint therefore drops
  the keyboard.
- Message text is limited to 4096 characters and the keyboard to 100 buttons
  (Arona's cap); the serializer fails with a repair hint instead of splitting.

# @arona/platform-slack

Slack Block Kit integration for Arona. It uses the same Effect UI renderer,
message lifecycle, and host abstractions as `@arona/platform-discord`; only the Slack
host, target, and Block Kit vocabulary are platform-specific.

## Quick start

```ts
import { AronaSlackClient, renderMessage } from "@arona/platform-slack";
import { Config, Effect, Stream } from "effect";
import { App } from "./app";

const config = Effect.runSync(
  Config.all({
    token: Config.Redacted("SLACK_BOT_TOKEN"),
    appToken: Config.Redacted("SLACK_APP_TOKEN"),
  }),
);

const clientLayer = AronaSlackClient.layer({
  token: config.token,
  appToken: config.appToken,
  socketMode: true,
});

yield *
  Effect.gen(function* () {
    const client = yield* AronaSlackClient;
    yield* Effect.forkChild(
      client.messages.pipe(
        Stream.filter((message) => "text" in message && /hi/i.test(message.text ?? "")),
        Stream.runForEach((message) => renderMessage(message, App, {}).pipe(Effect.asVoid)),
      ),
    );
    yield* client.start;
  }).pipe(Effect.provide(clientLayer));
```

`AronaSlackClient` attaches itself to every incoming message as
`message.arona`, so the renderer can find Slack's Web API client. The first
render is posted as a thread reply by default; pass `replyInThread: false` to
post in the channel instead.

## Components

Slack has no root block, so group more than one block in an explicit `Blocks`
container:

```ts
import { Actions, Blocks, Button, Divider, Section, Text, component } from "@arona/platform-slack";
import { UiSchema } from "@effect/ui";
import { Schema } from "effect";

const Message = UiSchema.TaggedEnum({ Clicked: {} });

export const App = component({
  name: "Counter",
  model: Schema.Struct({ count: Schema.Number }),
  message: Message,
}).make({
  init: () => ({ count: 0 }),
  update: { Clicked: ($) => $.evolve({ count: (n) => n + 1 }) },
  view: (h, model) =>
    Blocks(h, {
      children: [
        Section(h, { children: [Text(h, `Count: ${model.count}`)] }),
        Divider(h),
        Actions(h, {
          children: [
            Button(h, {
              style: "primary",
              onClick: Message.Clicked(),
              children: ["+1"],
            }),
          ],
        }),
      ],
    }),
});
```

Composition is explicit:

- `Text` and `Markdown` may only appear inside a `Section`.
- `Button` may only appear inside `Actions`, or as a `Section` accessory.
- `Section` must contain a `Text` or `Markdown` child.
- `Actions` must contain at least one `Button`.

Invalid trees fail when the host serializes the message, instead of silently
producing a malformed Block Kit payload.

## Lifecycle

`renderMessage` is the simple API. Use `mountMessage` when you need the root
handle, and close it when the message should stop listening:

```ts
const { message, root } =
  yield * mountMessage(ref, App, {}).pipe(Effect.provideService(SlackWebClient, client));

yield * root.close; // idempotent
```

`mountMessageScoped` ties the message root to the surrounding Scope. Closing
the root interrupts the renderer fiber and releases the message's Layer, query
cache, and button listeners.

## Testing

`@arona/platform-slack/testing` provides `FakeSlackClient`, `messageRef`, `blocksOf`,
and `fakeAction`:

```ts
import { SlackWebClient, mountMessage } from "@arona/platform-slack";
import { FakeSlackClient, fakeAction, messageRef } from "@arona/platform-slack/testing";

const client = new FakeSlackClient();
const { root } =
  yield * mountMessage(messageRef(), App, {}).pipe(Effect.provideService(SlackWebClient, client));
const { payload, acks } = fakeAction("button-action-id");
yield * root.interactionListener(payload);
```

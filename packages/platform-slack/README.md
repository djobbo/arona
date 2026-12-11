# @arona/platform-slack

The Slack Block Kit UI layer for Arona. It uses the same Effect UI renderer,
message lifecycle, and host abstractions as `@arona/platform-discord`; only the
Slack host, target, and Block Kit vocabulary are platform-specific.

## Quick start

```ts
import { AronaSlackClient, renderMessage } from "@arona/platform-slack";
import { NodeSocket } from "@effect/platform-node";
import { Config, Effect, Layer, Stream } from "effect";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import { App } from "./app";

const config = Effect.runSync(
  Config.all({
    token: Config.Redacted("SLACK_BOT_TOKEN"),
    appToken: Config.Redacted("SLACK_APP_TOKEN"),
  }),
);

const clientLayer = AronaSlackClient.layerSocketMode({
  token: config.token,
  appToken: config.appToken,
}).pipe(Layer.provide(FetchHttpClient.layer), Layer.provide(NodeSocket.layerWebSocketConstructor));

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

`token` is the bot token (`xoxb-`). `appToken` is the app-level token (`xapp-`)
used by Socket Mode; the client connects when you run `client.start`.

`AronaSlackClient` attaches itself to every incoming message as
`SlackWebClient` and `MessageRootClient` services. The first render is posted as
a thread reply by default; pass `replyInThread: false` to post in the channel
instead.

## Transport

`@arona/platform-slack/transport` is the Effect-native Socket Mode and Web API
transport. Neither Bolt nor `@slack/web-api` is a dependency.

`@arona/platform-slack` consumes the `SlackTransport` service instead of constructing a
runtime itself. Three layers are available:

- `AronaSlackClient.layerFromTransport(options)` requires the
  `PushTransport<SlackSocketTransport>` role you provide. Use it for a custom
  transport, a test double, or a runtime that Arona does not ship an example
  for.
- `AronaSlackClient.layerSocketMode(options)` builds Socket Mode and requires
  `HttpClient` plus a `WebSocketConstructor`. The caller chooses whether those
  come from Node, Bun, Deno, or a Workers-compatible polyfill.
- `AronaSlackHttpClient.layerHttp(options)` builds the HTTP receiver and
  requires `HttpClient` plus `Mac`. Call `client.handler(request)` from a
  Worker, Node server, or any framework; interactions flow through the same
  root router as Socket Mode. Its injected role is
  `RequestTransport<SlackHttpTransport>`.

```ts
const Socket = AronaSlackClient.layerSocketMode(options).pipe(
  Layer.provide(FetchHttpClient.layer),
  Layer.provide(NodeSocket.layerWebSocketConstructor),
);

const Http = AronaSlackHttpClient.layerHttp(options).pipe(
  Layer.provide(FetchHttpClient.layer),
  Layer.provide(NodeCrypto.layerMac),
  // or: Layer.provide(Mac.layerWebCrypto.pipe(Layer.provide(SecureRandom.layerWebCrypto)))
);
```

The adapter adds Block Kit rendering, message roots, and button-action routing.
`@arona/platform-slack/transport` also provides `createSlackHttpHandler` for a lower-level
receiver when you do not need Arona's routing.

## Client facade

`AronaClient` is the shared service tag. It exposes the common fields of the
Discord client facade: `mode` (`"socket"` or `"http"`), `capabilities`, `api`,
`handleInteraction`, and `destroy`. Socket Mode adds `messages`, `interactions`
and `start`; HTTP adds `handler`.

```ts
import { AronaClient } from "@arona/platform-slack";
import { Effect } from "effect";

const program = Effect.gen(function* () {
  const client = yield* AronaClient;
  yield* client.start;
  // client.mode === "socket"
});
```

## Components

Slack has no root block, so group more than one block in an explicit `Blocks`
container:

```ts
import { Actions, Blocks, Button, Divider, Section, Text, component } from "@arona/platform-slack";
import { UiSchema } from "effect/ui";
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

- `Text` and `Markdown` may only appear inside a `Section` or `Context`.
- `Button`, `Overflow`, single selects and pickers may appear in `Actions`, as a
  `Section` accessory, or (selects and pickers) in an `Input`.
- `MultiSelect`, external and multi-select variants, `RadioGroup` and
  `CheckboxGroup` may appear in `Actions` or an `Input`.
- `Image` belongs at the top level, in a `Context`, or on a `Section`.
- `Section` must contain exactly one `Text` or `Markdown` child.
- `Actions` must contain 1-25 elements.
- `Input` must contain exactly one field element.
- `Modal` needs a title of at most 24 characters.

Slack rejects these limits and Arona enforces them before sending: headers are
at most 150 characters, context holds 1-10 elements, overflow holds at most 5
options, static selects hold 1-100 options, and radio and checkbox groups hold
1-10. `Option` is shared by selects, overflow menus, radio groups and checkbox
groups. Invalid trees fail when the host serializes the message, instead of
silently producing a malformed Block Kit payload.

## Modals and views

A `Modal` inside the tree opens on the next block action that has a
`trigger_id`. `onSubmit` receives the submitted values keyed by each input's
`actionId`; `onClose` receives `view_closed`. `views.open` needs the
`views:write` scope.

## Slash commands

Declare a command once and build the app manifest from the same list:

```ts
import { SlackCommand, manifest } from "@arona/platform-slack";

const ping = SlackCommand.make("ping", { description: "Check the bot" }, ({ text }) =>
  Effect.sync(() => console.log(text)),
);

const appManifest = manifest({ name: "My bot", commands: [ping] });
```

Pass `commands: [ping]` to `layerSocketMode` or `layerHttp`. The router
acknowledges the command envelope, then runs the handler with `SlackWebClient`
available.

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
`fakeAction`, `fakeViewSubmission`, `fakeViewClosed`, `fakeOptions` and
`fakeCommand`:

```ts
import { SlackWebClient, mountMessage } from "@arona/platform-slack";
import { FakeSlackClient, fakeAction, messageRef } from "@arona/platform-slack/testing";

const client = new FakeSlackClient();
const { root } =
  yield * mountMessage(messageRef(), App, {}).pipe(Effect.provideService(SlackWebClient, client));
const { payload, acks } = fakeAction("button-action-id");
yield * root.interactionListener(payload);
```

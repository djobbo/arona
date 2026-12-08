# @arona/platform-discord

The Discord Components V2 UI layer for
[`effect/ui`](https://github.com/Effect-TS/effect/tree/main/packages/ui).

`@arona/platform-discord` owns the view vocabulary, the host, slash commands, and the message
lifecycle. The Discord transport itself lives at
`@arona/platform-discord/transport`, which wraps dfx.

```ts
import * as Discord from "@arona/platform-discord";
import { ActionRow, Button, Container, Text } from "@arona/platform-discord";
import { Schema } from "effect";
import { UiSchema } from "effect/ui";

const Message = UiSchema.TaggedEnum({ Clicked: {} });

export const Counter = Discord.component({
  name: "Counter",
  model: Schema.Struct({ count: Schema.Number }),
  message: Message,
}).make({
  init: () => ({ count: 0 }),
  update: { Clicked: ($) => $.evolve({ count: (n) => n + 1 }) },
  view: (h, model) =>
    Container(h, {
      children: [
        Text(h, `Count: ${model.count}`),
        ActionRow(h, {
          children: [Button(h, { onClick: Message.Clicked(), children: ["+"] })],
        }),
      ],
    }),
});
```

## Transport

`@arona/platform-discord/transport` owns the REST client, the Gateway connection,
signature verification, and the raw Discord wire types. dfx remains the
underlying Gateway and REST implementation, but it only depends on
`@arona/platform-discord/transport`'s services. That boundary keeps dfx out of the
package's dependency graph.

The adapter ships two application profiles over one shared core:

- `DiscordGatewayClient` — the gateway profile, consuming the platform
  `GatewayService` with sharding, identify/resume, reconnect and typed dispatch
  events.
- `DiscordWorkerClient` and `createInteractionsHandler` — the HTTP interaction
  profile for serverless and Cloudflare Workers.

`DiscordGatewayClient.layer` requires an `HttpClient.HttpClient` and a
`Socket.WebSocketConstructor` from the host runtime. The adapter does not
import Node; provide `NodeSocket.layerWebSocketConstructor` and an HTTP client
on Node, or the equivalent on Bun, Deno or another runtime:

````ts
const client = DiscordGatewayClient.layerEphemeral(options).pipe(
  Layer.provide(
    Layer.merge(NodeSocket.layerWebSocketConstructor, FetchHttpClient.layer),
  ),
);
``` Import `@arona/platform-discord` from Node, or
`@arona/platform-discord/worker` from a Worker so the bundle does not include the
gateway client or Resvg. `@arona/platform-discord/gateway` re-exports
`GatewayService` from `@arona/platform-discord/transport` for a custom transport.
`@arona/platform-discord/testing` exposes `FakeChannel`, payload finders, and
interaction fakes.

## Client facade

Both entries provide `AronaClient`, so application code can depend on one
service and swap the layer:

```ts
import { AronaClient } from "@arona/platform-discord";
import { Effect, Stream } from "effect";

const program = Effect.gen(function* () {
  const client = yield* AronaClient;
  if (client.mode === "gateway") {
    yield* client.start;
    yield* client.messages.pipe(Stream.runForEach(handleMessage));
  }
});
````

`client.mode` is `"gateway"` on the Node entry and `"http"` on the Worker entry.
The HTTP client has no `messages` stream and no `start`; those gateway-only
fields are absent from its type, so the gap is a compile error rather than a
runtime surprise. Both variants expose `capabilities`, `api` (the REST client),
`handleInteraction`, and `destroy`.

## Application surface

The Node and Worker entries share one application surface:

- `component` and the `H` view-helper type, for defining a component
- Components V2 view helpers (`Container`, `Text`, `Section`, `Button`, string/user/role/mentionable/channel selects, `Modal`, `Label`, `TextInput`, `Checkbox`, `CheckboxGroup`, `RadioGroup`, `FileUpload`, ...)
- `SlashCommand.make` and the option helpers on `SlashCommand` (`string`, `integer`, ...)
- `CommandProvider`, `DiscordRest` (re-exported from `@arona/platform-discord/transport`), `createInteractionsHandler`, and `registerWorkerCommands`
- `Intent`, `AccentColor`, and the interaction and message types those helpers use

The Node entry adds `DiscordGatewayClient`, `DiscordHost.layer`,
`MessageTarget.layer`, and `renderMessage` / `mountMessage` /
`mountMessageScoped`. The Worker entry adds `DiscordWorkerClient`,
`mountJsonMessage`, and `jsonWire`. `root.close` releases a mounted message.

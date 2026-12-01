# @arona/platform-discord

A Discord host and component vocabulary for [`effect/ui`](https://github.com/Effect-TS/effect/tree/main/packages/ui).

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

The package ships two transports over one shared core:

- `DiscordGatewayClient` — the Node gateway transport, backed by dfx with
  sharding, identify/resume, reconnect and typed dfx dispatch events.
- `DiscordWorkerClient` and `createInteractionsHandler` — the HTTP interaction
  transport for serverless and Cloudflare Workers.

Import `@arona/platform-discord` from Node. Import `@arona/platform-discord/worker`
from a Worker so the bundle does not include the gateway client or Resvg.
`@arona/platform-discord/gateway` exposes `GatewayService` for a custom transport.
`@arona/platform-discord/testing` exposes `FakeChannel`, payload finders, and
interaction fakes.

The Node and Worker entries share one application surface:

- `component` and the `H` view-helper type, for defining a component
- Components V2 view helpers (`Container`, `Text`, `Section`, `Button`, string/user/role/mentionable/channel selects, `Modal`, `Label`, `TextInput`, `Checkbox`, `CheckboxGroup`, `RadioGroup`, `FileUpload`, ...)
- `SlashCommand.make` and the option helpers on `SlashCommand` (`string`, `integer`, ...)
- `CommandProvider`, `DiscordRest`, `createInteractionsHandler`, and `registerWorkerCommands`
- `Intent`, `AccentColor`, and the interaction and message types those helpers use

The Node entry adds `DiscordGatewayClient`, `DiscordHost.layer`,
`MessageTarget.layer`, and `renderMessage` / `mountMessage` /
`mountMessageScoped`. The Worker entry adds `DiscordWorkerClient`,
`mountJsonMessage`, and `jsonWire`. `root.close` releases a mounted message.

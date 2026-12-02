# Arona

Arona is a framework for building interactive chat bots with [Effect](https://github.com/Effect-TS/effect) and [`effect/ui`](https://github.com/Effect-TS/effect/tree/main/packages/ui). It ships custom Effect UI hosts for Discord and Slack, so message components are Schema-defined, purely updated, and serialized to each platform's native message format.

Guides and the generated API reference live at <https://djobbo.github.io/arona/>.

## 🚀 Quick Start

```bash
pnpm create arona-app my-bot
cd my-bot
pnpm install
pnpm dev
```

> `effect/ui` is experimental and ships as part of `effect` 4.2.0. This branch applies small patches for snapshot/resume, `Renderer.paint`, and the devtools control surface; see `docs/notes/LOCAL-EFFECT.md`.

## 📦 Packages

- `@arona/core` — the `arona` CLI (Vite+ powered), shared renderer tree, and message lifecycle
- `@arona/platform-discord` — the Discord Effect UI host, vocabulary, components, and slash commands
- `@arona/platform-slack` — the Slack Block Kit host, vocabulary, and components
- `@arona/store-cloudflare` — D1 and KV session stores
- `@arona/store-sqlite` — Node SQLite session store
- `@arona/platform-discord-alchemy` — Alchemy Worker recipe for a Discord bot on Cloudflare
- `create-arona-app` — the scaffolding CLI

## 💻 Usage

```ts
import { UiSchema } from "effect/ui";
import {
  ActionRow,
  DiscordGatewayClient,
  Button,
  Container,
  SlashCommand,
  Text,
} from "@arona/platform-discord";
import * as Discord from "@arona/platform-discord";
import { Intent } from "@arona/platform-discord";
import { NodeRuntime } from "@effect/platform-node";
import { Telemetry } from "@arona/core";
import { Config, Effect, Option, Schema } from "effect";

const CounterMessage = UiSchema.TaggedEnum({ ClickedIncrement: {} });

export const Counter = Discord.component({
  name: "Counter",
  model: Schema.Struct({ count: Schema.Number }),
  message: CounterMessage,
}).make({
  init: () => ({ count: 0 }),
  update: {
    ClickedIncrement: ($) => $.evolve({ count: (count) => count + 1 }),
  },
  view: (h, model) =>
    Container(h, {
      children: [
        Text(h, `# Step: \`${model.count}\``),
        ActionRow(h, {
          children: [
            Button(h, {
              onClick: CounterMessage.ClickedIncrement(),
              children: ["+"],
            }),
          ],
        }),
      ],
    }),
});

const counter = SlashCommand.make("counter", {
  description: "Counting example command",
  component: Counter,
});

const program = Effect.gen(function* () {
  const config = yield* Config.all({
    token: Config.Redacted("DISCORD_APP_TOKEN"),
    clientId: Config.String("DISCORD_APP_ID"),
    devGuildId: Config.option(Config.String("DISCORD_DEV_GUILD_ID")),
  });

  yield* Effect.gen(function* () {
    const client = yield* DiscordGatewayClient;

    const user = yield* client.login;
    yield* Effect.log(`🚀 Logged in as ${user.username}`);
    return yield* Effect.never;
  }).pipe(
    Effect.provide(
      DiscordGatewayClient.layerEphemeral({
        token: config.token,
        clientId: config.clientId,
        devGuildId: config.devGuildId,
        intents: [Intent.Guilds],
        commands: [counter],
      }),
    ),
  );
});

NodeRuntime.runMain(program.pipe(Effect.provide(Telemetry.layerFromEnv)));
```

### Slack

```ts
import {
  Actions,
  AronaSlackClient,
  Blocks,
  Button,
  renderMessage,
  Section,
  Text,
} from "@arona/platform-slack";
import { Config, Effect, Stream } from "effect";
import { App } from "./app";

const program = Effect.gen(function* () {
  const config = yield* Config.all({
    token: Config.Redacted("SLACK_BOT_TOKEN"),
    appToken: Config.Redacted("SLACK_APP_TOKEN"),
  });

  return yield* Effect.gen(function* () {
    const client = yield* AronaSlackClient;

    yield* Effect.forkChild(
      client.messages.pipe(
        Stream.filter((message) => "text" in message && /hi/i.test(message.text ?? "")),
        Stream.runForEach((message) => renderMessage(message, App, {}).pipe(Effect.asVoid)),
      ),
    );

    yield* client.start;
    return yield* Effect.never;
  }).pipe(
    Effect.provide(
      AronaSlackClient.layer({
        token: config.token,
        appToken: config.appToken,
        socketMode: true,
      }),
    ),
  );
});

NodeRuntime.runMain(program.pipe(Effect.provide(Telemetry.layerFromEnv)));
```

Slack uses explicit `Blocks`, `Section`, `Actions`, and `Button` containers. See
`packages/platform-slack/README.md` for composition rules and lifecycle details.

## 🧠 How it works

Arona implements an `effect/ui` `Renderer.Host` for each platform:

1. A component's view builds a typed element tree with the platform vocabulary (`h.container`, `h.text`, `h.button`, ...).
2. The host serializes the tree into Components V2 or Block Kit payloads.
3. Each interactive element gets a stable generated id. When the platform sends an interaction, the client routes it back to that element and calls the renderer's `dispatch`, which sends the view's message.
4. The component's pure `update` changes the Model, the view re-renders, and the host edits the message.

## 🔭 Observability

Arona instruments message mounts, sends and edits, interactions, slash commands,
and Slack events with Effect spans, counters, and duration histograms. The
built-in telemetry runtime uses Effect's `effect/observability` OTLP exporters,
so sending telemetry to an OpenTelemetry collector only needs an endpoint:

```bash
OTEL_EXPORTER_OTLP_ENDPOINT=http://localhost:4318 pnpm dev
```

To inspect traces locally without a collector, print them to the console:

```bash
ARONA_TELEMETRY_CONSOLE=true pnpm dev
```

Telemetry is an Effect Layer, so it composes with the rest of your application:

```ts
import { Telemetry } from "@arona/core";
import { Layer } from "effect";

const Observability = Telemetry.layer({
  endpoint: "http://localhost:4318",
  serviceName: "my-bot",
});

NodeRuntime.runMain(program.pipe(Effect.provide(Observability)));
```

`Telemetry.layerFromEnv` reads the standard `OTEL_*` variables. Arona only uses
native `Effect.withSpan` and `Metric` operations; use `Telemetry.withSpan` when
you want the same operation metrics around your own effects. See
`packages/core/README.md` for the full list of supported variables.

## 🛡️ Correctness

- Session, lease, message-target, message-root and gateway-login lifecycles are
  explicit [XState 6](https://stately.ai/docs/xstate) state machines hosted with
  [`@xstate/effect`](https://github.com/statelyai/xstate/tree/main/packages/xstate-effect)
  (`packages/core/src/state-machine/index.ts`,
  `packages/platform-discord/src/gateway/login.ts`).
- Property tests cover the session stores, interaction ids, lease protocol,
  target coalescing, the node tree, and gateway/Worker serializer parity.
- Each derived table is checked against its XState declaration, the session
  machine is exercised through `@xstate/effect`, and a bounded TLA+ model of the
  session protocol is model-checked with TLC.
- The invariant catalogue and the bug-to-test traceability live in
  [`docs/notes/INVARIANTS.md`](docs/notes/INVARIANTS.md) and
  [`docs/notes/BUG-REGRESSIONS.md`](docs/notes/BUG-REGRESSIONS.md).

```bash
vpr test           # builds workspace packages, then runs the property tests
./specs/check.sh   # bounded TLA+ model check (needs a JRE)
```

## 📚 Examples

- `examples/default` — slash command with a counter and a rendered PNG
- `examples/counter` — the smallest working bot: one slash command with a counter button
- `examples/simple` — message-component counter, select, and modal
- `examples/rick-and-morty` — API-backed command with a character picker
- `examples/slack` — interactive Block Kit message with buttons

## 🔧 Development

Arona uses [Vite+](https://viteplus.dev) (`vp`) for installs and workspace
tasks:

```bash
vp install   # install workspace dependencies
vpr build    # build every package
vpr test     # build workspace packages, then run their tests
vpr check    # effect-tsgo vp check: format, Effect lint, and tsrs type check
vpr dev      # watch all packages
```

The test task builds the workspace packages first because examples and store
tests import their published entry points, not their source files.

Arona uses the strict `@effect/tsgo` Oxlint preset and the `tsrs` compiler.
See [`docs/notes/LINTING.md`](docs/notes/LINTING.md) for the rules, the
`unstable-api-usage` warning exception, and the per-command details.

## 📝 License

MIT

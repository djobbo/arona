# @arona/core

The platform-agnostic part of Arona:

- the `arona()` Vite plugin, which builds the bot as a Node SSR bundle and
  restarts it in watch mode
- `BotNode`, `BotHost`, and `BotMessageTarget`: the shared renderer tree, host operations, and coalescing message lifecycle
- `mountBotMessage`, the scoped mount used by the Discord and Slack integrations
- `Telemetry`, an Effect Layer for OTLP tracing, metrics, and logs built on `effect/observability`
- small shared helpers

```ts
// vite.config.ts
import Arona from "@arona/core/vite";
import { defineConfig } from "vite-plus";

export default defineConfig({
  plugins: [Arona.plugin({ entry: "./src/index.ts" })],
});
```

```bash
# watch, rebuild, and restart the bot
vp build --watch --mode development

# build a bot for production into dist/index.js
vp build
```

Bots are built as Node SSR bundles. Workspace packages stay external so native
modules and peer singletons resolve at runtime.

## Durable timers

`Timer.after`, `Timer.every`, and `Timer.at` schedule a component message.
Platform mounts persist the ledger with a resumable session and restore it on
the next mount, so overdue timers fire even after a restart.

```ts
import { Timer } from "@arona/core";

const close = Timer.after("close", "10 minutes", Message.Closed());
const tally = Timer.every("tally", "30 seconds", Message.Tally());
const escalate = Timer.at("escalate", deadline, Message.Escalated());
```

Pass the declarations in a mount's `timers` option. Each timer needs a stable
`id`; it is the key the session ledger uses to skip a fired one-shot and to
advance an interval. `makeTimers` exposes the runtime directly for hosts that
wire their own mount, and `PendingTimer` is what the DevTools control contract
reads.

## Observability

Arona traces message mounts, sends, edits, interactions, slash commands, Slack
events, and command reloads with Effect spans, and records matching counters and
duration histograms. Provide the telemetry Layer at your application root:

```bash
OTEL_EXPORTER_OTLP_ENDPOINT=http://localhost:4318 pnpm dev
```

For local debugging without a collector, print finished spans to the console:

```bash
ARONA_TELEMETRY_CONSOLE=true pnpm dev
```

Or build a Layer explicitly:

```ts
const Observability = Telemetry.layer({ console: true });
NodeRuntime.runMain(program.pipe(Effect.provide(Observability)));
```

Console spans are indented by nesting depth and include duration and attributes.
Console mode replaces the OTLP trace exporter; metrics and logs still use an
endpoint when one is configured.

Supported variables:

- `OTEL_EXPORTER_OTLP_ENDPOINT` — OTLP/HTTP base URL (defaults to `http://localhost:4318` when `ARONA_TELEMETRY=1`)
- `OTEL_EXPORTER_OTLP_{TRACES,METRICS,LOGS}_ENDPOINT` — per-signal endpoint overrides
- `ARONA_TELEMETRY_CONSOLE=true` or `OTEL_TRACES_EXPORTER=console` — print spans to the console
- `OTEL_SERVICE_NAME`, `OTEL_SERVICE_VERSION`, `OTEL_RESOURCE_ATTRIBUTES`
- `OTEL_EXPORTER_OTLP_HEADERS`, `OTEL_EXPORTER_OTLP_COMPRESSION`
- `OTEL_{TRACES,METRICS,LOGS}_EXPORTER=otlp` and `ARONA_TELEMETRY_{TRACES,METRICS,LOGS}`
- `OTEL_SDK_DISABLED=true` or `ARONA_TELEMETRY=0` to disable everything

Or compose an explicit Layer:

```ts
import { Telemetry } from "@arona/core";
import { Effect } from "effect";

const Observability = Telemetry.layer({
  endpoint: "http://localhost:4318",
  serviceName: "my-bot",
});

NodeRuntime.runMain(program.pipe(Effect.provide(Observability)));
```

Use `Telemetry.withSpan` around your own effects when you want the same
operation duration and error metrics. Because telemetry is a Layer, its
exporters are flushed and released when the application Scope closes; there is
no separate shutdown call or process-wide runtime.

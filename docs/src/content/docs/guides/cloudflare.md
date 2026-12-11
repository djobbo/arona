---
title: Cloudflare D1 and KV
description: Durable Arona session stores for Cloudflare, including Alchemy wiring.
sidebar:
  order: 3
---

`@arona/store-cloudflare` provides two `MessageSessionStore` implementations for
Workers:

- `D1.layer(env.DB, { migrate: false })` — the authoritative store. D1's single primary and SQL CAS
  keep concurrent interactions correct.
- `KV.layer(env.KV)` — eventually consistent and **not atomic**. It checks the
  version before writing, so it is fine for one writer or a low-concurrency
  bot, but two isolates can race. Use it as a cache or for small deployments,
  not as the only store behind concurrent traffic.

Both accept the native bindings, so they work with Wrangler (`env.DB`) and
with Alchemy's async Workers. They do not depend on Node or Alchemy.

## Schema

The D1 schema lives in
`packages/store-cloudflare/migrations/0001_message_sessions.sql`. Apply it with
Wrangler's migration flow, or let Alchemy apply it on deploy.

If you prefer runtime setup, `D1.open(env.DB)` yields a scoped Effect SQL client
and `D1.migrate(client)` applies the same statements. Prefer deploy-time
migrations in production.

## Alchemy v2

Alchemy v2 is Effect-based and currently in beta. `@arona/deploy-cloudflare`
exposes `Worker`, a chat-agnostic deployment recipe. It binds D1/KV from the
stack config, passes them to a `layer` callback, and runs one `fetch` handler.
Discord and Slack differ only in that layer and handler:

```ts
// src/resources.ts
import * as Cloudflare from "@alchemy.run/cloudflare";
import { migrationsDir } from "@arona/store-cloudflare/migrations";

export const Database = Cloudflare.D1.Database("Sessions", {
  migrations: migrationsDir,
});
export const Cache = Cloudflare.KV.Namespace("SessionCache");
```

```ts
// src/worker.ts
import { Worker, decodeEnv, type CloudflareRuntime } from "@arona/deploy-cloudflare";
import { D1 } from "@arona/store-cloudflare";
import { bot, transport, worker } from "@arona/platform-discord/worker";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import { Effect, Layer, Option, Redacted, Schema } from "effect";
import { counter } from "./counter";
import { Cache, Database } from "./resources";

/** One schema for deploy-time values and request-time decoding. */
const Env = Schema.Struct({
  DISCORD_APP_TOKEN: Schema.Redacted(Schema.String),
  DISCORD_PUBLIC_KEY: Schema.String,
  BUILD_ID: Schema.optional(Schema.String),
});

const env = {
  DISCORD_APP_TOKEN: Redacted.make(process.env["DISCORD_APP_TOKEN"] ?? ""),
  DISCORD_PUBLIC_KEY: process.env["DISCORD_PUBLIC_KEY"] ?? "",
  BUILD_ID: process.env["BUILD_ID"] ?? "dev",
};

const counterBot = bot({ name: "counter", commands: [counter] });

const app = (runtime: CloudflareRuntime) =>
  Effect.gen(function* () {
    const values = yield* decodeEnv(Env, runtime).pipe(Effect.orDie);
    const db = runtime.DB;
    if (db === undefined) return yield* Effect.die("Missing DB binding");
    return worker(counterBot, {
      transport: transport.http({ token: values.DISCORD_APP_TOKEN }),
      store: D1.layer(db, { migrate: false }),
      runtime: FetchHttpClient.layer,
      publicKey: values.DISCORD_PUBLIC_KEY,
      build: Option.fromNullishOr(values.BUILD_ID),
    });
  });

const layer = (runtime: CloudflareRuntime) =>
  Layer.unwrap(Effect.map(app(runtime), (result) => result.layer));

const fetch = (request: Request, runtime: CloudflareRuntime) =>
  Effect.flatMap(app(runtime), (result) => result.fetch(request));

export default Worker("Api", {
  main: import.meta.url,
  database: Database,
  cache: Cache,
  env,
  layer,
  fetch,
  compatibility: { flags: ["nodejs_compat"], date: "2026-08-31" },
});
```

```ts
// alchemy.run.ts
import * as Alchemy from "alchemy";
import * as Cloudflare from "@alchemy.run/cloudflare";
import * as Effect from "effect/Effect";
import Api from "./src/worker.ts";

export default Alchemy.Stack(
  "AronaDiscord",
  { providers: Cloudflare.providers(), state: Cloudflare.state() },
  Effect.gen(function* () {
    const api = yield* Api;
    return { url: api.url };
  }),
);
```

`CloudflareRuntime` carries `DB`, `KV`, and the raw Worker `env`. `Worker`
validates the bindings and runs `fetch` inside the layer built from them. A
custom store or client needs no special option: build it in that layer.

`decodeEnv` decodes the raw environment with one `Schema`, so a missing or
mistyped secret fails before the handler runs. `Discord.worker` returns the
`layer` / `fetch` pair for a Discord app, including `DiscordRest`, the
interactions handler and the session store wiring.

### Slack on the same recipe

Slack uses the same package with its HTTP client and a small web bridge:

```ts
// src/worker.ts
import { AronaSlackHttpClient } from "@arona/platform-slack";
import { requireString, Worker, type CloudflareRuntime } from "@arona/deploy-cloudflare";
import { SecureRandom } from "effect/crypto";
import * as Mac from "effect/crypto/Mac";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import { Effect, Layer, Redacted } from "effect";

const layer = (runtime: CloudflareRuntime) =>
  AronaSlackHttpClient.layerHttp({
    token: Redacted.make(requireString(runtime, "SLACK_BOT_TOKEN")),
    signingSecret: Redacted.make(requireString(runtime, "SLACK_SIGNING_SECRET")),
  }).pipe(
    Layer.provide(FetchHttpClient.layer),
    Layer.provide(Mac.layerWebCrypto.pipe(Layer.provide(SecureRandom.layerWebCrypto))),
  );

const fetch = (request: Request) =>
  Effect.gen(function* () {
    const client = yield* AronaSlackHttpClient;
    const body = yield* Effect.promise(() => request.text());
    const response = yield* client
      .handler({
        headers: Object.fromEntries(request.headers),
        body,
      })
      .pipe(Effect.orDie);
    return new Response(response.body, {
      status: response.status,
      headers: new Headers(response.headers),
    });
  });

const requireEnv = (name: string) => process.env[name] ?? "";

export default Worker("SlackApi", {
  main: import.meta.url,
  layer,
  fetch,
  env: {
    SLACK_BOT_TOKEN: requireEnv("SLACK_BOT_TOKEN"),
    SLACK_SIGNING_SECRET: requireEnv("SLACK_SIGNING_SECRET"),
  },
  compatibility: { flags: ["nodejs_compat"], date: "2026-08-31" },
});
```

## Worker profile

`@arona/platform-discord/worker` is the Worker-safe renderer and runtime:

- `DiscordWorkerClient` — the shared command/component/session core with an
  HTTP interaction transport.
- `SlashCommand` — the same contract/implementation API as the gateway entry,
  producing dfx-compatible registration JSON.
- `mountJsonMessage` / `mountJsonSessionMessage` — render through `jsonWire`.
- `jsonWire` — plain Components V2 JSON, no Node-only rendering.

The dfx transport itself (REST client, gateway, signature verification, and wire
types) comes from `@arona/platform-discord/transport`. The Worker entry exposes the UI
half; `@arona/platform-discord/transport` supplies the connection.

The Node/gateway entry (`@arona/platform-discord`) uses the same JSON wire plus Resvg
for local file and Canvas uploads. Choose the entry per runtime; do not import
the Node barrel from a Worker.

Register commands from typed JSON with `registerWorkerCommands` (dfx's
bulk-set endpoint):

```ts
yield *
  registerWorkerCommands({
    applicationId,
    guildId: Option.none(), // or Option.some(guildId)
    commands: [counter.json],
  }).pipe(Effect.provide(DiscordRest.layerFetch({ token })));
```

Worker limitations:

- `Canvas` needs a pre-rendered `url` in the Worker profile; SVG rendering
  requires Resvg and stays on the Node profile.
- `File` needs a `url` in the Worker profile. Uploaded buffers and
  buffer-backed `Media`/`Thumbnail` are still unsupported because the HTTP path
  has no multipart upload yet.
- User/role/channel select default values use plain `{ id, type }` JSON, which
  matches Discord's API.

```ts
// src/fetch.ts
import {
  createInteractionsHandler,
  DiscordRest,
  DiscordWorkerClient,
  SlashCommand,
} from "@arona/platform-discord/worker";
import { D1 } from "@arona/store-cloudflare";
import { Effect, Layer, ManagedRuntime, Option } from "effect";
import type { ApiEnv } from "../alchemy.run.ts";
import { Counter } from "./counter";

export default {
  async fetch(request: Request, env: ApiEnv, ctx: ExecutionContext) {
    const clientLayer = DiscordWorkerClient.layer({
      build: Option.fromNullishOr(env.BUILD_ID),
      commands: [
        SlashCommand.make("counter", {
          description: "A resumable counter",
          component: Counter,
        }),
      ],
    }).pipe(Layer.provide(D1.layer(env.DB, { migrate: false })));
    const runtime = ManagedRuntime.make(
      Layer.merge(DiscordRest.layerFetch({ token: env.DISCORD_APP_TOKEN }), clientLayer),
    );

    try {
      return await runtime.runPromise(
        Effect.gen(function* () {
          const client = yield* DiscordWorkerClient;
          return yield* createInteractionsHandler({
            client,
            publicKey: env.DISCORD_PUBLIC_KEY,
            // Inline mode supports modals; a slow first frame auto-defers
            // after firstFrameTimeout (2s default) and finishes through REST.
            // For slower work: defer: true, background: (work) => ctx.waitUntil(work).
            // autocomplete: (interaction) => Effect.succeed([{ name: "...", value: "..." }]),
          })(request);
        }),
      );
    } finally {
      await runtime.dispose();
    }
  },
};
```

## dfx

[`dfx`](https://github.com/tim-smart/dfx) is an Effect-native Discord SDK
generated from Discord's OpenAPI model. `@arona/platform-discord/transport` is the thin
wrapper Arona builds on it, so you can use the transport directly or through a
host. Arona uses dfx for both transports:

- the generated REST client handles auth, rate-limit buckets, retries and
  Discord's error envelope, and includes Components V2 request types;
- `withFiles` adds the multipart upload path;
- `DiscordGateway` owns sharding, identify/resume, heartbeat and reconnect,
  with a raw dispatch stream;
- the Worker profile uses the REST client over `FetchHttpClient` and keeps
  Arona's Fetch interactions handler and Ed25519 verification.

Arona's remaining interaction classes (`RestInteraction`, `RestOptions`,
`RestModalFields`) translate raw payloads into the method-shaped surface the
renderer uses. They are transport adapters, not a second REST client.

A runnable Worker example lives in `examples/alchemy`.

Workers can serve either Slack transport. Socket Mode is the long-lived push
option (`AronaSlackClient.layerSocketMode`); `AronaSlackHttpClient.layerHttp`
is the request option used by the recipe above. The host routes block
actions through the same message roots in both modes, so no callback wiring is
required.

## Concurrency

D1 updates use `UPDATE ... WHERE id = ? AND version = ?` and inspect the
changed-row count, so a losing interaction gets `SessionConflict` rather than
overwriting state.

Every interaction also takes an exclusive session lease before dispatch and
releases it after the state write. The lease is renewed while the handler runs,
so a slow render does not outlive its TTL. `MessageSessionStore.acquire` uses a
TTL (`leaseTtlMs`, 10 seconds by default), so a crashed writer does not block
the message forever. Memory and file stores use their own locks; D1 stores the
lease in `lease_owner` / `lease_until` columns. Apply
`0002_session_leases.sql` and `0003_session_timers.sql` to an existing
database.

When a press arrives while another isolate holds the lease, it waits for up to
`interactionWindowMs` (1 second by default) instead of failing immediately, so
a short commit does not lose the click. Only a press that stays blocked past
that window is dropped, with a warning. The wait stays well inside Discord's
three-second callback budget; the handler still auto-defers at
`firstFrameTimeout` if the rest of the work is slow.

KV has no compare-and-set and no atomic lease; treat `KV.layer` as best-effort.

## Deploy

Deploy the Alchemy stack through the Arona CLI:

```bash
arona deploy
```

The CLI finds `alchemy.run.ts` and runs the project's `alchemy deploy`, so the
same stack file is the deploy contract for CI and local runs. A project with
`wrangler.toml` deploys through Wrangler instead, and a project with its own
`deploy` script keeps that script. Extra arguments are forwarded:
`arona deploy --stage production`.

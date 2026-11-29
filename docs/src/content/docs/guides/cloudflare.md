---
title: Cloudflare D1 and KV
description: Durable Arona session stores for Cloudflare, including Alchemy wiring.
---

`@arona/cloudflare` provides two `MessageSessionStore` implementations for
Workers:

- `layerD1(env.DB)` — the authoritative store. D1's single primary and SQL CAS
  keep concurrent interactions correct.
- `layerKv(env.KV)` — eventually consistent and **not atomic**. It checks the
  version before writing, so it is fine for one writer or a low-concurrency
  bot, but two isolates can race. Use it as a cache or for small deployments,
  not as the only store behind concurrent traffic.

Both accept the native bindings, so they work with Wrangler (`env.DB`) and
with Alchemy's async Workers. They do not depend on Node or Alchemy.

## Schema

The D1 schema lives in
`packages/cloudflare/migrations/0001_message_sessions.sql`. Apply it with
Wrangler's migration flow, or let Alchemy apply it on deploy.

If you prefer runtime setup, `migrateD1(db)` applies the same statements.
Prefer deploy-time migrations in production.

## Alchemy v2

Alchemy v2 is Effect-based and currently in beta. `@arona/alchemy` exposes
`Discord.Cloudflare.Worker`, which binds D1/KV from the stack config and
constructs a `DiscordWorkerClient` at Worker start:

```ts
// src/resources.ts
import * as Cloudflare from "@alchemy.run/cloudflare";

export const Database = Cloudflare.D1.Database("Sessions", {
  migrations: "../../packages/cloudflare/migrations",
});
export const Cache = Cloudflare.KV.Namespace("SessionCache");
```

```ts
// src/api.ts
import { Discord } from "@arona/alchemy";
import { Config, Effect } from "effect";
import { counter } from "./counter";
import { Cache, Database } from "./resources";

const config = Effect.runSync(
  Config.all({
    token: Config.Redacted("DISCORD_APP_TOKEN"),
    publicKey: Config.NonEmptyString("DISCORD_PUBLIC_KEY"),
    build: Config.String("BUILD_ID").pipe(Config.withDefault("dev")),
  }),
);

export default Discord.Cloudflare.Worker("Api", {
  main: import.meta.url,
  database: Database,
  cache: Cache,
  commands: [counter],
  env: {
    DISCORD_APP_TOKEN: config.token,
    DISCORD_PUBLIC_KEY: config.publicKey,
    BUILD_ID: config.build,
  },
  compatibility: { flags: ["nodejs_compat"], date: "2026-08-31" },
});
```

```ts
// alchemy.run.ts
import * as Alchemy from "alchemy";
import * as Cloudflare from "@alchemy.run/cloudflare";
import * as Effect from "effect/Effect";
import Api from "./src/api.ts";

export default Alchemy.Stack(
  "AronaDiscord",
  { providers: Cloudflare.providers(), state: Cloudflare.state() },
  Effect.gen(function* () {
    const api = yield* Api;
    return { url: api.url };
  }),
);
```

The helper reads `DB`, `KV`, and the Discord env at Worker start. If you need
a custom store or a preconfigured client, pass `client: ({ db, kv, env }) => new
DiscordWorkerClient(...)` instead of `commands`.

## Worker profile

`@arona/discord/worker` is the Worker-safe renderer and runtime:

- `DiscordWorkerClient` — commands, component registry, and session resume
  without extending discord.js `Client`.
- `createWorkerCommand` — a command descriptor with Distilled-typed JSON for
  registration and an optional component mount.
- `mountJsonMessage` / `mountJsonSessionMessage` — render through `jsonWire`.
- `jsonWire` — plain Components V2 JSON, no discord.js builders and no Resvg.

The Node/gateway entry (`@arona/discord`) still uses discord.js builders and
Resvg. Choose the entry per runtime; do not import the Node barrel from a
Worker.

Register commands from typed JSON with `registerWorkerCommands` (Distilled's
bulk-set endpoint):

```ts
await registerWorkerCommands({
  applicationId,
  token,
  guildId, // optional
  commands: [counter.json],
});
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
// src/worker.ts
import {
  createInteractionsHandler,
  createWorkerCommand,
  DiscordWorkerClient,
} from "@arona/discord/worker";
import { d1SessionStore } from "@arona/cloudflare";
import type { ApiEnv } from "../alchemy.run.ts";
import { Counter } from "./counter";

export default {
  async fetch(request: Request, env: ApiEnv, ctx: ExecutionContext) {
    const client = new DiscordWorkerClient({
      sessions: d1SessionStore(env.DB),
      build: env.BUILD_ID,
    }).addCommands([
      createWorkerCommand("counter", {
        command: {
          name: "counter",
          description: "A resumable counter",
          type: 1,
        },
        component: Counter,
      }),
    ]);

    return createInteractionsHandler({
      client,
      publicKey: env.DISCORD_PUBLIC_KEY,
      token: env.DISCORD_APP_TOKEN,
      // Inline mode supports modals and must finish inside three seconds.
      // For slower work: defer: true, background: (work) => ctx.waitUntil(work).
      // autocomplete: async (interaction) => [{ name: "...", value: "..." }],
    })(request);
  },
};
```

## Distilled Discord

[`@distilled.cloud/discord`](https://github.com/alchemy-run/distilled/tree/main/packages/discord)
is an Effect-native Discord REST SDK generated from Discord's OpenAPI model.
It is a good fit for the Worker profile:

- it exports a `worker` condition and has no gateway/Node dependencies;
- it provides `createInteractionResponse`, `updateOriginalWebhookMessage`,
  `createMessage`, `updateMessage`, `executeWebhook`, and the rest of the REST
  surface as Effect operations over `effect/http/HttpClient`;
- its generated request types include Components V2, modal callbacks, and
  interaction responses, so they can type a plain-JSON serializer without
  `discord.js`;
- `Credentials` / `DiscordProtocol` handle the bot token, rate limits, and
  Discord's error envelope.

It does **not** provide inbound interaction object types, Ed25519 request
verification, component routing, or the gateway. Arona should keep its raw
interaction shim and verification, and use Distilled for the Worker's REST
calls and JSON component types. The Node/gateway renderer keeps discord.js; the Worker profile is the
split between Distilled and Arona.

A runnable Worker example lives in `examples/alchemy`.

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
`0002_session_leases.sql` to an existing database.

KV has no compare-and-set and no atomic lease; treat `layerKv` as best-effort.

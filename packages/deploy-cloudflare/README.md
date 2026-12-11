# @arona/deploy-cloudflare

The Cloudflare Worker recipe for Arona apps.

## Why

Discord HTTP interactions and the Slack Events API are both "one request in,
one response out", which is exactly a Worker. `Worker` binds the D1 and KV
resources Arona needs, decodes the request-time environment with one `Schema`,
and maps a web request onto the chat adapter's handler. A defect becomes a 500
instead of taking the deployment down.

## Install

```sh
pnpm add @arona/deploy-cloudflare @arona/store-cloudflare effect
```

## Runnable example

```ts
// src/worker.ts
import { Worker, decodeEnv, type CloudflareRuntime } from "@arona/deploy-cloudflare";
import { Effect, Layer, Schema } from "effect";

const Env = Schema.Struct({ DISCORD_PUBLIC_KEY: Schema.String });

export default Worker("counter-bot", {
  main: import.meta.url,
  env: { DISCORD_PUBLIC_KEY: process.env["DISCORD_PUBLIC_KEY"] ?? "" },
  layer: () => Layer.empty,
  fetch: (request: Request, runtime: CloudflareRuntime) =>
    decodeEnv(Env, runtime).pipe(
      Effect.map((values) => new Response(`verified with ${values.DISCORD_PUBLIC_KEY}`)),
      Effect.orDie,
    ),
});
```

`requireString`, `optionalString`, and `requireDatabase` read bindings without a
schema when a full decode is unnecessary. The Worker runtime is Alchemy's; bind
D1 as `DB` and KV as `KV` in the deployment config.

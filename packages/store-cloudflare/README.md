# @arona/store-cloudflare

D1 and KV session stores for Arona Workers.

## Why

A Cloudflare Worker has no local disk and no long-lived process. Buttons still
need a session record that outlives the request, so `@arona/store-cloudflare`
provides two `MessageSessionStore` layers over the bindings a Worker already
has: D1 for consistent reads and writes under concurrent traffic, and KV for
the cheap, eventually consistent case.

## Install

```sh
pnpm add @arona/store-cloudflare @arona/core effect
```

## Runnable example

```ts
// src/session.ts
import { D1, type D1DatabaseLike } from "@arona/store-cloudflare";

/** Inside a Worker, env.DB is the D1 binding. */
export const sessionStore = (db: D1DatabaseLike) => D1.layer(db);
```

The store migrates itself by default; pass `{ migrate: false }` when the schema
is applied by deploy tooling. `KV.layer(env.KV)` is the cached alternative, and
`migrationsDir` from `@arona/store-cloudflare/migrations` points at the SQL that
the D1 recipe applies.

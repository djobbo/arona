# @arona/store-sqlite

A durable `MessageSessionStore` for Arona on Node SQLite, built on Effect SQL
and `@effect/sql-sqlite-node`.

## Why

A Discord or Slack button that survives a restart needs the message session to
live somewhere. `@arona/store-sqlite` owns that file: it opens the database,
runs the schema on startup, keeps WAL enabled for readers, and closes the
client when the layer scope ends. There is no separate migrate step for the
common case.

## Install

```sh
pnpm add @arona/store-sqlite @arona/core effect
```

## Runnable example

```ts
import { MessageSessionStore } from "@arona/core";
import * as SqliteStore from "@arona/store-sqlite";
import { NodeRuntime } from "@effect/platform-node";
import { Effect } from "effect";

const program = Effect.gen(function* () {
  const store = yield* MessageSessionStore;
  return yield* store.listActive();
});

NodeRuntime.runMain(
  program.pipe(Effect.provide(SqliteStore.layer({ filename: ".arona/sessions.sqlite" }))),
);
```

`layer` opens, migrates, and owns the client. Use `open` plus `layerFrom` when
the SQL client is already in context, and `migrationsDir` from
`@arona/store-sqlite/migrations` when deploy tooling needs the raw SQL files.

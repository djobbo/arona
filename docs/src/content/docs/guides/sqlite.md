---
title: SQLite
description: A Node session store with the same compare-and-swap schema as Cloudflare D1.
---

`@arona/store-sqlite` is a `MessageSessionStore` on Node's built-in `node:sqlite`.
It uses the same table and version checks as `@arona/store-cloudflare`'s D1
store. A gateway process can restart and resume messages, and the version check
rejects a stale interaction.

The package needs Node 22.18 or newer, which is the runtime Arona already requires.

## Open a database

`openSqlite` creates parent directories, sets a busy timeout, and enables WAL
for file databases. `migrateSqlite` applies the schema. `sqliteSessionStore`
is the store shape the Discord client accepts.

```ts
import { migrateSqlite, openSqlite, sqliteSessionStore } from "@arona/store-sqlite";

const db = openSqlite(".arona/sessions.sqlite");
yield * migrateSqlite(db);
const sessions = sqliteSessionStore(db);
```

Pass `sessions` to `DiscordGatewayClient.layer`. The Rick and Morty example does
this and reads the path from `ARONA_SQLITE_PATH`, defaulting to
`.arona/sessions.sqlite`.

`layerSqlite(db, { migrate: true })` provides the `MessageSessionStore` service
for programs that read the store from the Effect context.

## Schema

SQL migrations live in `packages/store-sqlite/migrations`. `migrateSqlite`
creates the current table when it is missing, including the lease columns, and
is safe to run on every startup.

Close the database when the process shuts down. The Rick and Morty example
releases it with `Effect.acquireRelease`.

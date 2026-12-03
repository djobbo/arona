# Layer conventions

Every exported layer follows one rule: **name it by what it owns, not by what it
wraps.**

| Name             | Meaning                                                                                                 |
| ---------------- | ------------------------------------------------------------------------------------------------------- |
| `layer(...)`     | Creates and owns the resource; closes it with the layer scope.                                          |
| `layerFrom(...)` | Borrows a resource the caller owns; never closes it.                                                    |
| `layer<Source>`  | A genuinely different source or transport (`layerFetch`, `layerEphemeral`, `layerNode`). Not a synonym. |
| `layerFromEnv`   | Reads configuration from the environment.                                                               |

A package that exposes more than one resource uses a namespace so the method
names stay unprefixed. A single-resource package exports the same names flat,
and `import * as Store` gives the namespace form.

## Services

Effect's current guidance (`node_modules/effect/AGENTS.md`,
`ai-docs/src/01_effect/03_services`) is the reference:

- Declare services as `Context.Service<Self, Shape>()("package/path/Name")`,
  including the subdirectory path to the service file, e.g.
  `@arona/platform-discord/rest/DiscordRest`.
- Attach the canonical implementation to the service class as
  `static readonly layer = Layer.effect(Service, Effect.gen(...))`, and return
  `Service.of({ ... })`.
- Use `static readonly layer<Source>` for a different transport or source
  (`layerFetch`, `layerEphemeral`, `layerNode`) and `layerFrom` when the layer
  borrows a resource the caller owns.
- Use `Context.Reference` for configuration with a default (`BuildId`,
  `DiscordApplication`, `DiscordRestTimeout`, `SlackClientTimeout`,
  `Controllables`).
- A port with several backends keeps its layers in the adapter packages, the
  same way `SqlClient` is provided by `@effect/sql-*` drivers. This is why
  `MessageSessionStore` has no static `layer`: `MemoryStore`, `FileStore`,
  `SqliteStore`, `D1`, and `KV` are the adapters.
- Services provided by a composed client (`MessageRootClient`,
  `InteractionsClient`, `SlackWebClient`, `Host`, `CloudflareBindings`) do not
  own a canonical layer; the client or Worker that builds them does.

Method bodies still use the repo's existing `withSpan` telemetry rather than
`Effect.fn` spans, so tracing names stay under the `arona.*` telemetry layer.

## Current surface

| Package / service      | Owns                                   | Borrows                     |
| ---------------------- | -------------------------------------- | --------------------------- |
| `MemoryStore`          | `layer()`                              | —                           |
| `FileStore`            | `layer(dir)`                           | —                           |
| `FileStore` (Node)     | `layerNode(dir)`                       | —                           |
| `SqliteStore`          | `layer({ filename })`                  | `layerFrom(client)`         |
| `D1`                   | `layer(db)`                            | `layerFrom(client)`         |
| `KV`                   | `layer(kv)`                            | —                           |
| `DiscordGatewayClient` | `layer` / `layerEphemeral`             | —                           |
| `DiscordWorkerClient`  | `layer` / `layerEphemeral`             | —                           |
| `DiscordRest`          | `layer` (caller supplies `HttpClient`) | `layerFetch` (Fetch client) |
| `DiscordHost`          | `layer(options)`                       | `layerFrom(host)`           |
| `SlackHost`            | `layer(options)`                       | `layerFrom(host)`           |
| `AronaSlackClient`     | `layer(options)`                       | —                           |
| `Telemetry`            | `layer(config)`                        | `layerFromEnv`              |
| `Devtools`             | `layer(options)`                       | `layerFromEnv`              |

`DiscordGatewayClient.layerWithRest` was removed: nothing used it and it
duplicated a composition seam. Add a documented option if sharing a REST client
becomes a real requirement.

## Low-level store helpers

Stores keep the low-level pieces next to the layers:

- `open(...)` — a scoped client or binding;
- `migrate(client)` — idempotent schema setup;
- `make(client)` — a store for an already-open client.

`layer` is the default. Reach for `open`/`make`/`layerFrom` only when you
already own the client lifetime.

## Migration note

The flat aliases (`layerMemory`, `layerFileNode`, `layerSqliteFile`, `layerD1`,
`layerKv`, `layerFor`) and the duplicate long names (`openSqlite`,
`migrateSqlite`, `sqliteSessionStore`, `openD1`, `migrateD1`, `d1SessionStore`,
`kvSessionStore`) were removed in the layer migration. Use the table above.

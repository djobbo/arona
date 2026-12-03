# API composability audit

> Historical note: names in this audit predate the layer migration. Stores now
> expose `layer`/`layerFrom` under `MemoryStore`, `FileStore`, `SqliteStore`,
> `D1`, and `KV`; see `API-COMPOSABILITY-AUDIT-2.md`.

This note records the target API shape and every finding from the repository-wide
audit. Work items are grouped by severity and are intended to land as separate
semantic commits.

## No service options

A layer-provided value must not also be an option. Options are for resource
inputs and pure configuration; anything that can be provided through the Effect
context belongs in `R` and is supplied as a layer.

Known leaks to remove:

- [x] Slack `MountMessageOptions.client` and the `message.arona` fallback.
      Require `SlackWebClient` from the layer.
- [x] `SessionMountOptions.store`. Require `MessageSessionStore` from the layer
      and provide it internally when a client already holds a store value.
- [x] `DiscordGatewayClientOptions.token`, `clientId`, `devGuildId`, `intents`,
      `apiBase`, `readyTimeout`, and `restTimeout` are config, not services. Move
      them to config layers/references where they are not pure resource inputs.
- [x] `DiscordRestOptions.token`, `apiBase`, and `timeout`. Token/api base should
      come from configuration; timeout already has `DiscordRestTimeout`.
- [x] `AronaSlackClientOptions.token`, `appToken`, and `timeout`. Token inputs
      should come from configuration; timeout already has `SlackClientTimeout`.
- [x] `DiscordHostOptions.wire` and `SlashCommand.layer`. Prefer profile-specific
      layers and `SlashCommand.provide(command, layer)` composition.
- [x] `DiscordCloudflareWorkerOptions.env`, `commands`, and the deprecated
      `client` callback. Use `clientLayer` and `CloudflareBindings`.
- [x] Any remaining `Layer` value passed through an options object. The mount
      layer option remains a documented component-composition exception.

## Target convention

- One namespace per package concern:
  `import * as SqliteStore from "@arona/store-sqlite"`.
- `layer({ ... })` owns its resource and registers a finalizer.
- `layerFrom(...)` / `layerDatabase(...)` are for caller-owned resources.
- `make(...)` / `fromDatabase(...)` remain raw escape hatches and test seams.
- Required services appear in the layer's `R` channel, not in options.
- Optional capabilities get explicit variants, for example `layer` (resumable)
  and `layerEphemeral`, rather than a silent `serviceOption`.
- Setup failures belong in the layer error channel.
- Every store layer accepts an optional `clock`.
- Pure functions stay pure: schemas, renderers, state-machine tables, command
  builders, signature verification, and payload parsers are not layers.

## Priority 0: ownership and scope

- [x] `DiscordGatewayClient.layer` closes its internal scope and PubSub but not
      message roots. Add an `Effect.addFinalizer(() => core.closeRoots)` and avoid
      making `destroy` a second owner of the layer scope.
- [x] `DiscordWorkerClient.layer` never closes roots. Add a scoped finalizer that
      calls `core.closeRoots`, especially for roots without a `sessionId`.
- [x] `createInteractionsHandler` releases only session roots. Non-session roots
      leak. Release every root created for a request.
- [x] `AronaSlackClient.layer` never stops Bolt on scope close. Own the app with
      a finalizer so `app.stop()` runs when the layer closes.
- [x] `MessageTarget.layer` uses `Layer.succeed`, so `target.close()` never
      runs. Make it scoped; keep `layerFrom` (formerly `fromTarget`) for tests and mounted targets.
- [x] `GatewayService.layer` publishes a `PubSub` with no shutdown finalizer.
- [x] `dev()` creates a `Scope` manually and is not bracketed. Return a scoped
      effect and register the watcher/child teardown as a finalizer.

## Priority 1: hidden requirements and service-in-options

- [x] Both Discord clients hide an optional `MessageSessionStore` through
      `sessionStoreFromContext`. Expose explicit resumable and ephemeral layers.
- [x] `withSessionLease` takes a store value. Require `MessageSessionStore` and
      keep a `withLeaseOn(store, ...)` form for tests.
- [x] Store layers hide the `clock` supported by their raw factories:
      `layerMemory`, `layerFile`, `layerFileNode`, `layerSqlite`,
      `layerSqliteFile`, `layerD1`, `layerKv`.
- [x] `mountSessionMessage` requires `options.store` while client layers read
      the store from context. Align the two mechanisms.
- [x] `makeDiscordClient(options, sessions?)` is an internal factory that
      threads an optional service. The layer should own resolution.
- [x] `DiscordRest.layer` hard-wires `FetchHttpClient`. Require `HttpClient` and
      offer a self-contained `layerFetch` helper.
- [x] Slack `SlackWebClient` is hidden on `message.arona` and render options.
      Promote it to a service provided by the Slack client layer.
- [x] `MessageRootClient` is provided as a service and consumed by
      `mountBotMessage`; `mountBotMessage` no longer takes a client option.
- [x] `wire` and `build` leak into public options. Use profile-specific layers
      and a `BuildId` reference.
- [x] `clientId` and `devGuildId` are repeated across client and command
      configuration. Introduce an application service or config layer.
- [x] The Alchemy `Worker` recipe accepts a raw `client` factory. Replace it with
      a client layer and a `CloudflareBindings` service.
- [x] Examples resolve `Config` at module scope with `Effect.runSync`. Move
      configuration into layers.
- [x] `reloadCommands` / `registerWorkerCommands` duplicate application config
      and `reloadCommands` swallows every error. Return typed errors and accept an
      application service.
- [x] `Telemetry.layer` erases its provided services, `flush` cannot be used
      with it at the type level, and the documented `enabled` default is not the
      implemented default.
- [x] `layerSqliteFile` should accept `clock` and busy-timeout options and
      should not turn close failures into defects.
- [x] `layerD1` defaults `migrate` to false while SQLite defaults true. Align or
      require the option explicitly.
- [x] `layerKv` constructs its store eagerly in `Layer.succeed`.

## Priority 2: structural cleanup

- [x] Consolidate host entry points: class statics, free `layer`/`layerFor`, and
      raw `create`. Keep one namespace layer API and keep `create` internal.
- [x] Merge `DiscordHostOptions` and `DiscordHostLayerOptions`.
- [x] Fix `mountBotMessage`'s phantom `R` and `never` layer error contract.
      Lift the scoped mount form into core.
- [x] Keep `BotMessageRoot` construction internal; export the type/interface.
- [x] Add a scoped `MessageTarget.acquire` wrapper; keep the synchronous target
      factory for host commits.
- [x] Add `SlashCommand.provide(command, layer)` instead of an opaque `layer`
      field on the command.
- [x] `fetchGuildName` receives `DiscordRest` per call. Pass the shape explicitly
      or require the service.
- [x] Make `main = run()` a function or `Effect.suspend` so argv is not read at
      import.
- [x] Add namespace exports for stores, sessions, telemetry, clients, rest,
      interactions, render, host, targets, commands, and Slack.
- [x] Update examples, templates, docs, and package READMEs after the API
      stabilises.

## Keep as-is

- `BotNode`, `BotHost`, renderer contracts.
- XState models, derived machine tables, and pure transition helpers.
- `commandRoute`, `commandBodies`, `commandSummaries`, command builders, and
  option helpers.
- Signature verification, interaction parsing, and other pure adapters.
- `migrationsDir` and platform binding interfaces.
- `MessageSessionStore` service definition.
- Test fakes and pure testing helpers.
- `Telemetry.withSpan`, `count`, `histogram`, `recordOperation`, and
  `describeError`.

## Deliberate exceptions

- `MountWireOptions.layer`, its self-contained `paintLayer`, and the internal
  `bind` command layer remain composition seams, not service options.
  `effect/ui` erases the component's `R` through `AnyComponent`, so the layer
  is required to provide component services; the mount layer's requirements
  and errors still propagate, and paint uses only a self-contained layer. The
  public `SlashCommand.make` option is removed in favour of
  `SlashCommand.provide`.
- Token, API base, intent, and timeout options are configuration/resource
  inputs, not layer-provided services. `DiscordApplication`,
  `DiscordRestTimeout`, `SlackClientTimeout`, and `BuildId` are the shared
  references.

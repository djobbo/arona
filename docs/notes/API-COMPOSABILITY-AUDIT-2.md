# API composability audit 2

Fresh audit after the first migration pass. The first audit's checklist is in
`API-COMPOSABILITY-AUDIT.md`; this note records what remains and what was
verified after the refactors.

## New restriction

A layer-provided value must not also be an option. Options are reserved for
resource inputs and pure configuration.

## Fixed in this pass

- Discord clients expose explicit `layer` (requires `MessageSessionStore`) and
  `layerEphemeral` variants.
- `SessionMountOptions.store`, Slack `MountMessageOptions.client`, and the
  `message.arona` fallback are removed.
- `MessageRootClient` is a core service consumed by `mountBotMessage`.
- Slack `SlackWebClient` is a service provided by `AronaSlackClient.layer`.
- `DiscordRest.layer` requires `HttpClient`; `layerFetch` is the self-contained
  variant.
- `BuildId` removes the `build` option from the common path.
- `wire` is no longer a public client or mount option.
- The Alchemy Worker takes `clientLayer` and `CloudflareBindings`; the raw
  `client` factory is removed.
- KV expiry hints use the injected clock.
- SQLite closes its handle if a PRAGMA fails.
- SQLite and D1 migrations add missing lease columns to existing tables.
- SQLite and D1 row decoding returns `SessionStoreError` instead of a defect.
- OTEL resource attributes are read from `OTEL_RESOURCE_ATTRIBUTES`.
- Interaction ids reject reserved auto keys and duplicates.
- `dev()` cleans up startup failures and resolves `wait` after `stop`.

## Remaining high severity

### 1. `mountBotMessage` still relies on a pre-composed layer

`packages/core/src/message/mount.ts` types the layer as
`Layer<any, never, never>`. A layer that requires a service or can fail does
not type-check. The current contract forces callers to pre-compose everything
and turns setup failures into defects.

Proposed: accept `Layer<unknown, EMount, RMount>` and return
`Effect<..., MessageTargetError | MessageMountError | EMount, RMount>`, or
document a deliberate pre-composed-layer contract.

### 2. Commands no longer duplicate application configuration

`DiscordApplication` supplies `clientId` and `devGuildId`; options remain as
overrides. `reloadCommands` and `registerWorkerCommands` now return typed
errors, and `fetchGuildName` receives the REST shape explicitly.

## Remaining medium severity

- `Telemetry.layer` still hides its provided services behind
  `Layer<never, never, never>`. `flush` is requirement-free, so it no-ops when
  the layer is absent. Type `consoleTracerLayer` and the telemetry layer
  honestly, or expose a dedicated flusher service.
- `BotMessageRoot` is still constructible with the public constructor, so
  callers can bypass mount telemetry, target readiness, client registration and
  snapshot ownership. Move the class behind an internal module and export only
  its type.
- `MessageTarget` has no scoped `acquire` helper. Add one while keeping the
  synchronous factory for host commits.
- `SlashCommand.layer` remains an opaque layer option. Prefer
  `SlashCommand.provide(command, layer)` composition.
- `DiscordHostOptions.wire` remains a public profile option. The host layer
  should own the wire, or split Node and Worker host layers.
- Telemetry advertises `commandsRegistered`, `renders`, and
  `commandAutocomplete` without emitting them. Instrument the paths or remove
  the keys.
- Alchemy still resolves deploy-time config with `Effect.runSync` in
  `examples/alchemy/src/worker.ts`. Move it to a config layer.
- `layerFrom`/`layer` migration defaults differ between SQLite's caller-owned
  and resource-owning layers. Document both defaults explicitly or require the
  option.

## Low severity

- ~~Duplicate aliases remain: `withSessionLease` vs `withLeaseOn`,
  `layerSqliteFile` vs `layer`, `layerD1` vs `D1.layer`, `layerKv` vs
  `KV.layer`.~~ Resolved by the layer migration: stores expose only `layer`
  (owns) and `layerFrom` (borrows).
- ~~`D1` and `KV` have `layer` but no `layerFrom`, even though the binding is
  caller-owned. Add `layerFrom` aliases.~~ Resolved: `D1.layerFrom(client)`
  borrows an open SQL client. KV has no client to borrow, so it has no
  `layerFrom`.
- ~~`MessageSessionStore` root exports still mix flat names and namespaces.~~
  Resolved: `MemoryStore`, `FileStore`, `D1`, and `KV` are namespaces;
  `@arona/store-sqlite` exports the same names flat so
  `import * as SqliteStore` works.
- Store-local `nowMillis` and `Lease` types duplicate core session helpers.
- `SqliteStore.open` treats a blank filename as memory but still passes the
  original value to `SQLite`.
- `MessageTarget.run` never completes after close, despite its doc comment.
- `MessageRootClient` renamed from an interface to a service class; external
  code importing the old type needs `MessageRootClientShape`.

## Fixed after the platform audit

- `makeDiscordClient.handleInteraction` provides `MessageRootClient`, so command
  mounts register roots even in gateway dispatch fibers.
- The Alchemy Worker provides its layer inside the request effect, so scoped
  clients and stores survive until the response is built.
- The Worker entry's `Render` namespace is JSON-only and no longer pulls in
  `@resvg/resvg-js`.
- `BuildId` is public, worker defaults no longer mask it, and session mounts read
  it.
- Slack Bolt callbacks run with `SlackWebClient` and `MessageRootClient`.
- The serverless example disposes its `ManagedRuntime`.
- Duplicate ids are rejected without a session too.
- Slack's stale `message.arona` fallback and docs are removed.
- Failed session mounts close their pending record.
- `create-arona-app` ignores session data and exposes every template.
- Docs use the session store layer instead of the removed `store` option.

## Fixed in the DevTools pass

- `effect/ui` now exposes `Renderer.control` with `ControlledInstance` and
  `Dispatched`; `toControllable` uses it instead of casting `Root` internals.
- Mount layers carry `LayerE` and `LayerR` through `MountWireOptions`,
  `SessionMountOptions`, the Discord and Slack mount functions, and the Worker
  wrappers. Their provided services stay opaque because `effect/ui` erases the
  component's `R` through `AnyComponent`.
- Time travel uses a separate self-contained `paintLayer`; a mount layer that
  needs services is not silently rebuilt for paint.
- `Controllables` is a `Context.Reference` with a disabled default, so
  `layerFromEnv` returns `Layer.empty` in production.
- The DevTools tests are Effect-native: no `async`, `new Promise`, `Date.now`,
  or raw WebSocket construction outside an Effect adapter.
- The DevTools CLI reads argv inside `Effect.suspend` and passes
  `ARONA_DEVTOOLS_URL` through `CliDependencies.env` instead of mutating
  `process.env`.

## Remaining after the platform audit

- `MountWireOptions.layer` and `paintLayer` remain composition seams because
  `effect/ui` erases the component's `R` through `AnyComponent`. Requirements
  and errors are now honest; only the provided service names are opaque.
- REST `HttpClient` injection is available on the gateway through
  `DiscordGatewayClient.layer`; the Alchemy recipe still builds
  `DiscordRest.layerFetch`.
- `DiscordGatewayClient.layerWithRest` was removed: nothing used it and it
  duplicated a composition seam. Add a documented option if sharing a REST
  client becomes a real requirement.
- The snapshot/resume change is carried by the local `djobbo/effect`
  `effect-ui` branch; pnpm templates no longer carry a patch.
- `catalog:` resolution points at the local `effect` build while the change is
  developed; switch to the published `effect` release before merging.

## Suggested next pass

## Suggested next pass

1. Replace `createInteractionsHandler` options with an `Interactions` layer.
2. Propagate mount layer requirements and errors, or document the contract.
3. Add `DiscordApplication` and `Commands` layers.
4. Make telemetry output types truthful.
5. Hide `BotMessageRoot` construction.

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

### 1. `mountBotMessage` still erases layer requirements and errors

`packages/core/src/message/mount.ts` types the layer as
`Layer<any, never, never>`. A layer that requires a service or can fail does
not type-check. The current contract forces callers to pre-compose everything
and turns setup failures into defects.

Proposed: accept `Layer<unknown, EMount, RMount>` and return
`Effect<..., MessageTargetError | MessageMountError | EMount, RMount>`, or
document a deliberate pre-composed-layer contract.

### 2. `createInteractionsHandler` is still a function-with-options API

`packages/platform-discord/src/http/handler.ts` takes `client` and
`publicKey` as options and requires `DiscordRest` separately. There is no
`Interactions` service or layer, so every Worker app composes the handler by
hand.

Proposed: `Interactions.layer({ publicKey, defer, background, ... })` requiring
`MessageRootClient | DiscordRest`, plus `Interactions.handle(request)`.

### 3. Commands still duplicate application configuration

`reloadCommands` and `registerWorkerCommands` repeat `clientId` and
`devGuildId` from every entry point. `fetchGuildName` also receives a
`DiscordRest` service per call.

Proposed: a `DiscordApplication` service/reference for `clientId` and
`devGuildId`, and a `Commands` layer or `fetchGuildName(rest, options)`.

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

- Duplicate aliases remain: `withSessionLease` vs `withLeaseOn`,
  `layerSqliteFile` vs `layer`, `layerD1` vs `D1.layer`, `layerKv` vs
  `KV.layer`.
- `D1` and `KV` have `layer` but no `layerFrom`, even though the binding is
  caller-owned. Add `layerFrom` aliases.
- `MessageSessionStore` root exports still mix flat names and namespaces.
- Store-local `nowMillis` and `Lease` types duplicate core session helpers.
- `openSqlite` treats a blank filename as memory but still passes the original
  value to `SQLite`.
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

## Remaining after the platform audit

- The `@effect/ui` patch/snapshot distribution is still unresolved for published
  packages and templates.
- HTTP cleanup is global: concurrent requests can close each other's roots.
- `renderMessage` still discards the root handle.
- `createInteractionsHandler` remains an options-based function instead of an
  `Interactions` layer.
- REST `HttpClient` injection is not usable through the gateway or Alchemy
  layers.
- `DiscordHost.layer` still requires a wire option, though `nodeWire` is now
  exported.
- Finalizer ordering between Bolt/`PubSub` shutdown and producers should be
  tightened.
- `releaseSessionRoots` remains a public partial-cleanup footgun.
- Publish/template `catalog:` resolution and the template UI snapshot still
  drift from the workspace.
- `CloudflareBindings` exposes a raw token string.
- The `setSession` host binding is still a structural cast.

## Suggested next pass

1. Replace `createInteractionsHandler` options with an `Interactions` layer.
2. Propagate mount layer requirements and errors, or document the contract.
3. Add `DiscordApplication` and `Commands` layers.
4. Make telemetry output types truthful.
5. Hide `BotMessageRoot` construction.

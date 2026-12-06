# Features

## Client

- one shared Discord core for commands, sessions, roots and interaction routing
- `DiscordGatewayClient` gateway transport through dfx, with typed dfx dispatch events as one `Stream` per subscriber
- `DiscordWorkerClient` HTTP transport for serverless and Workers
- immutable command lists with automatic command refresh

## Commands

- single-definition `SlashCommand.make` commands (metadata, options, component, layer)
- schema-backed option helpers (`SlashCommand.string`, `SlashCommand.integer`, ...)
- command params inferred from the option schema and passed to the component as props
- registration JSON derived from the same definition
- commands provided through the `DiscordGatewayClient.layer` options
- `CommandProvider` for the interaction

## Data

- Effect UI `Query` services for message data
- query results drive re-renders without extra commands
- no Promise loader in the command API

## Rendering

- `renderMessage` / `mountMessage`
- custom `effect/ui` hosts (`DiscordHost`, `SlackHost`)
- Components V2 and Slack Block Kit serialization
- interaction routing by generated ids
- modals and modal submit values
- opacity, ephemeral replies, and `unmountAfter`

## Message Components

- `Fragment` (groups multiple top-level components without adding a Discord component)
- `Container`
- `Text`
- `Section`
- `ActionRow`
- `Button`
- `LinkButton`
- `Select` / `Option`
- `UserSelect`
- `RoleSelect`
- `MentionableSelect`
- `ChannelSelect`
- `Separator`
- `Thumbnail`
- `Media` / `Gallery`
- `File`
- `Canvas` (SVG to PNG)
- `Modal`
- `Label`
- `TextInput`
- `Checkbox`
- `CheckboxGroup` / `CheckboxOption`
- `RadioGroup` / `RadioOption`
- `FileUpload`

## Slack Message Components

- `Blocks` (explicit top-level container)
- `Section`
- `Text` / `Markdown`
- `Actions`
- `Button`
- `Divider`

## Composition rules

Arona does not add structural components implicitly.

- `Button`, `LinkButton`, and all select menus must be placed in an `ActionRow`.
- `Media` and `Canvas` must be placed in a `Gallery`.
- Modal fields (`TextInput`, selects, `Checkbox`, `CheckboxGroup`, `RadioGroup`, `FileUpload`) must be placed in a `Label`.
- A Discord section must have an accessory.
- A Slack `Text` or `Markdown` must be inside a `Section`.
- A Slack `Button` must be inside `Actions` or used as a `Section` accessory.
- A Slack `Section` must contain a `Text` or `Markdown` child.
- A Slack `Actions` block must contain at least one `Button`.

## Resumable messages

- `MessageSessionStore` Layer with memory and JSON-file implementations
- session records carry component key, encoded props, `Root.snapshot` state, message reference, version, and TTL
- `mountSessionMessage` persists after mount and after every interaction
- deterministic custom ids `ar1.<session>.<version>.<key>` assigned at commit time
- gateway client lazily resumes from the store after a restart
- stale interactions heal the message from stored state and are dropped
- slash commands use sessions automatically when the client has a store
- `decodeProps` hook reattaches live props on resume
- `@arona/store-cloudflare` D1 store with SQL CAS and KV store with documented consistency limits
- `@arona/store-sqlite` Node `node:sqlite` store with the same SQL CAS schema as D1
- D1 migration SQL and Alchemy v2 D1/KV/Worker wiring guide
- `@arona/platform-discord/worker` profile with plain Components V2 JSON and no gateway/Resvg
- `DiscordWorkerClient`, `SlashCommand`, and `jsonWire`
- dfx Discord REST transport for JSON operations and multipart uploads
- runnable Alchemy v2 Cloudflare Worker example with D1 migrations, KV, and the Worker profile
- `@arona/platform-discord-alchemy` `Worker` binds D1/KV and builds a `DiscordWorkerClient` from stack config
- per-session leases with TTL and renewal in memory, file, D1, and best-effort KV stores
- HTTP autocomplete hook and dfx-typed Worker command JSON
- pre-rendered Canvas/File URL support in the Worker profile
- `registerWorkerCommands` bulk registration through dfx
- `createInteractionsHandler` for Discord's HTTP Interactions Endpoint URL
- dfx gateway client with sharding, heartbeat, identify, resume, reconnect and typed dispatch events
- `DiscordRest` and `GatewayService` semantic layers for Effect-native consumers
- Ed25519 signature verification and `PING`
- inline mode (supports modals, must fit the 3s deadline) and deferred mode with a background hook
- `DiscordRest` for raw channel, `@original`, and follow-up edits
- `RestInteraction`, `RestOptions`, and `RestModalFields` adapters over raw payloads

## Lifecycle

- `mountMessage` returns a `DiscordMessageRoot` or `SlackMessageRoot`
- `root.close` is an idempotent `Effect` that closes the root Scope, removes client routing, closes the target, and interrupts the renderer fiber
- `mountMessageScoped` closes the root automatically when its Scope ends
- all lifecycle, send, command, and session APIs return Effects; there is no Promise facade
- renderer, target, and host are provided through semantic Layers
- session, lease, target, root, and gateway-login lifecycles are explicit XState 6 machines hosted with `@xstate/effect`; pure tables are derived from the same declarations
- every machine table is checked against its XState declaration

## Observability

- `Telemetry` runtime built on Effect's `effect/observability` OTLP exporters
- traces for message mount, send/edit, close, interactions, commands, Slack events, and command reloads
- counters and duration histograms for messages, renders, interactions, and commands
- environment configuration with `OTEL_*` variables and per-client/explicit runtimes
- console trace output with `ARONA_TELEMETRY_CONSOLE=true`, `OTEL_TRACES_EXPORTER=console`, or `Telemetry.layer({ console: true })`
- telemetry is a Layer; exporters flush and close when the application Scope closes

## Reliability

- `Reliability.retryTransient` — finite exponential backoff with jitter that honors `Retry-After`, Discord reset headers, and Slack `retryAfter`
- `Reliability.isRateLimitedError` — retries a non-idempotent call only when the provider proved it did not accept it
- `Reliability.idempotencyKey` / `makeIdempotency` — deterministic keys and an in-process single-flight ledger for repeated effects
- `Reliability.makeSingleFlight` — bounded, TTL dedupe/coalescing for delivery retries
- `Reliability.makeGate` — bounded admission that answers `429` instead of growing an unbounded queue
- `Reliability.makeDrain` — graceful shutdown that refuses new work and waits for in-flight work up to a deadline
- Slack Web API calls retry rate limits (post) and transient failures (update) with one budget
- Discord HTTP interactions dedupe redelivered interaction ids, replay the first response, bound admitted work, and drain detached work on shutdown
- serialized Slack Block Kit and Discord Components V2 payloads are validated against provider limits (50 blocks, 25 elements, 40 components, 5 action rows, 4000 characters) at the render boundary
- `@arona/core/vite` `budgetPreviews` validates a previews module during a production build and fails it on an over-budget message

## Testing

- unit tests with `vite-plus/test`
- fake message targets for host and interaction tests
- telemetry configuration and disabled-runtime tests

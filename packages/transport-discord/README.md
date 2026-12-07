# @arona/transport-discord

The Effect-native Discord transport Arona builds on. It is a thin wrapper
around [`dfx`](https://github.com/tim-smart/dfx): dfx remains the Gateway and
REST implementation, while this package exposes it as Effect services and
Arona-owned error types.

The package exists so adapters depend on an Arona-owned boundary instead of
dfx directly. `@arona/platform-discord` is the UI layer most users want; use this
package when you need raw transport access or a custom host.

## Exports

- `DiscordRest`, `DiscordRestError`, `DiscordRestTimeout` — the REST surface,
  including messages, interaction responses, command registration, and channel,
  guild, and user lookups. The layer owns dfx's rate-limit buckets, multipart
  uploads, and the request timeout.
- `GatewayService`, `GatewayError` — a started Gateway connection with typed
  `events`, `ready`, and `send`.
- `verifyDiscordSignature` — Ed25519 verification for interaction headers using
  WebCrypto.
- `Discord` — dfx's raw Discord wire types.
- Subpaths: `./rest`, `./gateway`, `./signature`, `./types`, and `./helpers`.
  `./helpers` re-exports dfx's interaction helpers without exposing dfx to the
  adapter.

## Transport facade

`DiscordTransport` is the transport-swap point. Both variants expose `mode`,
`capabilities`, `api`, and `stop`:

```ts
import { DiscordTransport } from "@arona/transport-discord";
import { NodeSocket } from "@effect/platform-node";
import { Effect, Layer, Redacted } from "effect";
import * as FetchHttpClient from "effect/http/FetchHttpClient";

const token = Redacted.make("BOT_TOKEN");

const Gateway = DiscordTransport.layerGateway({
  token,
  intents: 1,
}).pipe(Layer.provide(NodeSocket.layerWebSocketConstructor), Layer.provide(FetchHttpClient.layer));

const Http = DiscordTransport.layerHttp({ token }).pipe(Layer.provide(FetchHttpClient.layer));

const program = Effect.gen(function* () {
  const transport = yield* DiscordTransport;
  if (transport.mode === "gateway") {
    // Gateway-only fields are available after narrowing.
    yield* transport.start;
  }
});
```

The HTTP variant deliberately has no `events` or `start`. That is
the Discord gateway/HTTP gap, expressed in the type instead of an empty stream.

The gateway layer also provides the core `PushTransport<DiscordGatewayTransport>`
role, so an adapter can depend on the semantic role instead of the concrete
service.

`requireCapability` turns a dynamic capability check into a typed
`TransportUnsupportedError`:

```ts
import { requireCapability } from "@arona/core";

if (transport.mode === "http") {
  yield * requireCapability(transport, "pushEvents");
  //      ^ fails with TransportUnsupportedError; `pushEvents` is false
  //        in the HTTP capability record.
}
```

## REST

```ts
import { DiscordRest } from "@arona/transport-discord";
import { Effect, Redacted } from "effect";

const token = Redacted.make("BOT_TOKEN");

const program = Effect.gen(function* () {
  const rest = yield* DiscordRest;
  const channel = yield* rest.getChannel("123");
  yield* rest.createMessage("123", { content: "hello" });
});

const Rest = DiscordRest.layerFetch({ token });
```

`layerFetch` wires the platform Fetch HTTP client. Use `DiscordRest.layer` when
you want to supply your own `HttpClient`.

## Gateway

```ts
import { GatewayService } from "@arona/transport-discord";
import { NodeSocket } from "@effect/platform-node";
import { Layer, Redacted } from "effect";

const token = Redacted.make("BOT_TOKEN");

const Gateway = GatewayService.layer({
  token,
  intents: 1,
}).pipe(Layer.provide(NodeSocket.layerWebSocketConstructor));
```

`GatewayService.layer` starts the connection for the lifetime of its Scope and
requires a `Socket.WebSocketConstructor`. Provide another constructor on a
non-Node runtime.

The two layers compose independently:

```ts
import { DiscordRest, GatewayService } from "@arona/transport-discord";
import { NodeSocket } from "@effect/platform-node";
import { Layer, Redacted } from "effect";

const token = Redacted.make("BOT_TOKEN");

const Transport = Layer.mergeAll(
  DiscordRest.layerFetch({ token }),
  GatewayService.layer({ token, intents: 1 }).pipe(
    Layer.provide(NodeSocket.layerWebSocketConstructor),
  ),
);
```

dfx owns identify, heartbeat, resume, reconnect, sharding, and the dispatch
stream. This package only adapts those pieces to Arona's service and error
conventions.

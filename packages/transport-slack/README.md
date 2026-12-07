# @arona/transport-slack

The Effect-native Slack transport. It speaks Socket Mode over
`effect/socket`, calls the form-encoded Web API, and verifies HTTP signatures.
It does not depend on Bolt or `@slack/web-api`.

`@arona/platform-slack` is the normal entry point: it adds Block Kit rendering,
message roots, and action routing on top of this package. Use
`@arona/transport-slack` directly for a custom host, a Worker, or an HTTP
deployment.

## Exports

- `SocketModeClient` — `events`, `messages`, `interactions`, `start`, and `stop`
- `SlackWebApi` — `call`, `chat.postMessage`, and `chat.update`
- `createSlackHttpHandler`, `verifySlackSignature` — Events API and
  Interactivity over HTTP
- `SlackError`, `SlackTimeout`
- Wire types for events, actions, blocks, and Web API requests
- Subpaths: `./types`, `./web-api`, `./socket-mode`, `./http`, and `./testing`.
  `./testing` provides a fake WebSocket and WebSocket constructor.

## Web API

```ts
import { SlackWebApi } from "@arona/transport-slack";
import { Effect, Redacted } from "effect";

const token = Redacted.make("BOT_TOKEN");

const program = Effect.gen(function* () {
  const api = yield* SlackWebApi;
  yield* api.chat.postMessage({
    channel: "C123",
    text: "hello",
    blocks: [],
  });
});

const WebApi = SlackWebApi.layerFetch({ token });
```

`layerFetch` supplies the Fetch HTTP client. Use `SlackWebApi.layer` to provide
your own `HttpClient`.

## Transport facade

`SlackTransport` is the transport-swap point. Both variants expose `mode`,
`capabilities`, `api`, and `stop`:

```ts
import { SlackTransport } from "@arona/transport-slack";
import { NodeCrypto, NodeSocket } from "@effect/platform-node";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import { Layer, Redacted } from "effect";

const Socket = SlackTransport.layerSocketMode({
  token: Redacted.make("BOT_TOKEN"),
  appToken: Redacted.make("APP_TOKEN"),
}).pipe(Layer.provide(NodeSocket.layerWebSocketConstructor), Layer.provide(FetchHttpClient.layer));

const Http = SlackTransport.layerHttp({
  token: Redacted.make("BOT_TOKEN"),
  signingSecret: Redacted.make("SIGNING_SECRET"),
}).pipe(Layer.provide(FetchHttpClient.layer), Layer.provide(NodeCrypto.layerMac));
```

Socket Mode adds `events`, `messages`, `interactions`, and `start`. The HTTP
variant adds `handler` and has no push streams or `start`; narrow on `mode`
before using them. `requireCapability` in `@arona/core` turns a dynamic
capability check into a typed `TransportUnsupportedError`.

The layers also provide the core roles: Socket Mode provides
`PushTransport<SlackSocketTransport>` and HTTP provides
`RequestTransport<SlackHttpTransport>`. An adapter can therefore depend on the
semantic role while this package owns the concrete shape and runtime
requirements.

## Socket Mode

`SocketModeClient.layer` needs an app-level token with `connections:write`, plus
an HTTP client and a WebSocket constructor:

```ts
import { SocketModeClient } from "@arona/transport-slack";
import { NodeSocket } from "@effect/platform-node";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import { Layer, Redacted } from "effect";

const appToken = Redacted.make("APP_TOKEN");

const Socket = SocketModeClient.layer({ appToken }).pipe(
  Layer.provide(NodeSocket.layerWebSocketConstructor),
  Layer.provide(FetchHttpClient.layer),
);
```

The layer builds the client without connecting. `start` opens the connection and
resolves after Slack's `hello`; `stop` closes it. Both are idempotent, and the
client reconnects with exponential backoff until `maxReconnectAttempts`.

A minimal consumer:

```ts
import { SocketModeClient } from "@arona/transport-slack";
import { Effect, Stream } from "effect";

const app = Effect.gen(function* () {
  const socket = yield* SocketModeClient;

  yield* Effect.forkScoped(
    socket.messages.pipe(
      Stream.runForEach((message) => Effect.log(`message in ${message.channel}`)),
    ),
  );

  yield* Effect.forkScoped(
    socket.interactions.pipe(
      Stream.runForEach((interaction) =>
        interaction.ack.pipe(Effect.andThen(Effect.log(`action ${interaction.action.action_id}`))),
      ),
    ),
  );

  yield* socket.start;
  yield* Effect.never;
}).pipe(Effect.provide(Socket));
```

Each interaction carries its `ack` effect. Run it after handling the action so
Slack receives the acknowledgement within its three-second window.

## HTTP deployments

Socket Mode users do not need this section. For Events API and Interactivity
over HTTP, `createSlackHttpHandler` verifies Slack's `v0` HMAC-SHA256 signature,
answers `url_verification`, and parses event and interaction payloads:

```ts
import { createSlackHttpHandler } from "@arona/transport-slack";
import { NodeCrypto } from "@effect/platform-node";
import { Effect, Redacted } from "effect";

const handler = createSlackHttpHandler({
  signingSecret: Redacted.make("SIGNING_SECRET"),
  onEvent: (event) => Effect.log(`event ${event.type}`),
});

const response = yield * handler({ headers, body }).pipe(Effect.provide(NodeCrypto.layerMac));
```

Signature verification uses `effect/crypto/Mac`, so provide a `Mac` layer:
`NodeCrypto.layerMac` on Node, or `Mac.layerWebCrypto` with a `SecureRandom`
layer on WebCrypto runtimes. The handler returns `{ status, headers, body }`,
which you can return directly from a Worker or copy into a Node
`ServerResponse`. Event callbacks are detached so Slack receives its `200`
promptly.

Callbacks can also be supplied per request. That lets `SlackTransport.layerHttp`
be built before the host that routes interactions:

```ts
const response =
  yield *
  transport.handler(request, {
    onInteraction: (body) => routeBlockAction(body),
  });
```

`SlackTransport.layerHttp` forwards those callbacks through its receiver.
`AronaSlackHttpClient` in `@arona/platform-slack` uses this to route HTTP block
actions through the same message roots as Socket Mode; you do not need to wire
`onInteraction` yourself when you use `@arona/platform-slack`.

The receiver is deployment-neutral: it does not read a Node request, create a
server, or assume a particular framework. Return `status`, `headers` and `body`
from a Worker, a Node server, or a test.

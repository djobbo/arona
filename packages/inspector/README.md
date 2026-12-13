# `@arona/inspector`

Production debugging for Arona chat UIs: structured events, a bounded in-memory
buffer, error groups, latency percentiles, an interaction timeline, a redacted
replay view, and alert rules with a pluggable notifier.

Sentry for chat UI, without a SaaS dependency or a second tracing stack.

## Why

A Discord or Slack render can fail long after the interaction was acknowledged.
The useful question is usually "which session, component, and interaction led to
this error?" Logs answer it poorly because they are unstructured, and traces
show spans but not the chat session that produced them.

`@arona/inspector` records a small structured event stream next to those traces.
It reuses `@arona/core`'s `withSpan` span tree instead of creating a parallel
one, keeps only the newest events in memory, and serves a plain HTML dashboard
and a read-only JSON API over the result.

## Run the dashboard

```ts
import { NodeHttpServer, NodeRuntime } from "@effect/platform-node";
import { Layer } from "effect";
import { HttpRouter } from "effect/http";
import { createServer } from "node:http";
import { Inspector } from "@arona/inspector";

// The inspector routes read events from InspectorStore. provideRequest turns
// the request-level store requirement into an ordinary layer requirement.
const App = HttpRouter.provideRequest(Inspector.memoryLayer({ capacity: 10_000 }))(
  Inspector.routes(),
);

const Server = HttpRouter.serve(App).pipe(
  Layer.provide(NodeHttpServer.layer(createServer, { port: 4319 })),
);

Layer.launch(Server).pipe(NodeRuntime.runMain);
```

Open `http://127.0.0.1:4319`. The dashboard shows recent sessions, error groups,
p50/p95 latency, an interaction timeline, and redacted replay payloads.

## Record events

```ts
import { Clock, Effect } from "effect";
import { InspectorStore } from "@arona/inspector";

const program = Effect.gen(function* () {
  const store = yield* InspectorStore;
  const now = yield* Clock.currentTimeMillis;

  yield* store.record({
    kind: "interaction",
    timestamp: now,
    sessionId: "session-abc",
    component: "Counter",
    platform: "discord",
    interactionId: "ar1.session-abc.1.increment",
    durationMs: 12,
    payload: { action: "increment" },
  });
}).pipe(Effect.provide(Inspector.memoryLayer()));
```

`id` and `timestamp` are optional. The store fills them in, redacts the event,
and evicts the oldest event when the capacity is reached. Session, component,
platform, and error-code indexes narrow queries before the bounded scan.

## Reuse the existing span tree

```ts
import { Effect } from "effect";
import { Inspector } from "@arona/inspector";

const traced = Inspector.observe(
  Effect.gen(function* () {
    // render an Arona view
  }),
  {
    name: "counter.render",
    sessionId: "session-abc",
    component: "Counter",
    platform: "discord",
  },
).pipe(Effect.provide(Inspector.memoryLayer()));
```

`observe` calls `@arona/core`'s `withSpan`, records one latency event when the
span ends, records one error event when it fails, and re-raises the original
cause. It never creates a second span tree. A store failure cannot fail the
observed operation; it is logged and dropped.

## Query

```ts
const store = yield * InspectorStore;
const page =
  yield *
  store.query({
    sessionId: "session-abc",
    component: "Counter",
    platform: "discord",
    errorCode: "render/failed",
    since: now - 60_000,
    until: now,
    order: "newest",
    limit: 50,
    offset: 0,
  });
```

Filters combine with AND. `order` defaults to `newest`; `limit` is clamped to
`1..500`; `offset` is clamped to `>= 0`. `total` is the number of matches before
paging. `store.sessions`, `store.errorGroups`, `store.latency`, and `store.stats`
provide the aggregates the dashboard uses.

## Alert rules

```ts
import { Effect, Layer, Schedule } from "effect";
import { Inspector, Notifier, makeNotifier } from "@arona/inspector";

const rules = [
  {
    kind: "error-rate" as const,
    id: "render-errors",
    threshold: 0.05,
    windowMs: 5 * 60_000,
    minSamples: 20,
  },
  {
    kind: "latency" as const,
    id: "slow-renders",
    percentile: "p95" as const,
    thresholdMs: 750,
    windowMs: 5 * 60_000,
  },
  {
    kind: "stale-session" as const,
    id: "stale-sessions",
    staleAfterMs: 15 * 60_000,
    minSessions: 1,
  },
];

const notifier = makeNotifier((alert) => Effect.logWarning(alert.message));

const loop = Inspector.evaluateAndNotify(rules).pipe(
  Effect.repeat({ schedule: Schedule.spaced(30_000) }),
  Effect.provide(Layer.merge(Inspector.memoryLayer(), Layer.succeed(Notifier, notifier))),
);
```

Error rate is `errors / (interactions + commands + errors)` inside the rule's
window. The stale-session rule reports sessions whose last event is older than
`staleAfterMs` but which were active inside `windowMs`. `deliver` counts notifier
failures instead of failing the run, so one broken webhook cannot stop the loop.

## JSON API

| Route                                               | Purpose                                                                                                                 |
| --------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------- |
| `GET /` and `/dashboard`                            | HTML dashboard                                                                                                          |
| `GET /api/health`                                   | Liveness plus buffered counts                                                                                           |
| `GET /api/overview`                                 | Stats, sessions, errors, latency, alerts in one payload                                                                 |
| `GET /api/events`                                   | Filtered event page (`session`, `component`, `platform`, `error`, `kind`, `since`, `until`, `order`, `offset`, `limit`) |
| `GET /api/events/:id`                               | One redacted event and its replay payload                                                                               |
| `GET /api/sessions`                                 | Session summary page (`platform`, `component`, `since`, `until`, `order`, `offset`, `limit`)                            |
| `GET /api/sessions/:id`                             | One session's interaction timeline                                                                                      |
| `GET /api/errors`                                   | Error groups (`code`, `since`, `until`, `limit`)                                                                        |
| `GET /api/latency`                                  | p50/p95/p99, max, and per-component latency                                                                             |
| `GET /api/alerts`                                   | Evaluate the rules passed to `routes({ alerts })`                                                                       |
| `GET /assets/inspector.css`, `/assets/inspector.js` | Dashboard assets                                                                                                        |

The routes are read-only. Events enter through the store, so a host can keep the
write path internal and expose only the inspector read surface.

## Privacy

Redaction happens before an event is buffered, so replay payloads and JSON API
responses cannot reveal a secret that was recorded through the store.

- Sensitive field names are redacted case- and separator-insensitively:
  `authorization`, `cookie`, `token`, `secret`, `password`, `apiKey`,
  `privateKey`, `signature`, and fields ending in those words.
- Token-shaped strings are redacted in any string: `Bearer ...`, Slack
  `xox?-...`, Discord bot tokens, JWTs, GitHub tokens, AWS access keys, private
  key blocks, and secret-looking query parameters.
- `redaction.keys` adds project-specific field names. `replacement` changes the
  marker. `redact: false` stores payloads verbatim and should only be used in
  development.
- Session ids, user ids, component names, and prompts are not secrets. Treat
  them as potentially personal data: keep the capacity small, clear the buffer
  when a privacy request arrives, and do not record raw request or response
  bodies.

The inspector has no built-in authentication. Bind it to loopback or put it
behind an authenticated reverse proxy. Do not expose it on the public internet.
The dashboard ships a strict CSP and no external assets, but the JSON API is as
sensitive as the payloads you record.

## Deployment notes

- The default store is in-memory and per process. Restarting loses events, and
  two bot processes do not share a buffer. Run one inspector per process, or
  supply a durable `InspectorStore` implementation.
- Size the buffer for the data you need. A few thousand events at roughly 1 KB
  each is usually enough for a debugging window; the buffer never grows past
  `capacity`.
- The HTTP surface is framework-neutral: `routes()` returns an `HttpRouter`
  layer, so it can be served by the Node, Bun, or web handler adapters.
- For alert loops, evaluate on a schedule in the same process that owns the
  store. A notifier can write to a webhook, a Slack channel, or a pager.
- `observe` reuses `@arona/core` telemetry. Configure OTLP as usual; the
  inspector adds store events, not another tracer.

## Public API

`InspectorStore`, `makeMemoryStore`, `memoryLayer`, `routes`, `observe`,
`evaluateRules`, `evaluateAndNotify`, `deliver`, `Notifier`, `NotifierError`,
`makeNotifier`, `noopNotifier`, `notifierLayerNoop`, `redactText`, `redactJson`,
`redactEvent`, `makeRedactor`, `REDACTED`, `InspectorEvent`, `EventInput`,
`EventKind`, `eventKinds`, `makeEvent`, `makeEventId`, `dashboardHtml`,
`dashboardCss`, `dashboardJs`, and the `Inspector` grouped namespace.

## Gaps

- No durable store, persistence, or cross-process aggregation.
- No built-in authentication, TLS, or multi-tenant isolation; use a proxy.
- Alerts are evaluated on demand or by your own schedule; there is no dedupe or
  cooldown state yet, so a looping evaluator can repeat the same alert.
- The dashboard polls on a timer. There is no WebSocket/SSE push stream.
- Redaction is pattern- and key-based. It is a safety net, not a guarantee;
  never record secrets in the first place.

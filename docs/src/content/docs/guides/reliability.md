---
title: Reliability
description: Bound retries, dedupe deliveries, shed load, drain work, and catch provider render limits before deploy.
---

Arona ships reliability primitives in `@arona/core` and wires the ones each
platform can use. They are deliberately small: a retry budget, an in-memory
dedupe ledger, an admission gate, a drain tracker, and the provider render
budgets.

## Retries

`Reliability.retryTransient` wraps an Effect with a finite exponential backoff
and jitter. It honors provider hints: `Retry-After`, Discord's
`X-RateLimit-Reset-After`, Slack's `retryAfter`, and nested causes.

```ts
import { Reliability } from "@arona/core";
import { Duration, Effect } from "effect";

const call = Reliability.retryTransient(providerCall, {
  policy: {
    ...Reliability.defaultRetryPolicy,
    maxAttempts: 5,
    baseDelay: Duration.millis(250),
    maxDelay: Duration.seconds(30),
    jitter: 0.2,
  },
});
```

The retry is only as safe as the effect. Posting a new message is not
idempotent: a timeout does not prove Slack rejected it. For that case use
`Reliability.isRateLimitedError`, which retries only when the provider proved
the request was refused (a `429` or Slack `ratelimited`). The Slack client does
this for you: `chat.postMessage` retries rate limits, while `chat.update`
retries transient failures because it is idempotent by `ts`.

Raising `maxAttempts` to `1` disables retries. Pass an explicit `policy` through
the Slack client layers: `AronaSlackClient.layerSocketMode({ retry })` for
Socket Mode and `AronaSlackHttpClient.layerHttp({ retry })` for the Events API.

## Idempotency keys and dedupe

`Reliability.idempotencyKey(scope, ...parts)` hashes a canonical encoding of
the parts (order-independent object keys, no Node crypto) into a stable key.
Use the same key for every retry of the same logical effect.

`Reliability.makeIdempotency({ capacity, timeToLive })` coalesces concurrent
work for one key and reuses a successful result until its TTL. Failures are
shared with waiters but not cached, so the next attempt can retry.

```ts
const idempotency =
  yield *
  Reliability.makeIdempotency<Message>({
    capacity: 1_000,
    timeToLive: "5 minutes",
  });

yield * idempotency.once(Reliability.idempotencyKey("slack.post", channel, text), post);
```

The ledger is in-process. It deduplicates delivery inside one runtime; a
durable idempotency record belongs in the store that owns the effect.

## Interaction dedupe

Discord retries an interaction callback it did not see. `Interactions.layer`
now deduplicates by interaction id for 15 minutes and replays the first
response, so a command does not run twice. Running the handler directly is
opt-in:

```ts
const dedupe =
  yield *
  Reliability.makeSingleFlight<string, StoredResponse, never>({
    capacity: 1_000,
    timeToLive: "15 minutes",
  });

createInteractionsHandler({ client, publicKey, dedupe });
```

The ledger is process-local. A session-backed interaction (a button, select or
modal press on a resumable message) also commits `lastInteractionId` inside its
session lease. A redelivery to another process or isolate therefore still sees
the durable record and is acknowledged without running the component again;
`lastInteractionId` is written by the same compare-and-set that bumps the
version. Both checks use the same predicate (the platform interaction id), so
they cannot disagree.

On a Worker, build the bundle once per isolate and pass it to each request:

```ts
const reliability = Effect.runSync(makeInteractionReliability());

const result = worker(bot, { transport, store, runtime, publicKey, reliability });
```

## Backpressure

`Reliability.makeGate({ concurrency, capacity })` bounds both executing and
queued work. A caller beyond `capacity` fails with `GateOverflow` instead of
adding to an unbounded backlog. `Interactions.layer` turns that into a `429`
with `Retry-After`, so Discord retries later.

The HTTP layer defaults to `concurrency: 8` and `capacity: 64`. The gate is a
bound, not a process-wide lock: body reading and signature verification run
outside it, and independent interactions run together. Raised concurrency is
safe because a session's lease and compare-and-set serialize the state that
interaction shares, while the gate still caps total admitted work and sheds the
rest.

```ts
const gate = yield * Reliability.makeGate({ concurrency: 4, capacity: 64 });
yield * gate.run(work);
```

## Graceful drain

`Reliability.makeDrain({ timeout })` tracks in-flight work. `track` refuses new
work once `drain` starts, and `drain` waits for registered work until the
timeout. `Interactions.layer` drains detached interaction work when its scope
closes.

```ts
const drain = yield * Reliability.makeDrain({ timeout: "10 seconds" });
yield * Effect.addFinalizer(() => drain.drain);
yield * drain.track(backgroundWork);
```

A timeout stops the wait, not the work. Work that must survive the process
belongs in a durable store.

## Render budgets

Both serializers validate their output before it reaches the provider:

- Slack: at most 50 blocks and 25 elements per Actions block.
- Discord: at most 40 components, 5 action rows, 5 components per row, 25
  select options, and 4000 characters of text.

A violation throws `Reliability.RenderBudgetError` with a `violations` array
containing the code, limit, and actual count. In tests this catches the message
before it ships.

To catch it before deploy, point the Vite plugin at a previews module:

```ts
// vite.config.ts
Arona.plugin({
  entry: "./src/index.ts",
  budgetPreviews: "./src/previews.ts",
});
```

```ts
// src/previews.ts
export const previews = [
  { name: "welcome", platform: "slack", payload: blocks },
  { name: "counter", platform: "discord", payload: components },
];
```

Each `payload` is the serialized array (`serializeBlocks`) or the Discord
`{ components }` snapshot. A production build fails with the preview name and
the violated limit. Node's TypeScript stripping loads the module, so it can
import package exports and relative `.ts` helpers; bundler-only path aliases
are not resolved.

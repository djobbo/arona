# @arona/testing

The test kit for Arona apps. It mounts a real Effect UI component on a fake
platform, drives it with platform-neutral interactions, asserts the payload a
user would see, and records the session as a replayable, redactable timeline.

Everything is Effect-native: the harness returns `Effect` values, the fake
clock and scheduler are `Layer`s, fixtures decode through `Schema`, and store
conformance is the shared `@arona/store-conformance` suite.

## Why

A component test should answer three questions quickly:

1. Did the platform receive the right payload?
2. Did the interaction update what the user sees?
3. Can someone else reproduce the failure from a redacted recording?

Mounting a real gateway or Web API answers none of them cheaply. The harness
replaces the wire, not the component: real renderer, real host serialization,
real interaction routing, fake transport. A failure points at the component or
the platform adapter instead of at a network mock.

## Mount a component

```ts
import { Effect, Schema } from "effect";
import { describe, it } from "@effect/vitest";
import { UiSchema } from "effect/ui";
import { ActionRow, Button, Container, Text, component } from "@arona/platform-discord";
import { mountDiscord } from "@arona/testing/discord";
import { expectEditCount, expectSendCount, expectText } from "@arona/testing";

const CounterMessage = UiSchema.TaggedEnum({ Clicked: {} });

const Counter = component({
  name: "Counter",
  model: Schema.Struct({ count: Schema.Finite }),
  message: CounterMessage,
}).make({
  init: () => ({ count: 0 }),
  update: { Clicked: ($) => $.evolve({ count: (n) => n + 1 }) },
  view: (h, model) =>
    Container(h, {
      children: [
        Text(h, `Count: ${model.count}`),
        ActionRow(h, {
          children: [
            Button(h, {
              onClick: CounterMessage.Clicked(),
              children: ["+"],
            }),
          ],
        }),
      ],
    }),
});

describe("Counter", () => {
  it.effect("increments on click", () =>
    Effect.gen(function* () {
      const harness = yield* mountDiscord(Counter, {}, { prefix: "test" });

      yield* expectSendCount(harness, 1);
      yield* expectText(harness, "Count: 0");

      yield* harness.click();

      yield* expectText(harness, "Count: 1");
      yield* expectEditCount(harness, 1);
      yield* harness.close;
    }),
  );
});
```

`mountSlack` has the same shape and takes a `SlackMessageRef`. Both harnesses
expose `sent`, `edits`, `latest`, `text`, `dispatch`, `click`, `advance`, and
`close`. `sent`/`edits` are captured payloads decoded as JSON, so a snapshot
assertion never depends on live SDK objects.

The Slack fake implements `views.open` as well as `chat.postMessage` and
`chat.update`. `harness.opened` lists the modal views the tree asked Slack to
open, including the interaction's `trigger_id`.

The fake clients record every send and edit. `dispatch` waits for the message
target to become idle, so an assertion cannot observe a queued edit.

## Record, redact, replay

A recorder stores `Mount`, `Send`, `Edit`, `Interaction`, and `Clock` events.

```ts
import { Effect } from "effect";
import {
  decodeTimeline,
  encodeTimeline,
  expectTimelineMatch,
  redactTimeline,
  replayTimeline,
} from "@arona/testing";

const recorded = yield * harness.timeline;
const shared = redactTimeline(recorded, { values: ["user@example.com"] });
const fixture = encodeTimeline(shared);

// Later, or in CI:
const decoded = yield * decodeTimeline(fixture);
const replay = yield * mountDiscord(Counter, {}, { prefix: "test" });
yield *
  replayTimeline(decoded, {
    dispatch: replay.dispatch,
    advance: replay.advance,
  });
yield * expectTimelineMatch(decoded, yield * replay.timeline);
```

Replay runs only causes: interactions and clock steps. Sends and edits are
observations, then compared. Comparable timelines replace volatile ids and
timestamps with ordered labels, so a different session id does not fail a
replay.

Redaction matches key names (`token`, `authorization`, `password`, `secret`,
`signature`, and friends) and exact values you pass. Structure and event order
are preserved.

## Snapshots

```ts
import { diffSnapshots, expectSnapshot, stableSnapshot } from "@arona/testing";

const stable = stableSnapshot(payload);
expect(diffSnapshots({ content: "Count: 0" }, { content: "Count: 1" })).toContain(
  '-   "content": "Count: 0"',
);

yield * expectSnapshot({ components: expected }, stable);
```

`stableSnapshot` labels UUIDs, Arona interaction ids, snowflakes, timestamps,
and host-generated ids (`test-1`, `a1b2c3d4-2`) by first appearance.
`canonicalize` sorts keys. The mismatch error carries both payloads and a line
diff.

## Generators

`@arona/testing/generators` exports fast-check arbitraries for JSON, props,
models, interaction descriptors, text, and rendered trees.

```ts
import fc from "fast-check";
import { arbitraryTree, treeHost, treeToBotNode } from "@arona/testing/generators";

fc.assert(
  fc.property(arbitraryTree(3), (tree) => {
    const node = treeToBotNode(treeHost(), tree);
    return node.tag === tree.tag;
  }),
);
```

Use these for serializers and renderers: an invariant that holds for an
arbitrary tree shape is stronger than one hand-written tree.

## Contracts

Transport capabilities:

```ts
import { transportCapabilityContract } from "@arona/testing/contract";

transportCapabilityContract({
  name: "my-client",
  cases: [
    {
      mode: "gateway",
      capabilities: { send: true, edit: true, modal: false },
      supported: ["send", "edit"],
      unsupported: ["modal"],
    },
  ],
});
```

Store conformance is re-exported from `@arona/store-conformance`, the single
suite every durable adapter runs, including the differential property test
against the in-memory reference store:

```ts
import { describeStoreConformance } from "@arona/testing/contract";
import { RedisStore } from "@arona/store-redis";

describeStoreConformance("@arona/store-redis", {
  open: (clock) => RedisStore.open({ url, clock }),
});
```

## Fakes

- `FakeClock.layer(start)` is a mutable clock with a synchronous `current()`
  for store constructors and `advance`/`set` effects.
- `FakeScheduler.layer()` queues deferred tasks, exposes `pending`, and runs
  them with `runNext` or `runAll`.
- `makeFakeSessionStore({ clock })` is a strong in-memory session store you can
  seed and advance through expiry.
- `Recorder.layer` records facts without a harness.

## Testing strategy

Write mostly small assertions against the newest payload and visible text, and
a few recordings for interaction sequences that are hard to describe. Use
property tests for serializers, capability records, and generated trees. Use
golden snapshots only after a stable snapshot has been normalized; otherwise a
random host prefix turns a real regression into a noisy diff. Keep contract
suites in the adapter package that owns the adapter.

## Platform support

Discord and Slack harnesses ship here. The recorder, descriptors, snapshots,
generators, and contracts are platform-neutral. A new platform adds one module
that maps descriptors to its host interaction type and captures its payload;
Telegram will do that when its platform package lands on `swarm`. Teams follows
the same pattern.

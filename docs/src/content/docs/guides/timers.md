---
title: Durable timers
description: Fire a component message after a delay, on an interval, or at an absolute time.
---

A rendered message can schedule messages for itself. A poll can close, a
reminder can arrive, an SLA can escalate, a trial can expire, or a progress
message can update without a user pressing anything.

Timers are declared when the message is mounted and are persisted with its
resumable session, so a restarted process picks them up where they were.

## Schedule a message

Pass `timers` to `mountMessage`, `renderMessage`, or `mountSessionMessage`.
`Timer.after`, `Timer.every`, and `Timer.at` attach one message each to the
mounted component:

```ts
import { Timer } from "@arona/platform-discord";

yield *
  mountMessage(ref, Poll, props, {
    timers: [
      // Close the poll ten minutes after the session was created.
      Timer.after("close", "10 minutes", PollMessage.Closed()),
      // Refresh the tally every thirty seconds.
      Timer.every("tally", "30 seconds", PollMessage.Tally()),
      // Escalate at an absolute deadline.
      Timer.at("escalate", props.slaDeadline, PollMessage.Escalated()),
    ],
  });
```

Each timer needs a stable `id`. It is the key the session uses to remember
whether a one-shot already fired and when an interval is next due. Reusing an
id for a different timer replaces the stored record.

The message must be JSON-serialisable when the mount uses a durable session.
Encoder output such as a `UiSchema.TaggedEnum` value is already plain data.

### Relative schedules are anchored

`after` and `every` are anchored to the session's `createdAt`, not to the
moment the process happened to mount the root. A reminder that was due while
the process was down fires immediately on restart, and an interval timer skips
missed ticks instead of replaying all of them:

```text
origin ── interval ── interval ── interval ──▶ now ── next tick
                                          └── fires once on resume
```

Use `Timer.at` when the deadline is absolute, such as a trial's end date.

## Persistence and restarts

With `mountSessionMessage` and a strong session store, a fresh mount stores the
initial ledger before the first render and each fire is a session write: the
message dispatches the timer message, the tree snapshots, and the state plus
the timer ledger are stored under the session version and its writer lease.
That makes a timer fire behave like a button press:

- a restarted process resumes the message from the stored state;
- the ledger restores declarations that have not fired yet, so a resumed mount
  does not need to pass `timers` again;
- a one-shot that already fired is not fired again;
- an overdue timer fires once as soon as the root mounts;
- two workers cannot both advance the same occurrence.

Delivery is at-least-once. If the process dies after dispatching a timer
message but before its session write commits, the timer fires again on the next
resume. Make the timer's `update` idempotent when that matters, or key the work
on the timer id.

A `mountMessage` without a session keeps timers in memory only. They work for
the life of the root and disappear when it closes. The ledger is stored by the
memory, file, SQLite, D1, KV, and PostgreSQL stores, so any resumable store
keeps timers.

### Workers and HTTP

A Worker isolate only runs a timer while it is mounted. The persisted due time
still makes the schedule durable: a scheduled trigger (for example a Cloudflare
Cron Trigger) can page `listActive`, mount the session, and let an overdue timer
fire once. Nothing fires while no isolate has the root mounted.

## Inspect pending timers

DevTools sees timers through the host-neutral control contract. A mounted root
projects `timers()` onto its `Controllable`, which the DevTools control host
registers through `Controllables`:

```ts
import type { Controllable } from "@arona/core";

const pending = (root: Controllable) => root.timers?.();
// [{ id: "close", kind: "after", dueAt: 1765000000000, state: "waiting" }]
```

Each entry carries the `id`, `kind`, absolute `dueAt`, the optional
`intervalMs`, the encoded message, and `state` (`waiting` or `firing`).
`root.timers` on a mounted `BotMessageRoot` exposes the same list. Closing the
root removes its timers from the list.

## Lifecycle

```ts
const { root } =
  yield *
  mountSessionMessage(ref, Reminder, props, {
    componentKey: "reminder",
    timers: [Timer.after("send", "5 minutes", ReminderMessage.Send())],
  });

yield * root.close; // stops every timer loop
```

Timer fibers live in the root's Scope. Closing the root interrupts them, and a
closed root rejects a timer message that was already in flight. A timer message
that does not fit the component's message schema is logged and settled once
instead of retrying forever.

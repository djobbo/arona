# @arona/workflow

Durable, schema-first multi-step workflows for Arona chat UIs.

A workflow is a typed state machine a bot can pause, resume, retry, cancel and
compensate. Definitions are normal Effect code; every boundary (input, context,
human answer) is an Effect `Schema`. Runs live in a store keyed by compare-and-set
on a version, so a cold process can pick up a waiting approval and finish it
without replaying side effects.

## Why

Chat workflows are long-lived. An onboarding run can wait hours for a manager,
a deploy ticket can retry a flaky API, and a process can restart in the middle of
a step. A counter in memory cannot survive that, and re-running a step on
duplicate interactions charges the customer twice.

`@arona/workflow` provides:

- **Typed steps** with shared context, named transitions and guards.
- **Human tasks** whose answers decode through a schema and render as a
  platform-neutral `WorkflowMessage`.
- **Retries and timeouts** on task steps; deadlines and timeout sweeps on human
  steps.
- **Compensation** in reverse order when a later step fails or a run is
  cancelled.
- **CAS run storage** with memory and SQL implementations, including resume after
  restart, bounded paging and retention sweeps.
- **An Arona interaction surface** that reuses the standard `ar1.*` custom id,
  so a workflow message routes exactly like any other Arona node.

## Install

```sh
pnpm add @arona/workflow effect
```

The package is Effect-native. It has no platform dependency; map the rendered
message to Discord or Slack components in the app.

## Onboarding: task, human approval, complete

```ts
import { Duration, Effect, Schema } from "effect";
import { Workflow, command } from "@arona/workflow";

const Context = Schema.Struct({
  userId: Schema.String,
  email: Schema.String,
  accountId: Schema.optional(Schema.String),
  approved: Schema.optional(Schema.Boolean),
});
type Context = typeof Context.Type;

const onboarding = Workflow.define({
  name: "onboarding",
  input: Schema.Struct({
    userId: Schema.String,
    email: Schema.String,
  }),
  context: Context,
  initial: "createAccount",
  initialize: (input) => ({ ...input }),

  steps: [
    Workflow.task<Context, never>({
      name: "createAccount",
      timeout: Duration.seconds(10),
      run: (context) => Effect.succeed({ ...context, accountId: `acct-${context.userId}` }),
      compensate: (context) => Effect.log(`delete account ${context.accountId ?? "unknown"}`),
    }),

    Workflow.human<Context, { readonly action: "approve" | "reject" }, never>({
      name: "managerApproval",
      timeout: Duration.hours(24),
      view: (context) =>
        Workflow.view({
          title: "Approve onboarding",
          body: `Create an account for ${context.email}?`,
          fields: [{ label: "Account", value: context.accountId ?? "pending" }],
          actions: [
            { id: "approve", label: "Approve", style: "primary" },
            { id: "reject", label: "Reject", style: "danger" },
          ],
        }),
      response: Schema.Struct({ action: Schema.Literals(["approve", "reject"]) }),
      apply: (context, answer) =>
        Effect.succeed({ ...context, approved: answer.action === "approve" }),
    }),
  ],

  transitions: [Workflow.transition<Context>("createAccount", "managerApproval")],
});
```

The run completes when no transition matches. Add `rejected` and `provision`
steps to model both branches:

```ts
const guarded = Workflow.define({
  // ...
  transitions: [
    Workflow.transition<Context>("createAccount", "managerApproval"),
    Workflow.transition<Context>(
      "managerApproval",
      "provision",
      (context) => context.approved === true,
    ),
    Workflow.transition<Context>(
      "managerApproval",
      "rejected",
      (context) => context.approved === false,
    ),
  ],
});
```

## Approval and ticket examples

```ts
// A cheap approval with a deadline. A sweep fails it if nobody answers.
const approval = Workflow.define({
  name: "expense-approval",
  input: Schema.Struct({ amount: Schema.Finite, requester: Schema.String }),
  context: Schema.Struct({
    amount: Schema.Finite,
    requester: Schema.String,
    approved: Schema.optional(Schema.Boolean),
  }),
  initial: "review",
  initialize: (input) => ({ ...input }),
  steps: [
    Workflow.human<Context, { readonly action: "approve" | "reject" }, never>({
      name: "review",
      timeout: Duration.hours(48),
      view: (context) =>
        Workflow.view({
          title: `Approve ${context.amount}`,
          body: `Requested by ${context.requester}`,
          actions: [
            { id: "approve", label: "Approve" },
            { id: "reject", label: "Reject", style: "danger" },
          ],
        }),
      response: Schema.Struct({ action: Schema.Literals(["approve", "reject"]) }),
      apply: (context, answer) =>
        Effect.succeed({ ...context, approved: answer.action === "approve" }),
    }),
  ],
  transitions: [],
});
```

```ts
// A ticket with retries and compensation: a failed provision undoes the charge.
const ticket = Workflow.define({
  name: "provision-ticket",
  input: Schema.Struct({ ticketId: Schema.String, customer: Schema.String }),
  context: Schema.Struct({
    ticketId: Schema.String,
    customer: Schema.String,
    charged: Schema.optional(Schema.Boolean),
    provisioned: Schema.optional(Schema.Boolean),
  }),
  initial: "charge",
  initialize: (input) => ({ ...input }),
  steps: [
    Workflow.task<Context, never>({
      name: "charge",
      retry: { attempts: 3, delay: Duration.seconds(1) },
      run: (context) => Effect.succeed({ ...context, charged: true }),
      compensate: (context) => Effect.log(`refund ${context.customer}`),
    }),
    Workflow.task<Context, never>({
      name: "provision",
      retry: { attempts: 2, delay: Duration.seconds(2) },
      timeout: Duration.minutes(5),
      run: (context) => Effect.succeed({ ...context, provisioned: true }),
      compensate: (context) => Effect.log(`release ${context.ticketId}`),
    }),
  ],
  transitions: [Workflow.transition<Context>("charge", "provision")],
});
```

When `provision` exhausts its retries, `release` runs before `refund`, the run
becomes `failed`, and the history records both the failure and each compensation
attempt.

## Run it

```ts
import { Effect } from "effect";
import { WorkflowOutcome } from "@arona/workflow";

const program = Effect.gen(function* () {
  const started = yield* onboarding.start({
    userId: "u_123",
    email: "sam@example.com",
  });

  // First task executes; the human step waits and returns its view.
  const waiting = yield* onboarding.run(started.id);
  if (WorkflowOutcome.$is("Waiting")(waiting)) {
    // send waiting.view through your platform renderer
  }

  const done = yield* onboarding.submit(started.id, {
    action: "approve",
    fields: { manager: "ops" },
  });
  return done;
});

Effect.runPromise(program.pipe(Effect.provide(Workflow.MemoryStore.layer())));
```

`MemoryStore` is per process. Use the SQL store for restarts and multiple
workers:

```ts
import { SqliteClient } from "@effect/sql-sqlite-node";
import { Workflow } from "@arona/workflow";

// Open the client once for the process lifetime.
const storeLayer = Workflow.SqlStore.layerFrom(sqlClient, { migrate: true });
Effect.provide(program, storeLayer);
```

`SqlStore.make(client)` adapts any Effect SQL client. Pass
`{ insertIgnore: "on-conflict-do-nothing" }` for PostgreSQL; the SQLite/D1
default is `INSERT OR IGNORE`. `SqlStore.applySchema(client)` is the
transaction-free migration for D1.

## Arona messages and interactions

`command(workflow)` is the chat-facing adapter:

```ts
import { Effect, Option } from "effect";
import { command, parseInteraction } from "@arona/workflow";

const surface = command(onboarding);

const started =
  yield *
  surface.start(
    { userId: "u_123", email: "sam@example.com" },
    { owner: "on-call", id: "onboarding-u_123" },
  );

// started.message is a platform-neutral WorkflowMessage:
// title, body, fields, inputs, and actions with ready-made Arona custom ids.

// On an interaction:
const parsed = parseInteraction(interaction.customId);
if (Option.isSome(parsed)) {
  const outcome =
    yield *
    surface.resume({
      ...parsed.value,
      fields: { manager: "ops" },
    });
  const next = yield * surface.render(outcome);
  // send next with the platform's component vocabulary
}
```

`surface.resume` checks the run version encoded in the interaction id, so a
stale button cannot approve a run that has already advanced. `surface.handoff`
reassigns ownership/message, and `surface.expire` fails the run immediately.
`workflow.sweep()` is the periodic job: it fails due human steps and expired
runs, compensates them, then deletes terminal runs older than the definition's
`retention`. `workflow.recover()` re-drives active runs after a restart.

## Durability model

| Concern        | Behaviour                                                                                                                                                     |
| -------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Concurrency    | Every store write is `update(id, expectedVersion, fn)`; a mismatch fails with `WorkflowRunConflict`.                                                          |
| Duplicate step | A step is claimed by CAS before its effect runs. A second driver sees `Busy` and never executes the same attempt.                                             |
| Restart        | The cursor, attempt, history, context and deadline are persisted. A fresh process resumes with `run`/`recover`; stale running claims are reclaimed after 30s. |
| Human tasks    | The cursor is `waiting` with an optional deadline. `submit` claims it, decodes the answer and advances once.                                                  |
| Retry          | Retries run inside one claim; `retryable: false` stops immediately.                                                                                           |
| Timeout        | Task timeouts interrupt the attempt. Human deadlines and run `expiresAfter` are picked up by `sweep`.                                                         |
| Compensation   | Completed steps compensate in reverse. Each compensation is claimed and recorded once.                                                                        |
| Cancellation   | `cancel` clears the cursor, sets `compensating` and finishes as `cancelled`.                                                                                  |
| Retention      | `sweep` deletes terminal runs older than `retention` in bounded pages.                                                                                        |

## API

| Export                                  | Purpose                                                                  |
| --------------------------------------- | ------------------------------------------------------------------------ |
| `Workflow.define`                       | Declare a typed workflow; validates topology and returns run methods.    |
| `Workflow.task` / `Workflow.human`      | Typed task and human steps.                                              |
| `Workflow.transition`                   | Guarded directed edge; the first matching edge wins.                     |
| `Workflow.view`                         | Build a platform-neutral step view.                                      |
| `Workflow.validate`                     | Static issues: duplicates, missing steps, unreachable steps.             |
| `Workflow.MemoryStore`                  | `make` effect and `layer` for tests/single process.                      |
| `Workflow.SqlStore`                     | `make`, `layerFrom`, `migrate`, `applySchema` for Effect SQL.            |
| `command`                               | Arona message adapter: `start`, `resume`, `render`, `handoff`, `expire`. |
| `parseInteraction` / `interactionIdFor` | Encode and decode the `ar1.*` interaction id.                            |
| `WorkflowRunStore`                      | The CAS store service.                                                   |

Run methods: `start`, `advance`, `run`, `submit`, `view`, `cancel`, `expire`,
`handoff`, `recover`, `sweep`.

## Verification

```sh
vpr --filter @arona/workflow check:types
vpr --filter @arona/workflow check:lint
vpr --filter @arona/workflow test
vpr --filter @arona/workflow build
```

# `@arona/agent`

Durable, typed, human-in-the-loop UI for chat agents on Discord and Slack.

An agent run is a conversation with three obligations: show what is happening,
stop for a human before a side effect, and survive a restart. `@arona/agent`
turns those obligations into one schema-backed run document that lives in an
Arona message session, plus a platform-neutral presentation that Discord and
Slack render with their native components.

- **Schema first.** Events, state, approvals and the public boundary are
  `effect/Schema` values. Nothing enters the runtime untyped.
- **Durable by construction.** Every mutation uses the message session store's
  compare-and-set path, so a restarted process resumes the same message,
  approval history and audit trail.
- **Decisions are facts.** Approving twice is a no-op, not a duplicate write.
  Rejecting after an approval, a timeout or a cancellation is refused with a
  typed `ApprovalStale` error.
- **Degradation is explicit.** If a platform cannot render a control, the
  presentation records a notice and falls back instead of silently dropping it.

## Install and run

The package depends on `@arona/core` and `effect`. The recording channel in
`@arona/agent/testing` needs no network, so the example runs as-is:

```ts
import { AgentSession, ToolCallEvent, ToolResultEvent } from "@arona/agent";
import { recordingChannel } from "@arona/agent/testing";
import { MemoryStore } from "@arona/core";
import { Effect } from "effect";

const program = Effect.gen(function* () {
  const channel = recordingChannel("discord");
  const session = yield* AgentSession.make({
    title: "Summarise the changelog",
    channel,
  });

  yield* session.start({ detail: "Reading commits" });
  yield* session.emit(
    ToolCallEvent.make({
      toolCallId: "t1",
      name: "git.log",
      input: { since: "v0.0.3" },
    }),
  );
  yield* session.progress({ label: "Summarising", percent: 60 });
  yield* session.emit(ToolResultEvent.make({ toolCallId: "t1", ok: true, summary: "12 commits" }));

  yield* session.requestApproval({
    approvalId: "publish",
    title: "Publish the release notes",
    detail: "The note is visible to the whole workspace.",
  });
  const decision = yield* session.approve({
    approvalId: "publish",
    actor: "u_123",
    source: "discord",
  });
  yield* session.complete({ summary: `Published (${decision.outcome})` });
  return yield* session.state;
});

const state = Effect.runSync(program.pipe(Effect.provide(MemoryStore.layer())));
console.log(state.status); // "completed"
```

`Store.memory()` is for a single process. Use `@arona/store-sqlite` or
`@arona/store-cloudflare` for a store that survives a restart.

## Event model

The runtime owns the lifecycle; agents stream activity. Every case is a
`Schema.TaggedStruct`, so a framework adapter can decode its own payloads into
this model and the same document works on both platforms.

| Event                                   | Purpose                                                      |
| --------------------------------------- | ------------------------------------------------------------ |
| `Started`                               | Title and opening detail.                                    |
| `Status`                                | Coarse state change.                                         |
| `Progress`                              | Streaming label, optional percentage and detail.             |
| `ToolCall` / `ToolResult`               | One tool invocation and its result, matched by `toolCallId`. |
| `ApprovalRequested` / `ApprovalDecided` | Human-in-the-loop gate and its decision.                     |
| `Artifact`                              | Durable output such as a file or report.                     |
| `Citation`                              | External source with a URL.                                  |
| `Error`                                 | Non-terminal error surfaced on the message.                  |
| `Handoff`                               | Work passed to another agent, queue or human.                |
| `Completed`                             | Successful finish with an optional summary.                  |

`AgentSession` exposes `start`, `progress`, `emit`, `requestApproval`,
`approve`, `reject`, `cancelApproval`, `expire`, `complete`, `fail`, `refresh`
and the read-only `state`, `version`, `message` and `presentation`.

## Approvals

An approval is a small state machine with a permanent audit trail:

| Attempt                                      | Result                                                                         |
| -------------------------------------------- | ------------------------------------------------------------------------------ |
| First decision                               | `approved` or `rejected`; one decision and one audit entry.                    |
| Same decision again                          | `outcome: "duplicate"`; no write, no new audit entry.                          |
| Opposite decision                            | `ApprovalStale` with `reason: "already-decided"`.                              |
| After `expiresAt`                            | The approval becomes `expired`, then `ApprovalStale` with `reason: "expired"`. |
| After `cancelApproval`                       | `ApprovalStale` with `reason: "cancelled"`.                                    |
| `complete` or `fail` with a pending approval | The approval becomes `cancelled` and is audited.                               |
| Unknown approval id                          | `ApprovalNotFound`.                                                            |
| Duplicate approval id on request             | `ApprovalAlreadyExists`.                                                       |

Timeout is enforced in two places: lazily when a decision arrives, so it cannot
race the clock, and on `resume`, so an approval that expired while the process
was down cannot be revived.

`AgentSession.resume(id, { channel })` rehydrates the document from the message
session's `props`, reuses the stored platform message, expires stale approvals,
and repaints. Mutations on an old session lose the compare-and-set race, reload
and then apply the same decision semantics.

## Cross-platform presentation

`presentFor("discord", state)` and `presentFor("slack", state)` produce the same
semantic `AgentPresentation`: heading, status, progress, approvals, tools,
artifacts, citations, errors, handoffs, completion and notices. Platform
renderers consume only those blocks.

| Capability                   | Discord | Slack | Fallback                                                                       |
| ---------------------------- | ------- | ----- | ------------------------------------------------------------------------------ |
| Inline attachment previews   | Yes     | No    | Artifact renders as a link and a notice explains why.                          |
| Modal for a rejection reason | Yes     | No    | Buttons still decide; the notice asks for a thread reply.                      |
| Block budget                 | 35      | 45    | The oldest tail is truncated and a notice states how many updates were hidden. |
| Buttons                      | Yes     | Yes   | If a future host has no buttons, the notice gives a text command.              |
| Accent color                 | Yes     | No    | Omitted; no user-visible content is lost.                                      |

The notices are data (`presentation.notices`) as well as visible blocks, so a
host can log or assert them.

### Rendering

`@arona/agent/discord` exports `renderAgent(h, presentation, { onDecision })`,
which composes the public Discord component helpers. `@arona/agent/slack`
exports the same function for Block Kit. Call them from your own component's
`view`:

```ts
// Sketch: the component owns its message type and forwards decisions.
const RunCard = Discord.component({
  name: "AgentRunCard",
  props: Schema.Struct({ initial: AgentPresentation }),
  model: AgentPresentation,
  message: RunCardMessage,
  events: RunCardEvents,
}).make({
  init: ($) => $.props.initial,
  update: {
    Replaced: ($, { presentation }) => $.set(presentation),
    Decided: ($, { approvalId, decision }) =>
      $.emit(RunCardEvents.Decided({ approvalId, decision })),
  },
  view: (h, presentation) =>
    renderAgent(h, presentation, {
      onDecision: ({ approvalId, decision }) => RunCardMessage.Decided({ approvalId, decision }),
    }),
});
```

The host that receives `Decided` calls `session.approve` or `session.reject`
with the platform's actor id and a `source` such as `"discord"` or `"slack"`.

### Supplying a channel

The runtime never imports a wire. A channel opens one message and repaints it:

```ts
import { AgentChannel } from "@arona/agent";

const discord = AgentChannel.make({
  platform: "discord",
  open: ({ presentation, sessionId }) =>
    sendAgentCard(presentation, sessionId).pipe(
      Effect.mapError((cause) => AgentChannel.error("discord", "send failed", cause)),
    ),
  update: (message, presentation) =>
    editAgentCard(message, presentation).pipe(
      Effect.mapError((cause) => AgentChannel.error("discord", "edit failed", cause)),
    ),
});
```

For tests and examples use `recordingChannel(platform)` from
`@arona/agent/testing`; it records every presentation and returns a fake
message reference.

## Integrating an agent framework or MCP

Map framework events to the event model at one boundary and keep the runtime
generic:

```ts
yield *
  Stream.runForEach(framework.events, (event) =>
    Match.value(event).pipe(
      Match.tag("progress", (event) =>
        session.progress({ label: event.label, percent: event.percent }),
      ),
      Match.tag("tool_call", (event) =>
        session.emit(
          ToolCallEvent.make({
            toolCallId: event.id,
            name: event.name,
            input: event.input,
          }),
        ),
      ),
      Match.tag("tool_result", (event) =>
        session.emit(
          ToolResultEvent.make({
            toolCallId: event.id,
            ok: event.ok,
            summary: event.summary,
          }),
        ),
      ),
      Match.tag("artifact", (event) =>
        session.emit(
          ArtifactEvent.make({ artifactId: event.id, name: event.name, url: event.url }),
        ),
      ),
      Match.tag("approval", (event) =>
        session.requestApproval({ approvalId: event.id, title: event.title }),
      ),
      Match.exhaustive,
    ),
  );
```

For an MCP client:

- `tools/call` request → `ToolCallEvent`; response → `ToolResultEvent`.
- `notifications/progress` → `progress`.
- A tool annotated destructive or requiring consent → `requestApproval`; the
  agent must wait for `approve`/`reject` before sending the MCP request.
- `resources/read` or a generated file → `ArtifactEvent`.
- A handoff to a subagent → `HandoffEvent`, then `complete` when it returns.

Approvals are a capability of the runtime, not the model. The model asks; a
human decides; the runtime records who, when, why and from where.

## Public API

```ts
import {
  AgentSession, // durable runtime
  AgentChannel, // channel factory and error helper
  present, // low-level presentation for custom capabilities
  presentFor, // "discord" | "slack"
  capabilitiesFor,
  DiscordCapabilities,
  SlackCapabilities,
  // event model
  AgentEvent,
  AgentActivityEvent,
  StartedEvent,
  StatusEvent,
  ProgressEvent,
  ToolCallEvent,
  ToolResultEvent,
  ApprovalRequestedEvent,
  ApprovalDecidedEvent,
  ArtifactEvent,
  CitationEvent,
  ErrorEvent,
  HandoffEvent,
  CompletedEvent,
  // state and pure folds
  AgentState,
  emptyState,
  foldEvent,
  isFinished,
  pendingApprovals,
  // approval algebra
  decideApproval,
  cancelApproval,
  ApprovalAttempt,
  ApprovalCancelAttempt,
  // typed errors
  ApprovalNotFound,
  ApprovalStale,
  ApprovalAlreadyExists,
  AgentFinished,
  AgentChannelError,
  AgentPersistenceError,
  AgentStateInvalid,
  AgentSessionNotFound,
} from "@arona/agent";
```

`@arona/agent/discord` and `@arona/agent/slack` export `renderAgent`.
`@arona/agent/testing` exports `recordingChannel`.

## Tests

```sh
vpr --filter @arona/core build   # workspace dependency, once
vpr --filter @arona/agent check:types
vpr --filter @arona/agent check:lint
vpr --filter @arona/agent test
vpr --filter @arona/agent build
```

The suite uses fake channels for the happy path, approval, rejection,
restart/resume, duplicate decisions, stale decisions, timeout, cancellation,
platform degradation and channel failure cleanup. Property tests cover
idempotency and the no-overwrite rule for settled approvals.

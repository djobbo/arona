# `@arona/kit`

Reusable interactive patterns for Discord and Slack messages: pagination,
confirmations, polls, approvals, wizards, settings, state panels, SLA
countdowns and ticket triage.

Arona already renders Effect UI components into native Discord and Slack
messages. This package adds the interaction patterns every bot rewrites: the
page model, the one-vote rule, the required-step check, the resolved-ticket
terminal state. Each pattern is a typed Effect UI component with a Schema
Model and message union, a pure update and an accessible view, plus a shared
platform-neutral spec that both hosts drive.

## Why

- **One model, two hosts.** Pagination, polls, confirmations and the other
  patterns share their Model, messages and update logic. The Discord and Slack
  subpaths only choose a vocabulary and a layout, so a fix to the poll rule is
  a fix on both platforms.
- **Total updates.** Clamping, ignored votes and terminal decisions are
  invariants, not conventions. Property tests pin them down.
- **Platform limits are part of the design.** Buttons are chunked into rows,
  lists are capped, text is clamped and select menus keep the active option
  visible. A card states when it hides items instead of failing at send time.
- **Durable by construction.** The SLA countdown stores an absolute deadline,
  so a restored message shows the right time after a restart.

## Install

```sh
pnpm add @arona/kit effect @arona/platform-discord @arona/platform-slack
```

The package is ESM and has these entries:

| Import               | Contents                                                                |
| -------------------- | ----------------------------------------------------------------------- |
| `@arona/kit`         | Models, message schemas, pure updates, labels, limits, gallery metadata |
| `@arona/kit/discord` | The nine concrete Discord components                                    |
| `@arona/kit/slack`   | The nine concrete Slack components                                      |
| `@arona/kit/testing` | Fake-channel helpers: find a button by label, click it, read text       |

## Quick start: Discord pagination

```ts
import { Effect } from "effect";
import { mountMessage, type InteractionRef } from "@arona/platform-discord";
import { PaginationComponent } from "@arona/kit/discord";

/** Open a paginated message from an interaction. */
export const openPager = (interaction: InteractionRef, totalPages: number) =>
  Effect.gen(function* () {
    const { root } = yield* mountMessage(interaction, PaginationComponent, {
      totalPages,
      label: "Results",
    });
    return root;
  });
```

`root.close` releases the message. Clicking **Next page** updates the same
message; the indicator always agrees with the enabled controls.

## The same pattern on Slack

```ts
import { Effect } from "effect";
import { mountMessage, SlackWebClient } from "@arona/platform-slack";
import { FakeSlackClient, messageRef } from "@arona/platform-slack/testing";
import { PollComponent } from "@arona/kit/slack";

const program = Effect.gen(function* () {
  const { root } = yield* mountMessage(messageRef(), PollComponent, {
    question: "Which release train?",
    options: [
      { id: "morning", label: "Morning" },
      { id: "evening", label: "Evening" },
    ],
  }).pipe(Effect.provideService(SlackWebClient, new FakeSlackClient()));
  return root;
});
```

In an application, provide `SlackWebClient` from `AronaSlackClient.layer(...)`
instead of the fake.

## Model and update without a host

The root entry is runtime-neutral. Use it for tests, previews or another host:

```ts
import { Poll } from "@arona/kit";

const start = Poll.init({
  question: "Ship it?",
  options: [
    { id: "yes", label: "Yes" },
    { id: "no", label: "No" },
  ],
});

const voted = Poll.transition(start, Poll.Message.Voted({ optionId: "yes" }));
// voted.model.totalVotes === 1
// voted.events === [Poll.Event.Voted({ optionId: "yes" })]
```

Every spec follows the same convention:

| Export                               | Meaning                                       |
| ------------------------------------ | --------------------------------------------- |
| `Props`                              | Schema for what the message needs             |
| `Model`                              | Schema for the state the message shows        |
| `Message`                            | `UiSchema.TaggedEnum` of what a control sends |
| `Event`                              | Optional `TaggedEnum` reported to the parent  |
| `init(props)`                        | The pure first Model                          |
| `transition(model, message, props?)` | The pure update                               |
| Label helpers                        | The exact text the views render               |

## Components

| Component    | What it does                                                | Discord                             | Slack                                 |
| ------------ | ----------------------------------------------------------- | ----------------------------------- | ------------------------------------- |
| `Pagination` | First, previous, next, last and a page indicator            | Buttons                             | Buttons                               |
| `Confirm`    | Confirm or cancel a destructive action; both terminal       | Buttons                             | Buttons                               |
| `Poll`       | One vote per reader, live percentages, close                | Buttons                             | Buttons                               |
| `Approval`   | Approve, reject and attach a comment                        | Buttons + modal comment             | Buttons; comment supplied by the host |
| `Wizard`     | Per-step choices, required-step validation, back and cancel | Buttons                             | Buttons                               |
| `Settings`   | Select, radio and checkbox fields with save, reset, cancel  | Select menus, button radios, toggle | Buttons for all three kinds           |
| `States`     | Loading, empty, error and ready with an optional retry      | Text + button                       | Text + button                         |
| `Sla`        | Absolute-deadline countdown with an optional clock tick     | Text                                | Text                                  |
| `Triage`     | Assign, escalate, resolve and reopen a ticket               | Buttons                             | Buttons                               |

The concrete names are `<Name>Component`, for example `PaginationComponent`,
`StatePanelComponent` and `SlaComponent`. The gallery metadata maps ids to
those exports:

```ts
import { findGalleryEntry, gallery } from "@arona/kit";

findGalleryEntry("approval")?.note;
// "Discord collects the comment in a modal. Slack has no text input ..."
```

## SLA and durable timers

`Sla` never reads the ambient clock. Pass `now` from your clock or session and
the absolute `deadline`. When `tickEveryMs` is set, a Subscription sends
`Ticked` with the Effect clock while time remains. A durable scheduler can
send the same message instead, which is what makes a restarted host resume
correctly.

```ts
import { Clock, Effect } from "effect";
import { Sla } from "@arona/kit";

const program = Effect.gen(function* () {
  const now = yield* Clock.currentTimeMillis;
  const props = Sla.fromSession({ expiresAt: now + 15 * 60_000 }, now, {
    label: "First response",
    tickEveryMs: 1_000,
  });
  return props;
});
```

`fromSession` returns `undefined` when the session has no expiry, so a caller
can skip the component rather than render a timer that never ends.

## Limits

`@arona/kit` exports `discordLimits`, `slackLimits`, `limitsFor` and the
helpers the views use:

- `clampText(text, max)` shortens without exceeding the budget.
- `chunk(items, size)` builds rows.
- `withVisibleSelection(items, max, selected)` keeps the active select option
  on screen when a menu exceeds the platform cap.
- `clampPage(page, totalPages)` keeps pagination total.

The message-safe list cap is twenty repeated rows per card. Longer polls,
settings panels and triage cards render the first twenty and say how many are
hidden.

## Testing with fake channels

`@arona/kit/testing` finds controls by their visible label and clicks them on
a real platform host:

```ts
import { Effect } from "effect";
import { mountMessageScoped } from "@arona/platform-discord";
import { FakeChannel } from "@arona/platform-discord/testing";
import { PaginationComponent } from "@arona/kit/discord";
import { clickDiscord, texts } from "@arona/kit/testing";

const program = Effect.gen(function* () {
  const channel = new FakeChannel();
  const { root } = yield* mountMessageScoped(channel.asRef(), PaginationComponent, {
    totalPages: 5,
  });
  yield* clickDiscord(root.host, "Next page");
  return texts(root.host);
});
// includes "Page 2 of 5"
```

## Platform gaps

- **Approval comments on Slack.** Arona's Slack Block Kit vocabulary has no
  text input. The Slack component omits the comment button; a host that
  collects text through a Slack dialog sends `Approval.Message.Commented`, and
  the model, events and validation are identical to Discord's.
- **Discord radio and checkbox.** Discord's radio group and checkbox are
  modal-only components, so the message-safe settings panel renders radio
  fields as a button group and checkboxes as toggles. Select fields use a
  Discord select menu. The Slack panel renders all three kinds as buttons
  because its vocabulary has no select.
- **Live updates.** Chat messages only change when a host edits them. Poll
  results and SLA ticks re-render on an interaction or a Subscription; there
  is no background push from the kit itself.
- **Modal comment tests.** The Discord comment path renders a modal and
  handles its submit message; the modal submit wire itself is tested in
  `@arona/platform-discord`, not duplicated here.

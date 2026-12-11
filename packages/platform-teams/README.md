# @arona/platform-teams

Microsoft Teams is a Microsoft 365 surface for Adaptive Cards, but a card is
only half a bot: Teams sends `adaptiveCard/action` invokes, needs stable action
ids across edits, and expects a stale press to be rejected. Arona adds that
lifecycle on top of Effect UI:

- a typed Adaptive Cards vocabulary and Schema round-trip, not loose JSON;
- a host that renders an Arona component tree into a Teams message activity;
- `adaptiveCard/action` invoke routing back to the component's `update`;
- stable generated action ids, an in-place edit target, and conversation
  references;
- graceful degradation: nodes Teams cannot show are skipped and reported
  instead of failing the whole render;
- an Effect-native `TeamsTransport` with a deterministic fake and a thin Bot
  Framework HTTP adapter.

## Install

```sh
pnpm add @arona/platform-teams effect @arona/core
```

## Components

```ts
import {
  Actions,
  Card,
  Fact,
  FactSet,
  Image,
  Input,
  Submit,
  Text,
  component,
} from "@arona/platform-teams";
import { UiSchema } from "effect/ui";
import { Schema } from "effect";

const AppMessage = UiSchema.TaggedEnum({ Pressed: {} });

export const App = component({
  name: "BuildStatus",
  model: Schema.Struct({ count: Schema.Finite }),
  message: AppMessage,
}).make({
  init: () => ({ count: 0 }),
  update: { Pressed: ($) => $.evolve({ count: (n) => n + 1 }) },
  view: (h, model) =>
    Card(h, {
      children: [
        Text(h, `Retries: ${model.count}`),
        FactSet(h, {
          children: [
            Fact(h, { title: "Branch", children: ["main"] }),
            Fact(h, { title: "Status", children: ["passing"] }),
          ],
        }),
        Image(h, { url: "https://example.com/logo.png", altText: "logo" }),
        Input(h, { id: "comment", label: "Comment", multiline: true }),
        Actions(h, {
          children: [
            Submit(h, {
              actionId: "retry",
              onSubmit: AppMessage.Pressed(),
              children: ["Retry"],
            }),
          ],
        }),
      ],
    }),
});
```

`Text`, `FactSet`, `Image` and `Input` are body elements. `Actions` owns the
card-level buttons and `Submit` renders an `Action.Execute` action, which is
what Teams turns into an `adaptiveCard/action` invoke. A `Submit` with a `url`
renders `Action.OpenUrl` instead.

The card wire types live on `@arona/platform-teams/card`:

```ts
import { AdaptiveCardSchema } from "@arona/platform-teams/card";
import { Schema } from "effect";

const card = Schema.decodeUnknownSync(AdaptiveCardSchema)(json);
```

## Runnable example

The example mounts the component, sends the card, and routes a decoded invoke.
`ack` is where your Bot Framework adapter hangs its 200 response.

```ts
import {
  makeTeamsInvokePayload,
  mountMessage,
  type TeamsConversationReference,
} from "@arona/platform-teams";
import {
  decodeAdaptiveCardInvoke,
  layer as teamsTransportLayer,
} from "@arona/platform-teams/transport";
import { NodeRuntime } from "@effect/platform-node";
import { Config, Effect, Layer, Option, Redacted } from "effect";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import { App } from "./app";

const token = Effect.runSync(Config.Redacted("TEAMS_ACCESS_TOKEN"));

const Transport = teamsTransportLayer({
  accessToken: Redacted.value(token),
}).pipe(Layer.provide(FetchHttpClient.layer));

const reference: TeamsConversationReference = {
  activityId: "activity-inbound",
  user: { id: "user-1" },
  bot: { id: "bot-1" },
  conversation: { id: "conversation-1", tenantId: "tenant-1" },
  channelId: "msteams",
  serviceUrl: "https://smba.trafficmanager.net/teams",
};

const program = Effect.gen(function* () {
  const { root } = yield* mountMessage(reference, App, {});
  // `activity` is the invoke your Bot Framework adapter received.
  const invoke = decodeAdaptiveCardInvoke(invokeActivity);
  if (Option.isSome(invoke)) {
    // Replace `Effect.void` with the adapter's invoke response write.
    yield* root.interactionListener(
      makeTeamsInvokePayload(invoke.value, Effect.void),
    );
  }
});

NodeRuntime.runMain(program.pipe(Effect.provide(Transport)));
```

## Bot Framework setup

Arona renders and routes; it does not run the Bot Framework channel or validate
Bot Framework JWTs. A production app supplies those around it:

1. Create an Azure Bot resource and enable the Microsoft Teams channel. Keep the
   Microsoft App ID and client secret.
2. Expose a messaging endpoint, normally `POST /api/messages`, and point the
   Azure Bot resource at it. The Bot Framework SDK validates the inbound JWT and
   parses the activity; keep that middleware outside Arona.
3. In the adapter's activity handler, branch on
   `activity.type === "invoke"` and `activity.name === "adaptiveCard/action"`.
   Decode it with `decodeAdaptiveCardInvoke`, then pass
   `value.value.action` to `root.interactionListener`.
4. Respond to the invoke with HTTP 200 and a Bot Framework invoke response,
   for example
   `{ "statusCode": 200, "type": "application/vnd.microsoft.activity.message", "value": "Done" }`.
   The `ack` effect is where that response goes, so Teams stops retrying.
5. Add the bot to the Teams app manifest with the matching bot id and the
   `personal`, `team` or `groupChat` scopes you support.

Build the conversation reference from the inbound activity:

```ts
const reference: TeamsConversationReference = {
  activityId: activity.id,
  user: activity.from,
  bot: activity.recipient,
  conversation: activity.conversation,
  channelId: activity.channelId,
  serviceUrl: activity.serviceUrl,
};
```

`serviceUrl` is per conversation, not a global; store the reference with the
message. The included HTTP adapter uses it for both create and update calls.

## Transport

`TeamsTransport` is the Bot Framework role. It has two operations:

```ts
sendActivity(reference, activity)
updateActivity(reference, activityId, activity)
```

- `FakeTeamsTransport` is deterministic: activity ids are `activity-1`,
  `activity-2`, ... and every send and edit is recorded.
- `layer({ accessToken })` is a thin `HttpClient` adapter. It
  calls `POST /v3/conversations/{id}/activities` and
  `PUT /v3/conversations/{id}/activities/{activityId}`. Arona never reads,
  caches or refreshes credentials; the caller supplies the token.

For a custom transport, implement `TeamsTransportShape` and provide it as the
`TeamsTransport` service:

```ts
const program = Effect.gen(function* () {
  const { root } = yield* mountMessage(reference, App, {});
  // ...
});
program.pipe(Effect.provideService(TeamsTransport, myTransport));
```

## Action ids and stale presses

Action ids are generated by the host. Without a resumable session they are the
host-generated node ids; with a session they are
`ar1.<session>.<version>.<key>`. An invoke whose session matches but whose
version is older than the rendered message is reported as `"stale"` and never
reaches `update`. This is what stops an old Teams client from applying a button
press to the wrong state.

The card id is a structural fingerprint of the rendered tree. A repeated render
of the same tree produces the same card id, so the shared message target can
skip a duplicate edit.

## Testing

```ts
import { mountMessage } from "@arona/platform-teams";
import {
  FakeTeamsTransport,
  fakeConversationReference,
  fakeInvoke,
} from "@arona/platform-teams/testing";
import { cardOf, actionIdsOf } from "@arona/platform-teams/testing";
import { Effect } from "effect";

const transport = new FakeTeamsTransport();
const { root } = yield* mountMessage(fakeConversationReference(), App, {}).pipe(
  Effect.provideService(TeamsTransport, transport),
);

const actionId = actionIdsOf(cardOf(transport.sent[0]?.activity))[0];
if (actionId === undefined) throw new Error("The card has no action");
const { payload } = fakeInvoke(actionId);
yield* root.interactionListener(payload);
```

## Unsupported nodes

Adaptive Cards cannot represent every node an Arona component might use. The
serializer skips unknown tags and records them in `unsupported`; the host also
exposes `onUnsupported`. Build a tree with only the vocabulary above when the
card must be exact; otherwise the known parts still render.

`Input` values arrive in the invoke's `action.data` alongside the action id
Arona adds, so a handler can read both the action id and the form values.

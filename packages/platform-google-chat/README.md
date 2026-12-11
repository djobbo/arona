# @arona/platform-google-chat

The Google Chat Cards v2 UI host for Arona.

Arona already gives you Effect UI components, a typed node tree, message roots,
and interaction routing. This package supplies the Google Chat half: typed Cards
v2 widgets, serialization to `cardsV2`, stable card action ids, an in-place
message target, and an Effect-native transport boundary. You do not have to
construct JSON cards by hand or keep a parallel message lifecycle for Chat.

## Quick start

```ts
import {
  Actions,
  Button,
  Card,
  Section,
  Text,
  component,
  mountMessage,
} from "@arona/platform-google-chat";
import { GoogleChatHttpTransport } from "@arona/platform-google-chat/transport";
import { NodeRuntime } from "@effect/platform-node";
import { Config, Effect, Layer, Ref, Schema } from "effect";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import { UiSchema } from "effect/ui";
import type { GoogleChatCardAction, GoogleChatMessageRoot } from "@arona/platform-google-chat";

const Message = UiSchema.TaggedEnum({ Increment: {} });

const Counter = component({
  name: "Counter",
  model: Schema.Struct({ count: Schema.Finite }),
  message: Message,
}).make({
  init: () => ({ count: 0 }),
  update: { Increment: ($) => $.evolve({ count: (n) => n + 1 }) },
  view: (h, model) =>
    Card(h, {
      title: "Counter",
      children: [
        Section(h, {
          header: "Status",
          children: [
            Text(h, `Count: ${model.count}`),
            Actions(h, {
              children: [
                Button(h, {
                  onClick: Message.Increment(),
                  children: ["+1"],
                }),
              ],
            }),
          ],
        }),
      ],
    }),
});

const transportLayer = Layer.unwrap(
  Effect.gen(function* () {
    const token = yield* Config.Redacted("GOOGLE_CHAT_ACCESS_TOKEN");
    return GoogleChatHttpTransport.layer({ token });
  }),
).pipe(Layer.provide(FetchHttpClient.layer));

const program = Effect.gen(function* () {
  const roots = yield* Ref.make(new Map<string, GoogleChatMessageRoot>());
  const { message, root } = yield* mountMessage({ space: "spaces/AAAAAA" }, Counter, {});
  yield* Ref.update(roots, (current) => new Map(current).set(message.name, root));
  yield* Effect.never;
});

NodeRuntime.runMain(program.pipe(Effect.provide(transportLayer)));
```

The sketch posts to the space named by `spaces/...` and keeps the returned
message root. In a real bot, register that root by `message.name` so card
actions can find it:

```ts
const routeCardAction = (event: GoogleChatCardAction) =>
  Effect.gen(function* () {
    if (event.action === undefined || event.message === undefined) return;
    const root = (yield* Ref.get(roots)).get(event.message.name);
    if (root === undefined) return;
    yield* root.interactionListener({
      action: event.action,
      user: event.user,
      space: event.space,
      message: event.message,
      thread: event.thread,
      common: event.common,
      ack: Effect.void,
    });
  });
```

`ack` is where you complete the inbound HTTP response. The HTTP adapter in this
package is outbound-only; receiving and verifying Google's signed webhook JWT is
your server's job (for example with `google-auth-library`). A stateless
deployment should persist and rebuild roots through Arona sessions instead of an
in-memory `Map`.

## Google Cloud setup

1. **Enable the API.** In Google Cloud Console, open _APIs & Services_, search
   for _Google Chat API_, and enable it for the project.
2. **Configure the Chat app.** In _Google Chat API > Configuration_, set the app
   name, avatar, description, and functionality (receive 1:1 messages and/or
   join spaces and group conversations). Add the bot to the test spaces.
3. **Point the app at your endpoint.** Under _Connection settings_, choose
   _HTTP endpoint URL_ and enter a public HTTPS URL (use Cloudflare Tunnel,
   ngrok, or your deployed service while developing). Use the same audience
   value when verifying inbound requests.
4. **Create credentials for outbound calls.** The Chat API needs an OAuth 2.0
   access token:
   - **App auth (`chat.bot`)** is the usual choice for a Chat app. Create a
     service account, download a JSON key or use workload identity, and mint a
     token with the `https://www.googleapis.com/auth/chat.bot` scope.
   - **User auth (`chat.messages`)** works for a user-driven integration.
     Token refresh is deliberately left outside this package; pass the current
     access token as a `Redacted` value.
5. **Expose the token to the process.** For local development:

   ```sh
   export GOOGLE_CHAT_ACCESS_TOKEN="$(gcloud auth print-access-token)"
   ```

   In production, load it from your secret store and rebuild the transport layer
   whenever the token rotates.

6. **Verify inbound requests.** Google sends an `Authorization: Bearer <JWT>`
   header. Verify the signature, issuer, audience, and expiry before routing a
   `CARD_CLICKED` event, then answer the HTTP request promptly.

## Cards v2 vocabulary

The vocabulary mirrors the Cards v2 widgets Arona can render:

| Component        | Cards v2 widget   | Notes                                               |
| ---------------- | ----------------- | --------------------------------------------------- |
| `Card`           | `cardsV2[].card`  | Optional header via `title`, `subtitle`, `imageUrl` |
| `Section`        | `card.sections[]` | Optional header and collapsible behaviour           |
| `Text`           | `textParagraph`   | Plain text paragraph                                |
| `DecoratedText`  | `decoratedText`   | Top/bottom label and leading icon                   |
| `Image`          | `image`           | `url` and optional `altText`                        |
| `Actions`        | `buttonList`      | Groups `Button` children                            |
| `Button`         | `button`          | Card action or `openLink`                           |
| `SelectionInput` | `selectionInput`  | Checkbox, radio, dropdown or multi-select           |
| `Divider`        | `divider`         | Horizontal rule                                     |

Composition is forgiving on purpose:

- Adjacent `Button` nodes become one `buttonList`.
- A button outside `Actions` is lifted into a list when the section is rendered.
- A nested section is flattened into its parent's widgets.
- Unknown nodes degrade to their supported children, or to a text paragraph when
  they only contain text. One unrecognized node does not fail the message.

A button with no text is still an error, because a blank Cards v2 button is not
representable.

## Typed card actions

Every interactive control carries one stable action id:

```ts
const actionId = node.customId ?? actionIdOf(node);
```

The wire shape uses a fixed function name so Google Chat's callback name never
changes:

```json
{
  "function": "arona_action",
  "parameters": [{ "key": "arona_action_id", "value": "ar1.session.0.a0" }]
}
```

Auto ids are assigned in document order. With an Arona session bound to the
host, ids include the session id and version (`ar1.<session>.<version>.<key>`),
so an action from an older render is rejected after the message advances.
Google Chat parameter values allow up to 1000 characters; the host reports a
commit error when an id exceeds that limit.

## Lifecycle

`renderMessage` is an alias of `mountMessage`. Use `mountMessage` when you need
the root handle:

```ts
const { message, root } = yield * mountMessage(ref, App, {});

yield * root.close; // idempotent
```

`mountMessageScoped` ties the root to the surrounding Scope. The first render
posts a message; later renders edit the same message through
`spaces.messages.patch` with `updateMask=cardsV2,text`. A `threadName` on the ref
posts a thread reply with `replyMessageOption=REPLY_MESSAGE_FALLBACK_TO_NEW_THREAD`;
pass `replyInThread: false` to opt out.

## Transport

The renderer depends on the `GoogleChatTransport` service, not a concrete client:

```ts
export interface GoogleChatTransportShape {
  readonly send: (
    request: GoogleChatSendRequest,
  ) => Effect.Effect<GoogleChatMessage, GoogleChatTransportError>;
  readonly update: (
    request: GoogleChatUpdateRequest,
  ) => Effect.Effect<GoogleChatMessage, GoogleChatTransportError>;
}
```

Provide it from context:

```ts
const layer = GoogleChatTransport.layerFrom(new FakeGoogleChatTransport());
```

`FakeGoogleChatTransport` records `sent` and `updated` requests and returns
deterministic names such as `spaces/S1/messages/msg-1`. It never reads
credentials or touches the network.

For production, `@arona/platform-google-chat/transport` exports
`GoogleChatHttpTransport.layer({ token })`, which requires `HttpClient` and
uses the Chat API with a bearer token. It does not refresh tokens or bundle a
Google SDK; both stay at the application boundary.

## Testing

```ts
import { GoogleChatTransport, mountMessage } from "@arona/platform-google-chat";
import {
  FakeGoogleChatTransport,
  actionIdOfButton,
  fakeAction,
  firstButton,
  messageRef,
} from "@arona/platform-google-chat/testing";

const transport = new FakeGoogleChatTransport();
const { root } =
  yield *
  mountMessage(messageRef(), App, {}).pipe(Effect.provideService(GoogleChatTransport, transport));

const actionId = actionIdOfButton(firstButton(transport.sent[0]?.message));
const { payload, acks } = fakeAction(actionId ?? "");
yield * root.interactionListener(payload);

expect(transport.updated[0]?.messageName).toBe(transport.sent[0]?.message.name);
expect(acks).toHaveLength(1);
```

Use the fake for render tests, action routing, stale-action checks, and
edit-in-place assertions. Use a custom `HttpClient` for the thin adapter's
request-shape tests.

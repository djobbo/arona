import { UiSchema } from "effect/ui";
import { Effect, Schema } from "effect";
import { describe, expect, it } from "@effect/vitest";
import { Actions, Card, Fact, FactSet, Image, Input, Submit, Text } from "../components";
import { mountMessage } from "./index";
import { TeamsTransport } from "../transport/transport";
import { FakeTeamsTransport, fakeConversationReference, fakeInvoke } from "../transport/testing";
import { actionIdsOf, cardOf } from "../testing/cards";
import * as Teams from "../vocabulary";

const CounterMessage = UiSchema.TaggedEnum({ Pressed: {} });

const Counter = Teams.component({
  name: "TeamsCounter",
  model: Schema.Struct({ count: Schema.Finite }),
  message: CounterMessage,
}).make({
  init: () => ({ count: 0 }),
  update: { Pressed: ($) => $.evolve({ count: (n) => n + 1 }) },
  view: (h, model) =>
    Card(h, {
      children: [
        Text(h, `Count: ${model.count}`),
        FactSet(h, {
          children: [Fact(h, { title: "State", children: ["live"] })],
        }),
        Image(h, { url: "https://example.com/logo.png", altText: "logo" }),
        Input(h, { id: "note", label: "Note" }),
        Actions(h, {
          children: [
            Submit(h, {
              onSubmit: CounterMessage.Pressed(),
              children: ["+1"],
            }),
          ],
        }),
      ],
    }),
});

const waitFor = (check: () => boolean) =>
  Effect.gen(function* () {
    for (let attempt = 0; attempt < 100; attempt++) {
      if (check()) return;
      yield* Effect.sleep("5 millis");
    }
    return yield* Effect.die(new Error("Timed out waiting for a Teams update"));
  });

describe("mountMessage", () => {
  it.effect("sends an Adaptive Card and edits it after an invoke", () =>
    Effect.gen(function* () {
      const transport = new FakeTeamsTransport();
      const { message, root } = yield* mountMessage(
        fakeConversationReference(),
        Counter,
        {},
      ).pipe(Effect.provideService(TeamsTransport, transport));

      expect(message.id).toBe("activity-1");
      expect(transport.sent).toHaveLength(1);
      const sentCard = cardOf(transport.sent[0]?.activity);
      expect(sentCard?.body?.[0]).toMatchObject({ type: "TextBlock", text: "Count: 0" });
      expect(sentCard?.body?.[1]).toMatchObject({
        type: "FactSet",
        facts: [{ title: "State", value: "live" }],
      });
      expect(sentCard?.body?.[3]).toMatchObject({ type: "Input.Text", id: "note" });

      const actionId = actionIdsOf(sentCard)[0];
      if (actionId === undefined) return yield* Effect.die("missing action id");

      const { payload, acks } = fakeInvoke(actionId);
      yield* root.interactionListener(payload);
      yield* waitFor(() => transport.updated.length === 1);

      expect(acks).toEqual([actionId]);
      expect(transport.updated[0]?.activityId).toBe("activity-1");
      expect(cardOf(transport.updated[0]?.activity)?.body?.[0]).toMatchObject({
        type: "TextBlock",
        text: "Count: 1",
      });

      yield* root.close;
    }),
  );

  it.effect("requires a TeamsTransport service", () =>
    Effect.gen(function* () {
      const error = yield* Effect.flip(mountMessage(fakeConversationReference(), Counter, {}));
      expect(String(error)).toMatch(/TeamsTransport/);
    }),
  );
});

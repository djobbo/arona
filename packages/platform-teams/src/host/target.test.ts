import { Effect } from "effect";
import { describe, expect, it } from "@effect/vitest";
import { makeTeamsMessageTarget } from "./target";
import type { TeamsCardSnapshot } from "../types";
import { FakeTeamsTransport, fakeConversationReference } from "../transport/testing";
import { cardOf } from "../testing/cards";

const snapshot = (text: string): TeamsCardSnapshot => ({
  cardId: text,
  card: {
    type: "AdaptiveCard",
    version: "1.5",
    $schema: "http://adaptivecards.io/schemas/adaptive-card.json",
    body: [{ type: "TextBlock", id: "body", text, wrap: true }],
  },
});

describe("makeTeamsMessageTarget", () => {
  it.effect("sends once and edits the same activity in place", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const transport = new FakeTeamsTransport();
        const target = makeTeamsMessageTarget(transport, fakeConversationReference());
        yield* Effect.forkScoped(target.run);

        target.queue(snapshot("one"));
        const message = yield* target.ready;

        expect(message.id).toBe("activity-1");
        expect(transport.sent).toHaveLength(1);
        expect(cardOf(transport.sent[0]?.activity)?.body?.[0]).toMatchObject({ text: "one" });

        target.queue(snapshot("two"));
        yield* target.whenIdle;

        expect(transport.updated).toHaveLength(1);
        expect(transport.updated[0]?.activityId).toBe("activity-1");
        expect(cardOf(transport.updated[0]?.activity)?.body?.[0]).toMatchObject({ text: "two" });
      }),
    ),
  );
});

import { SlackWebClient, mountMessage } from "@arona/platform-slack";
import { FakeSlackClient, fakeAction, messageRef } from "@arona/platform-slack/testing";
import { Duration, Effect } from "effect";
import { describe, expect, it } from "@effect/vitest";
import { App } from "./app";

const waitFor = (check: () => boolean): Effect.Effect<void> =>
  Effect.gen(function* () {
    for (let attempt = 0; attempt < 100; attempt++) {
      if (check()) return;
      yield* Effect.sleep(Duration.millis(5));
    }
    return yield* Effect.die("Timed out waiting for a Slack update");
  });

const sectionText = (block: unknown) => (block as { text?: { text?: string } }).text?.text;

interface ActionElement {
  readonly action_id: string;
  readonly disabled?: boolean;
}

const actionElements = (block: unknown): ReadonlyArray<ActionElement> =>
  (block as { elements?: ReadonlyArray<ActionElement> }).elements ?? [];

const actionIds = (block: unknown) => actionElements(block).map((element) => element.action_id);

describe("slack example", () => {
  it.live("posts a counter and updates it on button clicks", () => {
    const client = new FakeSlackClient();
    return Effect.gen(function* () {
      const { root } = yield* mountMessage(messageRef(), App, {}).pipe(
        Effect.provideService(SlackWebClient, client),
      );

      expect(client.sent).toHaveLength(1);
      expect(sectionText(client.sent[0]?.blocks[0])).toContain("Count: *0*");
      expect(actionElements(client.sent[0]?.blocks[2])[1]?.disabled).toBe(true);

      const [increment, reset] = actionIds(client.sent[0]?.blocks[2]);
      expect(increment).toBeDefined();
      expect(reset).toBeDefined();

      const clicked = fakeAction(increment as string);
      yield* root.interactionListener(clicked.payload);
      yield* waitFor(() => client.updated.length === 1);

      expect(clicked.acks).toHaveLength(1);
      expect(sectionText(client.updated[0]?.blocks[0])).toContain("Count: *1*");
      expect(actionElements(client.updated[0]?.blocks[2])[1]?.disabled).toBeUndefined();

      yield* root.close;
    });
  });
});

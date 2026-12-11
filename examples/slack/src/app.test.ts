import { SlackWebClient, mountMessage } from "@arona/platform-slack";
import type { SlackBlock, SlackModalView } from "@arona/platform-slack";
import {
  FakeSlackClient,
  fakeAction,
  fakeViewSubmission,
  messageRef,
} from "@arona/platform-slack/testing";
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

const withClient = <A, E, R>(effect: Effect.Effect<A, E, R>, client: FakeSlackClient) =>
  effect.pipe(Effect.provideService(SlackWebClient, client));

const sectionText = (block: SlackBlock | undefined): string | undefined =>
  block?.type === "section" ? block.text?.text : undefined;

const actionIds = (block: SlackBlock | undefined): ReadonlyArray<string> => {
  if (block?.type !== "actions") return [];
  return block.elements.flatMap((element) => {
    const actionId = element.action_id;
    return typeof actionId === "string" ? [actionId] : [];
  });
};

const disabledOf = (block: SlackBlock | undefined, index: number): boolean | undefined => {
  if (block?.type !== "actions") return undefined;
  const element = block.elements[index];
  return element !== undefined && "disabled" in element
    ? typeof element.disabled === "boolean"
      ? element.disabled
      : undefined
    : undefined;
};

const callbackIdOf = (view: SlackModalView | undefined): string =>
  view?.callback_id ?? "";

describe("slack example", () => {
  it.live("posts a counter and updates it on button clicks", () =>
    Effect.gen(function* () {
      const client = new FakeSlackClient();
      const { root } = yield* withClient(mountMessage(messageRef(), App, {}), client);

      expect(client.sent).toHaveLength(1);
      expect(client.sent[0]?.blocks[0]).toMatchObject({ type: "header" });
      expect(sectionText(client.sent[0]?.blocks[1])).toContain("Count: *0*");
      expect(client.sent[0]?.blocks[2]).toMatchObject({ type: "context" });
      expect(disabledOf(client.sent[0]?.blocks[4], 2)).toBe(true);

      const [increment, custom, reset] = actionIds(client.sent[0]?.blocks[4]);
      expect(increment).toBeDefined();
      expect(custom).toBeDefined();
      expect(reset).toBeDefined();

      const clicked = fakeAction(increment ?? "");
      yield* root.interactionListener(clicked.payload);
      yield* waitFor(() => client.updated.length === 1);

      expect(clicked.acks).toHaveLength(1);
      expect(sectionText(client.updated[0]?.blocks[1])).toContain("Count: *1*");
      expect(disabledOf(client.updated[0]?.blocks[4], 2)).toBeUndefined();

      yield* root.close;
    }),
  );

  it.live("opens the custom count modal and applies the submitted value", () =>
    Effect.gen(function* () {
      const client = new FakeSlackClient();
      const { root } = yield* withClient(mountMessage(messageRef(), App, {}), client);

      const custom = actionIds(client.sent[0]?.blocks[4])[1] ?? "";
      yield* root.interactionListener(fakeAction(custom).payload);
      yield* waitFor(() => client.opened.length === 1);

      const view = client.opened[0]?.view;
      expect(view).toMatchObject({
        type: "modal",
        title: { text: "Set the count" },
        blocks: [{ type: "input", label: { text: "Count" } }],
      });

      const callbackId = callbackIdOf(view);
      yield* root.interactionListener(
        fakeViewSubmission(callbackId, {
          input: { count: { type: "plain_text_input", value: "42" } },
        }).payload,
      );
      yield* waitFor(() => client.updated.length === 1);

      expect(sectionText(client.updated[0]?.blocks[1])).toContain("Count: *42*");

      yield* root.close;
    }),
  );
});

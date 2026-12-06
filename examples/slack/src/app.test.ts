import { SlackWebClient, mountMessage } from "@arona/platform-slack";
import {
  FakeSlackClient,
  fakeAction,
  fakeViewSubmission,
  messageRef,
} from "@arona/platform-slack/testing";
import { Effect } from "effect";
import { describe, expect, it } from "vite-plus/test";
import { App } from "./app";

const waitFor = async (check: () => boolean) => {
  for (let attempt = 0; attempt < 100; attempt++) {
    if (check()) return;
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
  throw new Error("Timed out waiting for a Slack update");
};

const sectionText = (block: unknown) => (block as { text?: { text?: string } }).text?.text;

interface ActionElement {
  readonly action_id: string;
  readonly disabled?: boolean;
}

const actionElements = (block: unknown): ReadonlyArray<ActionElement> =>
  (block as { elements?: ReadonlyArray<ActionElement> }).elements ?? [];

const actionIds = (block: unknown) => actionElements(block).map((element) => element.action_id);

describe("slack example", () => {
  it("posts a counter and updates it on button clicks", async () => {
    const client = new FakeSlackClient();
    const { root } = await Effect.runPromise(
      mountMessage(messageRef(), App, {}).pipe(Effect.provideService(SlackWebClient, client)),
    );

    expect(client.sent).toHaveLength(1);
    expect(client.sent[0]?.blocks[0]).toMatchObject({ type: "header" });
    expect(sectionText(client.sent[0]?.blocks[1])).toContain("Count: *0*");
    expect(client.sent[0]?.blocks[2]).toMatchObject({ type: "context" });
    expect(actionElements(client.sent[0]?.blocks[4])[2]?.disabled).toBe(true);

    const [increment, custom, reset] = actionIds(client.sent[0]?.blocks[4]);
    expect(increment).toBeDefined();
    expect(custom).toBeDefined();
    expect(reset).toBeDefined();

    const clicked = fakeAction(increment as string);
    await Effect.runPromise(root.interactionListener(clicked.payload));
    await waitFor(() => client.updated.length === 1);

    expect(clicked.acks).toHaveLength(1);
    expect(sectionText(client.updated[0]?.blocks[1])).toContain("Count: *1*");
    expect(actionElements(client.updated[0]?.blocks[4])[2]?.disabled).toBeUndefined();

    await Effect.runPromise(root.close);
  });

  it("opens the custom count modal and applies the submitted value", async () => {
    const client = new FakeSlackClient();
    const { root } = await Effect.runPromise(
      mountMessage(messageRef(), App, {}).pipe(Effect.provideService(SlackWebClient, client)),
    );

    const custom = actionIds(client.sent[0]?.blocks[4])[1] as string;
    await Effect.runPromise(root.interactionListener(fakeAction(custom).payload));
    await waitFor(() => client.opened.length === 1);

    const view = client.opened[0]?.view;
    expect(view).toMatchObject({
      type: "modal",
      title: { text: "Set the count" },
      blocks: [{ type: "input", label: { text: "Count" } }],
    });

    const callbackId = view?.callback_id as string;
    await Effect.runPromise(
      root.interactionListener(
        fakeViewSubmission(callbackId, {
          input: { count: { type: "plain_text_input", value: "42" } },
        }).payload,
      ),
    );
    await waitFor(() => client.updated.length === 1);

    expect(sectionText(client.updated[0]?.blocks[1])).toContain("Count: *42*");

    await Effect.runPromise(root.close);
  });
});

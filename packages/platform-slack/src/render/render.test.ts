import { Controllables, type Controllable } from "@arona/core";
import { UiSchema } from "effect/ui";
import { Effect, Schema } from "effect";
import { describe, expect, it } from "vite-plus/test";
import { Actions, Blocks, Button, Divider, Markdown, Section, Text } from "../components";
import { mountMessage, mountMessageScoped } from "./index";
import type { SlackMessageRoot } from "../host/root";
import { FakeSlackClient, fakeAction, messageRef } from "../testing";
import { SlackWebClient } from "../client";
import * as Slack from "../vocabulary";

const CounterMessage = UiSchema.TaggedEnum({ ClickedIncrement: {} });

const Counter = Slack.component({
  name: "SlackCounter",
  model: Schema.Struct({ count: Schema.Finite }),
  message: CounterMessage,
}).make({
  init: () => ({ count: 0 }),
  update: {
    ClickedIncrement: ($) => $.evolve({ count: (n) => n + 1 }),
  },
  view: (h, model) =>
    Blocks(h, {
      children: [
        Section(h, {
          children: [Text(h, `Count: ${model.count}`)],
        }),
        Actions(h, {
          children: [
            Button(h, {
              onClick: CounterMessage.ClickedIncrement(),
              children: ["+"],
            }),
          ],
        }),
        Divider(h),
      ],
    }),
});

const waitFor = (check: () => boolean) =>
  Effect.gen(function* () {
    for (let attempt = 0; attempt < 100; attempt++) {
      if (check()) return;
      yield* Effect.sleep("5 millis");
    }
    return yield* Effect.die(new Error("Timed out waiting for a Slack update"));
  });

const withClient = <A, E, R>(effect: Effect.Effect<A, E, R>, client: FakeSlackClient) =>
  effect.pipe(Effect.provideService(SlackWebClient, client));

describe("mountMessage", () => {
  it("reads the SlackWebClient service from context", () =>
    Effect.runPromise(
      Effect.gen(function* () {
        const client = new FakeSlackClient();
        const { message } = yield* mountMessage(messageRef(), Counter, {}).pipe(
          Effect.provideService(SlackWebClient, client),
        );

        expect(message.ts).toBe("ts-1");
        expect(client.sent).toHaveLength(1);
      }),
    ));

  it("posts Block Kit blocks and updates the message on interaction", () =>
    Effect.runPromise(
      Effect.gen(function* () {
        const client = new FakeSlackClient();
        const { message, root } = yield* withClient(
          mountMessage(messageRef(), Counter, {}),
          client,
        );

        expect(message.channel).toBe("C123");
        expect(message.ts).toBe("ts-1");
        expect(client.sent).toHaveLength(1);
        expect(client.sent[0]?.thread_ts).toBe("111.222");
        expect(client.sent[0]?.blocks[0]).toMatchObject({
          type: "section",
          text: { type: "plain_text", text: "Count: 0" },
        });
        expect(client.sent[0]?.blocks[2]).toEqual({
          type: "divider",
          block_id: expect.any(String),
        });

        const actions = client.sent[0]?.blocks[1] as {
          elements: Array<{ action_id: string }>;
        };
        const actionId = actions.elements[0]?.action_id;
        expect(actionId).toBeDefined();

        const { payload, acks } = fakeAction(actionId as string);
        yield* root.interactionListener(payload);
        yield* waitFor(() => client.updated.length === 1);

        expect(acks).toHaveLength(1);
        expect(client.updated[0]?.blocks[0]).toMatchObject({
          type: "section",
          text: { type: "plain_text", text: "Count: 1" },
        });

        yield* root.close;
      }),
    ));

  it("renders markdown sections", () =>
    Effect.runPromise(
      Effect.gen(function* () {
        const App = Slack.component({
          name: "MarkdownApp",
          model: Schema.Struct({}),
          message: Schema.Never,
        }).make({
          init: () => ({}),
          update: ($) => $.model,
          view: (h) =>
            Blocks(h, {
              children: [Section(h, { children: [Markdown(h, "*hello*")] })],
            }),
        });

        const client = new FakeSlackClient();
        yield* withClient(mountMessage(messageRef(), App, {}), client);

        expect(client.sent[0]?.blocks[0]).toEqual({
          type: "section",
          block_id: expect.any(String),
          text: { type: "mrkdwn", text: "*hello*" },
        });
      }),
    ));

  it("can post outside a thread", () =>
    Effect.runPromise(
      Effect.gen(function* () {
        const client = new FakeSlackClient();
        yield* withClient(
          mountMessage(messageRef(), Counter, {}, { replyInThread: false }),
          client,
        );

        expect(client.sent[0]?.thread_ts).toBeUndefined();
      }),
    ));

  it("closes a scoped message when its Scope ends", () =>
    Effect.runPromise(
      Effect.gen(function* () {
        const client = new FakeSlackClient();
        let handle: SlackMessageRoot | undefined;

        yield* Effect.scoped(
          Effect.gen(function* () {
            const { root } = yield* withClient(
              mountMessageScoped(messageRef(), Counter, {}),
              client,
            );
            handle = root;
            expect(root.closed).toBe(false);
          }),
        );

        expect(handle?.closed).toBe(true);
      }),
    ));

  it("paints a historical state by updating the message", () =>
    Effect.runPromise(
      Effect.gen(function* () {
        const client = new FakeSlackClient();
        let control: Controllable | undefined;
        yield* withClient(
          mountMessage(messageRef(), Counter, {}).pipe(
            Effect.provideService(Controllables, {
              enabled: true,
              register: (root) => {
                control = root;
                return () => {};
              },
            }),
          ),
          client,
        );

        const paint = control?.paint;
        expect(paint).toBeDefined();
        if (paint === undefined) return yield* Effect.die("missing control paint");
        yield* paint(() => ({ model: { count: 7 } }));

        const blocks = client.updated.at(-1)?.blocks ?? [];
        expect(blocks[0]).toMatchObject({
          type: "section",
          text: { type: "plain_text", text: "Count: 7" },
        });
        expect(blocks[1]).toMatchObject({ elements: [{ disabled: true }] });
      }),
    ));

  it("closes explicitly and idempotently", () =>
    Effect.runPromise(
      Effect.gen(function* () {
        const client = new FakeSlackClient();
        const { root } = yield* withClient(mountMessage(messageRef(), Counter, {}), client);

        expect(root.closed).toBe(false);
        yield* root.close;
        yield* root.close;
        expect(root.closed).toBe(true);
      }),
    ));

  it("requires a Slack client", () =>
    Effect.runPromise(
      Effect.gen(function* () {
        const error = yield* Effect.flip(mountMessage(messageRef(), Counter, {}));
        expect(String(error)).toMatch(/SlackWebClient/);
      }),
    ));
});

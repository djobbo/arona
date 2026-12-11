import { UiSchema } from "effect/ui";
import { Effect, Schema } from "effect";
import { describe, expect, it } from "@effect/vitest";
import {
  ActionRow,
  Button,
  Container,
  Text,
  component as discordComponent,
} from "@arona/platform-discord";
import {
  Actions,
  Blocks,
  Button as SlackButton,
  Input as SlackInput,
  Modal as SlackModal,
  Section,
  Text as SlackText,
  TextInput as SlackTextInput,
  component as slackComponent,
} from "@arona/platform-slack";
import { fakeViewSubmission } from "@arona/platform-slack/testing";
import { mountDiscord, type DiscordHarness } from "./discord";
import { mountSlack, type SlackHarness } from "./slack";
import { expectEditCount, expectSendCount, expectText, settle } from "./harness";
import { replayTimeline, expectTimelineMatch } from "./replay";

const CounterMessage = UiSchema.TaggedEnum({ ClickedIncrement: {} });

const DiscordCounter = discordComponent({
  name: "DiscordCounter",
  model: Schema.Struct({ count: Schema.Finite }),
  message: CounterMessage,
}).make({
  init: () => ({ count: 0 }),
  update: { ClickedIncrement: ($) => $.evolve({ count: (n) => n + 1 }) },
  view: (h, model) =>
    Container(h, {
      children: [
        Text(h, `Count: ${model.count}`),
        ActionRow(h, {
          children: [
            Button(h, {
              style: "Primary",
              onClick: CounterMessage.ClickedIncrement(),
              children: ["+"],
            }),
          ],
        }),
      ],
    }),
});

const SlackCounter = slackComponent({
  name: "SlackCounter",
  model: Schema.Struct({ count: Schema.Finite }),
  message: CounterMessage,
}).make({
  init: () => ({ count: 0 }),
  update: { ClickedIncrement: ($) => $.evolve({ count: (n) => n + 1 }) },
  view: (h, model) =>
    Blocks(h, {
      children: [
        Section(h, { children: [SlackText(h, `Count: ${model.count}`)] }),
        Actions(h, {
          children: [
            SlackButton(h, {
              onClick: CounterMessage.ClickedIncrement(),
              children: ["+"],
            }),
          ],
        }),
      ],
    }),
});

const ProfileMessage = UiSchema.TaggedEnum({
  Opened: {},
  Saved: { name: Schema.String },
});

const SlackProfile = slackComponent({
  name: "SlackProfile",
  model: Schema.Struct({ open: Schema.Boolean, name: Schema.String }),
  message: ProfileMessage,
}).make({
  init: () => ({ open: false, name: "" }),
  update: {
    Opened: ($) => $.evolve({ open: true, name: "Ada" }),
    Saved: ($, message) => $.evolve({ open: false, name: message.name }),
  },
  view: (h, model) =>
    Blocks(h, {
      children: [
        Section(h, { children: [SlackText(h, `Hello ${model.name || "there"}`)] }),
        Actions(h, {
          children: [
            SlackButton(h, {
              actionId: "open-profile",
              onClick: ProfileMessage.Opened(),
              children: ["Edit profile"],
            }),
          ],
        }),
        ...(model.open
          ? [
              SlackModal(h, {
                title: "Edit profile",
                submit: "Save",
                onSubmit: (submitted) =>
                  ProfileMessage.Saved({
                    name: submitted.values["name"]?.value ?? "",
                  }),
                children: [
                  SlackInput(h, {
                    label: "Your name",
                    children: [SlackTextInput(h, { actionId: "name" })],
                  }),
                ],
              }),
            ]
          : []),
      ],
    }),
});

const withDiscord = <A, E>(effect: (harness: DiscordHarness) => Effect.Effect<A, E>) =>
  Effect.gen(function* () {
    const harness = yield* mountDiscord(DiscordCounter, {}, { prefix: "test" });
    return yield* effect(harness).pipe(Effect.ensuring(harness.close));
  });

const withSlack = <A, E>(effect: (harness: SlackHarness) => Effect.Effect<A, E>) =>
  Effect.gen(function* () {
    const harness = yield* mountSlack(
      { channel: "C123", ts: "111.222" },
      SlackCounter,
      {},
      { prefix: "test" },
    );
    return yield* effect(harness).pipe(Effect.ensuring(harness.close));
  });

const withSlackProfile = <A, E>(effect: (harness: SlackHarness) => Effect.Effect<A, E>) =>
  Effect.gen(function* () {
    const harness = yield* mountSlack(
      { channel: "C123", ts: "111.222" },
      SlackProfile,
      {},
      { prefix: "test" },
    );
    return yield* effect(harness).pipe(Effect.ensuring(harness.close));
  });

describe("Discord harness", () => {
  it.effect("mounts, asserts the send, and edits after a click", () =>
    withDiscord((harness) =>
      Effect.gen(function* () {
        yield* expectSendCount(harness, 1);
        yield* expectEditCount(harness, 0);
        yield* expectText(harness, "Count: 0");
        yield* harness.click();
        yield* expectText(harness, "Count: 1");
        yield* expectEditCount(harness, 1);
        expect(yield* harness.acknowledged).toBe(true);
      }),
    ),
  );

  it.effect("records and deterministically replays a session", () =>
    withDiscord((first) =>
      Effect.gen(function* () {
        yield* first.click();
        const recorded = yield* first.timeline;

        const second = yield* mountDiscord(DiscordCounter, {}, { prefix: "test" });
        const report = yield* replayTimeline(recorded, {
          dispatch: second.dispatch,
          advance: second.advance,
        });
        expect(report.interactions).toBe(1);
        yield* expectTimelineMatch(recorded, yield* second.timeline);
        yield* second.close;
      }),
    ),
  );
});

describe("Slack harness", () => {
  it.effect("mounts, asserts the post, and updates after a click", () =>
    withSlack((harness) =>
      Effect.gen(function* () {
        yield* expectSendCount(harness, 1);
        yield* expectText(harness, "Count: 0\n+");
        yield* harness.click();
        yield* expectText(harness, "Count: 1\n+");
        yield* expectEditCount(harness, 1);
        expect(yield* harness.acknowledged).toBe(true);
      }),
    ),
  );

  it.effect("opens a modal and applies its submitted values", () =>
    withSlackProfile((harness) =>
      Effect.gen(function* () {
        yield* harness.click("open-profile");
        const opened = yield* harness.opened;
        expect(opened).toHaveLength(1);
        expect(opened[0]?.trigger_id).toBe("trigger-1");
        const view = opened[0]?.view;
        expect(view?.["title"]).toMatchObject({ text: "Edit profile" });

        const callbackId = view?.["callback_id"];
        expect(typeof callbackId).toBe("string");
        if (typeof callbackId !== "string") return;

        yield* harness.root.interactionListener(
          fakeViewSubmission(callbackId, {
            input: { name: { type: "plain_text_input", value: "Grace" } },
          }).payload,
        );
        yield* settle(128);
        yield* expectText(harness, "Hello Grace\nEdit profile");
        yield* expectEditCount(harness, 2);
      }),
    ),
  );

  it.effect("records and deterministically replays a session", () =>
    withSlack((first) =>
      Effect.gen(function* () {
        yield* first.click();
        const recorded = yield* first.timeline;

        const second = yield* mountSlack(
          { channel: "C123", ts: "111.222" },
          SlackCounter,
          {},
          { prefix: "test" },
        );
        const report = yield* replayTimeline(recorded, {
          dispatch: second.dispatch,
          advance: second.advance,
        });
        expect(report.interactions).toBe(1);
        yield* expectTimelineMatch(recorded, yield* second.timeline);
        yield* second.close;
      }),
    ),
  );
});

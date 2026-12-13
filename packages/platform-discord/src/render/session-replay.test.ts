import { MemoryStore, MessageSessionStore, type MessageSessionStoreShape } from "@arona/core";
import { UiSchema } from "effect/ui";
import { Effect, Option, Schema } from "effect";
import { describe, expect, it } from "@effect/vitest";
import { ActionRow, Button, Container, Text } from "../components";
import { mountSessionMessage } from "./index";
import { asDiscordInteraction, FakeChannel, findButtonCustomId, findComponent } from "../testing";
import * as Discord from "../vocabulary";

const Clicked = UiSchema.TaggedEnum({ Clicked: {} });

const Counter = Discord.component({
  name: "ReplayCounter",
  model: Schema.Struct({ count: Schema.Finite }),
  message: Clicked,
}).make({
  init: () => ({ count: 0 }),
  update: { Clicked: ($) => $.evolve({ count: (count) => count + 1 }) },
  view: (h, model) =>
    Container(h, {
      children: [
        Text(h, `# Step: ${model.count}`),
        ActionRow(h, {
          children: [Button(h, { style: "Primary", onClick: Clicked.Clicked(), children: ["+"] })],
        }),
      ],
    }),
});

const memoryStore = (): Effect.Effect<MessageSessionStoreShape> =>
  MessageSessionStore.pipe(Effect.provide(MemoryStore.layer()));

const textOf = (payload: unknown): string | undefined => {
  const content = findComponent(payload, (component) => component.type === 10)?.content;
  return typeof content === "string" ? content : undefined;
};

const recordOf = (store: MessageSessionStoreShape, id: string) =>
  store
    .get(id)
    .pipe(
      Effect.flatMap((found) =>
        Option.isSome(found) ? Effect.succeed(found.value) : Effect.die(`Missing session ${id}`),
      ),
    );

const interactionWithId = (customId: string, id: string) => {
  const interaction = {
    id,
    customId,
    replied: false,
    deferred: false,
    message: { id: "message", channelId: "channel" },
    isChatInputCommand: () => false,
    isButton: () => true,
    isAnySelectMenu: () => false,
    isModalSubmit: () => false,
    isAutocomplete: () => false,
    isRepliable: () => true,
    reply: () => Effect.undefined,
    deferUpdate: Effect.sync(() => {
      interaction.deferred = true;
    }),
  };
  return asDiscordInteraction(interaction);
};

describe("session interaction replay", () => {
  it.effect("runs a repeated interaction id once and remembers the id", () =>
    Effect.gen(function* () {
      const store = yield* memoryStore();
      const channel = new FakeChannel();
      const { root, session } = yield* mountSessionMessage(
        channel.asRef(),
        Counter,
        {},
        { componentKey: "ReplayCounter", sessionProps: {} },
      ).pipe(Effect.provideService(MessageSessionStore, store));

      const customId = findButtonCustomId(channel.sent[0]);
      const first = interactionWithId(customId, "interaction-1");
      yield* root.interactionListener(first);

      expect(channel.edits).toHaveLength(1);
      expect(textOf(channel.edits[0])).toBe("# Step: 1");
      expect((yield* recordOf(store, session.id)).lastInteractionId).toBe("interaction-1");

      // Discord may deliver the same signed interaction again, and a captured
      // request can be replayed while the interaction token is still valid.
      const replay = interactionWithId(customId, "interaction-1");
      yield* root.interactionListener(replay);

      expect(channel.edits).toHaveLength(1);
      expect(replay.deferred).toBe(true);
      const stored = yield* recordOf(store, session.id);
      expect(stored.version).toBe(1);
      expect(stored.lastInteractionId).toBe("interaction-1");

      yield* root.close;
    }),
  );

  it.effect("still runs a different interaction id on the same node", () =>
    Effect.gen(function* () {
      const store = yield* memoryStore();
      const channel = new FakeChannel();
      const { root } = yield* mountSessionMessage(
        channel.asRef(),
        Counter,
        {},
        { componentKey: "ReplayCounter", sessionProps: {} },
      ).pipe(Effect.provideService(MessageSessionStore, store));

      const firstId = findButtonCustomId(channel.sent[0]);
      yield* root.interactionListener(interactionWithId(firstId, "interaction-1"));
      // The commit stamps the next version into the rendered button, so read
      // the id from the edit instead of reusing the pre-dispatch one.
      const secondId = findButtonCustomId(channel.edits.at(-1));
      yield* root.interactionListener(interactionWithId(secondId, "interaction-2"));

      expect(channel.edits).toHaveLength(2);
      expect(textOf(channel.edits.at(-1))).toBe("# Step: 2");

      yield* root.close;
    }),
  );
});

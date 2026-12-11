import { MemoryStore, MessageSessionStore } from "@arona/core";
import { UiSchema } from "effect/ui";
import { Effect, Option, Schema } from "effect";
import { describe, expect, it } from "@effect/vitest";
import { ActionRow, Button, Container, Text } from "../components";
import { RestOptions } from "../http";
import { asDiscordInteraction, FakeChannel, findButtonCustomId, findComponent } from "../testing";
import * as Discord from "../vocabulary";
import { makeDiscordClient } from "./core";
import { SlashCommand } from "../commands/slash-command";

const Clicked = UiSchema.TaggedEnum({ Clicked: {} });

const Counter = Discord.component({
  name: "SecurityCounter",
  props: Schema.Struct({}),
  model: Schema.Struct({ count: Schema.Finite }),
  message: Clicked,
}).make({
  init: () => ({ count: 0 }),
  update: { Clicked: ($) => $.evolve({ count: (count) => count + 1 }) },
  view: (h, model) =>
    Container(h, {
      children: [
        Text(h, `# Count: ${model.count}`),
        ActionRow(h, {
          children: [Button(h, { style: "Primary", onClick: Clicked.Clicked(), children: ["+"] })],
        }),
      ],
    }),
});

const command = SlashCommand.make("counter", {
  description: "Count",
  component: Counter,
});

const mountCommand = (client: ReturnType<typeof makeDiscordClient>, channel: FakeChannel) =>
  command.handler(
    asDiscordInteraction({
      commandName: "counter",
      isChatInputCommand: () => true,
      client,
      options: new RestOptions({ options: [] }),
      send: (payload: unknown) => channel.send(payload),
    }),
    client,
  );

const buttonInteraction = (
  client: ReturnType<typeof makeDiscordClient>,
  customId: string,
  messageId: string,
) => {
  const edits: unknown[] = [];
  const interaction = {
    id: `interaction-${messageId}`,
    customId,
    client,
    message: {
      id: messageId,
      channelId: "channel",
      edit: (payload: unknown) =>
        Effect.sync(() => {
          edits.push(payload);
          return interaction.message;
        }),
    },
    replied: false,
    deferred: false,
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
  return { interaction: asDiscordInteraction(interaction), edits };
};

const textOf = (payload: unknown): string | undefined => {
  const content = findComponent(payload, (component) => component.type === 10)?.content;
  return typeof content === "string" ? content : undefined;
};

const makeClient = (store: Parameters<typeof makeDiscordClient>[1]) =>
  makeDiscordClient({ commands: [command], build: Option.none() }, store);

describe("session interaction ownership", () => {
  it.effect("rejects a custom id replayed onto another message", () =>
    Effect.gen(function* () {
      const store = yield* MessageSessionStore.pipe(Effect.provide(MemoryStore.layer()));

      const first = makeClient(store);
      const channel = new FakeChannel();
      yield* mountCommand(first, channel);
      const customId = findButtonCustomId(channel.sent[0]);
      yield* first.closeRoots;

      const second = makeClient(store);
      const foreign = buttonInteraction(second, customId, "another-message");
      yield* second.handleInteraction(foreign.interaction);

      expect(foreign.edits).toHaveLength(0);
      expect(foreign.interaction.deferred).toBe(true);
      yield* second.closeRoots;
    }),
  );

  it.effect("routes a custom id from the mounted message", () =>
    Effect.gen(function* () {
      const store = yield* MessageSessionStore.pipe(Effect.provide(MemoryStore.layer()));

      const first = makeClient(store);
      const channel = new FakeChannel();
      yield* mountCommand(first, channel);
      const customId = findButtonCustomId(channel.sent[0]);
      yield* first.closeRoots;

      const second = makeClient(store);
      const own = buttonInteraction(second, customId, "message");
      yield* second.handleInteraction(own.interaction);

      expect(own.edits).toHaveLength(1);
      expect(textOf(own.edits[0])).toBe("# Count: 1");
      yield* second.closeRoots;
    }),
  );

  it.effect("acknowledges a duplicate delivery without re-running the handler", () =>
    Effect.gen(function* () {
      const store = yield* MessageSessionStore.pipe(Effect.provide(MemoryStore.layer()));

      const first = makeClient(store);
      const channel = new FakeChannel();
      yield* mountCommand(first, channel);
      const customId = findButtonCustomId(channel.sent[0]);
      yield* first.closeRoots;

      const second = makeClient(store);
      const own = buttonInteraction(second, customId, "message");
      yield* second.handleInteraction(own.interaction);
      expect(own.edits).toHaveLength(1);

      // Same interaction id: the client short-circuits before resuming a root.
      const replay = buttonInteraction(second, customId, "message");
      yield* second.handleInteraction(replay.interaction);
      expect(replay.edits).toHaveLength(0);
      expect(own.edits).toHaveLength(1);
      yield* second.closeRoots;
    }),
  );
});

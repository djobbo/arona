import { MemoryStore, MessageSessionStore, type MessageSessionStoreShape } from "@arona/core";
import { UiSchema } from "effect/ui";
import { Effect, Layer, Option, Schema } from "effect";
import { describe, expect, it } from "@effect/vitest";
import {
  ActionRow,
  Button,
  Canvas,
  Container,
  File,
  Gallery,
  Label,
  Modal,
  Text,
  TextInput,
} from "../components";
import type { AnyComponent } from "../client/core";
import { mountJsonMessage, mountJsonSessionMessage } from "../render/worker";
import {
  asDiscordInteraction,
  fakeButtonInteraction,
  FakeChannel,
  findButtonCustomId,
  findComponent,
} from "../testing";
import type { WorkerInteractionRef } from "../types";
import * as Discord from "../vocabulary";
import { type DiscordClientShape, makeDiscordClient, type MessageRootLike } from "../client/core";
import { SlashCommand } from "../commands/slash-command";
import { AronaClient, DiscordWorkerClient } from "./index";

const CounterMessage = UiSchema.TaggedEnum({ Clicked: {} });

const Counter = Discord.component({
  name: "WorkerCounter",
  model: Schema.Struct({ count: Schema.Finite }),
  message: CounterMessage,
}).make({
  init: () => ({ count: 0 }),
  update: { Clicked: ($) => $.evolve({ count: (count) => count + 1 }) },
  view: (h, model) =>
    Container(h, {
      children: [
        Text(h, `# Count: ${model.count}`),
        ActionRow(h, {
          children: [
            Button(h, {
              style: "Primary",
              onClick: CounterMessage.Clicked(),
              children: ["+"],
            }),
          ],
        }),
      ],
    }),
});

const textOf = (payload: unknown): string | undefined =>
  findComponent(payload, (component) => component.type === 10)?.content as string | undefined;

const memoryStore = (): Effect.Effect<MessageSessionStoreShape> =>
  MessageSessionStore.pipe(Effect.provide(MemoryStore.layer()));

const fakeMessage = (edits: unknown[]) => ({
  id: "message",
  channelId: "channel",
  edit: (payload: unknown) =>
    Effect.sync(() => {
      edits.push(payload);
      return fakeMessage(edits);
    }),
});

const fakeInteraction = (client: DiscordClientShape, customId: string, message?: unknown) => {
  const interaction = {
    customId,
    client,
    message,
    replied: false,
    deferred: false,
    isChatInputCommand: () => false,
    isButton: () => true,
    isAnySelectMenu: () => false,
    isModalSubmit: () => false,
    isAutocomplete: () => false,
    isRepliable: () => true,
    reply: () => Effect.undefined,
    showModal: () => Effect.void,
    deferUpdate: Effect.sync(() => {
      interaction.deferred = true;
    }),
  };
  return asDiscordInteraction(interaction);
};

describe("Worker profile", () => {
  it.effect("serializes Components V2 as plain JSON", () =>
    Effect.gen(function* () {
      const channel = new FakeChannel();
      const { root } = yield* mountJsonMessage(channel.asRef(), Counter, {});

      const payload = channel.sent[0] as { components: Array<Record<string, unknown>> };
      expect(payload.components[0]).toMatchObject({ type: 17 });
      expect(findComponent(payload, (component) => component.type === 10)?.content).toBe(
        "# Count: 0",
      );

      const customId = findButtonCustomId(payload);
      yield* root.interactionListener(fakeButtonInteraction(customId));
      expect(textOf(channel.edits[0])).toBe("# Count: 1");
      yield* root.close;
    }),
  );

  it.effect("builds modal JSON without builder objects", () =>
    Effect.gen(function* () {
      const FormMessage = UiSchema.TaggedEnum({ Open: {} });
      const Form = Discord.component({
        name: "WorkerForm",
        model: Schema.Struct({ open: Schema.Boolean }),
        message: FormMessage,
      }).make({
        init: () => ({ open: false }),
        update: { Open: ($) => $.evolve({ open: true }) },
        view: (h, model) =>
          Container(h, {
            children: [
              Text(h, "Form"),
              ActionRow(h, {
                children: [
                  Button(h, {
                    style: "Primary",
                    onClick: FormMessage.Open(),
                    children: ["Open"],
                  }),
                ],
              }),
              model.open
                ? Modal(h, {
                    title: "Edit",
                    children: [
                      Label(h, {
                        label: "Name",
                        children: [TextInput(h, { name: "name" })],
                      }),
                    ],
                  })
                : false,
            ],
          }),
      });

      const channel = new FakeChannel();
      const { root } = yield* mountJsonMessage(channel.asRef(), Form, {});
      const customId = findButtonCustomId(channel.sent[0]);

      let shown: unknown;
      const interaction = {
        customId,
        replied: false,
        deferred: false,
        isButton: () => true,
        isChatInputCommand: () => false,
        isAnySelectMenu: () => false,
        isModalSubmit: () => false,
        isRepliable: () => true,
        reply: () => Effect.undefined,
        deferUpdate: Effect.void,
        showModal: (modal: unknown) =>
          Effect.sync(() => {
            shown = modal;
          }),
      };

      yield* root.interactionListener(asDiscordInteraction(interaction));
      expect(shown).toBeDefined();
      expect(shown).toMatchObject({ title: "Edit" });
      yield* root.close;
    }),
  );

  it.effect("uses pre-rendered Canvas and File URLs", () =>
    Effect.gen(function* () {
      const App = Discord.component({
        name: "WorkerMedia",
        model: Schema.Struct({}),
        message: Schema.Never,
      }).make({
        init: () => ({}),
        update: ($) => $.model,
        view: (h) =>
          Container(h, {
            children: [
              Gallery(h, {
                children: [Canvas(h, { url: "https://example.test/chart.png" })],
              }),
              File(h, { url: "https://example.test/report.pdf", spoiler: true }),
            ],
          }),
      });

      const channel = new FakeChannel();
      yield* mountJsonMessage(channel.asRef(), App, {});
      const payload = channel.sent[0] as {
        components: Array<{ type: number; items?: Array<{ media: { url: string } }> }>;
      };
      const gallery = findComponent(payload, (component) => component.type === 12);
      expect(gallery?.items).toEqual([{ media: { url: "https://example.test/chart.png" } }]);
      const file = findComponent(payload, (component) => component.type === 13);
      expect(file).toMatchObject({
        file: { url: "https://example.test/report.pdf" },
        spoiler: true,
      });
    }),
  );

  it.effect("resumes a session in the Worker client after a restart", () =>
    Effect.gen(function* () {
      const store = yield* memoryStore();
      const client = makeDiscordClient({ build: Option.some("test") }, store);
      client.registerComponent("WorkerCounter", Counter as AnyComponent);

      const channel = new FakeChannel();
      const first = yield* mountJsonSessionMessage(
        {
          send: (payload: unknown) => channel.send(payload),
          reply: (payload: unknown) => channel.send(payload),
          client,
        } satisfies WorkerInteractionRef,
        Counter,
        {},
        { componentKey: "WorkerCounter", sessionProps: {} },
      ).pipe(Effect.provideService(MessageSessionStore, store));
      const customId = findButtonCustomId(channel.sent[0]);
      yield* first.root.close;
      yield* client.closeRoots;

      const restarted = makeDiscordClient({ build: Option.some("test") }, store);
      restarted.registerComponent("WorkerCounter", Counter as AnyComponent);
      const edits: unknown[] = [];
      yield* restarted.handleInteraction(fakeInteraction(restarted, customId, fakeMessage(edits)));
      expect(textOf(edits[0])).toBe("# Count: 1");
    }),
  );

  it.effect("takes the session store from the context", () =>
    Effect.gen(function* () {
      const store = yield* memoryStore();
      const client = yield* Effect.service(DiscordWorkerClient).pipe(
        Effect.provide(
          DiscordWorkerClient.layer().pipe(
            Layer.provide(Layer.succeed(MessageSessionStore, store)),
          ),
        ),
      );

      expect(client.sessions).toBe(store);
    }),
  );

  it.effect("closes message roots when the layer scope ends", () =>
    Effect.gen(function* () {
      let closed = false;

      yield* Effect.gen(function* () {
        const client = yield* DiscordWorkerClient;
        const facade = yield* AronaClient;
        expect(facade).toBe(client);
        expect(client.mode).toBe("http");
        expect(client.capabilities.pushEvents).toBe(false);
        expect(client.capabilities.requestInteractions).toBe(true);
        client.addRoot({
          uuid: "root-scope",
          close: Effect.sync(() => {
            closed = true;
          }),
          interactionListener: () => Effect.void,
        } satisfies MessageRootLike);
      }).pipe(Effect.scoped, Effect.provide(DiscordWorkerClient.layerEphemeral()));

      expect(closed).toBe(true);
    }),
  );

  it.effect("mounts a component from a plain Worker command descriptor", () =>
    Effect.gen(function* () {
      const store = yield* memoryStore();
      const command = SlashCommand.make("counter", { description: "Count", component: Counter });
      const client = makeDiscordClient(
        {
          commands: [command],
          build: Option.none(),
        },
        store,
      );
      expect(client.commands[0]?.json).toMatchObject({ name: "counter" });

      const channel = new FakeChannel();
      const interaction = {
        commandName: "counter",
        client,
        options: { get: () => undefined },
        isChatInputCommand: () => true,
        isButton: () => false,
        isAnySelectMenu: () => false,
        isModalSubmit: () => false,
        isAutocomplete: () => false,
        isRepliable: () => true,
        send: (payload: unknown) => channel.send(payload),
        reply: (payload: unknown) => channel.send(payload),
        replied: false,
        deferred: false,
        deferUpdate: Effect.void,
      };

      yield* client.handleInteraction(asDiscordInteraction(interaction));
      expect(findComponent(channel.sent[0], (component) => component.type === 10)?.content).toBe(
        "# Count: 0",
      );

      const active = (yield* store.listActive({ limit: 10 })).sessions;
      expect(active[0]?.component).toBe("counter");

      const customId = findButtonCustomId(channel.sent[0]);
      const edits: unknown[] = [];
      yield* client.handleInteraction(fakeInteraction(client, customId, fakeMessage(edits)));
      expect(textOf(channel.edits[0])).toBe("# Count: 1");
    }),
  );
});

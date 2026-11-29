import { layerMemory, MessageSessionStore, type MessageSessionStoreShape } from "@arona/core";
import { UiSchema } from "@effect/ui";
import { Effect, Schema } from "effect";
import { describe, expect, it } from "vite-plus/test";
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
} from "./components";
import type { AnyComponent } from "./interactions";
import { mountJsonMessage, mountJsonSessionMessage } from "./render-worker";
import {
  asDiscordInteraction,
  fakeButtonInteraction,
  FakeChannel,
  findButtonCustomId,
  findComponent,
} from "./testing";
import type { WorkerInteractionRef } from "./types";
import * as Discord from "./vocabulary";
import { createWorkerCommand, DiscordWorkerClient } from "./worker";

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

const memoryStore = (): Promise<MessageSessionStoreShape> =>
  Effect.runPromise(MessageSessionStore.pipe(Effect.provide(layerMemory)));

const fakeMessage = (edits: unknown[]) => ({
  id: "message",
  channelId: "channel",
  edit: async (payload: unknown) => {
    edits.push(payload);
    return fakeMessage(edits);
  },
});

const fakeInteraction = (client: DiscordWorkerClient, customId: string, message?: unknown) => {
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
    reply: async () => undefined,
    showModal: async () => undefined,
    deferUpdate: async () => {
      interaction.deferred = true;
    },
  };
  return asDiscordInteraction(interaction);
};

describe("Worker profile", () => {
  it("serializes Components V2 as plain JSON", async () => {
    const channel = new FakeChannel();
    const { root } = await mountJsonMessage(channel.asRef(), Counter, {});

    const payload = channel.sent[0] as { components: Array<Record<string, unknown>> };
    expect(payload.components[0]).toMatchObject({ type: 17 });
    expect(findComponent(payload, (component) => component.type === 10)?.content).toBe(
      "# Count: 0",
    );

    const customId = findButtonCustomId(payload);
    await root.interactionListener(fakeButtonInteraction(customId));
    expect(textOf(channel.edits[0])).toBe("# Count: 1");
    await root.unmount();
  });

  it("builds modal JSON without discord.js builders", async () => {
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
    const { root } = await mountJsonMessage(channel.asRef(), Form, {});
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
      reply: async () => undefined,
      deferUpdate: async () => undefined,
      showModal: async (modal: unknown) => {
        shown = modal;
      },
    };

    await root.interactionListener(asDiscordInteraction(interaction));
    expect(shown).toBeDefined();
    expect(shown).toMatchObject({ title: "Edit" });
    await root.unmount();
  });

  it("uses pre-rendered Canvas and File URLs", async () => {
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
    await mountJsonMessage(channel.asRef(), App, {});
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
  });

  it("resumes a session in the Worker client after a restart", async () => {
    const store = await memoryStore();
    const client = new DiscordWorkerClient({ sessions: store, build: "test" }).registerComponent(
      "WorkerCounter",
      Counter as AnyComponent,
    );

    const channel = new FakeChannel();
    const first = await mountJsonSessionMessage(
      {
        send: (payload: unknown) => channel.send(payload),
        reply: (payload: unknown) => channel.send(payload),
        client,
      } satisfies WorkerInteractionRef,
      Counter,
      {},
      { store, componentKey: "WorkerCounter", sessionProps: {} },
    );
    const customId = findButtonCustomId(channel.sent[0]);
    await first.root.unmount();
    await client.releaseSessionRoots();

    const restarted = new DiscordWorkerClient({ sessions: store, build: "test" }).registerComponent(
      "WorkerCounter",
      Counter as AnyComponent,
    );
    const edits: unknown[] = [];
    await restarted.handleInteraction(fakeInteraction(restarted, customId, fakeMessage(edits)));
    expect(textOf(edits[0])).toBe("# Count: 1");
  });

  it("mounts a component from a plain Worker command descriptor", async () => {
    const store = await memoryStore();
    const client = new DiscordWorkerClient({ sessions: store });
    const command = createWorkerCommand("counter", {
      command: { name: "counter", description: "Count" },
      component: Counter,
      params: [],
    });
    client.addCommands([command]);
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
      deferUpdate: async () => undefined,
    };

    await client.handleInteraction(asDiscordInteraction(interaction));
    expect(findComponent(channel.sent[0], (component) => component.type === 10)?.content).toBe(
      "# Count: 0",
    );

    const active = await Effect.runPromise(store.listActive);
    expect(active[0]?.component).toBe("counter");
  });
});

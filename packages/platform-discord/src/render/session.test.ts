import {
  type Controllable,
  Controllables,
  MemoryStore,
  MessageSessionStore,
  type MessageSession,
  type MessageSessionStoreShape,
} from "@arona/core";
import { UiSchema } from "effect/ui";
import { Effect, Option, Schema } from "effect";
import { describe, expect, it } from "vite-plus/test";
import { ActionRow, Button, Container, Text } from "../components";
import { type DiscordClientShape, makeDiscordClient } from "../client/core";
import { mountSessionMessage } from "./index";
import {
  asDiscordInteraction,
  asDiscordMessage,
  FakeChannel,
  fakeButtonInteraction,
  findButtonCustomId,
  findComponent,
} from "../testing";
import type { AnyComponent } from "../client/core";
import * as Discord from "../vocabulary";

const CounterMessage = UiSchema.TaggedEnum({ ClickedIncrement: {} });

const Counter = Discord.component({
  name: "SessionCounter",
  model: Schema.Struct({ count: Schema.Finite }),
  message: CounterMessage,
}).make({
  init: () => ({ count: 0 }),
  update: { ClickedIncrement: ($) => $.evolve({ count: (n) => n + 1 }) },
  view: (h, model) =>
    Container(h, {
      children: [
        Text(h, `# Step: ${model.count}`),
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

const memoryStore = (): Promise<MessageSessionStoreShape> =>
  Effect.runPromise(MessageSessionStore.pipe(Effect.provide(MemoryStore.layer())));

const textOf = (payload: unknown): string | undefined =>
  findComponent(payload, (component) => component.type === 10)?.content as string | undefined;

const recordOf = async (store: MessageSessionStoreShape, id: string): Promise<MessageSession> => {
  const found = await Effect.runPromise(store.get(id));
  if (Option.isNone(found)) throw new Error(`Missing session ${id}`);
  return found.value;
};

const withStore = <A, E>(
  effect: Effect.Effect<A, E, MessageSessionStore>,
  store: MessageSessionStoreShape,
) => effect.pipe(Effect.provideService(MessageSessionStore, store));

const fakeMessage = (edits: unknown[]) => ({
  id: "message",
  channelId: "channel",
  edit: (payload: unknown) =>
    Effect.sync(() => {
      edits.push(payload);
      return fakeMessage(edits);
    }),
  reply: (payload: unknown) =>
    Effect.sync(() => {
      edits.push(payload);
      return fakeMessage(edits);
    }),
});

const fakeInteraction = (client: DiscordClientShape, customId: string, message: unknown) => {
  const interaction = {
    customId,
    replied: false,
    deferred: false,
    client,
    message,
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

describe("resumable messages", () => {
  it("persists state after mount and after each interaction", async () => {
    const store = await memoryStore();
    const channel = new FakeChannel();
    const { message, root, session } = await Effect.runPromise(
      withStore(
        mountSessionMessage(
          channel.asRef(),
          Counter,
          {},
          { componentKey: "SessionCounter", sessionProps: {} },
        ),
        store,
      ),
    );

    expect(message.id).toBe("message");
    const initial = await recordOf(store, session.id);
    expect(initial.version).toBe(0);
    expect(initial.status).toBe("active");
    expect(initial.message?.id).toBe("message");
    expect(initial.state).toBeDefined();

    const customId = findButtonCustomId(channel.sent[0]);
    expect(customId).toBe(`ar1.${session.id}.0.a0`);

    await Effect.runPromise(root.interactionListener(fakeButtonInteraction(customId)));
    expect(textOf(channel.edits[0])).toBe("# Step: 1");

    const updated = await recordOf(store, session.id);
    expect(updated.version).toBe(1);
    expect(updated.state).toBeDefined();

    await Effect.runPromise(root.close);
  });

  it("waits for a busy writer instead of dropping the press", async () => {
    const store = await memoryStore();
    const channel = new FakeChannel();
    const { root, session } = await Effect.runPromise(
      withStore(
        mountSessionMessage(
          channel.asRef(),
          Counter,
          {},
          { componentKey: "SessionCounter", sessionProps: {} },
        ),
        store,
      ),
    );

    const customId = findButtonCustomId(channel.sent[0]);
    // Another writer holds the lease for a short time; the interaction used to
    // be dropped immediately with "session is busy".
    await Effect.runPromise(store.acquire(session.id, "another-writer", 120));
    await Effect.runPromise(root.interactionListener(fakeButtonInteraction(customId)));

    expect(textOf(channel.edits.at(-1))).toBe("# Step: 1");
    const updated = await recordOf(store, session.id);
    expect(updated.version).toBe(1);

    await Effect.runPromise(root.close);
  });

  it("paints a historical state on a resumable message", async () => {
    const store = await memoryStore();
    const channel = new FakeChannel();
    let control: Controllable | undefined;
    const { root } = await Effect.runPromise(
      withStore(
        mountSessionMessage(
          channel.asRef(),
          Counter,
          {},
          { componentKey: "SessionCounter", sessionProps: {} },
        ).pipe(
          Effect.provideService(Controllables, {
            enabled: true,
            register: (registered) => {
              control = registered;
              return () => {};
            },
          }),
        ),
        store,
      ),
    );

    const paint = control?.paint;
    expect(paint).toBeDefined();
    if (paint === undefined) throw new Error("missing control paint");
    await Effect.runPromise(paint(() => ({ model: { count: 5 } })));

    const edited = channel.edits.at(-1);
    expect(textOf(edited)).toBe("# Step: 5");
    expect(findComponent(edited, (component) => component.type === 2)?.disabled).toBe(true);

    await Effect.runPromise(root.close);
  });

  it("reads the store from context when no store option is given", async () => {
    const result = await Effect.runPromise(
      Effect.gen(function* () {
        const store = yield* MessageSessionStore;
        const channel = new FakeChannel();
        const mounted = yield* mountSessionMessage(
          channel.asRef(),
          Counter,
          {},
          { componentKey: "SessionCounter", sessionProps: {} },
        );
        const record = yield* store.get(mounted.session.id);
        return { channel, record: Option.getOrUndefined(record) };
      }).pipe(Effect.provide(MemoryStore.layer())),
    );

    expect(result.record?.message?.id).toBe("message");
    expect(findButtonCustomId(result.channel.sent[0])).toBe(`ar1.${result.record?.id}.0.a0`);
  });

  it("resumes a message in a fresh mount and continues from its state", async () => {
    const store = await memoryStore();
    const channel = new FakeChannel();
    const first = await Effect.runPromise(
      withStore(
        mountSessionMessage(
          channel.asRef(),
          Counter,
          {},
          {
            componentKey: "SessionCounter",
            sessionProps: {},
          },
        ),
        store,
      ),
    );

    const firstId = findButtonCustomId(channel.sent[0]);
    await Effect.runPromise(first.root.interactionListener(fakeButtonInteraction(firstId)));
    expect(textOf(channel.edits[0])).toBe("# Step: 1");
    const record = await recordOf(store, first.session.id);
    await Effect.runPromise(first.root.close);

    const edits: unknown[] = [];
    const resumed = await Effect.runPromise(
      withStore(
        mountSessionMessage(
          channel.asRef(),
          Counter,
          {},
          {
            componentKey: "SessionCounter",
            session: record,
            resume: asDiscordMessage(fakeMessage(edits)),
            skipInitial: true,
          },
        ),
        store,
      ),
    );

    expect(edits).toHaveLength(0);
    const resumedId = findButtonCustomId(channel.edits[0]);
    await Effect.runPromise(resumed.root.interactionListener(fakeButtonInteraction(resumedId)));
    expect(textOf(edits[0])).toBe("# Step: 2");

    const after = await recordOf(store, record.id);
    expect(after.version).toBe(2);
    await Effect.runPromise(resumed.root.close);
  });

  it("resumes from a restarted client and heals a stale interaction", async () => {
    const store = await memoryStore();
    const channel = new FakeChannel();
    const initial = await Effect.runPromise(
      withStore(
        mountSessionMessage(
          channel.asRef(),
          Counter,
          {},
          {
            componentKey: "SessionCounter",
            sessionProps: {},
          },
        ),
        store,
      ),
    );
    const initialId = findButtonCustomId(channel.sent[0]);
    await Effect.runPromise(initial.root.close);

    const makeClient = () => {
      const client = makeDiscordClient({ build: Option.none() }, store);
      client.registerComponent("SessionCounter", Counter as AnyComponent);
      return client;
    };

    const firstClient = makeClient();
    const firstEdits: unknown[] = [];
    await Effect.runPromise(
      firstClient.handleInteraction(
        fakeInteraction(firstClient, initialId, fakeMessage(firstEdits)),
      ),
    );
    expect(textOf(firstEdits[0])).toBe("# Step: 1");

    const afterFirst = await recordOf(store, initial.session.id);
    expect(afterFirst.version).toBe(1);
    await Effect.runPromise(firstClient.closeRoots);

    const secondClient = makeClient();
    const secondEdits: unknown[] = [];
    const versionOneId = findButtonCustomId(firstEdits[0]);
    await Effect.runPromise(
      secondClient.handleInteraction(
        fakeInteraction(secondClient, versionOneId, fakeMessage(secondEdits)),
      ),
    );
    expect(textOf(secondEdits[0])).toBe("# Step: 2");

    const afterSecond = await recordOf(store, initial.session.id);
    expect(afterSecond.version).toBe(2);
    await Effect.runPromise(secondClient.closeRoots);

    const healer = makeClient();
    const healedEdits: unknown[] = [];
    await Effect.runPromise(
      healer.handleInteraction(fakeInteraction(healer, initialId, fakeMessage(healedEdits))),
    );
    expect(textOf(healedEdits[0])).toBe("# Step: 2");

    const afterHeal = await recordOf(store, initial.session.id);
    expect(afterHeal.version).toBe(2);
    await Effect.runPromise(healer.closeRoots);
  });
});

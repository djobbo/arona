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
import { describe, expect, it } from "@effect/vitest";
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

const memoryStore = (): Effect.Effect<MessageSessionStoreShape> =>
  MessageSessionStore.pipe(Effect.provide(MemoryStore.layer()));

const textOf = (payload: unknown): string | undefined =>
  findComponent(payload, (component) => component.type === 10)?.content as string | undefined;

const recordOf = (store: MessageSessionStoreShape, id: string) =>
  store
    .get(id)
    .pipe(
      Effect.flatMap((found) =>
        Option.isSome(found) ? Effect.succeed(found.value) : Effect.die(`Missing session ${id}`),
      ),
    );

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
  it.effect("persists state after mount and after each interaction", () =>
    Effect.gen(function* () {
      const store = yield* memoryStore();
      const channel = new FakeChannel();
      const { message, root, session } = yield* withStore(
        mountSessionMessage(
          channel.asRef(),
          Counter,
          {},
          { componentKey: "SessionCounter", sessionProps: {} },
        ),
        store,
      );

      expect(message.id).toBe("message");
      const initial = yield* recordOf(store, session.id);
      expect(initial.version).toBe(0);
      expect(initial.status).toBe("active");
      expect(initial.message?.id).toBe("message");
      expect(initial.state).toBeDefined();

      const customId = findButtonCustomId(channel.sent[0]);
      expect(customId).toBe(`ar1.${session.id}.0.a0`);

      yield* root.interactionListener(fakeButtonInteraction(customId));
      expect(textOf(channel.edits[0])).toBe("# Step: 1");

      const updated = yield* recordOf(store, session.id);
      expect(updated.version).toBe(1);
      expect(updated.state).toBeDefined();

      yield* root.close;
    }),
  );

  it.live("waits for a busy writer instead of dropping the press", () =>
    Effect.gen(function* () {
      const store = yield* memoryStore();
      const channel = new FakeChannel();
      const { root, session } = yield* withStore(
        mountSessionMessage(
          channel.asRef(),
          Counter,
          {},
          { componentKey: "SessionCounter", sessionProps: {} },
        ),
        store,
      );

      const customId = findButtonCustomId(channel.sent[0]);
      // Another writer holds the lease for a short time; the interaction used to
      // be dropped immediately with "session is busy".
      yield* store.acquire(session.id, "another-writer", 120);
      yield* root.interactionListener(fakeButtonInteraction(customId));

      expect(textOf(channel.edits.at(-1))).toBe("# Step: 1");
      const updated = yield* recordOf(store, session.id);
      expect(updated.version).toBe(1);

      yield* root.close;
    }),
  );

  it.effect("paints a historical state on a resumable message", () =>
    Effect.gen(function* () {
      const store = yield* memoryStore();
      const channel = new FakeChannel();
      let control: Controllable | undefined;
      const { root } = yield* withStore(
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
      );

      const paint = control?.paint;
      expect(paint).toBeDefined();
      if (paint === undefined) throw new Error("missing control paint");
      yield* paint(() => ({ model: { count: 5 } }));

      const edited = channel.edits.at(-1);
      expect(textOf(edited)).toBe("# Step: 5");
      expect(findComponent(edited, (component) => component.type === 2)?.disabled).toBe(true);

      yield* root.close;
    }),
  );

  it.effect("reads the store from context when no store option is given", () =>
    Effect.gen(function* () {
      const result = yield* Effect.gen(function* () {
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
      }).pipe(Effect.provide(MemoryStore.layer()));

      expect(result.record?.message?.id).toBe("message");
      expect(findButtonCustomId(result.channel.sent[0])).toBe(`ar1.${result.record?.id}.0.a0`);
    }),
  );

  it.effect("resumes a message in a fresh mount and continues from its state", () =>
    Effect.gen(function* () {
      const store = yield* memoryStore();
      const channel = new FakeChannel();
      const first = yield* withStore(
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
      );

      const firstId = findButtonCustomId(channel.sent[0]);
      yield* first.root.interactionListener(fakeButtonInteraction(firstId));
      expect(textOf(channel.edits[0])).toBe("# Step: 1");
      const record = yield* recordOf(store, first.session.id);
      yield* first.root.close;

      const edits: unknown[] = [];
      const resumed = yield* withStore(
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
      );

      expect(edits).toHaveLength(0);
      const resumedId = findButtonCustomId(channel.edits[0]);
      yield* resumed.root.interactionListener(fakeButtonInteraction(resumedId));
      expect(textOf(edits[0])).toBe("# Step: 2");

      const after = yield* recordOf(store, record.id);
      expect(after.version).toBe(2);
      yield* resumed.root.close;
    }),
  );

  it.effect("resumes from a restarted client and heals a stale interaction", () =>
    Effect.gen(function* () {
      const store = yield* memoryStore();
      const channel = new FakeChannel();
      const initial = yield* withStore(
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
      );
      const initialId = findButtonCustomId(channel.sent[0]);
      yield* initial.root.close;

      const makeClient = () => {
        const client = makeDiscordClient({ build: Option.none() }, store);
        client.registerComponent("SessionCounter", Counter as AnyComponent);
        return client;
      };

      const firstClient = makeClient();
      const firstEdits: unknown[] = [];
      yield* firstClient.handleInteraction(
        fakeInteraction(firstClient, initialId, fakeMessage(firstEdits)),
      );
      expect(textOf(firstEdits[0])).toBe("# Step: 1");

      const afterFirst = yield* recordOf(store, initial.session.id);
      expect(afterFirst.version).toBe(1);
      yield* firstClient.closeRoots;

      const secondClient = makeClient();
      const secondEdits: unknown[] = [];
      const versionOneId = findButtonCustomId(firstEdits[0]);
      yield* secondClient.handleInteraction(
        fakeInteraction(secondClient, versionOneId, fakeMessage(secondEdits)),
      );
      expect(textOf(secondEdits[0])).toBe("# Step: 2");

      const afterSecond = yield* recordOf(store, initial.session.id);
      expect(afterSecond.version).toBe(2);
      yield* secondClient.closeRoots;

      const healer = makeClient();
      const healedEdits: unknown[] = [];
      yield* healer.handleInteraction(fakeInteraction(healer, initialId, fakeMessage(healedEdits)));
      expect(textOf(healedEdits[0])).toBe("# Step: 2");

      const afterHeal = yield* recordOf(store, initial.session.id);
      expect(afterHeal.version).toBe(2);
      yield* healer.closeRoots;
    }),
  );
});

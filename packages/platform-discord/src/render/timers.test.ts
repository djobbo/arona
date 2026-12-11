import {
  type Controllable,
  Controllables,
  MemoryStore,
  MessageSessionStore,
  type MessageSession,
  type MessageSessionStoreShape,
  nowMillis,
  sessionNotFound,
  Timer,
} from "@arona/core";
import { UiSchema } from "effect/ui";
import { Effect, Schema } from "effect";
import { describe, expect, it } from "@effect/vitest";
import { ActionRow, Button, Container, Text } from "../components";
import { mountSessionMessage } from "./index";
import {
  asDiscordMessage,
  fakeButtonInteraction,
  FakeChannel,
  findButtonCustomId,
  findComponent,
} from "../testing";
import * as Discord from "../vocabulary";

const TickMessage = UiSchema.TaggedEnum({ Ticked: {}, Clicked: {} });

const Tick = Discord.component({
  name: "TimerTick",
  model: Schema.Struct({ count: Schema.Finite }),
  message: TickMessage,
}).make({
  init: () => ({ count: 0 }),
  update: {
    Ticked: ($) => $.evolve({ count: (count) => count + 1 }),
    Clicked: ($) => $.evolve({ count: (count) => count + 1 }),
  },
  view: (h, model) =>
    Container(h, {
      children: [
        Text(h, `# Tick: ${model.count}`),
        ActionRow(h, {
          children: [
            Button(h, {
              style: "Primary",
              onClick: TickMessage.Clicked(),
              children: ["+"],
            }),
          ],
        }),
      ],
    }),
});

const storeFrom = (): Effect.Effect<MessageSessionStoreShape> =>
  MessageSessionStore.pipe(Effect.provide(MemoryStore.layer()));

const textOf = (payload: unknown): string | undefined => {
  const found = findComponent(payload, (component) => component.type === 10);
  const content = found?.["content"];
  return typeof content === "string" ? content : undefined;
};

const recordOf = (store: MessageSessionStoreShape, id: string) =>
  Effect.gen(function* () {
    const found = yield* store.get(id);
    return yield* Effect.fromOption(found, () => sessionNotFound(id));
  });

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

describe("durable timers on Discord", () => {
  it.live("fires an after timer, persists it, and skips it after a restart", () =>
    Effect.gen(function* () {
      const store = yield* storeFrom();
      const channel = new FakeChannel();
      const mounted = yield* withStore(
        mountSessionMessage(
          channel.asRef(),
          Tick,
          {},
          {
            componentKey: "TimerTick",
            sessionProps: {},
            timers: [Timer.after("tick", "10 millis", TickMessage.Ticked())],
          },
        ),
        store,
      );

      yield* Effect.sleep("60 millis");
      expect(textOf(channel.edits.at(-1))).toBe("# Tick: 1");
      const initial = yield* recordOf(store, mounted.session.id);
      expect(initial.timers?.[0]).toMatchObject({ id: "tick", kind: "after" });
      expect(initial.timers?.[0]?.firedAt).toBeTypeOf("number");
      expect(initial.version).toBe(2);
      yield* mounted.root.close;

      const edits: Array<unknown> = [];
      const resumed = yield* withStore(
        mountSessionMessage(
          channel.asRef(),
          Tick,
          {},
          {
            componentKey: "TimerTick",
            session: initial,
            resume: asDiscordMessage(fakeMessage(edits)),
            skipInitial: true,
          },
        ),
        store,
      );

      yield* Effect.sleep("40 millis");
      expect(edits).toHaveLength(0);
      expect((yield* recordOf(store, resumed.session.id)).version).toBe(initial.version);
      yield* resumed.root.close;
    }),
  );

  it.live("fires every timer repeatedly and advances its persisted due time", () =>
    Effect.gen(function* () {
      const store = yield* storeFrom();
      const channel = new FakeChannel();
      const mounted = yield* withStore(
        mountSessionMessage(
          channel.asRef(),
          Tick,
          {},
          {
            componentKey: "TimerTick",
            sessionProps: {},
            timers: [Timer.every("tick", "10 millis", TickMessage.Ticked())],
          },
        ),
        store,
      );

      yield* Effect.sleep("70 millis");
      yield* mounted.root.close;

      const ticks = channel.edits
        .map((payload) => textOf(payload))
        .filter((text) => text !== undefined).length;
      expect(ticks).toBeGreaterThanOrEqual(2);

      const record = yield* recordOf(store, mounted.session.id);
      expect(record.timers?.[0]).toMatchObject({ id: "tick", kind: "every", intervalMs: 10 });
      expect(record.timers?.[0]?.dueAt).toBeGreaterThan(record.timers?.[0]?.firedAt ?? 0);
    }),
  );

  it.live("fires an overdue at timer on mount", () =>
    Effect.gen(function* () {
      const store = yield* storeFrom();
      const channel = new FakeChannel();
      const mounted = yield* withStore(
        mountSessionMessage(
          channel.asRef(),
          Tick,
          {},
          {
            componentKey: "TimerTick",
            sessionProps: {},
            timers: [Timer.at("deadline", nowMillis() - 1_000, TickMessage.Ticked())],
          },
        ),
        store,
      );

      yield* Effect.sleep("30 millis");
      expect(textOf(channel.edits.at(-1))).toBe("# Tick: 1");
      yield* mounted.root.close;
    }),
  );

  it.live("restores an unfired declaration from the stored ledger", () =>
    Effect.gen(function* () {
      const store = yield* storeFrom();
      const channel = new FakeChannel();
      const mounted = yield* withStore(
        mountSessionMessage(
          channel.asRef(),
          Tick,
          {},
          {
            componentKey: "TimerTick",
            sessionProps: {},
            timers: [Timer.after("reminder", "1 hour", TickMessage.Ticked())],
          },
        ),
        store,
      );

      const initial = yield* recordOf(store, mounted.session.id);
      expect(initial.timers).toHaveLength(1);
      expect(initial.timers?.[0]).toMatchObject({ id: "reminder", kind: "after" });
      expect(initial.timers?.[0]?.firedAt).toBeUndefined();
      yield* mounted.root.close;

      const resumed = yield* withStore(
        mountSessionMessage(
          channel.asRef(),
          Tick,
          {},
          {
            componentKey: "TimerTick",
            session: initial,
            resume: asDiscordMessage(fakeMessage([])),
            skipInitial: true,
          },
        ),
        store,
      );

      yield* Effect.sleep("5 millis");
      expect(resumed.root.timers.map((timer) => timer.id)).toEqual(["reminder"]);
      yield* resumed.root.close;
    }),
  );

  it.live("exposes pending timers to the DevTools control contract", () =>
    Effect.gen(function* () {
      const store = yield* storeFrom();
      const channel = new FakeChannel();
      let control: Controllable | undefined;
      const mounted = yield* withStore(
        mountSessionMessage(
          channel.asRef(),
          Tick,
          {},
          {
            componentKey: "TimerTick",
            sessionProps: {},
            timers: [Timer.after("reminder", "1 hour", TickMessage.Ticked())],
          },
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

      yield* Effect.sleep("10 millis");
      const pending = control?.timers?.() ?? [];
      expect(pending).toHaveLength(1);
      expect(pending[0]).toMatchObject({ id: "reminder", kind: "after", state: "waiting" });
      expect(pending[0]?.dueAt).toBeGreaterThan(nowMillis());

      yield* mounted.root.close;
      yield* Effect.sleep("10 millis");
      expect(control?.timers?.() ?? []).toEqual([]);
    }),
  );

  it.live("catches up an every timer on a resume that has no stored record", () =>
    Effect.gen(function* () {
      const store = yield* storeFrom();
      const channel = new FakeChannel();
      const createdAt = nowMillis() - 5_000;
      const old: MessageSession = {
        id: "resumed-interval",
        version: 0,
        status: "active",
        component: "TimerTick",
        build: "",
        props: {},
        ephemeral: false,
        createdAt,
        updatedAt: createdAt,
      };
      yield* store.create(old);

      const edits: Array<unknown> = [];
      const resumed = yield* withStore(
        mountSessionMessage(
          channel.asRef(),
          Tick,
          {},
          {
            componentKey: "TimerTick",
            session: old,
            resume: asDiscordMessage(fakeMessage(edits)),
            skipInitial: true,
            timers: [Timer.every("tick", "1 second", TickMessage.Ticked())],
          },
        ),
        store,
      );

      yield* Effect.sleep("50 millis");
      expect(textOf(edits[0])).toBe("# Tick: 1");
      expect((yield* recordOf(store, old.id)).timers?.[0]?.dueAt).toBeGreaterThan(nowMillis());
      yield* resumed.root.close;
    }),
  );

  it.live("retries a timer fire when the writer lease is busy", () =>
    Effect.gen(function* () {
      const store = yield* storeFrom();
      const channel = new FakeChannel();
      let skipAcquire = 1;
      const flaky: MessageSessionStoreShape = {
        ...store,
        acquire: (id, owner, ttl) =>
          skipAcquire-- > 0 ? Effect.succeed(false) : store.acquire(id, owner, ttl),
      };
      const mounted = yield* withStore(
        mountSessionMessage(
          channel.asRef(),
          Tick,
          {},
          {
            componentKey: "TimerTick",
            sessionProps: {},
            interactionWindowMs: 1,
            interactionRetryMs: 1,
            timers: [Timer.after("tick", 0, TickMessage.Ticked())],
          },
        ),
        flaky,
      );

      yield* Effect.sleep("600 millis");
      expect(textOf(channel.edits.at(-1))).toBe("# Tick: 1");
      yield* mounted.root.close;
    }),
  );

  it.live("shares the session version with interactions", () =>
    Effect.gen(function* () {
      const store = yield* storeFrom();
      const channel = new FakeChannel();
      const mounted = yield* withStore(
        mountSessionMessage(
          channel.asRef(),
          Tick,
          {},
          {
            componentKey: "TimerTick",
            sessionProps: {},
            timers: [Timer.after("tick", "10 millis", TickMessage.Ticked())],
          },
        ),
        store,
      );

      yield* Effect.sleep("50 millis");
      expect(textOf(channel.edits.at(-1))).toBe("# Tick: 1");
      const customId = findButtonCustomId(channel.edits.at(-1));
      yield* mounted.root.interactionListener(fakeButtonInteraction(customId));

      expect(textOf(channel.edits.at(-1))).toBe("# Tick: 2");
      const after = yield* recordOf(store, mounted.session.id);
      expect(after.version).toBe(3);
      yield* mounted.root.close;
    }),
  );
});

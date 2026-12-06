import {
  type Controllable,
  Controllables,
  MemoryStore,
  MessageSessionStore,
  type MessageSession,
  type MessageSessionStoreShape,
  nowMillis,
  Timer,
} from "@arona/core";
import { UiSchema } from "effect/ui";
import { Effect, Option, Schema } from "effect";
import { describe, expect, it } from "vite-plus/test";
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

describe("durable timers", () => {
  it("fires an after timer, persists it, and skips it after a restart", async () => {
    const store = await memoryStore();
    const channel = new FakeChannel();
    const mounted = await Effect.runPromise(
      withStore(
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
      ),
    );

    await Effect.runPromise(Effect.sleep("60 millis"));
    expect(textOf(channel.edits.at(-1))).toBe("# Tick: 1");
    const initial = await recordOf(store, mounted.session.id);
    expect(initial.timers?.[0]).toMatchObject({ id: "tick", kind: "after" });
    expect(initial.timers?.[0]?.firedAt).toBeTypeOf("number");
    expect(initial.version).toBe(1);
    await Effect.runPromise(mounted.root.close);

    const edits: unknown[] = [];
    const resumed = await Effect.runPromise(
      withStore(
        mountSessionMessage(
          channel.asRef(),
          Tick,
          {},
          {
            componentKey: "TimerTick",
            session: initial,
            resume: asDiscordMessage(fakeMessage(edits)),
            skipInitial: true,
            timers: [Timer.after("tick", "10 millis", TickMessage.Ticked())],
          },
        ),
        store,
      ),
    );

    await Effect.runPromise(Effect.sleep("40 millis"));
    expect(edits).toHaveLength(0);
    expect((await recordOf(store, resumed.session.id)).version).toBe(initial.version);
    await Effect.runPromise(resumed.root.close);
  });

  it("fires every timer repeatedly and advances its persisted due time", async () => {
    const store = await memoryStore();
    const channel = new FakeChannel();
    const mounted = await Effect.runPromise(
      withStore(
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
      ),
    );

    await Effect.runPromise(Effect.sleep("70 millis"));
    await Effect.runPromise(mounted.root.close);

    const ticks = channel.edits
      .map((payload) => textOf(payload))
      .filter((text) => text !== undefined).length;
    expect(ticks).toBeGreaterThanOrEqual(2);

    const record = await recordOf(store, mounted.session.id);
    expect(record.timers?.[0]).toMatchObject({ id: "tick", kind: "every", intervalMs: 10 });
    expect(record.timers?.[0]?.dueAt).toBeGreaterThan(record.timers?.[0]?.firedAt ?? 0);
  });

  it("fires an overdue at timer on mount", async () => {
    const store = await memoryStore();
    const channel = new FakeChannel();
    const mounted = await Effect.runPromise(
      withStore(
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
      ),
    );

    await Effect.runPromise(Effect.sleep("30 millis"));
    expect(textOf(channel.edits.at(-1))).toBe("# Tick: 1");
    await Effect.runPromise(mounted.root.close);
  });

  it("exposes pending timers to the DevTools control contract", async () => {
    const store = await memoryStore();
    const channel = new FakeChannel();
    let control: Controllable | undefined;
    const mounted = await Effect.runPromise(
      withStore(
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
      ),
    );

    await Effect.runPromise(Effect.sleep("10 millis"));
    const pending = control?.timers?.() ?? [];
    expect(pending).toHaveLength(1);
    expect(pending[0]).toMatchObject({ id: "reminder", kind: "after", state: "waiting" });
    expect(pending[0]?.dueAt).toBeGreaterThan(nowMillis());

    await Effect.runPromise(mounted.root.close);
    await Effect.runPromise(Effect.sleep("10 millis"));
    expect(control?.timers?.() ?? []).toEqual([]);
  });

  it("catches up an every timer on a resume that has no stored record", async () => {
    const store = await memoryStore();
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
    await Effect.runPromise(store.create(old));

    const edits: unknown[] = [];
    const resumed = await Effect.runPromise(
      withStore(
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
      ),
    );

    await Effect.runPromise(Effect.sleep("50 millis"));
    expect(textOf(edits[0])).toBe("# Tick: 1");
    expect((await recordOf(store, old.id)).timers?.[0]?.dueAt).toBeGreaterThan(nowMillis());
    await Effect.runPromise(resumed.root.close);
  });

  it("retries a timer fire when the writer lease is busy", async () => {
    const store = await memoryStore();
    const channel = new FakeChannel();
    let skipAcquire = 1;
    const flaky: MessageSessionStoreShape = {
      ...store,
      acquire: (id, owner, ttl) =>
        skipAcquire-- > 0 ? Effect.succeed(false) : store.acquire(id, owner, ttl),
    };
    const mounted = await Effect.runPromise(
      withStore(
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
      ),
    );

    await Effect.runPromise(Effect.sleep("400 millis"));
    expect(textOf(channel.edits.at(-1))).toBe("# Tick: 1");
    await Effect.runPromise(mounted.root.close);
  });

  it("shares the session version with interactions", async () => {
    const store = await memoryStore();
    const channel = new FakeChannel();
    const mounted = await Effect.runPromise(
      withStore(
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
      ),
    );

    await Effect.runPromise(Effect.sleep("50 millis"));
    expect(textOf(channel.edits.at(-1))).toBe("# Tick: 1");
    const customId = findButtonCustomId(channel.edits.at(-1));
    await Effect.runPromise(mounted.root.interactionListener(fakeButtonInteraction(customId)));

    expect(textOf(channel.edits.at(-1))).toBe("# Tick: 2");
    const after = await recordOf(store, mounted.session.id);
    expect(after.version).toBe(2);
    await Effect.runPromise(mounted.root.close);
  });
});

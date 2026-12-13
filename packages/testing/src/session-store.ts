import { Effect, Layer, Ref } from "effect";
import {
  MessageSessionStore,
  MemoryStore,
  type MessageSession,
  type SessionAlreadyExists,
  type SessionStoreError,
  type StrongMessageSessionStore,
} from "@arona/core";
import type { FakeClock } from "./clock";

/** A seeded, deterministic session store for a mounted message. */
export interface FakeSessionStore {
  readonly store: StrongMessageSessionStore;
  readonly layer: Layer.Layer<MessageSessionStore>;
  readonly now: Effect.Effect<number>;
  readonly advance: (millis: number) => Effect.Effect<void>;
  readonly seed: (
    sessions: ReadonlyArray<MessageSession>,
  ) => Effect.Effect<void, SessionStoreError | SessionAlreadyExists>;
}

/**
 * Creates an in-memory store whose clock the test controls.
 *
 * The store is strong (compare-and-set and leases), matching the contract
 * Discord and Slack session mounts require. Seeding uses `create`, so a
 * duplicate id fails the test instead of silently replacing a record.
 */
export const makeFakeSessionStore = (
  options: { readonly clock?: FakeClock["Service"]; readonly start?: number } = {},
): Effect.Effect<FakeSessionStore> =>
  Effect.gen(function* () {
    const time = yield* Ref.make(options.start ?? 0);
    const localClock: FakeClock["Service"] = {
      now: Ref.get(time),
      current: () => Ref.getUnsafe(time),
      advance: (millis) => Ref.update(time, (current) => current + millis),
      set: (millis) => Ref.set(time, millis),
    };
    const clock = options.clock ?? localClock;
    const store = yield* MemoryStore.make(clock.current);
    return {
      store,
      layer: Layer.succeed(MessageSessionStore, store),
      now: clock.now,
      advance: clock.advance,
      seed: (sessions) =>
        Effect.forEach(sessions, (session) => store.create(session), { discard: true }),
    };
  });

/** A layer form of {@link makeFakeSessionStore}. */
export const fakeSessionStoreLayer = (
  options: { readonly clock?: FakeClock["Service"]; readonly start?: number } = {},
): Layer.Layer<MessageSessionStore> =>
  Layer.effect(
    MessageSessionStore,
    makeFakeSessionStore(options).pipe(Effect.map((fake) => fake.store)),
  );

/** A layer for a store already created by the test. */
export const sessionStoreLayerFrom = (
  store: StrongMessageSessionStore,
): Layer.Layer<MessageSessionStore> => Layer.succeed(MessageSessionStore, store);

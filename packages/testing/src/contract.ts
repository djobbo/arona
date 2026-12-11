import { Cause, Effect, Exit, Option } from "effect";
import { describe, expect, it } from "@effect/vitest";
import {
  SessionAlreadyExists,
  SessionClosed,
  SessionConflict,
  SessionNotFound,
  requireCapability,
  type ClientFacade,
  type MessageSession,
  type StrongMessageSessionStore,
} from "@arona/core";

/** One mode/capability record a transport advertises. */
export interface TransportCapabilityCase<
  Mode extends string,
  Capabilities extends Readonly<Record<string, boolean>>,
> {
  readonly mode: Mode;
  readonly capabilities: Capabilities;
  readonly supported: ReadonlyArray<keyof Capabilities & string>;
  readonly unsupported: ReadonlyArray<keyof Capabilities & string>;
}

/**
 * Asserts a transport's capability record is honest.
 *
 * Every advertised capability must succeed and every missing capability must
 * fail with `TransportUnsupportedError`, including its mode and repair hint.
 */
export const transportCapabilityContract = <
  Mode extends string,
  Capabilities extends Readonly<Record<string, boolean>>,
>(options: {
  readonly name: string;
  readonly cases: ReadonlyArray<TransportCapabilityCase<Mode, Capabilities>>;
}): void => {
  describe(`${options.name} transport capabilities`, () => {
    for (const current of options.cases) {
      it.effect(`${current.mode} accepts its advertised capabilities`, () =>
        Effect.gen(function* () {
          const facade: ClientFacade<Mode, Capabilities> = {
            mode: current.mode,
            capabilities: current.capabilities,
          };
          for (const capability of current.supported) {
            yield* requireCapability(facade, capability);
          }
        }),
      );

      it.effect(`${current.mode} rejects capabilities it does not advertise`, () =>
        Effect.gen(function* () {
          const facade: ClientFacade<Mode, Capabilities> = {
            mode: current.mode,
            capabilities: current.capabilities,
          };
          for (const capability of current.unsupported) {
            const exit = yield* Effect.exit(requireCapability(facade, capability));
            expect(Exit.isFailure(exit)).toBe(true);
            if (Exit.isFailure(exit)) {
              const error = Option.getOrUndefined(Cause.findErrorOption(exit.cause));
              expect(error).toBeInstanceOf(Error);
              expect(error).toMatchObject({
                _tag: "TransportUnsupportedError",
                capability,
                mode: current.mode,
                code: "transport/unsupported",
              });
            }
          }
        }),
      );
    }
  });
};

/** The factory a store contract runs against. */
export interface StoreContractOptions {
  readonly name: string;
  /**
   * Builds a fresh strong store. `clock` is a mutable test clock; advancing it
   * makes expiry observable without sleeping.
   */
  readonly makeStore: (
    clock: () => number,
  ) => Effect.Effect<StrongMessageSessionStore, never, never>;
}

const fixture = (id: string, now: number, expiresAt?: number): MessageSession => ({
  id,
  version: 0,
  status: "pending",
  component: "Counter",
  build: "test",
  props: { count: 0 },
  state: undefined,
  ephemeral: false,
  createdAt: now,
  updatedAt: now,
  ...(expiresAt === undefined ? {} : { expiresAt }),
});

const errorOf = <A, E>(exit: Exit.Exit<A, E>): E | undefined =>
  Exit.isFailure(exit) ? Option.getOrUndefined(Cause.findErrorOption(exit.cause)) : undefined;

/**
 * The conformance suite every `MessageSessionStore` must pass.
 *
 * It covers create/get, compare-and-set conflicts, state writes without a
 * version bump, message lookup, closed-session rejection, leases, expiry, and
 * bounded sweeps. SQLite, D1, and KV stores can all run the same suite.
 */
export const storeContract = (options: StoreContractOptions): void => {
  describe(`${options.name} session store`, () => {
    it.effect("creates, reads, and rejects duplicate ids", () =>
      Effect.gen(function* () {
        let now = 1_000;
        const store = yield* options.makeStore(() => now);
        yield* store.create(fixture("session-a", now));
        const found = yield* store.get("session-a");
        expect(Option.isSome(found)).toBe(true);
        if (Option.isSome(found)) expect(found.value.id).toBe("session-a");

        const duplicate = yield* Effect.exit(store.create(fixture("session-a", now)));
        expect(errorOf(duplicate)).toBeInstanceOf(SessionAlreadyExists);
      }),
    );

    it.effect("applies compare-and-set updates and reports the actual version", () =>
      Effect.gen(function* () {
        let now = 1_000;
        const store = yield* options.makeStore(() => now);
        yield* store.create(fixture("session-a", now));

        const updated = yield* store.update("session-a", 0, (session) => ({
          ...session,
          status: "active",
        }));
        expect(updated.version).toBe(1);
        expect(updated.status).toBe("active");

        const conflict = yield* Effect.exit(
          store.update("session-a", 0, (session) => session),
        );
        expect(errorOf(conflict)).toBeInstanceOf(SessionConflict);
      }),
    );

    it.effect("stores state without bumping the interaction version", () =>
      Effect.gen(function* () {
        let now = 1_000;
        const store = yield* options.makeStore(() => now);
        yield* store.create(fixture("session-a", now));
        const stored = yield* store.setState("session-a", 0, { root: { count: 1 } });
        expect(stored.version).toBe(0);
        expect(stored.status).toBe("active");
        expect(stored.state).toEqual({ root: { count: 1 } });
      }),
    );

    it.effect("indexes a platform message and finds it again", () =>
      Effect.gen(function* () {
        let now = 1_000;
        const store = yield* options.makeStore(() => now);
        yield* store.create(fixture("session-a", now));
        yield* store.attachMessage("session-a", { id: "message-1" });
        const owner = yield* store.findByMessage("message-1");
        expect(Option.getOrUndefined(owner)).toBe("session-a");
      }),
    );

    it.effect("rejects updates after close with a typed closed error", () =>
      Effect.gen(function* () {
        let now = 1_000;
        const store = yield* options.makeStore(() => now);
        yield* store.create(fixture("session-a", now));
        yield* store.close("session-a");
        const closed = yield* Effect.exit(
          store.update("session-a", 0, (session) => session),
        );
        expect(errorOf(closed)).toBeInstanceOf(SessionClosed);
        const missing = yield* Effect.exit(store.close("session-missing"));
        expect(errorOf(missing)).toBeInstanceOf(SessionNotFound);
      }),
    );

    it.effect("acquires, renews, and releases one writer lease", () =>
      Effect.gen(function* () {
        let now = 1_000;
        const store = yield* options.makeStore(() => now);
        yield* store.create(fixture("session-a", now));
        expect(yield* store.acquire("session-a", "owner-a", 1_000)).toBe(true);
        expect(yield* store.acquire("session-a", "owner-b", 1_000)).toBe(false);
        expect(yield* store.renew("session-a", "owner-a", 1_000)).toBe(true);
        yield* store.release("session-a", "owner-a");
        expect(yield* store.acquire("session-a", "owner-b", 1_000)).toBe(true);
      }),
    );

    it.effect("sweeps closed and expired sessions one bounded page at a time", () =>
      Effect.gen(function* () {
        let now = 1_000;
        const store = yield* options.makeStore(() => now);
        yield* store.create(fixture("session-a", now, now + 100));
        yield* store.create(fixture("session-b", now, now + 100));
        yield* store.create(fixture("session-c", now, now + 10_000));
        yield* store.close("session-b");
        now = 2_000;

        const first = yield* store.sweep(now, { limit: 1 });
        expect(first.removed).toBe(1);
        const second =
          first.cursor === undefined
            ? { removed: 0 }
            : yield* store.sweep(now, { limit: 1, cursor: first.cursor });
        expect(second.removed).toBe(1);
        const active = yield* store.listActive({ limit: 10 });
        expect(active.sessions.map((session) => session.id)).toEqual(["session-c"]);
      }),
    );
  });
};

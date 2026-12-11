import {
  SessionAlreadyExists,
  SessionConflict,
  SessionLeaseLost,
  type MessageSession,
} from "@arona/core";
import { Cause, Effect, Exit, Option } from "effect";
import { describe, expect, it } from "@effect/vitest";
import { make } from "../store";
import { makeFakeDynamo } from "./fake";

const fixture = (id: string, now: number): MessageSession => ({
  id,
  version: 0,
  status: "pending",
  component: "Counter",
  build: "test",
  props: { n: 0 },
  ephemeral: false,
  createdAt: now,
  updatedAt: now,
});

const errorOf = <A, E>(exit: Exit.Exit<A, E>): E | undefined =>
  Exit.isSuccess(exit) ? undefined : Option.getOrUndefined(Cause.findErrorOption(exit.cause));

const withStore = <A, E>(
  run: (
    store: ReturnType<typeof make>,
    clock: { now: number },
  ) => Effect.Effect<A, E>,
): Effect.Effect<A, E> =>
  Effect.gen(function* () {
    const fake = yield* makeFakeDynamo();
    const clock = { now: 1_000 };
    return yield* run(make(fake.dynamo, { clock: () => clock.now }), clock);
  });

const writers = Array.from({ length: 8 }, (_, index) => index);

describe("dynamodb conditional-write concurrency", () => {
  it.effect("admits exactly one writer for the same expected version", () =>
    withStore((store, clock) =>
      Effect.gen(function* () {
        yield* store.create(fixture("s", clock.now));
        const exits = yield* Effect.forEach(
          writers,
          (writer) =>
            Effect.exit(
              store.update("s", 0, (session) => ({ ...session, props: { writer } })),
            ),
          { concurrency: "unbounded" },
        );

        expect(exits.filter(Exit.isSuccess)).toHaveLength(1);
        const failures = exits.flatMap((exit) => {
          const error = errorOf(exit);
          return error === undefined ? [] : [error];
        });
        expect(failures).toHaveLength(7);
        expect(failures.every((error) => error instanceof SessionConflict)).toBe(true);

        const stored = yield* store.get("s");
        expect(Option.getOrUndefined(stored)?.version).toBe(1);
      }),
    ),
  );

  it.effect("grants one lease to concurrent owners", () =>
    withStore((store, clock) =>
      Effect.gen(function* () {
        yield* store.create(fixture("s", clock.now));
        const owners = writers.map((index) => `owner-${index.toString()}`);
        const results = yield* Effect.forEach(
          owners,
          (owner) => store.acquire("s", owner, 1_000),
          { concurrency: "unbounded" },
        );

        expect(results.filter((acquired) => acquired)).toHaveLength(1);

        const winner = results.findIndex((acquired) => acquired);
        const winnerName = owners[winner];
        expect(winnerName).toBeDefined();
        if (winnerName === undefined) return;

        const loser = owners.find((owner) => owner !== winnerName) ?? winnerName;
        const foreign = yield* Effect.exit(
          store.update("s", 0, (session) => session, loser),
        );
        expect(errorOf(foreign)).toBeInstanceOf(SessionLeaseLost);

        const owned = yield* store.update("s", 0, (session) => session, winnerName);
        expect(owned.version).toBe(1);
      }),
    ),
  );

  it.effect("creates only one session per id under a race", () =>
    withStore((store, clock) =>
      Effect.gen(function* () {
        const exits = yield* Effect.forEach(
          writers,
          () => Effect.exit(store.create(fixture("s", clock.now))),
          { concurrency: "unbounded" },
        );
        expect(exits.filter(Exit.isSuccess)).toHaveLength(1);
        const failures = exits.flatMap((exit) => {
          const error = errorOf(exit);
          return error === undefined ? [] : [error];
        });
        expect(failures.every((error) => error instanceof SessionAlreadyExists)).toBe(true);
      }),
    ),
  );

  it.effect("lets a new owner take over an expired lease", () =>
    withStore((store, clock) =>
      Effect.gen(function* () {
        yield* store.create(fixture("s", clock.now));
        expect(yield* store.acquire("s", "alice", 50)).toBe(true);
        expect(yield* store.acquire("s", "bob", 50)).toBe(false);

        clock.now += 50;
        expect(yield* store.renew("s", "alice", 50)).toBe(false);
        expect(yield* store.acquire("s", "bob", 50)).toBe(true);

        const stale = yield* Effect.exit(store.update("s", 0, (session) => session, "alice"));
        expect(errorOf(stale)).toBeInstanceOf(SessionLeaseLost);
        const current = yield* store.update("s", 0, (session) => session, "bob");
        expect(current.version).toBe(1);
      }),
    ),
  );
});

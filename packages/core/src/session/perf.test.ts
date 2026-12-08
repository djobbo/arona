import { Effect, Option, Ref } from "effect";
import { describe, it } from "@effect/vitest";
import {
  encodeInteractionId,
  MemoryStore,
  makeSessionId,
  MessageSessionStore,
  parseInteractionId,
  type MessageSession,
  type MessageSessionStoreShape,
  type SessionMessageRef,
} from "./index";

/**
 * Run with:
 *   ARONA_BENCH=1 pnpm --filter @arona/core test -- --reporter=verbose
 *
 * The comparison store is the previous copy-on-write `Map` implementation,
 * kept here (not in production) so before/after numbers are reproducible on
 * the same machine and Node version.
 */

const bench = process.env["ARONA_BENCH"] === "1" ? it.live : it.live.skip;
const N = Number(process.env["ARONA_BENCH_N"] ?? 5_000);
const REPS = 3;
const now = (): number => performance.now();

const sessionOf = (id: string): MessageSession => ({
  id,
  version: 0,
  status: "pending",
  component: "C",
  build: "",
  props: { n: 1 },
  state: undefined,
  ephemeral: false,
  createdAt: 1,
  updatedAt: 1,
});

const copyOnWriteStore = (): Effect.Effect<MessageSessionStoreShape> =>
  Effect.gen(function* () {
    const ref = yield* Ref.make<ReadonlyMap<string, MessageSession>>(new Map());
    const write = (id: string, bump: boolean) =>
      Ref.modify(
        ref,
        (sessions): readonly [MessageSession | undefined, ReadonlyMap<string, MessageSession>] => {
          const current = sessions.get(id);
          if (current === undefined) return [undefined, sessions];
          const next: MessageSession = { ...current, version: current.version + (bump ? 1 : 0) };
          return [next, new Map(sessions).set(id, next)];
        },
      );
    return {
      consistency: "strong" as const,
      create: (session: MessageSession) =>
        Ref.modify(ref, (sessions): readonly [boolean, ReadonlyMap<string, MessageSession>] =>
          sessions.has(session.id)
            ? [false, sessions]
            : [true, new Map(sessions).set(session.id, session)],
        ).pipe(Effect.flatMap((created) => (created ? Effect.void : Effect.die("duplicate")))),
      get: (id: string) =>
        Ref.get(ref).pipe(Effect.map((sessions) => Option.fromNullishOr(sessions.get(id)))),
      update: (id: string, _expected: number, update: (s: MessageSession) => MessageSession) =>
        Ref.modify(
          ref,
          (
            sessions,
          ): readonly [MessageSession | undefined, ReadonlyMap<string, MessageSession>] => {
            const current = sessions.get(id);
            if (current === undefined) return [undefined, sessions];
            const next: MessageSession = { ...update(current), version: current.version + 1 };
            return [next, new Map(sessions).set(id, next)];
          },
        ).pipe(
          Effect.filterOrFail(
            (value): value is MessageSession => value !== undefined,
            () => new Error("missing"),
          ),
          Effect.orDie,
        ),
      setState: (id: string, _expected: number, state: NonNullable<MessageSession["state"]>) =>
        Ref.modify(
          ref,
          (
            sessions,
          ): readonly [MessageSession | undefined, ReadonlyMap<string, MessageSession>] => {
            const current = sessions.get(id);
            if (current === undefined) return [undefined, sessions];
            const next: MessageSession = { ...current, state };
            return [next, new Map(sessions).set(id, next)];
          },
        ).pipe(
          Effect.filterOrFail(
            (value): value is MessageSession => value !== undefined,
            () => new Error("missing"),
          ),
          Effect.orDie,
        ),
      attachMessage: (id: string, message: SessionMessageRef) =>
        write(id, false).pipe(
          Effect.flatMap((value) =>
            value === undefined ? Effect.die("missing") : Effect.succeed({ ...value, message }),
          ),
        ),
      findByMessage: (messageId: string) =>
        Ref.get(ref).pipe(
          Effect.map((sessions) => {
            for (const session of sessions.values()) {
              if (session.message?.id === messageId) return Option.some(session.id);
            }
            return Option.none<string>();
          }),
        ),
      close: (id: string) => write(id, true).pipe(Effect.asVoid),
      sweep: (_now: number, _options) => Effect.succeed({ removed: 0 }),
      listActive: (_options) =>
        Ref.get(ref).pipe(Effect.map((sessions) => ({ sessions: [...sessions.values()] }))),
      acquire: (_id: string, _owner: string, _ttlMs: number) => Effect.succeed(true),
      renew: (_id: string, _owner: string, _ttlMs: number) => Effect.succeed(true),
      release: (_id: string, _owner: string) => Effect.void,
    } satisfies MessageSessionStoreShape;
  });

const measure = (label: string, store: MessageSessionStoreShape) =>
  Effect.gen(function* () {
    const timings: Array<{ create: number; update: number; find: number }> = [];
    for (let rep = 0; rep < REPS; rep++) {
      const ids = Array.from({ length: N }, () => `${rep}-${makeSessionId()}`);
      const startCreate = now();
      for (const id of ids) yield* store.create(sessionOf(id));
      const startUpdate = now();
      for (const id of ids) yield* store.update(id, 0, (s) => ({ ...s, props: { n: 2 } }));
      const startFind = now();
      for (const id of ids) yield* store.findByMessage(id);
      timings.push({
        create: startUpdate - startCreate,
        update: startFind - startUpdate,
        find: now() - startFind,
      });
    }
    const median = (values: ReadonlyArray<number>): number => {
      const sorted = [...values].sort((a, b) => a - b);
      return sorted[Math.floor(sorted.length / 2)] ?? 0;
    };
    console.log(
      JSON.stringify({
        label,
        n: N,
        createMs: median(timings.map((t) => t.create)),
        updateMs: median(timings.map((t) => t.update)),
        findMs: median(timings.map((t) => t.find)),
      }),
    );
  });

describe("session store benchmark", () => {
  bench(
    `memory store, N=${N}`,
    () =>
      Effect.gen(function* () {
        const next = yield* MessageSessionStore.pipe(Effect.provide(MemoryStore.layer()));
        yield* measure("hashmap", next);
        const previous = yield* copyOnWriteStore();
        yield* measure("copy-on-write-map", previous);
      }),
    120_000,
  );

  bench("interaction id codec, 200k", () =>
    Effect.sync(() => {
      const start = now();
      let total = 0;
      for (let i = 0; i < 200_000; i++) {
        const encoded = encodeInteractionId("0123456789abcdef", i, `a${i}`);
        total += parseInteractionId(encoded)?.version ?? 0;
      }
      console.log(
        JSON.stringify({ label: "interaction-id-codec", n: 200_000, ms: now() - start, total }),
      );
    }));
});

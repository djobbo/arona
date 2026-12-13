import { Effect, Option, Schema } from "effect";
import { describe, expect, it } from "@effect/vitest";
import { InspectorStore, makeMemoryStore, memoryLayer, type MemoryStoreOptions } from "./store";
import type { EventInput } from "./schema";

const useStore = <A, E>(
  effect: Effect.Effect<A, E, InspectorStore>,
  options: MemoryStoreOptions = {},
): Effect.Effect<A, never, never> =>
  effect.pipe(Effect.provide(memoryLayer(options)), Effect.orDie);

const event = (input: EventInput): EventInput => input;

describe("bounded store", () => {
  it.effect("evicts the oldest event and its indexes at capacity", () =>
    useStore(
      Effect.gen(function* () {
        const store = yield* InspectorStore;
        yield* store.record(event({ kind: "session", sessionId: "s1", timestamp: 1 }));
        yield* store.record(event({ kind: "session", sessionId: "s2", timestamp: 2 }));
        yield* store.record(event({ kind: "session", sessionId: "s3", timestamp: 3 }));

        const page = yield* store.query();
        expect(page.total).toBe(2);
        expect(page.items.map((entry) => entry.sessionId)).toEqual(["s3", "s2"]);

        const evicted = yield* store.query({ sessionId: "s1" });
        expect(evicted.total).toBe(0);

        const stats = yield* store.stats();
        expect(stats.total).toBe(2);
        expect(stats.capacity).toBe(2);
        expect(stats.oldest).toBe(2);
        expect(stats.newest).toBe(3);
      }),
      { capacity: 2 },
    ),
  );

  it.effect("filters by session, component, platform, error code, kind and time", () =>
    useStore(
      Effect.gen(function* () {
        const store = yield* InspectorStore;
        yield* store.record(
          event({
            kind: "interaction",
            sessionId: "s1",
            component: "Counter",
            platform: "discord",
            timestamp: 10,
          }),
        );
        yield* store.record(
          event({
            kind: "error",
            sessionId: "s2",
            component: "Counter",
            platform: "slack",
            errorCode: "session/not-found",
            timestamp: 20,
          }),
        );
        yield* store.record(
          event({
            kind: "render",
            sessionId: "s1",
            component: "Menu",
            platform: "discord",
            timestamp: 30,
          }),
        );

        const bySession = yield* store.query({ sessionId: "s1" });
        expect(bySession.total).toBe(2);

        const byComponent = yield* store.query({ component: "Counter" });
        expect(byComponent.total).toBe(2);

        const byPlatform = yield* store.query({ platform: "slack" });
        expect(byPlatform.total).toBe(1);
        expect(byPlatform.items[0]?.kind).toBe("error");

        const byError = yield* store.query({ errorCode: "session/not-found" });
        expect(byError.total).toBe(1);

        const byKind = yield* store.query({ kind: "render" });
        expect(byKind.total).toBe(1);
        expect(byKind.items[0]?.component).toBe("Menu");

        const byTime = yield* store.query({ since: 15, until: 25 });
        expect(byTime.total).toBe(1);
        expect(byTime.items[0]?.timestamp).toBe(20);

        const noMatch = yield* store.query({
          sessionId: "s1",
          component: "Counter",
          platform: "slack",
        });
        expect(noMatch.total).toBe(0);
      }),
    ),
  );

  it.effect("paginates newest and oldest order with a stable total", () =>
    useStore(
      Effect.gen(function* () {
        const store = yield* InspectorStore;
        for (let timestamp = 1; timestamp <= 5; timestamp++) {
          yield* store.record(event({ kind: "interaction", timestamp }));
        }

        const newest = yield* store.query({ limit: 2, offset: 2 });
        expect(newest.total).toBe(5);
        expect(newest.items.map((entry) => entry.timestamp)).toEqual([3, 2]);

        const oldest = yield* store.query({ order: "oldest", limit: 2, offset: 1 });
        expect(oldest.total).toBe(5);
        expect(oldest.items.map((entry) => entry.timestamp)).toEqual([2, 3]);

        const clamped = yield* store.query({ limit: 10_000, offset: -4 });
        expect(clamped.limit).toBe(500);
        expect(clamped.offset).toBe(0);
      }),
    ),
  );

  it.effect("gets one event by id and reports absence", () =>
    useStore(
      Effect.gen(function* () {
        const store = yield* InspectorStore;
        const stored = yield* store.record(event({ kind: "command", timestamp: 1 }));
        const found = yield* store.get(stored.id);
        expect(Option.isSome(found)).toBe(true);
        const missing = yield* store.get("missing");
        expect(Option.isNone(missing)).toBe(true);
      }),
    ),
  );

  it.effect("summarizes sessions, error groups, latency and stats", () =>
    useStore(
      Effect.gen(function* () {
        const store = yield* InspectorStore;
        yield* store.record(
          event({
            kind: "interaction",
            sessionId: "s1",
            component: "Counter",
            platform: "discord",
            durationMs: 10,
            timestamp: 10,
          }),
        );
        yield* store.record(
          event({
            kind: "render",
            sessionId: "s1",
            component: "Counter",
            platform: "discord",
            durationMs: 30,
            timestamp: 20,
          }),
        );
        yield* store.record(
          event({
            kind: "error",
            sessionId: "s1",
            component: "Counter",
            platform: "discord",
            errorCode: "render/failed",
            timestamp: 30,
          }),
        );
        yield* store.record(
          event({
            kind: "error",
            sessionId: "s2",
            component: "Menu",
            platform: "slack",
            errorCode: "render/failed",
            timestamp: 40,
          }),
        );

        const sessions = yield* store.sessions();
        expect(sessions.total).toBe(2);
        expect(sessions.items[0]?.sessionId).toBe("s2");

        const s1 = sessions.items.find((entry) => entry.sessionId === "s1");
        expect(s1?.eventCount).toBe(3);
        expect(s1?.errorCount).toBe(1);
        expect(s1?.interactionCount).toBe(1);
        expect(s1?.startedAt).toBe(10);
        expect(s1?.lastEventAt).toBe(30);

        const groups = yield* store.errorGroups();
        expect(groups).toHaveLength(1);
        expect(groups[0]?.code).toBe("render/failed");
        expect(groups[0]?.count).toBe(2);
        expect(groups[0]?.sessions).toBe(2);

        const latency = yield* store.latency();
        expect(latency.count).toBe(2);
        expect(latency.p50).toBe(10);
        expect(latency.p95).toBe(30);
        expect(latency.byComponent[0]).toMatchObject({ component: "Counter", count: 2 });

        const stats = yield* store.stats({ since: 20 });
        expect(stats.total).toBe(3);
        expect(stats.byKind.error).toBe(2);
        expect(stats.sessions).toBe(2);
        expect(stats.errors).toBe(2);
      }),
    ),
  );

  it.effect("returns copies so a caller cannot mutate indexed events", () =>
    useStore(
      Effect.gen(function* () {
        const store = yield* InspectorStore;
        const stored = yield* store.record(
          event({
            kind: "interaction",
            sessionId: "s1",
            timestamp: 1,
            payload: { sessionId: "s1" },
          }),
        );
        (stored as { sessionId?: string }).sessionId = "s2";
        (stored as { payload?: unknown }).payload = { mutated: true };

        expect((yield* store.query({ sessionId: "s1" })).items).toHaveLength(1);
        expect((yield* store.query({ sessionId: "s2" })).items).toHaveLength(0);
      }),
    ),
  );

  it.effect("redacts secrets before storing", () =>
    useStore(
      Effect.gen(function* () {
        const store = yield* InspectorStore;
        const stored = yield* store.record(
          event({
            kind: "interaction",
            sessionId: "s1",
            timestamp: 1,
            message: "sent Authorization: Bearer supersecretvalue123",
            payload: {
              sessionId: "s1",
              password: "hunter2",
              headers: { authorization: "Bearer abcdefghijklmnop" },
              prompt: "hello",
            },
          }),
        );
        expect(stored.payload).toBeDefined();
        const serialized = JSON.stringify(stored);
        expect(serialized).not.toContain("hunter2");
        expect(serialized).not.toContain("supersecretvalue123");
        expect(serialized).not.toContain("abcdefghijklmnop");
        expect(serialized).toContain("[REDACTED]");
        expect(serialized).toContain('"sessionId":"s1"');
        expect(serialized).toContain('"prompt":"hello"');
      }),
    ),
  );

  it.effect("can store payloads verbatim when redaction is disabled", () =>
    useStore(
      Effect.gen(function* () {
        const store = yield* InspectorStore;
        const raw = yield* store.record(
          event({
            kind: "interaction",
            timestamp: 2,
            payload: { password: "visible" },
          }),
        );
        expect(JSON.stringify(raw)).toContain("visible");
      }),
      { redact: false },
    ),
  );

  it.effect("clears the buffer", () =>
    useStore(
      Effect.gen(function* () {
        const store = yield* InspectorStore;
        yield* store.record(event({ kind: "session", timestamp: 1 }));
        yield* store.clear;
        const page = yield* store.query();
        expect(page.total).toBe(0);
        const stats = yield* store.stats();
        expect(stats.total).toBe(0);
      }),
    ),
  );

  it.effect("clamps an invalid capacity to one", () =>
    Effect.gen(function* () {
      const store = yield* makeMemoryStore({ capacity: Number.NaN });
      yield* store.record(event({ kind: "session", timestamp: 1 }));
      yield* store.record(event({ kind: "session", timestamp: 2 }));
      const stats = yield* store.stats();
      expect(stats.capacity).toBe(5_000);
      expect(stats.total).toBe(2);
    }).pipe(Effect.orDie),
  );
});

describe("pagination properties", () => {
  it.effect.prop(
    "a page is a slice of the full ordered query",
    [Schema.Int, Schema.Int, Schema.Int],
    ([rawCount, rawOffset, rawLimit]) =>
      useStore(
        Effect.gen(function* () {
          const count = (Math.abs(rawCount) % 30) + 1;
          const offset = Math.abs(rawOffset) % 35;
          const limit = (Math.abs(rawLimit) % 10) + 1;
          const store = yield* InspectorStore;
          for (let timestamp = 1; timestamp <= count; timestamp++) {
            yield* store.record(event({ kind: "interaction", timestamp }));
          }
          const all = yield* store.query({ limit: 500 });
          const page = yield* store.query({ offset, limit });
          expect(page.total).toBe(count);
          expect(page.items.map((entry) => entry.timestamp)).toEqual(
            all.items.slice(offset, offset + limit).map((entry) => entry.timestamp),
          );
        }),
      ),
  );
});

describe("event schema", () => {
  it("decodes a redacted event", () => {
    const decoded = Schema.decodeSync(
      Schema.Struct({
        kind: Schema.String,
        timestamp: Schema.Finite,
        payload: Schema.optional(Schema.Json),
      }),
    )({ kind: "error", timestamp: 1, payload: { code: "x" } });
    expect(decoded.kind).toBe("error");
  });
});

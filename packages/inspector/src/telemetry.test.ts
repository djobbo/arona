import { Effect, Exit, Schema } from "effect";
import { describe, expect, it } from "@effect/vitest";
import { InspectorStore, makeMemoryStore } from "./store";
import { observe } from "./telemetry";

class TestFailure extends Schema.TaggedError<TestFailure, { readonly brand: unique symbol }>()(
  "TestFailure",
  {
    message: Schema.String,
  },
) {}

describe("telemetry integration", () => {
  it.effect("records a latency event and preserves the success value", () =>
    Effect.gen(function* () {
      const store = yield* makeMemoryStore();
      const value = yield* observe(Effect.succeed(42), {
        name: "counter.render",
        sessionId: "s1",
        component: "Counter",
        platform: "discord",
        attributes: { "arona.component": "Counter" },
      }).pipe(Effect.provideService(InspectorStore, store));

      expect(value).toBe(42);
      const page = yield* store.query({ kind: "latency" }).pipe(Effect.orDie);
      expect(page.total).toBe(1);
      expect(page.items[0]?.sessionId).toBe("s1");
      expect(page.items[0]?.component).toBe("Counter");
      expect(page.items[0]?.platform).toBe("discord");
      expect(page.items[0]?.outcome).toBe("ok");
      expect(page.items[0]?.durationMs).toBeGreaterThanOrEqual(0);
      expect(page.items[0]?.attributes?.["arona.component"]).toBe("Counter");
    }).pipe(Effect.orDie),
  );

  it.effect("records an error event and re-raises the original cause", () =>
    Effect.gen(function* () {
      const store = yield* makeMemoryStore();
      const exit = yield* observe(Effect.fail(new TestFailure({ message: "boom" })), {
        name: "counter.interaction",
        sessionId: "s1",
        component: "Counter",
      }).pipe(Effect.provideService(InspectorStore, store), Effect.exit);

      expect(Exit.isFailure(exit)).toBe(true);
      const errors = yield* store.query({ kind: "error" }).pipe(Effect.orDie);
      expect(errors.total).toBe(1);
      expect(errors.items[0]?.sessionId).toBe("s1");
      expect(errors.items[0]?.errorCode).toBeDefined();
      expect(errors.items[0]?.message).toBe("counter.interaction failed");

      const latency = yield* store.query({ kind: "latency" }).pipe(Effect.orDie);
      expect(latency.total).toBe(1);
      expect(latency.items[0]?.outcome).toBe("error");
    }).pipe(Effect.orDie),
  );
});

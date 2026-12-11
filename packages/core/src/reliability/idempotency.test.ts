import { Duration, Effect, Ref } from "effect";
import { describe, expect, it } from "vite-plus/test";
import { idempotencyKey, makeIdempotency, stableDigest } from "./idempotency";

describe("stableDigest", () => {
  it("is independent of object key order", () => {
    expect(stableDigest({ a: 1, b: [2, 3] })).toBe(stableDigest({ b: [2, 3], a: 1 }));
  });

  it("separates different values and types", () => {
    expect(stableDigest("1")).not.toBe(stableDigest(1));
    expect(stableDigest([1, 2])).not.toBe(stableDigest([2, 1]));
    expect(stableDigest({ a: 1 })).not.toBe(stableDigest({ a: 2 }));
  });

  it("handles cycles without recursing forever", () => {
    const value: Record<string, unknown> = { name: "cycle" };
    value["self"] = value;
    expect(stableDigest(value)).toHaveLength(16);
  });
});

describe("idempotencyKey", () => {
  it("is stable, scoped, and derived from every part", () => {
    const first = idempotencyKey("discord.editMessage", "channel", "message", 1);
    expect(idempotencyKey("discord.editMessage", "channel", "message", 1)).toBe(first);
    expect(idempotencyKey("slack.chat.update", "channel", "message", 1)).not.toBe(first);
    expect(idempotencyKey("discord.editMessage", "channel", "message", 2)).not.toBe(first);
    expect(first.startsWith("arona:discord.editMessage:")).toBe(true);
  });
});

describe("makeIdempotency", () => {
  it("executes once per live key and reports its size", () =>
    Effect.runPromise(
      Effect.gen(function* () {
        const idempotency = yield* makeIdempotency<number>({
          capacity: 10,
          timeToLive: Duration.minutes(1),
          now: () => 0,
        });
        const runs = yield* Ref.make(0);
        const work = Ref.updateAndGet(runs, (current) => current + 1);

        expect(yield* idempotency.once("key", work)).toBe(1);
        expect(yield* idempotency.once("key", work)).toBe(1);
        expect(yield* idempotency.once("other", work)).toBe(2);
        expect(yield* idempotency.size).toBe(2);
      }),
    ));
});

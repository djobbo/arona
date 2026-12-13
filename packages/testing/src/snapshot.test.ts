import { Cause, Effect, Exit, Option } from "effect";
import { describe, expect, it } from "@effect/vitest";
import { SnapshotMismatchError } from "./error";
import {
  canonicalize,
  diffSnapshots,
  expectSnapshot,
  snapshotText,
  stableSnapshot,
} from "./snapshot";

const payload = (id: string, ts: string) => ({
  components: [
    { type: 2, custom_id: `${id}-1`, label: "Increment" },
    { type: 10, content: "Count: 1" },
  ],
  message: { id: ts },
});

describe("snapshots", () => {
  it("normalizes volatile ids by first appearance", () => {
    const first = stableSnapshot(payload("runtime-a", "123456789012345678"));
    const second = stableSnapshot(payload("runtime-b", "987654321098765432"));
    expect(first).toEqual(second);
  });

  it("canonicalizes object keys for a stable text rendering", () => {
    expect(snapshotText({ b: 1, a: 2 })).toBe(snapshotText({ a: 2, b: 1 }));
    expect(canonicalize({ b: 1, a: 2 })).toEqual({ a: 2, b: 1 });
  });

  it("reports a readable line diff", () => {
    const diff = diffSnapshots({ content: "Count: 0" }, { content: "Count: 1" });
    expect(diff).toContain('-   "content": "Count: 0"');
    expect(diff).toContain('+   "content": "Count: 1"');
  });

  it.effect("accepts a matching snapshot after stabilization", () =>
    expectSnapshot(
      payload("runtime-a", "123456789012345678"),
      payload("runtime-b", "987654321098765432"),
    ),
  );

  it.effect("explains a mismatch with a diff and both payloads", () =>
    Effect.gen(function* () {
      const exit = yield* Effect.exit(expectSnapshot({ content: "a" }, { content: "b" }));
      expect(Exit.isFailure(exit)).toBe(true);
      if (Exit.isFailure(exit)) {
        const error = Option.getOrUndefined(Cause.findErrorOption(exit.cause));
        expect(error).toBeInstanceOf(SnapshotMismatchError);
        if (error instanceof SnapshotMismatchError) expect(error.diff).toContain('"content"');
      }
    }),
  );
});

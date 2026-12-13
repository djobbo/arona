import { Effect } from "effect";
import { describe, expect, it } from "@effect/vitest";
import { fieldsOf, sessionOf } from "./codec";
import type { MessageSession } from "./schema";

const session = (overrides: Partial<MessageSession> = {}): MessageSession => ({
  id: "session-1",
  version: 3,
  status: "active",
  component: "Counter",
  build: "test",
  props: { label: "Count" },
  state: { "/Counter": { count: 2 } },
  timers: [{ id: "tick", kind: "every", dueAt: 10, intervalMs: 5, message: {} }],
  message: { id: "message-1", channelId: "channel-1", guildId: "guild-1" },
  ephemeral: false,
  createdAt: 1,
  updatedAt: 2,
  expiresAt: 100,
  lastInteractionId: "interaction-1",
  ...overrides,
});

describe("session field codec", () => {
  it.effect("round-trips every field", () =>
    Effect.gen(function* () {
      const original = session();
      const decoded = yield* sessionOf(fieldsOf(original, { rev: 4 }), "test");
      expect(decoded).toEqual(original);
      expect(fieldsOf(original, { rev: 4 }).rev).toBe(4);
    }),
  );

  it.effect("keeps an absent state, timers, message and expiry absent", () =>
    Effect.gen(function* () {
      const original = session({
        state: undefined,
        timers: undefined,
        message: undefined,
        expiresAt: undefined,
        lastInteractionId: undefined,
      });
      const fields = fieldsOf(original);
      expect(fields.state).toBeUndefined();
      expect(fields.timers).toBeUndefined();
      expect(fields.messageId).toBeUndefined();
      expect(yield* sessionOf(fields, "test")).toEqual(original);
    }),
  );

  it.effect("reports a malformed json field with its context", () =>
    Effect.gen(function* () {
      const exit = yield* Effect.exit(sessionOf({ ...fieldsOf(session()), props: "{" }, "test"));
      expect(exit._tag).toBe("Failure");
    }),
  );
});

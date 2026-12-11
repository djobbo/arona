import { Effect, Exit } from "effect";
import { describe, expect, it } from "@effect/vitest";
import {
  Recorder,
  Timeline,
  decodeTimeline,
  encodeTimeline,
  redactTimeline,
  type TimelineEvent,
} from "./index";

const events: ReadonlyArray<TimelineEvent> = [
  {
    _tag: "Mount",
    seq: 0,
    at: 10,
    platform: "discord",
    component: "Counter",
    props: { count: 0 },
  },
  {
    _tag: "Send",
    seq: 1,
    at: 11,
    platform: "discord",
    payload: {
      content: "Count: 0",
      token: "super-secret",
      nested: { authorization: "Bearer abc", keep: "visible" },
    },
  },
  {
    _tag: "Interaction",
    seq: 2,
    at: 12,
    platform: "discord",
    interaction: { _tag: "Button", customId: "counter" },
  },
  {
    _tag: "Edit",
    seq: 3,
    at: 20,
    platform: "discord",
    payload: { content: "Count: 1" },
  },
];

const timeline = (): Timeline => ({ version: 1, events });

describe("recorder", () => {
  it.effect("stamps events with an increasing sequence and time", () =>
    Effect.gen(function* () {
      const recorder = yield* Recorder.make;
      yield* recorder.record({
        _tag: "Mount",
        platform: "slack",
        component: "Counter",
        props: { count: 0 },
      });
      yield* recorder.record({
        _tag: "Interaction",
        platform: "slack",
        interaction: { _tag: "SlackAction", actionId: "counter" },
      });
      const recorded = yield* recorder.timeline;
      expect(recorded.events.map((event) => event.seq)).toEqual([0, 1]);
      expect(recorded.events[0]?.at).toBeGreaterThanOrEqual(0);
      expect(recorded.events[1]?.at).toBeGreaterThanOrEqual(recorded.events[0]?.at ?? 0);
    }),
  );

  it.effect("round-trips a timeline through a JSON fixture", () =>
    Effect.gen(function* () {
      const encoded = encodeTimeline(timeline());
      const decoded = yield* decodeTimeline(encoded);
      expect(decoded).toEqual(timeline());
    }),
  );

  it.effect("rejects a malformed fixture with a typed error", () =>
    Effect.gen(function* () {
      const exit = yield* Effect.exit(decodeTimeline('{"version":1,"events":[{"_tag":"Send"}]}'));
      expect(Exit.isFailure(exit)).toBe(true);
    }),
  );

  it.effect("redacts sensitive keys and literal values without changing shape", () =>
    Effect.gen(function* () {
      const redacted = redactTimeline(timeline(), { values: ["Count: 1"] });
      const send = redacted.events[1];
      expect(send?._tag).toBe("Send");
      if (send?._tag === "Send") {
        expect(send.payload).toEqual({
          content: "Count: 0",
          token: "[REDACTED]",
          nested: { authorization: "[REDACTED]", keep: "visible" },
        });
      }
      const edit = redacted.events[3];
      if (edit?._tag === "Edit") expect(edit.payload).toEqual({ content: "[REDACTED]" });
      expect(redacted.events.map((event) => event.seq)).toEqual([0, 1, 2, 3]);
      expect(encodeTimeline(redacted)).not.toContain("super-secret");
      expect(encodeTimeline(redacted)).not.toContain("Bearer abc");
    }),
  );
});

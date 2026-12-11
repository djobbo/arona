import { describe, expect, it } from "@effect/vitest";
import { Effect, type Schema } from "effect";
import { PayloadUnsupported } from "./errors";
import { explainPayload } from "./payload";

const discordPayload = {
  components: [
    {
      type: 17,
      components: [
        { type: 10, content: "Release notes" },
        {
          type: 1,
          components: [
            { type: 2, style: 1, custom_id: "deploy", label: "Deploy" },
            { type: 2, style: 2, custom_id: "cancel", label: "Cancel" },
          ],
        },
      ],
    },
  ],
};

const slackPayload = [
  {
    type: "section",
    text: { type: "mrkdwn", text: "Release notes" },
    accessory: {
      type: "button",
      action_id: "open",
      text: { type: "plain_text", text: "Open" },
    },
  },
  { type: "divider" },
];

describe("payload explanation", () => {
  it.effect("counts Discord components and lists interactive ids", () =>
    Effect.gen(function* () {
      const output = yield* explainPayload({ platform: "discord", payload: discordPayload });
      expect(output.nodeCount).toBeGreaterThan(0);
      expect(output.summary).toContain("5 Discord components");
      expect(output.counts).toContainEqual({ kind: "button", count: 2 });
      expect(output.counts).toContainEqual({ kind: "text display", count: 1 });
      expect(output.interactive.map((entry) => entry.id)).toEqual(["deploy", "cancel"]);
      expect(output.warnings).toEqual([]);
    }),
  );

  it.effect("warns about duplicate ids", () =>
    Effect.gen(function* () {
      const output = yield* explainPayload({
        platform: "discord",
        payload: {
          type: 1,
          components: [
            { type: 2, custom_id: "same", label: "A" },
            { type: 2, custom_id: "same", label: "B" },
          ],
        },
      });
      expect(output.warnings.some((warning) => warning.includes("same"))).toBe(true);
    }),
  );

  it.effect("warns about a button with no id and no url", () =>
    Effect.gen(function* () {
      const output = yield* explainPayload({
        platform: "discord",
        payload: { type: 1, components: [{ type: 2, label: "Orphan" }] },
      });
      expect(output.warnings.some((warning) => warning.includes("cannot be routed"))).toBe(true);
    }),
  );

  it.effect("warns about oversized text", () =>
    Effect.gen(function* () {
      const output = yield* explainPayload({
        platform: "discord",
        payload: { type: 10, content: "x".repeat(4_001) },
      });
      expect(output.warnings.some((warning) => warning.includes("4000"))).toBe(true);
    }),
  );

  it.effect("explains Slack blocks", () =>
    Effect.gen(function* () {
      const output = yield* explainPayload({ platform: "slack", payload: slackPayload });
      expect(output.summary).toContain("Slack block");
      expect(output.counts).toContainEqual({ kind: "section", count: 1 });
      expect(output.interactive).toEqual([{ kind: "button", id: "open", label: "Open" }]);
    }),
  );

  it.effect("refuses a payload that is not an object or array", () =>
    Effect.gen(function* () {
      const error = yield* explainPayload({ platform: "discord", payload: "not json" }).pipe(
        Effect.flip,
      );
      expect(error).toBeInstanceOf(PayloadUnsupported);
      expect(error.message).toContain("JSON object or array");
    }),
  );

  it.effect("stops at the depth cap", () =>
    Effect.gen(function* () {
      const nested = (depth: number, value: Schema.Json): Schema.Json =>
        depth === 0 ? value : { type: 17, components: [nested(depth - 1, value)] };
      const payload = nested(40, { type: 10, content: "leaf" });
      const output = yield* explainPayload({ platform: "discord", payload });
      expect(output.warnings.some((warning) => warning.includes("deeper"))).toBe(true);
    }),
  );
});

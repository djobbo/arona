import { Effect, Schema } from "effect";
import { describe, expect, it } from "@effect/vitest";
import { messageSchema } from "./schema";

const Message = Schema.Union([
  Schema.TaggedStruct("Increment", { by: Schema.Int }),
  Schema.TaggedStruct("Reset", {}),
]);

describe("messageSchema", () => {
  it.effect("builds a decodable example for every tag", () =>
    Effect.gen(function* () {
      const result = yield* messageSchema(Message, undefined);

      expect(result.examples).toHaveLength(2);
      expect(result.examples[0]).toMatchObject({
        tag: "Increment",
        message: { _tag: "Increment", by: 0 },
      });
      expect(result.examples[1]).toMatchObject({
        tag: "Reset",
        message: { _tag: "Reset" },
      });
      for (const example of result.examples) {
        expect(example.invalid).toBeUndefined();
      }
    }),
  );

  it.effect("narrows to one tag and reports unknown tags", () =>
    Effect.gen(function* () {
      const only = yield* messageSchema(Message, "Reset");
      expect(only.examples).toHaveLength(1);
      expect(only.examples[0]).toMatchObject({ tag: "Reset", message: { _tag: "Reset" } });

      const failure = yield* Effect.match(messageSchema(Message, "Missing"), {
        onFailure: (error) => error,
        onSuccess: () => "unexpected",
      });
      expect(failure).toContain("No message _tag Missing");
    }),
  );
});

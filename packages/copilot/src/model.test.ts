import { describe, expect, it } from "@effect/vitest";
import { Effect, Ref } from "effect";
import { ModelOutputInvalid, ModelUnavailable, SpecInvalid } from "./errors";
import {
  type CodeModel,
  constant,
  describeComponent,
  fake,
  proposeSpec,
  renderFromPrompt,
  stripFence,
} from "./model";
import { fixtureSpecs } from "../fixtures/specs";
import { mapSpec } from "./map";

const counterJson = JSON.stringify({
  pattern: "counter",
  name: "ClickCounter",
  initial: 3,
  step: 2,
});

describe("code model seam", () => {
  it.effect("records every request and answers deterministically", () =>
    Effect.gen(function* () {
      const { model, calls } = yield* fake({ "*": "ok" });
      const first = yield* model.complete({ task: "a", system: "s", prompt: "p" });
      const second = yield* model.complete({ task: "a", system: "s", prompt: "p" });
      expect(first).toEqual(second);
      const recorded = yield* Ref.get(calls);
      expect(recorded.map((request) => request.task)).toEqual(["a", "a"]);
    }),
  );

  it.effect("fails with ModelUnavailable when the fake has no answer", () =>
    Effect.gen(function* () {
      const { model } = yield* fake({});
      const error = yield* model
        .complete({ task: "missing", system: "s", prompt: "p" })
        .pipe(Effect.flip);
      expect(error).toBeInstanceOf(ModelUnavailable);
      expect(error.message).toContain("missing");
    }),
  );

  it("strips one Markdown fence but leaves the answer alone otherwise", () => {
    expect(stripFence('```json\n{"a":1}\n```')).toBe('{"a":1}');
    expect(stripFence('  {"a":1}  ')).toBe('{"a":1}');
    expect(stripFence("```\nline\nline\n```")).toBe("line\nline");
  });

  it.effect("proposes a spec, validates it, and renders it", () =>
    Effect.gen(function* () {
      const model = constant(counterJson);
      const spec = yield* proposeSpec(model, "a counter that starts at three");
      expect(spec.name).toBe("ClickCounter");
      const rendered = yield* renderFromPrompt(model, "a counter that starts at three");
      expect(rendered.source).toContain("count: 3");
      expect(rendered.source).toContain("count + 2");
    }),
  );

  it.effect("accepts a fenced answer", () =>
    Effect.gen(function* () {
      const spec = yield* proposeSpec(constant("```json\n" + counterJson + "\n```"), "count");
      expect(spec.pattern).toBe("counter");
    }),
  );

  it.effect("rejects an unknown key in a proposed spec", () =>
    Effect.gen(function* () {
      const model = constant(JSON.stringify({ pattern: "counter", name: "Bad", extra: true }));
      const error = yield* proposeSpec(model, "count").pipe(Effect.flip);
      expect(error).toBeInstanceOf(ModelOutputInvalid);
      if (!(error instanceof ModelOutputInvalid)) return;
      expect(error.task).toBe("propose-spec");
      expect(error.message.length).toBeGreaterThan(0);
    }),
  );

  it.effect("rejects malformed JSON", () =>
    Effect.gen(function* () {
      const error = yield* proposeSpec(constant("not json"), "count").pipe(Effect.flip);
      expect(error).toBeInstanceOf(ModelOutputInvalid);
    }),
  );

  it.effect("rejects an empty answer", () =>
    Effect.gen(function* () {
      const error = yield* proposeSpec(constant("   "), "count").pipe(Effect.flip);
      expect(error).toBeInstanceOf(ModelOutputInvalid);
      expect(error.message).toContain("empty");
    }),
  );

  it.effect("rejects a structurally valid but semantically invalid spec", () =>
    Effect.gen(function* () {
      const model = constant(JSON.stringify({ pattern: "counter", name: "lowercase" }));
      const error = yield* proposeSpec(model, "count").pipe(Effect.flip);
      expect(error).toBeInstanceOf(SpecInvalid);
      if (!(error instanceof SpecInvalid)) return;
      expect(error.path).toBe("name");
    }),
  );

  it.effect("describes generated source against a closed answer schema", () =>
    Effect.gen(function* () {
      const model = constant(
        JSON.stringify({ summary: "A counter.", risks: ["State is in memory."] }),
      );
      const rendered = mapSpec(fixtureSpecs[0]!.spec);
      const explanation = yield* describeComponent(model, rendered);
      expect(explanation.summary).toBe("A counter.");
      expect(explanation.risks).toHaveLength(1);
    }),
  );

  it.effect("rejects an explanation with extra keys", () =>
    Effect.gen(function* () {
      const model = constant(JSON.stringify({ summary: "x", risks: [], extra: 1 }));
      const rendered = mapSpec(fixtureSpecs[0]!.spec);
      const error = yield* describeComponent(model, rendered).pipe(Effect.flip);
      expect(error).toBeInstanceOf(ModelOutputInvalid);
      if (!(error instanceof ModelOutputInvalid)) return;
      expect(error.task).toBe("describe-component");
    }),
  );

  it.effect("surfaces a provider failure as a typed error, not a defect", () =>
    Effect.gen(function* () {
      const offline: CodeModel = {
        name: "offline",
        complete: () =>
          Effect.fail(
            new ModelUnavailable({ model: "offline", message: "No credentials configured." }),
          ),
      };
      const error = yield* proposeSpec(offline, "count").pipe(Effect.flip);
      expect(error).toBeInstanceOf(ModelUnavailable);
    }),
  );
});

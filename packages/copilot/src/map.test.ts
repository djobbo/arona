import { readFileSync } from "node:fs";
import { describe, expect, it } from "@effect/vitest";
import { Effect, Schema } from "effect";
import { fixtureSpecs } from "../fixtures/specs";
import { SpecInvalid } from "./errors";
import { mapSpec, renderSpec } from "./map";
import { CounterSpec, PollSpec } from "./spec";

const fixture = (file: string): string =>
  readFileSync(new URL(`../fixtures/${file}`, import.meta.url), "utf8");

describe("deterministic mapper", () => {
  it("matches every committed fixture byte for byte", () => {
    for (const { file, spec } of fixtureSpecs) {
      expect(mapSpec(spec).source, `${file} drifted from its spec`).toBe(fixture(file));
    }
  });

  it("renders without a model, clock, or network", () => {
    const first = mapSpec(fixtureSpecs[0]!.spec);
    const second = mapSpec(fixtureSpecs[0]!.spec);
    expect(second.source).toBe(first.source);
    expect(first.filename).toBe("counter.ts");
    expect(first.elements).toContain("Button");
  });

  it.effect("renderSpec decodes typed input and renders the same source", () =>
    Effect.gen(function* () {
      const spec = fixtureSpecs[1]!.spec;
      const rendered = yield* renderSpec(spec);
      expect(rendered.source).toBe(fixture("poll.ts"));
      expect(rendered.pattern).toBe("poll");
    }),
  );

  it.effect("rejects an unknown key instead of guessing", () =>
    Effect.gen(function* () {
      const error = yield* renderSpec({
        pattern: "counter",
        name: "Counter",
        initial: 0,
        surprise: true,
      }).pipe(Effect.flip);
      expect(error).toBeInstanceOf(SpecInvalid);
      expect(error.path).toBe("$");
      expect(error.message.length).toBeGreaterThan(0);
    }),
  );

  it.effect("rejects a non-PascalCase component name with a hint", () =>
    Effect.gen(function* () {
      const error = yield* renderSpec({ pattern: "counter", name: "counter" }).pipe(Effect.flip);
      expect(error.path).toBe("name");
      expect(error.hint).toContain("Counter");
    }),
  );

  it.effect("rejects a poll with one option", () =>
    Effect.gen(function* () {
      const error = yield* renderSpec({
        pattern: "poll",
        name: "Poll",
        question: "Which?",
        options: [{ value: "a", label: "A" }],
      }).pipe(Effect.flip);
      expect(error.path).toBe("options");
      expect(error.message).toContain("2-25");
    }),
  );

  it.effect("rejects a form with more than five fields", () =>
    Effect.gen(function* () {
      const fields = Array.from({ length: 6 }, (_value, index) => ({
        kind: "text" as const,
        name: `field_${index}`,
        label: `Field ${index}`,
      }));
      const error = yield* renderSpec({
        pattern: "form",
        name: "LongForm",
        title: "Long",
        fields,
      }).pipe(Effect.flip);
      expect(error.path).toBe("fields");
      expect(error.hint).toContain("5");
    }),
  );

  it.effect("rejects a zero step", () =>
    Effect.gen(function* () {
      const error = yield* renderSpec({
        pattern: "counter",
        name: "Counter",
        step: 0,
      }).pipe(Effect.flip);
      expect(error.path).toBe("step");
    }),
  );

  it("keeps the schema defaults out of the generated source", () => {
    const source = mapSpec({
      pattern: "counter",
      name: "Bare",
    }).source;
    expect(source).toContain("count: 0");
    expect(source).toContain("count + 1");
    expect(source).not.toContain("undefined");
    expect(source).not.toContain("NaN");
  });

  it("renders a slash command only when the spec asks for one", () => {
    const without = mapSpec({ pattern: "counter", name: "Quiet" }).source;
    expect(without).not.toContain("SlashCommand");
    const withCommand = mapSpec({
      pattern: "counter",
      name: "Loud",
      command: { name: "loud", description: "Counts loudly" },
    }).source;
    expect(withCommand).toContain('SlashCommand.make("loud"');
    expect(withCommand).toContain("component: Loud");
  });

  it("accepts a typed spec without decoding it again", () => {
    const spec = Schema.decodeSync(CounterSpec)({
      pattern: "counter",
      name: "Typed",
      initial: 10,
      step: -2,
    });
    const rendered = mapSpec(spec);
    expect(rendered.source).toContain("init: () => ({ count: 10 })");
    expect(rendered.source).toContain("count + -2");
  });

  it("treats every pattern as a closed, typed shape", () => {
    const poll = Schema.decodeSync(PollSpec)({
      pattern: "poll",
      name: "Survey",
      question: "Pick",
      options: [
        { value: "one", label: "One" },
        { value: "two", label: "Two" },
      ],
    });
    expect(mapSpec(poll).elements).toContain("Select");
  });
});

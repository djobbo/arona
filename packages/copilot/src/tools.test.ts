import { readFileSync } from "node:fs";
import { describe, expect, it } from "@effect/vitest";
import { Effect, Schema } from "effect";
import { fixtureSpecs } from "../fixtures/specs";
import { dispatch, dispatchAll } from "./dispatch";
import { SketchUnsupported, SpecInvalid, ToolInputInvalid, ToolNotFound } from "./errors";
import { ExplainPayloadOutput } from "./payload";
import { RepairOutput } from "./repair";
import { MigrateOutput } from "./migrate";
import { ListComponentsOutput } from "./catalog";
import { RenderedOutput, toolDescriptors, toolNames, tools } from "./tools";
import { TreeValidation } from "./tree";

const fixture = (file: string): string =>
  readFileSync(new URL(`../fixtures/${file}`, import.meta.url), "utf8");

describe("tool definitions", () => {
  it("publishes one descriptor per tool, with closed JSON Schemas", () => {
    expect(toolDescriptors.map((descriptor) => descriptor.name)).toEqual([...toolNames]);
    expect(toolDescriptors).toHaveLength(6);
    for (const descriptor of toolDescriptors) {
      expect(descriptor.title.length, descriptor.name).toBeGreaterThan(3);
      expect(descriptor.description.length, descriptor.name).toBeGreaterThan(40);
      expect(descriptor.inputSchema["type"], descriptor.name).toBe("object");
      expect(descriptor.outputSchema["type"], descriptor.name).toBe("object");
      expect(descriptor.annotations.readOnlyHint).toBe(true);
      expect(descriptor.annotations.destructiveHint).toBe(false);
      expect(descriptor.annotations.idempotentHint).toBe(true);
      expect(descriptor.annotations.openWorldHint).toBe(false);
    }
  });

  it("names every tool exactly once and dispatches through the registry", () => {
    expect(Object.keys(tools).sort()).toEqual([...toolNames].sort());
    expect(new Set(toolNames).size).toBe(toolNames.length);
  });

  it("publishes the enum of patterns in the render input schema", () => {
    const descriptor = toolDescriptors.find(
      (candidate) => candidate.name === "render_component_spec",
    );
    const text = JSON.stringify(descriptor?.inputSchema);
    for (const pattern of ["counter", "poll", "approval", "pagination", "form", "settings"]) {
      expect(text).toContain(pattern);
    }
  });
});

describe("in-process dispatch", () => {
  it.effect("lists components and returns decodable JSON", () =>
    Effect.gen(function* () {
      const result = yield* dispatch("list_components", {
        platform: "discord",
        query: "select",
      });
      const output = yield* Schema.decodeEffect(Schema.fromJsonString(ListComponentsOutput))(
        result.json,
      );
      expect(output.total).toBeGreaterThan(0);
      expect(output.components.every((component) => component.platform === "discord")).toBe(true);
      expect(result.text).toContain("component");
    }),
  );

  it.effect("renders the committed counter fixture", () =>
    Effect.gen(function* () {
      const result = yield* dispatch("render_component_spec", {
        spec: fixtureSpecs[0]!.spec,
      });
      const output = yield* Schema.decodeEffect(Schema.fromJsonString(RenderedOutput))(result.json);
      expect(output.source).toBe(fixture("counter.ts"));
      expect(result.text).toContain("```ts");
      expect(result.text).toContain("Generated");
    }),
  );

  it.effect("validates a tree", () =>
    Effect.gen(function* () {
      const result = yield* dispatch("validate_component_tree", {
        platform: "discord",
        nodes: [{ tag: "text", text: "hello" }],
      });
      const output = yield* Schema.decodeEffect(Schema.fromJsonString(TreeValidation))(result.json);
      expect(output.valid).toBe(true);
      expect(output.nodeCount).toBe(1);
    }),
  );

  it.effect("explains a payload", () =>
    Effect.gen(function* () {
      const result = yield* dispatch("explain_payload", {
        platform: "discord",
        payload: { type: 10, content: "hello" },
      });
      const output = yield* Schema.decodeEffect(Schema.fromJsonString(ExplainPayloadOutput))(
        result.json,
      );
      expect(output.counts).toEqual([{ kind: "text display", count: 1 }]);
    }),
  );

  it.effect("repairs a serializer error", () =>
    Effect.gen(function* () {
      const result = yield* dispatch("repair_serialization_error", {
        platform: "slack",
        message: "Section sec-1 must contain a Text or Markdown child",
      });
      const output = yield* Schema.decodeEffect(Schema.fromJsonString(RepairOutput))(result.json);
      expect(output.matched).toBe(true);
      expect(output.suggestion.code).toBe("section-text");
    }),
  );

  it.effect("migrates a sketch", () =>
    Effect.gen(function* () {
      const result = yield* dispatch("migrate_handler_sketch", {
        framework: "discord.js",
        sketch: `if (interaction.customId === "deploy:approve") { /* ... */ }\nif (interaction.customId === "deploy:deny") { /* ... */ }`,
        name: "DeployApproval",
      });
      const output = yield* Schema.decodeEffect(Schema.fromJsonString(MigrateOutput))(result.json);
      expect(output.pattern).toBe("approval");
      expect(output.code).toContain("export const DeployApproval");
    }),
  );

  it.effect("refuses an unknown tool with the available names", () =>
    Effect.gen(function* () {
      const error = yield* dispatch("summon_component", {}).pipe(Effect.flip);
      expect(error).toBeInstanceOf(ToolNotFound);
      if (!(error instanceof ToolNotFound)) return;
      expect(error.available).toEqual([...toolNames]);
    }),
  );

  it.effect("refuses tool input that does not match its schema", () =>
    Effect.gen(function* () {
      const error = yield* dispatch("render_component_spec", { spec: "counter" }).pipe(Effect.flip);
      expect(error).toBeInstanceOf(ToolInputInvalid);
      if (!(error instanceof ToolInputInvalid)) return;
      expect(error.tool).toBe("render_component_spec");
      expect(error.message.length).toBeGreaterThan(0);
    }),
  );

  it.effect("refuses excess keys instead of ignoring them", () =>
    Effect.gen(function* () {
      const error = yield* dispatch("list_components", { query: "text", surprise: 1 }).pipe(
        Effect.flip,
      );
      expect(error).toBeInstanceOf(ToolInputInvalid);
    }),
  );

  it.effect("surfaces a spec refusal unchanged", () =>
    Effect.gen(function* () {
      const error = yield* dispatch("render_component_spec", {
        spec: { pattern: "counter", name: "lowercase" },
      }).pipe(Effect.flip);
      expect(error).toBeInstanceOf(SpecInvalid);
      if (!(error instanceof SpecInvalid)) return;
      expect(error.path).toBe("name");
    }),
  );

  it.effect("surfaces a sketch refusal unchanged", () =>
    Effect.gen(function* () {
      const error = yield* dispatch("migrate_handler_sketch", {
        framework: "bolt",
        sketch: "app.message('hello', async ({ say }) => { await say('hi'); });",
      }).pipe(Effect.flip);
      expect(error).toBeInstanceOf(SketchUnsupported);
    }),
  );

  it.effect("is deterministic and order-preserving across calls", () =>
    Effect.gen(function* () {
      const calls = [
        { tool: "list_components", input: { platform: "slack" as const } },
        {
          tool: "repair_serialization_error",
          input: { platform: "discord" as const, message: "thumbnail must be a Section accessory" },
        },
      ];
      const first = yield* dispatchAll(calls);
      const second = yield* dispatchAll(calls);
      expect(first.map((result) => result.json)).toEqual(second.map((result) => result.json));
      expect(first.map((result) => result.tool)).toEqual([
        "list_components",
        "repair_serialization_error",
      ]);
    }),
  );

  it.effect("fails fast in dispatchAll", () =>
    Effect.gen(function* () {
      const error = yield* dispatchAll([
        { tool: "list_components", input: {} },
        { tool: "missing", input: {} },
      ]).pipe(Effect.flip);
      expect(error).toBeInstanceOf(ToolNotFound);
    }),
  );
});

import { Effect, Schema } from "effect";
import {
  type ComponentInfo,
  ListComponentsInput,
  ListComponentsOutput,
  listComponents,
} from "./catalog";
import { type ToolError, ToolInputInvalid, type ToolFailure } from "./errors";
import { renderSpec } from "./map";
import { MigrateInput, MigrateOutput, migrateSketch } from "./migrate";
import { ExplainPayloadInput, ExplainPayloadOutput, explainPayload } from "./payload";
import { RepairInput, RepairOutput, type RepairSuggestion, repairError } from "./repair";
import { ComponentSpec, SpecPattern } from "./spec";
import {
  TreeValidation,
  type TreeValidation as TreeValidationType,
  ValidateTreeInput,
  type ValidationIssue,
  validateTree,
} from "./tree";

/**
 * MCP-style tool definitions.
 *
 * A tool is a name, a description, a closed input schema, a closed output
 * schema, and an Effect-native handler. The same definition drives the
 * dispatcher and the JSON Schema an MCP server publishes.
 */

export const ToolAnnotations = Schema.Struct({
  readOnlyHint: Schema.Boolean,
  destructiveHint: Schema.Boolean,
  idempotentHint: Schema.Boolean,
  openWorldHint: Schema.Boolean,
});
export type ToolAnnotations = Schema.Schema.Type<typeof ToolAnnotations>;

const readOnly: ToolAnnotations = {
  readOnlyHint: true,
  destructiveHint: false,
  idempotentHint: true,
  openWorldHint: false,
};

/** One successful tool call, ready for MCP content blocks. */
export interface ToolResult {
  readonly tool: string;
  /** Markdown text for the model. */
  readonly text: string;
  /** The encoded output as JSON text. */
  readonly json: string;
}

/** A tool after its input and output types are erased at construction. */
export interface ErasedTool {
  readonly name: string;
  readonly title: string;
  readonly description: string;
  readonly annotations: ToolAnnotations;
  readonly inputSchema: Schema.Constraint;
  readonly outputSchema: Schema.Constraint;
  readonly run: (input: unknown) => Effect.Effect<ToolResult, ToolError>;
}

interface ToolConfig<I, O> {
  readonly name: string;
  readonly title: string;
  readonly description: string;
  readonly annotations: ToolAnnotations;
  readonly input: Schema.ConstraintDecoder<I, never>;
  readonly output: Schema.ConstraintCodec<O, O, never, never>;
  readonly handle: (input: I) => Effect.Effect<O, ToolFailure>;
  readonly format: (output: O) => string;
}

const makeTool = <I, O>(config: ToolConfig<I, O>): ErasedTool => ({
  name: config.name,
  title: config.title,
  description: config.description,
  annotations: config.annotations,
  inputSchema: config.input,
  outputSchema: config.output,
  run: (input) =>
    Effect.gen(function* () {
      const decoded = yield* Schema.decodeUnknownEffect(config.input, {
        onExcessProperty: "error",
      })(input).pipe(
        Effect.mapError(
          (error) => new ToolInputInvalid({ tool: config.name, message: error.message }),
        ),
      );
      const output = yield* config.handle(decoded);
      const encoded = yield* Schema.encodeEffect(config.output)(output).pipe(Effect.orDie);
      return {
        tool: config.name,
        text: config.format(output),
        json: JSON.stringify(encoded),
      };
    }),
});

/* Input and output schemas ------------------------------------------------- */

export const RenderSpecInput = Schema.Struct({
  spec: ComponentSpec,
});
export type RenderSpecInput = Schema.Schema.Type<typeof RenderSpecInput>;

export const RenderedOutput = Schema.Struct({
  name: Schema.String,
  pattern: SpecPattern,
  filename: Schema.String,
  source: Schema.String,
  imports: Schema.Array(Schema.String),
  elements: Schema.Array(Schema.String),
  notes: Schema.Array(Schema.String),
});
export type RenderedOutput = Schema.Schema.Type<typeof RenderedOutput>;

/* Formatting --------------------------------------------------------------- */

const fence = (language: string, value: string): string =>
  ["```" + language, value.trimEnd(), "```"].join("\n");

const bullets = (items: ReadonlyArray<string>): string =>
  items.length === 0 ? "_None._" : items.map((item) => `- ${item}`).join("\n");

const issueLine = (issue: ValidationIssue): string =>
  `- **${issue.code}** at \`${issue.path}\`: ${issue.message} _(${issue.hint})_`;

const formatComponents = (output: ListComponentsOutput): string => {
  if (output.components.length === 0) return "No components match that query.";
  const groups = new Map<string, ComponentInfo[]>();
  for (const component of output.components) {
    const list = groups.get(component.platform) ?? [];
    list.push(component);
    groups.set(component.platform, list);
  }
  const sections = [...groups.entries()].map(([platform, components]) =>
    [
      `### ${platform}`,
      ...components.map(
        (component) =>
          `- **${component.name}** (${component.category}) — ${component.summary} Options: ${component.options.length === 0 ? "none" : component.options.join(", ")}. Use when: ${component.useWhen}`,
      ),
    ].join("\n"),
  );
  return [`${output.total} component${output.total === 1 ? "" : "s"}.`, ...sections].join("\n\n");
};

const formatRender = (output: RenderedOutput): string =>
  [
    `Generated \`${output.filename}\` (${output.pattern}) for ${output.name}.`,
    "",
    fence("ts", output.source),
    "",
    output.notes.length === 0 ? "" : `Notes:\n${bullets(output.notes)}`,
  ]
    .filter((part) => part.length > 0)
    .join("\n");

const formatValidation = (output: TreeValidationType): string => {
  const header = output.valid
    ? `Valid tree with ${output.nodeCount} node${output.nodeCount === 1 ? "" : "s"}.`
    : `Invalid tree: ${output.errors.length} error${output.errors.length === 1 ? "" : "s"} across ${output.nodeCount} nodes.`;
  return [
    header,
    output.errors.length === 0 ? "" : `Errors:\n${output.errors.map(issueLine).join("\n")}`,
    output.warnings.length === 0 ? "" : `Warnings:\n${output.warnings.map(issueLine).join("\n")}`,
  ]
    .filter((part) => part.length > 0)
    .join("\n\n");
};

const formatExplanation = (output: ExplainPayloadOutput): string =>
  [
    output.summary,
    output.counts.length === 0
      ? ""
      : `Counts:\n${bullets(output.counts.map((entry) => `${entry.kind}: ${entry.count}`))}`,
    output.interactive.length === 0
      ? ""
      : `Interactive ids:\n${bullets(
          output.interactive.map(
            (entry) =>
              `\`${entry.id}\` (${entry.kind})${entry.label.length > 0 ? ` — ${entry.label}` : ""}`,
          ),
        )}`,
    output.warnings.length === 0 ? "" : `Warnings:\n${bullets(output.warnings)}`,
  ]
    .filter((part) => part.length > 0)
    .join("\n\n");

const formatRepair = (suggestion: RepairSuggestion, matched: boolean): string =>
  [
    matched ? `Matched \`${suggestion.code}\`.` : `No rule matched (\`${suggestion.code}\`).`,
    suggestion.diagnosis,
    suggestion.actions.length === 0
      ? ""
      : `Suggested edits:\n${bullets(
          suggestion.actions.map((entry) => `${entry.op} \`${entry.path}\`: ${entry.detail}`),
        )}`,
    `Hint: ${suggestion.hint}`,
    suggestion.example === undefined ? "" : fence("ts", suggestion.example),
  ]
    .filter((part) => part.length > 0)
    .join("\n\n");

/* Tools -------------------------------------------------------------------- */

export const listComponentsTool = makeTool({
  name: "list_components",
  title: "List Arona components",
  description:
    "Lists the component vocabulary Arona renders, with the options each element takes and when to use it. Filter by platform or a free-text query.",
  annotations: readOnly,
  input: ListComponentsInput,
  output: ListComponentsOutput,
  handle: (input) => Effect.succeed(listComponents(input)),
  format: formatComponents,
});

export const renderComponentSpecTool = makeTool({
  name: "render_component_spec",
  title: "Render a component spec",
  description:
    "Renders a typed component spec into Arona component source deterministically. Supports counter, poll, approval, pagination, form, and settings patterns. Structural and semantic spec errors are rejected with a path and a hint.",
  annotations: readOnly,
  input: RenderSpecInput,
  output: RenderedOutput,
  handle: (input) => renderSpec(input.spec),
  format: formatRender,
});

export const validateComponentTreeTool = makeTool({
  name: "validate_component_tree",
  title: "Validate a component tree",
  description:
    "Checks an Arona render tree against the Discord or Slack vocabulary: unknown tags, wrong parents, missing accessories or text, child limits, duplicate custom ids, and depth. Returns errors and warnings with node paths.",
  annotations: readOnly,
  input: ValidateTreeInput,
  output: TreeValidation,
  handle: (input) => Effect.succeed(validateTree(input.platform, input.nodes)),
  format: formatValidation,
});

export const explainPayloadTool = makeTool({
  name: "explain_payload",
  title: "Explain a serialized payload",
  description:
    "Explains Discord component JSON or a Slack Block Kit payload: component counts, interactive ids, and shape warnings. Use it to understand what a bot actually sent.",
  annotations: readOnly,
  input: ExplainPayloadInput,
  output: ExplainPayloadOutput,
  handle: explainPayload,
  format: formatExplanation,
});

export const repairSerializationErrorTool = makeTool({
  name: "repair_serialization_error",
  title: "Repair a serialization error",
  description:
    "Matches a Discord or Slack serializer error message against the known failure table and returns a diagnosis plus ordered, concrete edits. Returns matched: false when no rule applies.",
  annotations: readOnly,
  input: RepairInput,
  output: RepairOutput,
  handle: (input) => Effect.succeed(repairError(input)),
  format: (output) => formatRepair(output.suggestion, output.matched),
});

export const migrateHandlerSketchTool = makeTool({
  name: "migrate_handler_sketch",
  title: "Migrate a handler sketch",
  description:
    "Migrates a discord.js or Bolt handler sketch to an Arona component by recognising supported handler shapes (form, poll, approval, pagination, counter). Refuses unrecognised sketches with the signals it understood.",
  annotations: readOnly,
  input: MigrateInput,
  output: MigrateOutput,
  handle: migrateSketch,
  format: (output) =>
    [
      `Migrated a ${output.framework} sketch to the \`${output.pattern}\` pattern.`,
      fence("ts", output.code),
      output.notes.length === 0 ? "" : `Notes:\n${bullets(output.notes)}`,
      output.unmapped.length === 0 ? "" : `Not migrated:\n${bullets(output.unmapped)}`,
    ]
      .filter((part) => part.length > 0)
      .join("\n\n"),
});

/** The canonical tool names, for MCP `tools/list`. */
export type ToolName =
  | "list_components"
  | "render_component_spec"
  | "validate_component_tree"
  | "explain_payload"
  | "repair_serialization_error"
  | "migrate_handler_sketch";

/** Name-keyed registry. `dispatch` looks tools up by the name an MCP client sends. */
export const tools: Readonly<Record<string, ErasedTool>> = {
  list_components: listComponentsTool,
  render_component_spec: renderComponentSpecTool,
  validate_component_tree: validateComponentTreeTool,
  explain_payload: explainPayloadTool,
  repair_serialization_error: repairSerializationErrorTool,
  migrate_handler_sketch: migrateHandlerSketchTool,
};

export const toolNames: ReadonlyArray<ToolName> = [
  "list_components",
  "render_component_spec",
  "validate_component_tree",
  "explain_payload",
  "repair_serialization_error",
  "migrate_handler_sketch",
];

/** One MCP-shaped tool descriptor with JSON Schemas. */
export interface ToolDescriptor {
  readonly name: string;
  readonly title: string;
  readonly description: string;
  readonly inputSchema: Readonly<Record<string, unknown>>;
  readonly outputSchema: Readonly<Record<string, unknown>>;
  readonly annotations: ToolAnnotations;
}

const jsonSchema = (
  schema: Schema.Constraint,
  direction: "input" | "output",
): Readonly<Record<string, unknown>> =>
  Schema.toStandardJSONSchemaV1(schema)["~standard"].jsonSchema[direction]({
    target: "draft-2020-12",
  });

/** The descriptors an MCP server publishes from `tools/list`. */
export const toolDescriptors: ReadonlyArray<ToolDescriptor> = toolNames.map((name) => {
  const tool = tools[name];
  if (tool === undefined) {
    throw new Error(`Tool registry is missing ${name}; this is a build error.`);
  }
  return {
    name: tool.name,
    title: tool.title,
    description: tool.description,
    inputSchema: jsonSchema(tool.inputSchema, "input"),
    outputSchema: jsonSchema(tool.outputSchema, "output"),
    annotations: tool.annotations,
  };
});

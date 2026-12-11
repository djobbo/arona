/**
 * `@arona/copilot` is Arona's authoring surface.
 *
 * - a deterministic spec mapper that renders Arona component source
 * - MCP-style tool definitions and an in-process dispatcher
 * - a component catalog, tree validator, payload explainer, error repairer,
 *   and discord.js/Bolt sketch migration
 * - an optional `CodeModel` seam with a deterministic fake
 *
 * Everything works without a model or a network. Read the README before wiring
 * a model.
 */

export {
  ModelOutputInvalid,
  ModelUnavailable,
  PayloadUnsupported,
  SketchUnsupported,
  SpecInvalid,
  ToolInputInvalid,
  ToolNotFound,
} from "./errors";
export type { ToolError, ToolFailure } from "./errors";

export {
  ApprovalSpec,
  ComponentSpec,
  CounterSpec,
  FormField,
  FormSpec,
  PaginationSpec,
  PollSpec,
  SettingsSpec,
  SpecPattern,
  ToggleSpec,
  decodeSpec,
  limits,
  validateSpec,
} from "./spec";

export { mapSpec, renderSpec } from "./map";
export type { RenderedComponent } from "./map";

export {
  ComponentCategory,
  ComponentInfo,
  ListComponentsInput,
  ListComponentsOutput,
  componentCatalog,
  listComponents,
} from "./catalog";

export {
  Platform,
  TreeValidation,
  TreeNode,
  ValidateTreeInput,
  ValidationIssue,
  validateTree,
  vocabularyFor,
} from "./tree";
export type { IssueCode } from "./tree";

export {
  ExplainPayloadInput,
  ExplainPayloadOutput,
  InteractiveRef,
  PayloadCount,
  explainPayload,
} from "./payload";

export {
  RepairAction,
  RepairInput,
  RepairOp,
  RepairOutput,
  RepairSuggestion,
  repairError,
} from "./repair";

export { Framework, MigrateInput, MigrateOutput, migrateSketch } from "./migrate";

export {
  Explanation,
  ProposeSpecSystem,
  constant,
  describeComponent,
  fake,
  proposeSpec,
  renderFromPrompt,
  stripFence,
} from "./model";
export type { CodeModel, CodeModelRequest, CodeModelResponse, FakeCodeModel } from "./model";

export {
  RenderSpecInput,
  RenderedOutput,
  ToolAnnotations,
  explainPayloadTool,
  listComponentsTool,
  migrateHandlerSketchTool,
  renderComponentSpecTool,
  repairSerializationErrorTool,
  toolDescriptors,
  toolNames,
  tools,
  validateComponentTreeTool,
} from "./tools";
export type { ErasedTool, ToolDescriptor, ToolName, ToolResult } from "./tools";

export { dispatch, dispatchAll } from "./dispatch";

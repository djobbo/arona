import { Schema } from "effect";

/** The platform a playground panel renders. */
export const PlatformSchema = Schema.Literals(["discord", "slack"]);
export type Platform = Schema.Schema.Type<typeof PlatformSchema>;

/** Props overrides keyed by platform. Omitted keys keep the scenario props. */
export const PropsOverrideSchema = Schema.Struct({
  discord: Schema.optional(Schema.Unknown),
  slack: Schema.optional(Schema.Unknown),
});
export type PropsOverride = Schema.Schema.Type<typeof PropsOverrideSchema>;

/** Mounts a scenario, optionally with edited props. */
export const RenderRequestSchema = Schema.Struct({
  scenario: Schema.String,
  props: Schema.optional(PropsOverrideSchema),
});
export type RenderRequest = Schema.Schema.Type<typeof RenderRequestSchema>;

/** Dispatches the control at `index` in the platform's current control list. */
export const InteractRequestSchema = Schema.Struct({
  scenario: Schema.String,
  platform: PlatformSchema,
  index: Schema.Finite,
});
export type InteractRequest = Schema.Schema.Type<typeof InteractRequestSchema>;

/** Reads the current models of a rendered scenario. */
export const StateRequestSchema = Schema.Struct({
  scenario: Schema.String,
  platform: Schema.optional(PlatformSchema),
});
export type StateRequest = Schema.Schema.Type<typeof StateRequestSchema>;

/** One recorded interaction, replayable by control index. */
export const ReplayStepSchema = Schema.Struct({
  platform: PlatformSchema,
  index: Schema.Finite,
  label: Schema.optional(Schema.String),
});
export type ReplayStep = Schema.Schema.Type<typeof ReplayStepSchema>;

/** Re-mounts a scenario and applies the recorded steps from the start. */
export const ReplayRequestSchema = Schema.Struct({
  scenario: Schema.String,
  props: Schema.optional(PropsOverrideSchema),
  steps: Schema.Array(ReplayStepSchema),
});
export type ReplayRequest = Schema.Schema.Type<typeof ReplayRequestSchema>;

/** The kind of wire control the playground found in a payload. */
export const ControlKindSchema = Schema.Literals(["button", "select", "other"]);
export type ControlKind = Schema.Schema.Type<typeof ControlKindSchema>;

/** A control found in a rendered platform payload. */
export const ControlSchema = Schema.Struct({
  index: Schema.Finite,
  id: Schema.String,
  label: Schema.String,
  kind: ControlKindSchema,
  disabled: Schema.Boolean,
});
export type Control = Schema.Schema.Type<typeof ControlSchema>;

/** One interaction the playground dispatched. */
export const LogEntrySchema = Schema.Struct({
  seq: Schema.Finite,
  platform: PlatformSchema,
  index: Schema.Finite,
  id: Schema.String,
  label: Schema.String,
  at: Schema.Finite,
  changed: Schema.Boolean,
});
export type LogEntry = Schema.Schema.Type<typeof LogEntrySchema>;

/** A scenario as the playground lists it. */
export const ScenarioSummarySchema = Schema.Struct({
  id: Schema.String,
  title: Schema.String,
  description: Schema.optional(Schema.String),
  platforms: Schema.Array(PlatformSchema),
});
export type ScenarioSummary = Schema.Schema.Type<typeof ScenarioSummarySchema>;

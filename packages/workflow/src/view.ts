import { Schema } from "effect";

/**
 * The platform-neutral presentation of one workflow step.
 *
 * `@arona/workflow` never imports a platform package. An app maps this shape
 * onto Discord or Slack components, and turns `WorkflowAction.id` into the
 * custom id it sends back on the interaction. `stepView.customId` is provided
 * by {@link renderView} in `./arona`.
 */
export const WorkflowField = Schema.Struct({
  label: Schema.String,
  value: Schema.String,
  /** Whether the field should be emphasized by the platform renderer. */
  emphasis: Schema.optional(Schema.Boolean),
});
export type WorkflowField = typeof WorkflowField.Type;

export const WorkflowActionStyle = Schema.Literals(["primary", "secondary", "danger"]);

export const WorkflowAction = Schema.Struct({
  /** Stable action id. It becomes the key of the Arona interaction id. */
  id: Schema.String,
  label: Schema.String,
  style: Schema.optional(WorkflowActionStyle),
  /** A literal value the platform may pass instead of a typed input. */
  value: Schema.optional(Schema.String),
});
export type WorkflowAction = typeof WorkflowAction.Type;

export const WorkflowInputKind = Schema.Literals(["text", "textarea"]);

export const WorkflowInput = Schema.Struct({
  /** Field name the interaction sends in `fields`. */
  id: Schema.String,
  label: Schema.String,
  kind: WorkflowInputKind,
  placeholder: Schema.optional(Schema.String),
  required: Schema.optional(Schema.Boolean),
  maxLength: Schema.optional(Schema.Int),
});
export type WorkflowInput = typeof WorkflowInput.Type;

/** Title, body, fields, inputs and actions for a human step. */
export const WorkflowView = Schema.Struct({
  title: Schema.String,
  body: Schema.String,
  fields: Schema.Array(WorkflowField),
  actions: Schema.Array(WorkflowAction),
  inputs: Schema.Array(WorkflowInput),
});
export type WorkflowView = typeof WorkflowView.Type;

/** Builds a view with empty field/action/input arrays. */
export const view = (options: {
  readonly title: string;
  readonly body: string;
  readonly fields?: ReadonlyArray<WorkflowField>;
  readonly actions?: ReadonlyArray<WorkflowAction>;
  readonly inputs?: ReadonlyArray<WorkflowInput>;
}): WorkflowView => ({
  title: options.title,
  body: options.body,
  fields: options.fields ?? [],
  actions: options.actions ?? [],
  inputs: options.inputs ?? [],
});

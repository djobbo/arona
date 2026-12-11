import { CodedErrorFields } from "@arona/core";
import { Schema } from "effect";

/** Stable, machine-readable codes for workflow failures. */
export const WorkflowErrorCode = {
  store: "workflow/store",
  notFound: "workflow/not-found",
  conflict: "workflow/conflict",
  alreadyExists: "workflow/already-exists",
  definition: "workflow/definition",
  input: "workflow/input",
  context: "workflow/context",
  state: "workflow/state",
  interaction: "workflow/interaction",
  step: "workflow/step",
} as const;

export type WorkflowErrorCode = (typeof WorkflowErrorCode)[keyof typeof WorkflowErrorCode];

/** What a caller should do next for each failure. */
export const WorkflowRepair = {
  store: "Check the store connection and retry the operation.",
  notFound: "Start a new run or use the run id returned by start.",
  conflict: "Re-read the run and retry against the stored version.",
  alreadyExists: "Use a new run id or resume the existing run.",
  definition: "Fix the workflow definition before starting a run.",
  input: "Send input that decodes with the workflow's input schema.",
  context: "The stored context no longer matches the definition; migrate or start a new run.",
  state: "Read the run status and choose an operation that is legal in that state.",
  interaction: "Render a fresh step view and retry the interaction.",
  step: "Inspect the step error and retry, compensate, or fail the run.",
} as const;

/** The run store could not complete an operation. */
export class WorkflowStoreError extends Schema.TaggedError<
  WorkflowStoreError,
  { readonly brand: unique symbol }
>()("WorkflowStoreError", {
  message: Schema.String,
  cause: Schema.optional(Schema.Defect()),
  ...CodedErrorFields,
}) {}

/** No run exists for the id. */
export class WorkflowRunNotFound extends Schema.TaggedError<
  WorkflowRunNotFound,
  { readonly brand: unique symbol }
>()("WorkflowRunNotFound", {
  id: Schema.String,
  ...CodedErrorFields,
}) {}

/** The caller's expected run version is not the stored version. */
export class WorkflowRunConflict extends Schema.TaggedError<
  WorkflowRunConflict,
  { readonly brand: unique symbol }
>()("WorkflowRunConflict", {
  id: Schema.String,
  expected: Schema.Int,
  actual: Schema.Int,
  ...CodedErrorFields,
}) {}

/** A run reused an existing id. */
export class WorkflowRunAlreadyExists extends Schema.TaggedError<
  WorkflowRunAlreadyExists,
  { readonly brand: unique symbol }
>()("WorkflowRunAlreadyExists", {
  id: Schema.String,
  ...CodedErrorFields,
}) {}

/** The workflow definition is internally inconsistent. */
export class WorkflowDefinitionError extends Schema.TaggedError<
  WorkflowDefinitionError,
  { readonly brand: unique symbol }
>()("WorkflowDefinitionError", {
  workflow: Schema.String,
  issues: Schema.Array(Schema.String),
  ...CodedErrorFields,
}) {}

/** The caller's input failed the workflow's input schema. */
export class WorkflowInputError extends Schema.TaggedError<
  WorkflowInputError,
  { readonly brand: unique symbol }
>()("WorkflowInputError", {
  workflow: Schema.String,
  message: Schema.String,
  cause: Schema.optional(Schema.Defect()),
  ...CodedErrorFields,
}) {}

/** The persisted context failed the workflow's context schema. */
export class WorkflowContextError extends Schema.TaggedError<
  WorkflowContextError,
  { readonly brand: unique symbol }
>()("WorkflowContextError", {
  run: Schema.String,
  message: Schema.String,
  cause: Schema.optional(Schema.Defect()),
  ...CodedErrorFields,
}) {}

/** An operation is not legal for the run's current status. */
export class WorkflowStateError extends Schema.TaggedError<
  WorkflowStateError,
  { readonly brand: unique symbol }
>()("WorkflowStateError", {
  run: Schema.String,
  status: Schema.String,
  operation: Schema.String,
  ...CodedErrorFields,
}) {}

/** An Arona interaction id or payload could not be applied to a run. */
export class WorkflowInteractionError extends Schema.TaggedError<
  WorkflowInteractionError,
  { readonly brand: unique symbol }
>()("WorkflowInteractionError", {
  message: Schema.String,
  ...CodedErrorFields,
}) {}

/**
 * A step handler failed with a typed error.
 *
 * Step failure is a normal workflow outcome: the runtime records it, runs
 * compensation and finishes the run. It is not an infrastructure failure.
 */
export class WorkflowStepError extends Schema.TaggedError<
  WorkflowStepError,
  { readonly brand: unique symbol }
>()("WorkflowStepError", {
  message: Schema.String,
  /** Whether a retry may succeed. Defaults to true. */
  retryable: Schema.optional(Schema.Boolean),
  cause: Schema.optional(Schema.Defect()),
  ...CodedErrorFields,
}) {}

export const workflowStoreError = (message: string, cause: unknown): WorkflowStoreError =>
  new WorkflowStoreError({
    message,
    cause,
    code: WorkflowErrorCode.store,
    repair: WorkflowRepair.store,
  });

export const runNotFound = (id: string): WorkflowRunNotFound =>
  new WorkflowRunNotFound({
    id,
    code: WorkflowErrorCode.notFound,
    repair: WorkflowRepair.notFound,
  });

export const runConflict = (id: string, expected: number, actual: number): WorkflowRunConflict =>
  new WorkflowRunConflict({
    id,
    expected,
    actual,
    code: WorkflowErrorCode.conflict,
    repair: WorkflowRepair.conflict,
  });

export const runAlreadyExists = (id: string): WorkflowRunAlreadyExists =>
  new WorkflowRunAlreadyExists({
    id,
    code: WorkflowErrorCode.alreadyExists,
    repair: WorkflowRepair.alreadyExists,
  });

export const definitionError = (
  workflow: string,
  issues: ReadonlyArray<string>,
): WorkflowDefinitionError =>
  new WorkflowDefinitionError({
    workflow,
    issues: [...issues],
    code: WorkflowErrorCode.definition,
    repair: WorkflowRepair.definition,
  });

export const inputError = (
  workflow: string,
  message: string,
  cause?: unknown,
): WorkflowInputError =>
  new WorkflowInputError({
    workflow,
    message,
    ...(cause === undefined ? {} : { cause }),
    code: WorkflowErrorCode.input,
    repair: WorkflowRepair.input,
  });

export const contextError = (run: string, message: string, cause?: unknown): WorkflowContextError =>
  new WorkflowContextError({
    run,
    message,
    ...(cause === undefined ? {} : { cause }),
    code: WorkflowErrorCode.context,
    repair: WorkflowRepair.context,
  });

export const stateError = (run: string, status: string, operation: string): WorkflowStateError =>
  new WorkflowStateError({
    run,
    status,
    operation,
    code: WorkflowErrorCode.state,
    repair: WorkflowRepair.state,
  });

export const interactionError = (message: string): WorkflowInteractionError =>
  new WorkflowInteractionError({
    message,
    code: WorkflowErrorCode.interaction,
    repair: WorkflowRepair.interaction,
  });

export const stepFailed = (
  message: string,
  options: { readonly retryable?: boolean; readonly cause?: unknown } = {},
): WorkflowStepError =>
  new WorkflowStepError({
    message,
    ...(options.retryable === undefined ? {} : { retryable: options.retryable }),
    ...(options.cause === undefined ? {} : { cause: options.cause }),
    code: WorkflowErrorCode.step,
    repair: WorkflowRepair.step,
  });

/** Every typed failure the runtime and stores can return. */
export type WorkflowError =
  | WorkflowStoreError
  | WorkflowRunNotFound
  | WorkflowRunConflict
  | WorkflowRunAlreadyExists
  | WorkflowDefinitionError
  | WorkflowInputError
  | WorkflowContextError
  | WorkflowStateError
  | WorkflowInteractionError;

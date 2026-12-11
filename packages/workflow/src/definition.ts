import { Duration, Effect, Schema } from "effect";
import type { WorkflowError } from "./error";
import { stepFailed, type WorkflowStepError } from "./error";
import type { WorkflowMessageRef, WorkflowOutcome, WorkflowRun } from "./run";
import type { WorkflowRunStore } from "./store";
import type { WorkflowView } from "./view";

/** The wire payload one platform interaction sends for a human step. */
export const HumanInteraction = Schema.Struct({
  /** The action id the view declared. */
  action: Schema.String,
  /** A button value, when the platform sends one. */
  value: Schema.optional(Schema.String),
  /** Free-text inputs keyed by the input id. */
  fields: Schema.optional(Schema.Record(Schema.String, Schema.String)),
});
export type HumanInteraction = typeof HumanInteraction.Type;

/** Identity passed to step and compensation handlers. */
export interface StepContext {
  readonly runId: string;
  readonly step: string;
  readonly attempt: number;
}

/** How often one task step retries after a typed failure. */
export interface RetryPolicy {
  /** Total attempts including the first. Values below 1 mean one attempt. */
  readonly attempts: number;
  /** Delay between attempts. Defaults to no delay. */
  readonly delay?: Duration.Input | undefined;
}

/** Runs when a finished run must undo a completed step. */
export type Compensation<Context, R> = (
  context: Context,
  info: StepContext,
) => Effect.Effect<void, WorkflowStepError, R>;

interface StepOptions<Context, R> {
  readonly name: string;
  /** Stop after this duration and fail the step. */
  readonly timeout?: Duration.Input | undefined;
  /** Undo the step when a later step fails or the run is cancelled. */
  readonly compensate?: Compensation<Context, R> | undefined;
}

/** A step the runtime executes without human input. */
export interface TaskStep<Context, R> extends StepOptions<Context, R> {
  readonly kind: "task";
  readonly run: (
    context: Context,
    info: StepContext,
  ) => Effect.Effect<Context, WorkflowStepError, R>;
  readonly retry?: RetryPolicy | undefined;
}

/** A step that pauses for a platform interaction, then applies the answer. */
export interface HumanStep<Context, R> extends StepOptions<Context, R> {
  readonly kind: "human";
  readonly view: (context: Context) => WorkflowView;
  /**
   * Decodes the interaction payload and applies it.
   *
   * The runtime builds the payload as `{ action, value?, ...fields }`, so a
   * response schema can be a literal action or a struct with typed fields.
   */
  readonly answer: (
    context: Context,
    interaction: HumanInteraction,
    info: StepContext,
  ) => Effect.Effect<Context, WorkflowStepError, R>;
}

export type WorkflowStep<Context, R> = TaskStep<Context, R> | HumanStep<Context, R>;

/** Declares a task step. */
export const task = <Context, R>(config: {
  readonly name: string;
  readonly run: (
    context: Context,
    info: StepContext,
  ) => Effect.Effect<Context, WorkflowStepError, R>;
  readonly retry?: RetryPolicy | undefined;
  readonly timeout?: Duration.Input | undefined;
  readonly compensate?: Compensation<Context, R> | undefined;
}): TaskStep<Context, R> => ({ kind: "task", ...config });

/** Declares a human step with a schema-decoded response. */
export const human = <Context, Answer, R>(config: {
  readonly name: string;
  readonly view: (context: Context) => WorkflowView;
  readonly response: Schema.Decoder<Answer>;
  readonly apply: (
    context: Context,
    answer: Answer,
    info: StepContext,
  ) => Effect.Effect<Context, WorkflowStepError, R>;
  readonly timeout?: Duration.Input | undefined;
  readonly compensate?: Compensation<Context, R> | undefined;
}): HumanStep<Context, R> => ({
  kind: "human",
  name: config.name,
  view: config.view,
  ...(config.timeout === undefined ? {} : { timeout: config.timeout }),
  ...(config.compensate === undefined ? {} : { compensate: config.compensate }),
  answer: (context, interaction, info) =>
    Schema.decodeEffect(config.response)({
      action: interaction.action,
      ...(interaction.value === undefined ? {} : { value: interaction.value }),
      ...(interaction.fields ?? {}),
    }).pipe(
      Effect.mapError((cause) =>
        stepFailed(`Response for step "${config.name}" did not decode`, {
          retryable: false,
          cause,
        }),
      ),
      Effect.flatMap((answer) => config.apply(context, answer, info)),
    ),
});

/** One directed edge between steps. The first matching edge wins. */
export interface Transition<Context> {
  readonly from: string;
  readonly to: string;
  /** `true` takes this edge. Guards may read the latest context. */
  readonly when?: ((context: Context) => boolean) | undefined;
}

/** Declares a transition. */
export const transition = <Context>(
  from: string,
  to: string,
  when?: (context: Context) => boolean,
): Transition<Context> => ({ from, to, ...(when === undefined ? {} : { when }) });

/** Options for starting a run. */
export interface StartOptions {
  /** Use a caller-provided id instead of a generated one. */
  readonly id?: string | undefined;
  /** The user or worker that owns the run. */
  readonly owner?: string | undefined;
  /** Overrides the definition's `expiresAfter`. */
  readonly expiresAfter?: Duration.Input | undefined;
  /** The platform message the run should render into. */
  readonly message?: WorkflowMessageRef | undefined;
}

export interface HandoffOptions {
  readonly owner: string;
  readonly message?: WorkflowMessageRef | undefined;
}

export interface SweepReport {
  /** Waiting runs whose deadline passed and were failed. */
  readonly expired: number;
  /** Terminal runs deleted by the retention sweep. */
  readonly removed: number;
}

export interface RecoverOptions {
  /** Maximum active runs to drive in this pass. Defaults to 100. */
  readonly limit?: number | undefined;
  /** The lease after which a running step is reclaimed. Defaults to 30s. */
  readonly staleAfter?: Duration.Input | undefined;
}

/** The base workflow declaration. */
export interface WorkflowDefinition<Name extends string, Input, Context, R> {
  readonly name: Name;
  /** Stamped on each run. Bump when the definition changes incompatibly. */
  readonly definitionVersion: number;
  readonly input: Schema.Codec<Input>;
  readonly context: Schema.Codec<Context>;
  /** The first step. */
  readonly initial: string;
  readonly steps: ReadonlyArray<WorkflowStep<Context, R>>;
  readonly transitions: ReadonlyArray<Transition<Context>>;
  /** Builds the initial context from decoded input. */
  readonly initialize: (input: Input) => Context;
  /** Fails active runs after this duration. */
  readonly expiresAfter?: Duration.Input | undefined;
  /** How long terminal runs are kept before a sweep removes them. */
  readonly retention?: Duration.Input | undefined;
  /** Problems found while validating the declaration. Empty for a valid workflow. */
  readonly issues: ReadonlyArray<string>;
}

/**
 * A workflow with its run methods.
 *
 * Methods read `WorkflowRunStore` from the context and carry the step
 * handlers' requirements `R`.
 */
export interface Workflow<Name extends string, Input, Context, R> extends WorkflowDefinition<
  Name,
  Input,
  Context,
  R
> {
  readonly start: (
    input: Input,
    options?: StartOptions,
  ) => Effect.Effect<WorkflowRun, WorkflowError, WorkflowRunStore | R>;
  /** Claims and executes at most one step. */
  readonly advance: (
    runId: string,
  ) => Effect.Effect<WorkflowOutcome, WorkflowError, WorkflowRunStore | R>;
  /** Advances until the run waits, finishes or another writer owns it. */
  readonly run: (
    runId: string,
  ) => Effect.Effect<WorkflowOutcome, WorkflowError, WorkflowRunStore | R>;
  /** Applies a human interaction. */
  readonly submit: (
    runId: string,
    interaction: HumanInteraction,
  ) => Effect.Effect<WorkflowOutcome, WorkflowError, WorkflowRunStore | R>;
  /** The current step view, for a waiting run. */
  readonly view: (
    runOrId: WorkflowRun | string,
  ) => Effect.Effect<WorkflowView, WorkflowError, WorkflowRunStore | R>;
  /** Cancels a run and compensates completed steps. */
  readonly cancel: (
    runId: string,
  ) => Effect.Effect<WorkflowOutcome, WorkflowError, WorkflowRunStore | R>;
  /** Fails a run as timed out and compensates completed steps. */
  readonly expire: (
    runId: string,
    reason?: string,
  ) => Effect.Effect<WorkflowOutcome, WorkflowError, WorkflowRunStore | R>;
  /** Assigns an owner and/or a platform message without advancing. */
  readonly handoff: (
    runId: string,
    options: HandoffOptions,
  ) => Effect.Effect<WorkflowRun, WorkflowError, WorkflowRunStore | R>;
  /** Re-drives active runs; use after a process restart. */
  readonly recover: (
    options?: RecoverOptions,
  ) => Effect.Effect<ReadonlyArray<WorkflowOutcome>, WorkflowError, WorkflowRunStore | R>;
  /** Fails due runs and purges old terminal runs. */
  readonly sweep: (now?: number) => Effect.Effect<SweepReport, WorkflowError, WorkflowRunStore | R>;
}

/** Checks a definition's static topology. */
export const validate = <Name extends string, Input, Context, R>(
  definition: Omit<WorkflowDefinition<Name, Input, Context, R>, "issues">,
): ReadonlyArray<string> => {
  const issues: Array<string> = [];
  const names = new Set<string>();

  if (definition.steps.length === 0) issues.push("Workflow has no steps");
  if (!Number.isSafeInteger(definition.definitionVersion) || definition.definitionVersion < 0) {
    issues.push("definitionVersion must be a non-negative integer");
  }

  for (const step of definition.steps) {
    if (step.name.trim() === "") issues.push("Every step needs a non-empty name");
    if (names.has(step.name)) issues.push(`Duplicate step "${step.name}"`);
    names.add(step.name);
  }

  if (!names.has(definition.initial)) {
    issues.push(`Initial step "${definition.initial}" does not exist`);
  }

  for (const edge of definition.transitions) {
    if (!names.has(edge.from)) issues.push(`Transition source "${edge.from}" does not exist`);
    if (!names.has(edge.to)) issues.push(`Transition target "${edge.to}" does not exist`);
  }

  const reachable = new Set<string>();
  if (names.has(definition.initial)) {
    const queue = [definition.initial];
    for (let index = 0; index < queue.length; index += 1) {
      const name = queue[index];
      if (name === undefined || reachable.has(name)) continue;
      reachable.add(name);
      for (const edge of definition.transitions) {
        if (edge.from === name) queue.push(edge.to);
      }
    }
  }
  for (const name of names) {
    if (!reachable.has(name))
      issues.push(`Step "${name}" is unreachable; the initial step is "${definition.initial}"`);
  }

  return issues;
};

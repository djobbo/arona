import { encodeInteractionId, parseInteractionId } from "@arona/core";
import { Effect, Option, Schema } from "effect";
import type { HandoffOptions, Workflow } from "./definition";
import { interactionError, WorkflowErrorCode, WorkflowRepair, type WorkflowError } from "./error";
import { WorkflowOutcome, type WorkflowRun } from "./run";
import { WorkflowRunStore } from "./store";
import { WorkflowActionStyle, WorkflowField, WorkflowInput, type WorkflowView } from "./view";

/**
 * An Arona interaction addressed to a workflow run.
 *
 * The run id and version come from the standard `ar1.*` interaction id, so a
 * workflow reuses the same message/session plumbing as any other Arona node.
 */
export const WorkflowInteraction = Schema.Struct({
  runId: Schema.String,
  version: Schema.Int,
  /** The view action id the user pressed. */
  action: Schema.String,
  value: Schema.optional(Schema.String),
  fields: Schema.optional(Schema.Record(Schema.String, Schema.String)),
});
export type WorkflowInteraction = typeof WorkflowInteraction.Type;

/** A rendered action with the custom id a platform should send. */
export const WorkflowMessageAction = Schema.Struct({
  id: Schema.String,
  label: Schema.String,
  style: Schema.optional(WorkflowActionStyle),
  value: Schema.optional(Schema.String),
  customId: Schema.String,
});
export type WorkflowMessageAction = typeof WorkflowMessageAction.Type;

/** A step rendered for a chat platform. */
export const WorkflowMessage = Schema.Struct({
  runId: Schema.String,
  definition: Schema.String,
  version: Schema.Int,
  status: Schema.String,
  title: Schema.String,
  body: Schema.String,
  fields: Schema.Array(WorkflowField),
  inputs: Schema.Array(WorkflowInput),
  actions: Schema.Array(WorkflowMessageAction),
});
export type WorkflowMessage = typeof WorkflowMessage.Type;

/** Builds the Arona custom id for one view action. */
export const interactionIdFor = (run: WorkflowRun, action: string): string =>
  encodeInteractionId(run.id, run.version, action);

/** Reads a workflow interaction from an Arona custom id. */
export const parseInteraction = (customId: string): Option.Option<WorkflowInteraction> => {
  const parts = parseInteractionId(customId);
  if (parts === undefined) return Option.none();
  return Option.some({
    runId: parts.sessionId,
    version: parts.version,
    action: parts.key,
  });
};

/** Renders a step view and stamps every action with its custom id. */
export const toMessage = (run: WorkflowRun, view: WorkflowView): WorkflowMessage => ({
  runId: run.id,
  definition: run.definition,
  version: run.version,
  status: run.status,
  title: view.title,
  body: view.body,
  fields: view.fields,
  inputs: view.inputs,
  actions: view.actions.map((action) => ({
    id: action.id,
    label: action.label,
    ...(action.style === undefined ? {} : { style: action.style }),
    ...(action.value === undefined ? {} : { value: action.value }),
    customId: interactionIdFor(run, action.id),
  })),
});

/** Renders a run that is not waiting for input. */
export const statusMessage = (run: WorkflowRun): WorkflowMessage => ({
  runId: run.id,
  definition: run.definition,
  version: run.version,
  status: run.status,
  title: run.definition,
  body:
    run.status === "failed"
      ? (run.failure ?? "Workflow failed")
      : `Workflow run ${run.id} is ${run.status}.`,
  fields: [],
  inputs: [],
  actions: [],
});

/** A started run with the first message a platform should send. */
export interface StartedRun {
  readonly run: WorkflowRun;
  readonly message: WorkflowMessage;
}

/** The chat-facing surface of one workflow definition. */
export interface WorkflowCommand<Name extends string, Input, R> {
  readonly name: Name;
  /** Start a run from a slash command and return the step UI. */
  readonly start: (
    input: Input,
    options?: { readonly owner?: string | undefined; readonly id?: string | undefined },
  ) => Effect.Effect<StartedRun, WorkflowError, WorkflowRunStore | R>;
  /** Apply one interaction and return the next outcome. */
  readonly resume: (
    interaction: WorkflowInteraction,
  ) => Effect.Effect<WorkflowOutcome, WorkflowError, WorkflowRunStore | R>;
  /** Render any outcome as a platform message. */
  readonly render: (
    outcome: WorkflowOutcome,
  ) => Effect.Effect<WorkflowMessage, WorkflowError, WorkflowRunStore | R>;
  /** Hand a waiting run to another worker or message. */
  readonly handoff: (
    runId: string,
    options: HandoffOptions,
  ) => Effect.Effect<WorkflowRun, WorkflowError, WorkflowRunStore | R>;
  /** Expire a run immediately instead of waiting for the sweep. */
  readonly expire: (
    runId: string,
    reason?: string,
  ) => Effect.Effect<WorkflowOutcome, WorkflowError, WorkflowRunStore | R>;
}

/**
 * Adapts a workflow to the Arona message surface.
 *
 * `start` produces the first `WorkflowMessage`; `resume` verifies the
 * interaction version, applies the answer and returns the next outcome;
 * `render` turns that outcome into the next message. Render the returned
 * message with the platform's component vocabulary.
 */
export const command = <Name extends string, Input, Context, R>(
  workflow: Workflow<Name, Input, Context, R>,
): WorkflowCommand<Name, Input, R> => {
  const renderRun = (
    run: WorkflowRun,
  ): Effect.Effect<WorkflowMessage, WorkflowError, WorkflowRunStore | R> =>
    run.status === "waiting"
      ? workflow.view(run).pipe(Effect.map((view) => toMessage(run, view)))
      : Effect.succeed(statusMessage(run));

  return {
    name: workflow.name,
    start: (input, options = {}) =>
      workflow
        .start(input, {
          ...(options.owner === undefined ? {} : { owner: options.owner }),
          ...(options.id === undefined ? {} : { id: options.id }),
        })
        .pipe(
          Effect.flatMap((run) => renderRun(run).pipe(Effect.map((message) => ({ run, message })))),
        ),
    resume: (interaction) =>
      Effect.gen(function* () {
        const store = yield* WorkflowRunStore;
        const found = yield* store.get(interaction.runId);
        if (Option.isNone(found)) {
          return yield* interactionError(`Workflow run "${interaction.runId}" does not exist`);
        }
        if (found.value.version !== interaction.version) {
          return yield* interactionError(
            `Interaction is stale: run "${interaction.runId}" is at version ${found.value.version}, interaction has ${interaction.version}`,
          );
        }
        return yield* workflow.submit(interaction.runId, {
          action: interaction.action,
          ...(interaction.value === undefined ? {} : { value: interaction.value }),
          ...(interaction.fields === undefined ? {} : { fields: interaction.fields }),
        });
      }),
    render: (outcome) => {
      if (WorkflowOutcome.$is("Waiting")(outcome)) {
        return Effect.succeed(toMessage(outcome.run, outcome.view));
      }
      return Effect.succeed(statusMessage(outcome.run));
    },
    handoff: (runId, options) => workflow.handoff(runId, options),
    expire: (runId, reason) => workflow.expire(runId, reason ?? "Workflow expired by an operator"),
  };
};

export const AronaWorkflowInteraction = {
  schema: WorkflowInteraction,
  encode: interactionIdFor,
  parse: parseInteraction,
} as const;

export const workflowErrorInfo = {
  codes: WorkflowErrorCode,
  repairs: WorkflowRepair,
} as const;

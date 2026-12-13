import { Data, Schema } from "effect";
import type { WorkflowView } from "./view";

/** The durable lifecycle of one workflow run. */
export const RunStatus = Schema.Literals([
  "running",
  "waiting",
  "compensating",
  "completed",
  "failed",
  "cancelled",
]);
export type RunStatus = typeof RunStatus.Type;

/** Where the engine is inside the current step. */
export const StepPhase = Schema.Literals(["ready", "running", "waiting"]);
export type StepPhase = typeof StepPhase.Type;

/** The current step cursor. Persisted so a restart can resume it. */
export const StepCursor = Schema.Struct({
  name: Schema.String,
  /** 1 for the first execution, incremented when a stale claim is taken over. */
  attempt: Schema.Int,
  phase: StepPhase,
  /** Set when the step is claimed for execution. */
  startedAt: Schema.optional(Schema.Finite),
  /** Set when a human step waits for an answer. */
  deadline: Schema.optional(Schema.Finite),
});
export type StepCursor = typeof StepCursor.Type;

/** What happened to one step attempt. History is append-only and bounded. */
export const StepRecordStatus = Schema.Literals([
  "succeeded",
  "failed",
  "timedOut",
  "compensating",
  "compensated",
  "compensationFailed",
]);
export type StepRecordStatus = typeof StepRecordStatus.Type;

export const StepRecord = Schema.Struct({
  name: Schema.String,
  attempt: Schema.Int,
  status: StepRecordStatus,
  at: Schema.Finite,
  detail: Schema.optional(Schema.String),
  /**
   * A run-unique identity for one execution.
   *
   * Older runs lack it; compensation falls back to `(name, attempt)`. A step
   * that loops back to itself reuses the attempt number, so the pair alone is
   * not unique.
   */
  execution: Schema.optional(Schema.Int),
  /** The `execution` this compensation record settles. */
  compensates: Schema.optional(Schema.Int),
});
export type StepRecord = typeof StepRecord.Type;

/** The platform message a run renders into, when it has been handed off. */
export const WorkflowMessageRef = Schema.Struct({
  id: Schema.String,
  channelId: Schema.optional(Schema.String),
  guildId: Schema.optional(Schema.String),
});
export type WorkflowMessageRef = typeof WorkflowMessageRef.Type;

/**
 * Everything a cold process needs to resume a run.
 *
 * `input` and `context` are persisted as encoded values and decoded with the
 * definition's schemas before a step runs. `version` is the compare-and-set
 * token: every store write must name the version it read.
 */
export const WorkflowRun = Schema.Struct({
  id: Schema.String,
  definition: Schema.String,
  definitionVersion: Schema.Int,
  version: Schema.Int,
  status: RunStatus,
  input: Schema.Unknown,
  context: Schema.Unknown,
  current: Schema.optional(StepCursor),
  history: Schema.Array(StepRecord),
  message: Schema.optional(WorkflowMessageRef),
  owner: Schema.optional(Schema.String),
  createdAt: Schema.Finite,
  updatedAt: Schema.Finite,
  expiresAt: Schema.optional(Schema.Finite),
  /** Set while compensating so a restart knows the terminal status. */
  resolution: Schema.optional(Schema.Literals(["failed", "cancelled"])),
  failure: Schema.optional(Schema.String),
});
export type WorkflowRun = typeof WorkflowRun.Type;

/** A run is finished when no further advancement is possible. */
export const isTerminal = (status: RunStatus): boolean =>
  status === "completed" || status === "failed" || status === "cancelled";

/** A run can still accept work. */
export const isActive = (status: RunStatus): boolean => !isTerminal(status);

/** The result of advancing, submitting or cancelling a run. */
export type WorkflowOutcome = Data.TaggedEnum<{
  /** A task step ran and the run can advance again. */
  Running: { readonly run: WorkflowRun };
  /** A human step is waiting for an interaction. */
  Waiting: { readonly run: WorkflowRun; readonly view: WorkflowView };
  /** Every step finished. */
  Completed: { readonly run: WorkflowRun };
  /** A step or a timeout failed the run; compensation has finished. */
  Failed: { readonly run: WorkflowRun; readonly message: string };
  /** A caller cancelled the run; compensation has finished. */
  Cancelled: { readonly run: WorkflowRun };
  /** Another writer owns the current step. Re-read later. */
  Busy: { readonly run: WorkflowRun };
}>;

export const WorkflowOutcome = Data.taggedEnum<WorkflowOutcome>();

/** Builds the outcome that matches a persisted run. */
export const outcomeOf = (
  run: WorkflowRun,
  waitingView: WorkflowView | undefined,
): WorkflowOutcome => {
  if (run.status === "completed") return WorkflowOutcome.Completed({ run });
  if (run.status === "cancelled") return WorkflowOutcome.Cancelled({ run });
  if (run.status === "failed") {
    return WorkflowOutcome.Failed({ run, message: run.failure ?? "Workflow failed" });
  }
  if (run.status === "waiting" && waitingView !== undefined) {
    return WorkflowOutcome.Waiting({ run, view: waitingView });
  }
  return WorkflowOutcome.Running({ run });
};

/** The succeeded step records, latest first, used to run compensation. */
export const succeededSteps = (run: WorkflowRun): ReadonlyArray<StepRecord> =>
  [...run.history].reverse().filter((record) => record.status === "succeeded");

/** Whether a step attempt already has a record with one of the statuses. */
export const hasStepRecord = (
  run: WorkflowRun,
  name: string,
  attempt: number,
  statuses: ReadonlyArray<StepRecordStatus>,
): boolean =>
  run.history.some(
    (record) =>
      record.name === name &&
      record.attempt === attempt &&
      statuses.some((status) => status === record.status),
  );

/** Appends a record without mutating the run. */
export const withStepRecord = (run: WorkflowRun, record: StepRecord): WorkflowRun => ({
  ...run,
  history: [...run.history, record],
});

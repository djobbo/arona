/**
 * `@arona/workflow` adds durable, schema-first multi-step workflows to Arona's
 * chat UIs: typed task and human steps, guards, retries, timeouts,
 * compensation, and a compare-and-set run store with an Arona interaction
 * adapter.
 *
 * ```ts
 * const onboarding = Workflow.define({ ... });
 * ```
 */
export {
  human,
  task,
  transition,
  validate,
  type Compensation,
  type HandoffOptions,
  type HumanInteraction,
  type HumanStep,
  type RecoverOptions,
  type RetryPolicy,
  type StartOptions,
  type StepContext,
  type SweepReport,
  type TaskStep,
  type Transition,
  type Workflow as WorkflowInstance,
  type WorkflowDefinition,
  type WorkflowStep,
} from "./definition";
export {
  WorkflowContextError,
  WorkflowDefinitionError,
  WorkflowErrorCode,
  WorkflowInputError,
  WorkflowInteractionError,
  WorkflowRepair,
  WorkflowRunAlreadyExists,
  WorkflowRunConflict,
  WorkflowRunNotFound,
  WorkflowStateError,
  WorkflowStepError,
  WorkflowStoreError,
  contextError,
  definitionError,
  inputError,
  interactionError,
  runAlreadyExists,
  runConflict,
  runNotFound,
  stateError,
  stepFailed,
  workflowStoreError,
  type WorkflowError,
} from "./error";
export {
  RunStatus,
  StepCursor,
  StepPhase,
  StepRecord,
  StepRecordStatus,
  WorkflowMessageRef,
  WorkflowOutcome,
  WorkflowRun,
  hasStepRecord,
  isActive,
  isTerminal,
  outcomeOf,
  succeededSteps,
  withStepRecord,
} from "./run";
export {
  DEFAULT_RUN_PAGE_LIMIT,
  MAX_RUN_PAGE_LIMIT,
  WorkflowRunStore,
  runPageLimit,
  type RunPage,
  type RunPageOptions,
  type RunSweepPage,
  type WorkflowRunStoreShape,
} from "./store";
export { MemoryStore, memoryStore } from "./memory";
export {
  SqlStore,
  applySqlWorkflowSchema,
  layerFrom,
  make as makeSqlWorkflowRunStore,
  migrateSqlWorkflowStore,
  sqlWorkflowRunStore,
  type WorkflowInsertIgnore,
  type WorkflowSqlOptions,
} from "./sql";
export { define, type DefineConfig } from "./runtime";
export {
  AronaWorkflowInteraction,
  WorkflowInteraction,
  WorkflowMessage,
  WorkflowMessageAction,
  command,
  interactionIdFor,
  parseInteraction,
  statusMessage,
  toMessage,
  workflowErrorInfo,
  type StartedRun,
  type WorkflowCommand,
} from "./arona";
export {
  WorkflowAction,
  WorkflowActionStyle,
  WorkflowField,
  WorkflowInput,
  WorkflowInputKind,
  WorkflowView,
  view,
} from "./view";

import { human, task, transition, validate } from "./definition";
import { define as defineRuntime } from "./runtime";
import { MemoryStore } from "./memory";
import { SqlStore } from "./sql";
import { view } from "./view";

/** The `Workflow` namespace: definition helpers and built-in stores. */
export const Workflow = {
  define: defineRuntime,
  task,
  human,
  transition,
  validate,
  view,
  MemoryStore,
  SqlStore,
} as const;

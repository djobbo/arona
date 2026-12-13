import { Context, Effect, type Option } from "effect";
import type {
  WorkflowRunAlreadyExists,
  WorkflowRunConflict,
  WorkflowRunNotFound,
  WorkflowStoreError,
} from "./error";
import type { WorkflowRun } from "./run";

/** Default rows returned by a run page. */
export const DEFAULT_RUN_PAGE_LIMIT = 100;
/** Hard cap so a caller cannot materialize the whole store in one page. */
export const MAX_RUN_PAGE_LIMIT = 1_000;

export interface RunPageOptions {
  /** Maximum rows in this page. Clamped to 1..1000. Defaults to 100. */
  readonly limit?: number | undefined;
  /** The cursor returned by the previous page, passed back unchanged. */
  readonly cursor?: string | undefined;
}

export interface RunPage {
  readonly runs: ReadonlyArray<WorkflowRun>;
  /** Present when another page may exist. */
  readonly cursor?: string | undefined;
}

export interface RunSweepPage {
  readonly removed: number;
  /** Present when another sweep page may exist. */
  readonly cursor?: string | undefined;
}

/** Clamps an untrusted page limit before it reaches a query. */
export const runPageLimit = (limit: number | undefined): number => {
  const requested =
    limit === undefined || !Number.isFinite(limit) ? DEFAULT_RUN_PAGE_LIMIT : Math.trunc(limit);
  return Math.min(MAX_RUN_PAGE_LIMIT, Math.max(1, requested));
};

/**
 * The storage contract for workflow runs.
 *
 * `update` is compare-and-set on `version`: an update that read version `n`
 * only writes when the stored run is still at `n`. That is the single
 * concurrency primitive the engine relies on for duplicate steps, concurrent
 * advances and restart recovery.
 */
export interface WorkflowRunStoreShape {
  /** Only strong stores can host a workflow: CAS needs serialized writes. */
  readonly consistency: "strong";
  create(run: WorkflowRun): Effect.Effect<void, WorkflowStoreError | WorkflowRunAlreadyExists>;
  get(id: string): Effect.Effect<Option.Option<WorkflowRun>, WorkflowStoreError>;
  /**
   * Applies `update` at `expectedVersion`, stores it at the next version and
   * returns the stored run. The callback must not mutate the argument.
   */
  update(
    id: string,
    expectedVersion: number,
    update: (current: WorkflowRun) => WorkflowRun,
  ): Effect.Effect<WorkflowRun, WorkflowStoreError | WorkflowRunNotFound | WorkflowRunConflict>;
  /** Active runs a restart can resume, ordered by id. */
  listActive(options?: RunPageOptions): Effect.Effect<RunPage, WorkflowStoreError>;
  /**
   * Active runs whose human deadline or `expiresAt` has passed, ordered by id.
   * The runtime turns each one into a failed run with compensation.
   */
  listDue(now: number, options?: RunPageOptions): Effect.Effect<RunPage, WorkflowStoreError>;
  /** The run that owns a platform message, when one is known. */
  findByMessage(messageId: string): Effect.Effect<Option.Option<string>, WorkflowStoreError>;
  /**
   * Removes one bounded page of terminal runs whose `updatedAt` is at or
   * before `before`, ordered by id. Pass the cursor back until it is absent.
   */
  sweep(before: number, options?: RunPageOptions): Effect.Effect<RunSweepPage, WorkflowStoreError>;
}

/** The workflow run store service. */
export class WorkflowRunStore extends Context.Service<WorkflowRunStore, WorkflowRunStoreShape>()(
  "@arona/workflow/WorkflowRunStore",
) {}

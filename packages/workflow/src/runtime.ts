import { nowMillis } from "@arona/core";
import { SecureRandom } from "effect/crypto";
import { Cause, Duration, Effect, Exit, Option, Schedule, Schema } from "effect";
import {
  validate,
  type Compensation,
  type HandoffOptions,
  type HumanInteraction,
  type HumanStep,
  type RecoverOptions,
  type StartOptions,
  type StepContext,
  type SweepReport,
  type TaskStep,
  type Transition,
  type Workflow,
  type WorkflowDefinition,
  type WorkflowStep,
} from "./definition";
import {
  contextError,
  definitionError,
  inputError,
  runNotFound,
  stateError,
  stepFailed,
  WorkflowStepError,
  type WorkflowError,
} from "./error";
import {
  isTerminal,
  outcomeOf,
  succeededSteps,
  withStepRecord,
  WorkflowOutcome,
  type RunStatus,
  type StepCursor,
  type StepRecord,
  type WorkflowRun,
} from "./run";
import {
  WorkflowRunStore,
  type RunPage,
  type RunSweepPage,
  type WorkflowRunStoreShape,
} from "./store";
import type { WorkflowView } from "./view";

const DEFAULT_STALE_AFTER = Duration.seconds(30);
const DEFAULT_RETENTION = Duration.days(7);
const MAX_DRIVE_STEPS = 1_000;
const MAX_SWEEP_PAGES = 100;
const SWEEP_PAGE = 100;

/** The author-facing declaration passed to `define`. */
export interface DefineConfig<Name extends string, Input, Context, R> {
  readonly name: Name;
  /** Stamped on each run. Bump when the definition changes incompatibly. */
  readonly definitionVersion?: number | undefined;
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
}

type StepLookup<Context, R> = (name: string) => WorkflowStep<Context, R> | undefined;

type Store = WorkflowRunStoreShape;

const makeRunId = (): string => `wf${SecureRandom.uuidV4Unsafe().replaceAll("-", "").slice(0, 16)}`;

const deadlineFor = (
  timeout: Duration.Input | undefined,
  now: number,
  fallback: number | undefined,
): number | undefined => {
  if (timeout === undefined) return fallback;
  return now + Duration.toMillis(timeout);
};

const withoutCurrent = (run: WorkflowRun): WorkflowRun => {
  const next = { ...run };
  delete next.current;
  return next;
};

const stepFailureMessage = (cause: Cause.Cause<WorkflowStepError>): string =>
  Option.match(Cause.findErrorOption(cause), {
    onNone: () => Cause.pretty(cause),
    onSome: (error) => error.message,
  });

const retrySchedule = (attempts: number, delay: Duration.Input | undefined) => {
  const schedule = Schedule.recurs(Math.max(0, Math.trunc(attempts) - 1));
  return delay === undefined
    ? schedule
    : schedule.pipe(Schedule.addDelay(() => Effect.succeed(delay)));
};

const execute = <Context, R>(
  effect: Effect.Effect<Context, WorkflowStepError, R>,
  options: {
    readonly timeout: Duration.Input | undefined;
    readonly retry:
      | { readonly attempts: number; readonly delay?: Duration.Input | undefined }
      | undefined;
    readonly step: string;
  },
): Effect.Effect<Context, WorkflowStepError, R> => {
  const timeout = options.timeout;
  const timed =
    timeout === undefined
      ? effect
      : Effect.timeoutOrElse(effect, {
          duration: timeout,
          orElse: () =>
            Effect.fail(
              stepFailed(`Step "${options.step}" timed out after ${Duration.toMillis(timeout)}ms`, {
                retryable: true,
              }),
            ),
        });
  if (options.retry === undefined || options.retry.attempts <= 1) return timed;
  return Effect.retry(timed, {
    schedule: retrySchedule(options.retry.attempts, options.retry.delay),
    while: (error: WorkflowStepError) => error.retryable !== false,
  });
};

/**
 * Where one executed step is in the compensation lifecycle.
 *
 * A `compensating` marker older than the stale window is treated as abandoned
 * (the process crashed after claiming it) and may be claimed again. A fresh
 * marker belongs to a live worker and must not be finalized underneath it.
 */
type CompensationState = "none" | "inProgress" | "done";

const compensationStateOf = (
  run: WorkflowRun,
  record: StepRecord,
  now: number,
  staleAfterMs: number,
): CompensationState => {
  const matches = run.history.filter(
    (marker) =>
      (marker.status === "compensating" ||
        marker.status === "compensated" ||
        marker.status === "compensationFailed") &&
      (record.execution !== undefined
        ? marker.compensates === record.execution
        : marker.compensates === undefined &&
          marker.name === record.name &&
          marker.attempt === record.attempt),
  );
  const last = matches[matches.length - 1];
  if (last === undefined) return "none";
  if (last.status !== "compensating") return "done";
  return now - last.at >= staleAfterMs ? "none" : "inProgress";
};

const replaceCompensation = (
  history: ReadonlyArray<StepRecord>,
  record: StepRecord,
  status: StepRecord["status"],
  detail: string | undefined,
): ReadonlyArray<StepRecord> => {
  const matches = (marker: StepRecord): boolean =>
    marker.status === "compensating" &&
    (record.execution !== undefined
      ? marker.compensates === record.execution
      : marker.compensates === undefined &&
        marker.name === record.name &&
        marker.attempt === record.attempt);
  let index = -1;
  for (let cursor = history.length - 1; cursor >= 0; cursor -= 1) {
    const marker = history[cursor];
    if (marker !== undefined && matches(marker)) {
      index = cursor;
      break;
    }
  }
  if (index < 0) return history;
  return history.map((marker, position) =>
    position === index
      ? { ...marker, status, ...(detail === undefined ? {} : { detail }) }
      : marker,
  );
};

/**
 * Declares a workflow.
 *
 * The definition is schema-first: input, context and every human response are
 * decoded through Effect Schema. The returned object carries typed `start`,
 * `advance`, `run`, `submit`, `cancel`, `expire`, `handoff`, `recover` and
 * `sweep` methods that read `WorkflowRunStore` from the context.
 */
export const define = <const Name extends string, Input, Context, R>(
  config: DefineConfig<Name, Input, Context, R>,
): Workflow<Name, Input, Context, R> => {
  const base = {
    ...config,
    definitionVersion: config.definitionVersion ?? 1,
  } satisfies Omit<WorkflowDefinition<Name, Input, Context, R>, "issues">;
  const issues = validate(base);
  const definition: WorkflowDefinition<Name, Input, Context, R> = { ...base, issues };
  const steps = new Map<string, WorkflowStep<Context, R>>(
    config.steps.map((step) => [step.name, step]),
  );
  const stepOf: StepLookup<Context, R> = (name) => steps.get(name);

  const requireStep = (name: string): Effect.Effect<WorkflowStep<Context, R>, WorkflowError> => {
    const found = stepOf(name);
    return found === undefined
      ? Effect.fail(definitionError(defName, [`Workflow references missing step "${name}"`]))
      : Effect.succeed(found);
  };

  const defName = config.name;

  const decodeContext = (run: WorkflowRun): Effect.Effect<Context, WorkflowError> =>
    Schema.decodeUnknownEffect(config.context)(run.context).pipe(
      Effect.mapError((cause) =>
        contextError(run.id, `Run ${run.id} context did not decode for "${defName}"`, cause),
      ),
    );

  const encodeContext = (context: Context): Effect.Effect<unknown, WorkflowError> =>
    Schema.encodeEffect(config.context)(context).pipe(
      Effect.mapError((cause) =>
        contextError("", `Context for "${defName}" could not encode`, cause),
      ),
    );

  const load = (id: string): Effect.Effect<WorkflowRun, WorkflowError, WorkflowRunStore> =>
    Effect.gen(function* () {
      const store = yield* WorkflowRunStore;
      const found = yield* store.get(id);
      if (Option.isNone(found)) return yield* runNotFound(id);
      const run = found.value;
      if (run.definition !== defName) {
        return yield* definitionError(defName, [
          `Run "${id}" belongs to workflow "${run.definition}", not "${defName}"`,
        ]);
      }
      return run;
    });

  const definitionVersion = config.definitionVersion ?? 1;

  /**
   * Refuses to execute a run created by a different definition version.
   *
   * Read-only operations (`view`) and terminal operations (`cancel`, `expire`)
   * still work, so an operator can stop a run whose definition has changed.
   */
  const requireDefinitionVersion = (run: WorkflowRun): Effect.Effect<void, WorkflowError> =>
    run.definitionVersion === definitionVersion
      ? Effect.void
      : Effect.fail(
          definitionError(defName, [
            `Run "${run.id}" was created by definition version ${run.definitionVersion}; this process runs version ${definitionVersion}`,
          ]),
        );

  const requireValid = Effect.suspend(() =>
    issues.length === 0 ? Effect.void : Effect.fail(definitionError(defName, issues)),
  );

  const viewOf = (run: WorkflowRun): Effect.Effect<WorkflowView | undefined, WorkflowError> =>
    Effect.gen(function* () {
      if (run.status !== "waiting" || run.current === undefined) return undefined;
      const step = yield* requireStep(run.current.name);
      if (step.kind !== "human") return undefined;
      const context = yield* decodeContext(run);
      return step.view(context);
    });

  const busy = (store: Store, id: string): Effect.Effect<WorkflowOutcome, WorkflowError> =>
    Effect.gen(function* () {
      const found = yield* store.get(id);
      if (Option.isNone(found)) return yield* runNotFound(id);
      return WorkflowOutcome.Busy({ run: found.value });
    });

  const cas = (
    store: Store,
    id: string,
    expected: number,
    apply: (current: WorkflowRun) => WorkflowRun,
  ): Effect.Effect<Option.Option<WorkflowRun>, WorkflowError> =>
    store.update(id, expected, apply).pipe(
      Effect.asSome,
      Effect.catchTag("WorkflowRunConflict", () => Effect.succeedNone),
    );

  const nextName = (step: string, context: Context): string | undefined => {
    for (const edge of config.transitions) {
      if (edge.from !== step) continue;
      if (edge.when === undefined || edge.when(context)) return edge.to;
    }
    return undefined;
  };

  const cursorFor = (
    name: string,
    attempt: number,
    step: WorkflowStep<Context, R>,
    now: number,
    fallbackDeadline: number | undefined,
  ): StepCursor => {
    if (step.kind === "human") {
      const deadline = deadlineFor(step.timeout, now, fallbackDeadline);
      return {
        name,
        attempt,
        phase: "waiting",
        ...(deadline === undefined ? {} : { deadline }),
      };
    }
    return { name, attempt, phase: "ready" };
  };

  interface TransitionResult {
    readonly run: WorkflowRun;
    readonly outcome: WorkflowOutcome;
  }

  /**
   * Stores a successful step and moves to the next step.
   *
   * The write is one CAS: history, context, cursor and status commit together.
   * A conflicting writer means another process already advanced the run, so
   * this caller reports `Busy` instead of executing the step twice.
   */
  const finalizeStep = (
    store: Store,
    run: WorkflowRun,
    step: WorkflowStep<Context, R>,
    context: Context,
    attempt: number,
    now: number,
  ): Effect.Effect<TransitionResult, WorkflowError> =>
    Effect.gen(function* () {
      const encoded = yield* encodeContext(context);
      const record: StepRecord = {
        name: step.name,
        attempt,
        status: "succeeded",
        at: now,
        execution: run.history.length + 1,
      };
      const next = nextName(step.name, context);
      if (next === undefined) {
        const stored = yield* cas(store, run.id, run.version, (current) => ({
          ...withoutCurrent(withStepRecord(current, record)),
          status: "completed",
          context: encoded,
          updatedAt: now,
        }));
        if (Option.isNone(stored))
          return { run: yield* reload(store, run.id), outcome: yield* busy(store, run.id) };
        return {
          run: stored.value,
          outcome: WorkflowOutcome.Completed({ run: stored.value }),
        };
      }

      const nextStep = yield* requireStep(next);
      const cursor = cursorFor(
        next,
        nextStep.kind === "human" ? 1 : 0,
        nextStep,
        now,
        run.expiresAt,
      );
      const status: RunStatus = nextStep.kind === "human" ? "waiting" : "running";
      const stored = yield* cas(store, run.id, run.version, (current) => ({
        ...withStepRecord(withoutCurrent(current), record),
        status,
        context: encoded,
        current: cursor,
        updatedAt: now,
      }));
      if (Option.isNone(stored))
        return { run: yield* reload(store, run.id), outcome: yield* busy(store, run.id) };
      const view =
        nextStep.kind === "human"
          ? Option.some(nextStep.view(context))
          : Option.none<WorkflowView>();
      return {
        run: stored.value,
        outcome: outcomeOf(stored.value, Option.getOrUndefined(view)),
      };
    });

  const reload = (store: Store, id: string): Effect.Effect<WorkflowRun, WorkflowError> =>
    store.get(id).pipe(Effect.flatMap(Effect.fromOption(() => runNotFound(id))));

  /** Runs compensation to completion and returns the terminal outcome. */
  const compensate = (
    store: Store,
    id: string,
    resolution: "failed" | "cancelled",
  ): Effect.Effect<WorkflowOutcome, WorkflowError, R> =>
    Effect.gen(function* () {
      const staleAfterMs = Duration.toMillis(DEFAULT_STALE_AFTER);
      let latest = yield* reload(store, id);
      let guard = 0;
      while (isTerminal(latest.status) === false && guard < MAX_DRIVE_STEPS) {
        guard += 1;
        if (latest.status !== "compensating") {
          // Another writer moved the run away from compensation. Do not spin on
          // a snapshot we cannot advance; report Busy so the caller can retry.
          return WorkflowOutcome.Busy({ run: latest });
        }

        const now = nowMillis();
        const succeeded = succeededSteps(latest);
        const states = succeeded.map((record) =>
          compensationStateOf(latest, record, now, staleAfterMs),
        );
        const pending = succeeded.find((_, index) => states[index] === "none");

        if (pending === undefined) {
          if (states.includes("inProgress")) return WorkflowOutcome.Busy({ run: latest });
          const finalStatus: RunStatus = resolution === "cancelled" ? "cancelled" : "failed";
          const stored = yield* cas(store, id, latest.version, (current) => ({
            ...withoutCurrent(current),
            status: finalStatus,
            updatedAt: now,
            resolution,
          }));
          if (Option.isNone(stored)) {
            latest = yield* reload(store, id);
            continue;
          }
          return outcomeOf(stored.value, undefined);
        }

        const step = yield* requireStep(pending.name);
        const compensation = step.compensate;
        if (compensation === undefined) {
          const stored = yield* cas(store, id, latest.version, (current) => ({
            ...current,
            history: [
              ...current.history,
              {
                name: pending.name,
                attempt: pending.attempt,
                status: "compensated",
                at: nowMillis(),
                detail: "no compensation declared",
                ...(pending.execution === undefined ? {} : { compensates: pending.execution }),
              },
            ],
            updatedAt: nowMillis(),
          }));
          if (Option.isNone(stored)) {
            latest = yield* reload(store, id);
            continue;
          }
          latest = stored.value;
          continue;
        }

        const claimed = yield* cas(store, id, latest.version, (current) => ({
          ...current,
          history: [
            ...current.history,
            {
              name: pending.name,
              attempt: pending.attempt,
              status: "compensating",
              at: nowMillis(),
              ...(pending.execution === undefined ? {} : { compensates: pending.execution }),
            },
          ],
          updatedAt: nowMillis(),
        }));
        if (Option.isNone(claimed)) {
          latest = yield* reload(store, id);
          continue;
        }

        const context = yield* decodeContext(claimed.value);
        const info: StepContext = {
          runId: id,
          step: pending.name,
          attempt: pending.attempt,
        };
        const result = yield* compensation(context, info).pipe(Effect.exit);
        const detail = Exit.isSuccess(result) ? undefined : Cause.pretty(result.cause);
        const updated = yield* cas(store, id, claimed.value.version, (current) => ({
          ...current,
          history: replaceCompensation(
            current.history,
            pending,
            Exit.isSuccess(result) ? "compensated" : "compensationFailed",
            detail,
          ),
          updatedAt: nowMillis(),
          ...(Exit.isSuccess(result)
            ? {}
            : { failure: `Compensation for "${pending.name}" failed` }),
        }));
        if (Option.isNone(updated)) {
          latest = yield* reload(store, id);
          continue;
        }
        latest = updated.value;
      }

      if (isTerminal(latest.status)) return outcomeOf(latest, undefined);
      return WorkflowOutcome.Busy({ run: latest });
    });

  const failRun = (
    store: Store,
    run: WorkflowRun,
    name: string,
    attempt: number,
    message: string,
    recordStatus: "failed" | "timedOut",
    resolution: "failed" | "cancelled",
  ): Effect.Effect<WorkflowOutcome, WorkflowError, R> =>
    Effect.gen(function* () {
      const now = nowMillis();
      const record: StepRecord = {
        name,
        attempt,
        status: recordStatus,
        at: now,
        detail: message,
      };
      const stored = yield* cas(store, run.id, run.version, (current) => ({
        ...withoutCurrent(withStepRecord(current, record)),
        status: "compensating",
        resolution,
        failure: message,
        updatedAt: now,
      }));
      if (Option.isNone(stored)) {
        const current = yield* reload(store, run.id);
        if (current.status === "compensating") return yield* compensate(store, run.id, resolution);
        if (isTerminal(current.status)) return outcomeOf(current, undefined);
        return WorkflowOutcome.Busy({ run: current });
      }
      return yield* compensate(store, stored.value.id, resolution);
    });

  const claimAndExecute = (
    store: Store,
    run: WorkflowRun,
    step: WorkflowStep<Context, R>,
    attempt: number,
  ): Effect.Effect<WorkflowOutcome, WorkflowError, R> =>
    Effect.gen(function* () {
      const now = nowMillis();
      const claimed = yield* cas(store, run.id, run.version, (current) => ({
        ...current,
        status: "running",
        current: { name: step.name, attempt, phase: "running", startedAt: now },
        updatedAt: now,
      }));
      if (Option.isNone(claimed)) return yield* busy(store, run.id);
      const context = yield* decodeContext(claimed.value);
      const info: StepContext = { runId: run.id, step: step.name, attempt };

      if (step.kind === "human") {
        const deadline = deadlineFor(step.timeout, now, claimed.value.expiresAt);
        const waiting = yield* cas(store, run.id, claimed.value.version, (current) => ({
          ...current,
          status: "waiting",
          current: {
            name: step.name,
            attempt,
            phase: "waiting",
            ...(deadline === undefined ? {} : { deadline }),
          },
          updatedAt: nowMillis(),
        }));
        if (Option.isNone(waiting)) return yield* busy(store, run.id);
        return WorkflowOutcome.Waiting({ run: waiting.value, view: step.view(context) });
      }

      const result = yield* execute(step.run(context, info), {
        timeout: step.timeout,
        retry: step.retry,
        step: step.name,
      }).pipe(Effect.exit);
      if (Exit.isFailure(result)) {
        return yield* failRun(
          store,
          claimed.value,
          step.name,
          attempt,
          stepFailureMessage(result.cause),
          "failed",
          "failed",
        );
      }
      const finalized = yield* finalizeStep(
        store,
        claimed.value,
        step,
        result.value,
        attempt,
        nowMillis(),
      );
      return finalized.outcome;
    });

  const advanceRun = (
    store: Store,
    run: WorkflowRun,
    staleAfter: Duration.Input,
  ): Effect.Effect<WorkflowOutcome, WorkflowError, R> =>
    Effect.gen(function* () {
      if (isTerminal(run.status)) return outcomeOf(run, undefined);
      yield* requireDefinitionVersion(run);
      if (run.status === "compensating") {
        return yield* compensate(store, run.id, run.resolution ?? "failed");
      }
      if (run.status === "waiting") {
        const view = yield* viewOf(run);
        if (view !== undefined) return WorkflowOutcome.Waiting({ run, view });
      }
      if (run.current === undefined) {
        const now = nowMillis();
        const stored = yield* cas(store, run.id, run.version, (current) => ({
          ...withoutCurrent(current),
          status: "completed",
          updatedAt: now,
        }));
        if (Option.isNone(stored)) return yield* busy(store, run.id);
        return WorkflowOutcome.Completed({ run: stored.value });
      }

      const step = yield* requireStep(run.current.name);
      const now = nowMillis();
      if (run.current.phase === "running") {
        const startedAt = run.current.startedAt;
        const lease = Duration.toMillis(staleAfter);
        if (startedAt !== undefined && now - startedAt < lease) return yield* busy(store, run.id);
      }
      return yield* claimAndExecute(store, run, step, run.current.attempt + 1);
    });

  const submitRun = (
    store: Store,
    run: WorkflowRun,
    interaction: HumanInteraction,
  ): Effect.Effect<WorkflowOutcome, WorkflowError, R> =>
    Effect.gen(function* () {
      if (run.status !== "waiting" || run.current === undefined) {
        return yield* stateError(run.id, run.status, "submit");
      }
      const step = yield* requireStep(run.current.name);
      if (step.kind !== "human") {
        return yield* stateError(run.id, run.status, "submit");
      }
      yield* requireDefinitionVersion(run);
      const now = nowMillis();
      const claimed = yield* cas(store, run.id, run.version, (current) => ({
        ...current,
        status: "running",
        current: {
          name: step.name,
          attempt: current.current?.attempt ?? 1,
          phase: "running",
          startedAt: now,
        },
        updatedAt: now,
      }));
      if (Option.isNone(claimed)) return yield* busy(store, run.id);
      const context = yield* decodeContext(claimed.value);
      const info: StepContext = {
        runId: run.id,
        step: step.name,
        attempt: claimed.value.current?.attempt ?? 1,
      };
      const result = yield* execute(step.answer(context, interaction, info), {
        timeout: step.timeout,
        retry: undefined,
        step: step.name,
      }).pipe(Effect.exit);
      if (Exit.isFailure(result)) {
        return yield* failRun(
          store,
          claimed.value,
          step.name,
          info.attempt,
          stepFailureMessage(result.cause),
          "failed",
          "failed",
        );
      }
      const finalized = yield* finalizeStep(
        store,
        claimed.value,
        step,
        result.value,
        info.attempt,
        nowMillis(),
      );
      return finalized.outcome;
    });

  const expireAt = (
    store: Store,
    run: WorkflowRun,
    now: number,
    reason: string,
    resolution: "failed" | "cancelled",
    recordStatus: "failed" | "timedOut",
  ): Effect.Effect<WorkflowOutcome, WorkflowError, R> => {
    if (isTerminal(run.status)) return Effect.succeed(outcomeOf(run, undefined));
    const name = run.current?.name ?? run.definition;
    const attempt = run.current?.attempt ?? 0;
    return failRun(store, run, name, attempt, reason, recordStatus, resolution);
  };

  return {
    ...definition,
    start: (input, options: StartOptions = {}) =>
      Effect.gen(function* () {
        yield* requireValid;
        const store = yield* WorkflowRunStore;
        const decoded = yield* Schema.decodeUnknownEffect(config.input)(input).pipe(
          Effect.mapError((cause) =>
            inputError(defName, `Input for "${defName}" did not decode`, cause),
          ),
        );
        const context = config.initialize(decoded);
        const encodedInput: unknown = yield* Schema.encodeEffect(config.input)(decoded).pipe(
          Effect.mapError((cause) =>
            inputError(defName, `Input for "${defName}" could not encode`, cause),
          ),
        );
        const encodedContext = yield* encodeContext(context);
        const id = options.id ?? makeRunId();
        const now = nowMillis();
        const expiresAfter = options.expiresAfter ?? config.expiresAfter;
        const expiresAt =
          expiresAfter === undefined ? undefined : now + Duration.toMillis(expiresAfter);
        const initial = yield* requireStep(config.initial);
        const cursor = cursorFor(
          config.initial,
          initial.kind === "human" ? 1 : 0,
          initial,
          now,
          expiresAt,
        );
        const status: RunStatus = initial.kind === "human" ? "waiting" : "running";
        const run: WorkflowRun = {
          id,
          definition: defName,
          definitionVersion: config.definitionVersion ?? 1,
          version: 0,
          status,
          input: encodedInput,
          context: encodedContext,
          current: cursor,
          history: [],
          createdAt: now,
          updatedAt: now,
          ...(options.owner === undefined ? {} : { owner: options.owner }),
          ...(options.message === undefined ? {} : { message: options.message }),
          ...(expiresAt === undefined ? {} : { expiresAt }),
        };
        yield* store.create(run);
        return run;
      }),
    advance: (runId) =>
      Effect.gen(function* () {
        const store = yield* WorkflowRunStore;
        return yield* advanceRun(store, yield* load(runId), DEFAULT_STALE_AFTER);
      }),
    run: (runId) =>
      Effect.gen(function* () {
        yield* requireValid;
        const store = yield* WorkflowRunStore;
        let outcome = yield* advanceRun(store, yield* load(runId), DEFAULT_STALE_AFTER);
        let guard = 0;
        while (WorkflowOutcome.$is("Running")(outcome) && guard < MAX_DRIVE_STEPS) {
          guard += 1;
          outcome = yield* advanceRun(store, outcome.run, DEFAULT_STALE_AFTER);
        }
        return outcome;
      }),
    submit: (runId, interaction) =>
      Effect.gen(function* () {
        const store = yield* WorkflowRunStore;
        return yield* submitRun(store, yield* load(runId), interaction);
      }),
    view: (runOrId) =>
      Effect.gen(function* () {
        const run = typeof runOrId === "string" ? yield* load(runOrId) : runOrId;
        const view = yield* viewOf(run);
        if (view === undefined) {
          return yield* stateError(run.id, run.status, "view");
        }
        return view;
      }),
    cancel: (runId) =>
      Effect.gen(function* () {
        const store = yield* WorkflowRunStore;
        let latest = yield* load(runId);
        for (let attempt = 0; attempt < 3; attempt += 1) {
          if (isTerminal(latest.status)) return outcomeOf(latest, undefined);
          if (latest.status === "compensating") {
            return yield* compensate(store, latest.id, "cancelled");
          }
          const now = nowMillis();
          const stored = yield* cas(store, latest.id, latest.version, (current) => ({
            ...withoutCurrent(current),
            status: "compensating",
            resolution: "cancelled",
            updatedAt: now,
          }));
          if (Option.isSome(stored)) {
            return yield* compensate(store, stored.value.id, "cancelled");
          }
          latest = yield* reload(store, latest.id);
        }
        return WorkflowOutcome.Busy({ run: latest });
      }),
    expire: (runId, reason = "Workflow expired") =>
      Effect.gen(function* () {
        const store = yield* WorkflowRunStore;
        const run = yield* load(runId);
        return yield* expireAt(store, run, nowMillis(), reason, "failed", "timedOut");
      }),
    handoff: (runId, options: HandoffOptions) =>
      Effect.gen(function* () {
        const store = yield* WorkflowRunStore;
        const run = yield* load(runId);
        const now = nowMillis();
        return yield* store.update(runId, run.version, (current) => ({
          ...current,
          owner: options.owner,
          updatedAt: now,
          ...(options.message === undefined ? {} : { message: options.message }),
        }));
      }),
    recover: (options: RecoverOptions = {}) =>
      Effect.gen(function* () {
        const store = yield* WorkflowRunStore;
        const page = yield* store.listActive({ limit: options.limit ?? SWEEP_PAGE });
        const outcomes: Array<WorkflowOutcome> = [];
        for (const run of page.runs) {
          if (run.status === "waiting") continue;
          outcomes.push(yield* advanceRun(store, run, options.staleAfter ?? DEFAULT_STALE_AFTER));
        }
        return outcomes;
      }),
    sweep: (now = nowMillis()) =>
      Effect.gen(function* () {
        const store = yield* WorkflowRunStore;
        let expired = 0;
        let cursor: string | undefined;
        let pages = 0;
        do {
          const duePage: RunPage = yield* store.listDue(now, {
            limit: SWEEP_PAGE,
            ...(cursor === undefined ? {} : { cursor }),
          });
          for (const run of duePage.runs) {
            const dueToDeadline =
              run.status === "waiting" &&
              run.current?.deadline !== undefined &&
              run.current.deadline <= now;
            const reason = dueToDeadline
              ? `Human step "${run.current?.name ?? run.definition}" timed out`
              : `Run "${run.id}" expired`;
            yield* expireAt(store, run, now, reason, "failed", "timedOut");
            expired += 1;
          }
          cursor = duePage.cursor;
          pages += 1;
        } while (cursor !== undefined && pages < MAX_SWEEP_PAGES);

        const retention = config.retention ?? DEFAULT_RETENTION;
        const before = now - Duration.toMillis(retention);
        let removed = 0;
        cursor = undefined;
        pages = 0;
        do {
          const sweepPage: RunSweepPage = yield* store.sweep(before, {
            limit: SWEEP_PAGE,
            ...(cursor === undefined ? {} : { cursor }),
          });
          removed += sweepPage.removed;
          cursor = sweepPage.cursor;
          pages += 1;
        } while (cursor !== undefined && pages < MAX_SWEEP_PAGES);

        const report: SweepReport = { expired, removed };
        return report;
      }),
  };
};

/** Runs the static validator without importing the builder's return type. */
export type {
  Compensation,
  HumanInteraction,
  HumanStep,
  StartOptions,
  StepContext,
  SweepReport,
  TaskStep,
  Transition,
  Workflow,
  WorkflowDefinition,
  WorkflowStep,
};

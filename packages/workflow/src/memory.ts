import { Data, Effect, HashMap, Layer, Option, Ref } from "effect";
import {
  runAlreadyExists,
  runConflict,
  runNotFound,
  type WorkflowRunAlreadyExists,
  type WorkflowRunConflict,
  type WorkflowRunNotFound,
  type WorkflowStoreError,
} from "./error";
import { isActive, isTerminal, type WorkflowRun } from "./run";
import {
  runPageLimit,
  WorkflowRunStore,
  type RunPage,
  type RunPageOptions,
  type RunSweepPage,
  type WorkflowRunStoreShape,
} from "./store";

interface MemoryState {
  readonly runs: HashMap.HashMap<string, WorkflowRun>;
  readonly byMessage: HashMap.HashMap<string, string>;
}

const emptyState = (): MemoryState => ({
  runs: HashMap.empty(),
  byMessage: HashMap.empty(),
});

const owned = <Value>(map: HashMap.HashMap<string, Value>, key: string): Value | undefined =>
  Option.getOrUndefined(HashMap.get(map, key));

/** Rebuilds the message index for one run. Shared by create and update. */
const reindex = (
  index: HashMap.HashMap<string, string>,
  previous: WorkflowRun | undefined,
  next: WorkflowRun,
): HashMap.HashMap<string, string> => {
  let out = index;
  const previousMessage = previous?.message?.id;
  const nextMessage = next.message?.id;
  if (previousMessage !== undefined && previousMessage !== nextMessage) {
    out = HashMap.remove(out, previousMessage);
  }
  if (nextMessage !== undefined) out = HashMap.set(out, nextMessage, next.id);
  return out;
};

type UpdateOutcome = Data.TaggedEnum<{
  ok: { readonly run: WorkflowRun };
  missing: {};
  conflict: { readonly actual: number };
}>;

const UpdateOutcome = Data.taggedEnum<UpdateOutcome>();

/** A per-process run store, useful for tests and a single process. */
export const memoryStore: Effect.Effect<WorkflowRunStoreShape> = Effect.gen(function* () {
  const ref = yield* Ref.make<MemoryState>(emptyState());

  const get = (id: string): Effect.Effect<Option.Option<WorkflowRun>, WorkflowStoreError> =>
    Ref.get(ref).pipe(Effect.map((state) => Option.fromNullishOr(owned(state.runs, id))));

  const update = (
    id: string,
    expectedVersion: number,
    apply: (current: WorkflowRun) => WorkflowRun,
  ): Effect.Effect<WorkflowRun, WorkflowStoreError | WorkflowRunNotFound | WorkflowRunConflict> =>
    Ref.modify(ref, (state): readonly [UpdateOutcome, MemoryState] => {
      const current = owned(state.runs, id);
      if (current === undefined) return [UpdateOutcome.missing(), state];
      if (current.version !== expectedVersion) {
        return [UpdateOutcome.conflict({ actual: current.version }), state];
      }
      const next: WorkflowRun = {
        ...apply(current),
        id: current.id,
        version: current.version + 1,
      };
      return [
        UpdateOutcome.ok({ run: next }),
        {
          runs: HashMap.set(state.runs, id, next),
          byMessage: reindex(state.byMessage, current, next),
        },
      ];
    }).pipe(
      Effect.flatMap(
        (outcome): Effect.Effect<WorkflowRun, WorkflowRunNotFound | WorkflowRunConflict> => {
          if (UpdateOutcome.$is("ok")(outcome)) return Effect.succeed(outcome.run);
          if (UpdateOutcome.$is("missing")(outcome)) return Effect.fail(runNotFound(id));
          return Effect.fail(runConflict(id, expectedVersion, outcome.actual));
        },
      ),
    );

  const page = (runs: ReadonlyArray<WorkflowRun>, cursor: string | undefined): RunPage => ({
    runs,
    ...(cursor === undefined ? {} : { cursor }),
  });

  return {
    consistency: "strong",
    create: (run) =>
      Ref.modify(ref, (state): readonly [boolean, MemoryState] => {
        if (HashMap.has(state.runs, run.id)) return [false, state];
        return [
          true,
          {
            runs: HashMap.set(state.runs, run.id, run),
            byMessage: reindex(state.byMessage, undefined, run),
          },
        ];
      }).pipe(
        Effect.flatMap((created) =>
          created ? Effect.void : Effect.fail<WorkflowRunAlreadyExists>(runAlreadyExists(run.id)),
        ),
      ),
    get,
    update,
    listActive: (options = {}) =>
      Ref.get(ref).pipe(
        Effect.map((state) => {
          const limit = runPageLimit(options.limit);
          const after = options.cursor;
          const ids = [...HashMap.keys(state.runs)]
            .filter((id) => after === undefined || id > after)
            .sort();
          const runs: Array<WorkflowRun> = [];
          let examined = 0;
          let last: string | undefined;
          for (const id of ids) {
            if (examined === limit) break;
            const run = owned(state.runs, id);
            if (run === undefined) continue;
            examined += 1;
            last = id;
            if (isActive(run.status)) runs.push(run);
          }
          return page(runs, examined === limit ? last : undefined);
        }),
      ),
    listDue: (now, options: RunPageOptions = {}) =>
      Ref.get(ref).pipe(
        Effect.map((state) => {
          const limit = runPageLimit(options.limit);
          const after = options.cursor;
          const ids = [...HashMap.keys(state.runs)]
            .filter((id) => after === undefined || id > after)
            .sort();
          const runs: Array<WorkflowRun> = [];
          let examined = 0;
          let last: string | undefined;
          for (const id of ids) {
            if (examined === limit) break;
            const run = owned(state.runs, id);
            if (run === undefined) continue;
            examined += 1;
            last = id;
            if (!isActive(run.status)) continue;
            const waitingDue =
              run.status === "waiting" &&
              run.current?.deadline !== undefined &&
              run.current.deadline <= now;
            const expired = run.expiresAt !== undefined && run.expiresAt <= now;
            if (waitingDue || expired) runs.push(run);
          }
          return page(runs, examined === limit ? last : undefined);
        }),
      ),
    findByMessage: (messageId) =>
      Ref.get(ref).pipe(
        Effect.map((state) => Option.fromNullishOr(owned(state.byMessage, messageId))),
      ),
    sweep: (before, options: RunPageOptions = {}) =>
      Ref.modify(ref, (state): readonly [RunSweepPage, MemoryState] => {
        const limit = runPageLimit(options.limit);
        const after = options.cursor;
        const ids = [...HashMap.keys(state.runs)]
          .filter((id) => after === undefined || id > after)
          .sort();
        let runs = state.runs;
        let byMessage = state.byMessage;
        let removed = 0;
        let examined = 0;
        let last: string | undefined;

        for (const id of ids) {
          if (examined === limit) break;
          const run = owned(state.runs, id);
          if (run === undefined) continue;
          examined += 1;
          last = id;
          if (!isTerminal(run.status) || run.updatedAt > before) continue;
          runs = HashMap.remove(runs, id);
          if (run.message !== undefined) byMessage = HashMap.remove(byMessage, run.message.id);
          removed += 1;
        }

        return [
          {
            removed,
            ...(examined === limit && last !== undefined ? { cursor: last } : {}),
          },
          removed === 0 ? state : { runs, byMessage },
        ];
      }),
  };
});

/** Memory run store constructors. */
export const MemoryStore = {
  layer: (): Layer.Layer<WorkflowRunStore> => Layer.effect(WorkflowRunStore, memoryStore),
  make: memoryStore,
} as const;

import { Context, DateTime, Deferred, Duration, Effect, Layer, Option, Schema } from "effect";
import { RootSend } from "./control";
import type { TimerKind, TimerRecord } from "../session/schema";
import { nowMillis } from "../session/schema";

/** A duration for `after` and `every`. */
export type TimerDuration = Duration.Input;

/** An absolute instant for `at`. */
export type TimerInstant = DateTime.DateTime.Input;

/** When a durable timer should fire. */
export type TimerSchedule =
  | { readonly kind: "after"; readonly delay: TimerDuration }
  | { readonly kind: "every"; readonly interval: TimerDuration }
  | { readonly kind: "at"; readonly at: TimerInstant };

/**
 * One timer declaration attached to a mounted component.
 *
 * `id` is stable across restarts and is what the persisted record is keyed by.
 * `message` is the component message the timer dispatches, so it must be
 * JSON-serialisable when the mount has a durable session.
 */
export interface TimerOptions<Msg = unknown> {
  readonly id: string;
  readonly schedule: TimerSchedule;
  readonly message: Msg;
}

/** A timer that is waiting on the clock or dispatching. */
export interface PendingTimer {
  readonly id: string;
  readonly kind: TimerKind;
  readonly dueAt: number;
  readonly intervalMs?: number;
  readonly message: unknown;
  readonly state: "waiting" | "firing";
}

/**
 * Delivers a due timer.
 *
 * `true` means the occurrence is settled: this writer dispatched it, or
 * another writer already did. `false` means it did not happen, and the
 * runtime keeps retrying that occurrence instead of advancing past it.
 */
export type TimerFire = (timer: TimerRecord) => Effect.Effect<boolean>;

/** A timer declaration could not be scheduled. */
export class TimerConfigError extends Schema.TaggedError<
  TimerConfigError,
  { readonly brand: unique symbol }
>()("TimerConfigError", {
  message: Schema.String,
}) {}

/** The runtime a mounted component sees for durable timers. */
export interface TimersShape {
  /** Schedules one declaration and returns when a one-shot is finished. */
  readonly run: (timer: TimerOptions<unknown>) => Effect.Effect<void>;
  /** Resolves one declaration without starting its loop. */
  readonly declare: (timer: TimerOptions<unknown>) => Effect.Effect<void>;
  /** Restarts a record restored from a session, preserving its due time. */
  readonly resume: (record: TimerRecord) => Effect.Effect<void>;
  /** Stops one timer and forgets its record. */
  readonly cancel: (id: string) => Effect.Effect<void>;
  /** Records restored from a session that have not settled. */
  readonly restored: () => ReadonlyArray<TimerRecord>;
  /** Every record this mount knows about, in due order. */
  readonly records: () => ReadonlyArray<TimerRecord>;
  /** Timers that are currently waiting or dispatching, ordered by `dueAt`. */
  readonly pending: () => ReadonlyArray<PendingTimer>;
  /** Binds the dispatch hook once the mounted root exists. */
  readonly bind: (fire: TimerFire) => Effect.Effect<void>;
}

/** The timer runtime a host provides for a mounted message. */
export class Timers extends Context.Service<Timers, TimersShape>()("@arona/core/message/Timers") {}

/** Provides one timer runtime. Platform mounts merge this into their layer. */
export const TimersLayer = (timers: TimersShape): Layer.Layer<Timers> =>
  Layer.succeed(Timers, timers);

export interface TimersOptions {
  /** Epoch millis a relative `after`/`every` schedule is anchored to. */
  readonly origin: number;
  /** Records restored from the session. */
  readonly records?: ReadonlyArray<TimerRecord> | undefined;
  /** Clock override for tests. */
  readonly now?: (() => number) | undefined;
  /** How long a failed occurrence waits before it is attempted again. */
  readonly retryDelayMs?: number | undefined;
}

const die = (message: string): Effect.Effect<never> =>
  Effect.die(new TimerConfigError({ message }));

const durationMillis = (input: TimerDuration): Effect.Effect<number> =>
  Effect.suspend(() =>
    Option.match(Duration.fromInput(input), {
      onNone: () => die(`Invalid timer duration: ${String(input)}`),
      onSome: (duration) => {
        const millis = Duration.toMillis(duration);
        return Number.isFinite(millis)
          ? Effect.succeed(millis)
          : die(`Timer duration must be finite: ${String(input)}`);
      },
    }),
  );

const atMillis = (input: TimerInstant): Effect.Effect<number> =>
  Effect.suspend(() =>
    Option.match(DateTime.make(input), {
      onNone: () => die(`Invalid timer instant: ${String(input)}`),
      onSome: (instant) => Effect.succeed(DateTime.toEpochMillis(instant)),
    }),
  );

const positiveMillis = (input: TimerDuration): Effect.Effect<number> =>
  durationMillis(input).pipe(
    Effect.filterOrFail(
      (millis) => millis > 0,
      () => new TimerConfigError({ message: `Timer interval must be positive: ${String(input)}` }),
    ),
    Effect.orDie,
  );

/** The first `origin + n * interval` strictly after `now`. */
const nextInterval = (origin: number, interval: number, now: number): number => {
  const elapsed = now - origin;
  const steps = Math.max(1, Math.ceil(elapsed / interval));
  return origin + steps * interval;
};

/**
 * The latest grid point at or before `now`, or the first one when none has
 * passed. On resume that point is overdue, so the runtime fires one catch-up
 * tick immediately; a fresh mount still waits for its first interval.
 */
const dueInterval = (origin: number, interval: number, now: number): number => {
  const elapsed = now - origin;
  return elapsed < interval
    ? origin + interval
    : origin + Math.floor(elapsed / interval) * interval;
};

const resolveDue = (
  schedule: TimerSchedule,
  origin: number,
  now: number,
): Effect.Effect<number> => {
  if (schedule.kind === "after")
    return durationMillis(schedule.delay).pipe(Effect.map((ms) => origin + ms));
  if (schedule.kind === "at") return atMillis(schedule.at);
  return durationMillis(schedule.interval).pipe(
    Effect.map((interval) => dueInterval(origin, interval, now)),
  );
};

const intervalOf = (schedule: TimerSchedule): Effect.Effect<Option.Option<number>> =>
  schedule.kind === "every"
    ? positiveMillis(schedule.interval).pipe(Effect.asSome)
    : Effect.succeedNone;

const advanceRecord = (record: TimerRecord, now: number): TimerRecord => {
  if (record.kind !== "every") return { ...record, firedAt: now };
  const interval = record.intervalMs ?? 1;
  return {
    ...record,
    dueAt: nextInterval(record.dueAt, interval, now),
    firedAt: now,
  };
};

const pendingOf = (record: TimerRecord, state: PendingTimer["state"]): PendingTimer => ({
  id: record.id,
  kind: record.kind,
  dueAt: record.dueAt,
  ...(record.intervalMs === undefined ? {} : { intervalMs: record.intervalMs }),
  message: record.message,
  state,
});

const isSettled = (record: TimerRecord): boolean =>
  record.kind !== "every" && record.firedAt !== undefined;

const inDueOrder = (left: TimerRecord, right: TimerRecord): number =>
  left.dueAt === right.dueAt ? left.id.localeCompare(right.id) : left.dueAt - right.dueAt;

/**
 * A per-mount durable timer runtime.
 *
 * The runtime owns the schedule and the persisted ledger; the host binds how
 * a due timer reaches the mounted tree. A session mount binds a fire hook that
 * dispatches under the session lock and stores the resulting state, so a
 * timer fire is persisted exactly like a component interaction.
 */
export const makeTimers = (options: TimersOptions): TimersShape => {
  const now = options.now ?? nowMillis;
  const retryDelayMs = Math.max(1, options.retryDelayMs ?? 250);
  const ledger = new Map<string, TimerRecord>();
  for (const record of options.records ?? []) ledger.set(record.id, record);
  const active = new Map<string, PendingTimer>();
  const cancelSignals = new Map<string, Deferred.Deferred<void>>();
  const running = new Set<string>();
  const fireDeferred = Deferred.makeUnsafe<TimerFire>();

  const resolve = (declared: TimerOptions<unknown>): Effect.Effect<TimerRecord> =>
    Effect.gen(function* () {
      const kind = declared.schedule.kind;
      const intervalMs = yield* intervalOf(declared.schedule);
      const existing = ledger.get(declared.id);
      if (existing !== undefined && existing.kind === kind) {
        return {
          ...existing,
          message: declared.message,
          ...(kind === "every" && Option.isSome(intervalMs)
            ? { intervalMs: intervalMs.value }
            : {}),
        };
      }
      return {
        id: declared.id,
        kind,
        dueAt: yield* resolveDue(declared.schedule, options.origin, now()),
        ...(Option.isSome(intervalMs) ? { intervalMs: intervalMs.value } : {}),
        message: declared.message,
      };
    });

  const declare = (declared: TimerOptions<unknown>): Effect.Effect<void> =>
    resolve(declared).pipe(
      Effect.tap((record) => Effect.sync(() => ledger.set(record.id, record))),
      Effect.asVoid,
    );

  const loop = (id: string): Effect.Effect<void> =>
    Effect.gen(function* () {
      while (true) {
        const signal = cancelSignals.get(id);
        const current = ledger.get(id);
        if (current === undefined || isSettled(current)) return;

        const wait = current.dueAt - now();
        if (wait > 0) {
          yield* signal === undefined
            ? Effect.sleep(Duration.millis(wait))
            : Effect.raceFirst(Effect.sleep(Duration.millis(wait)), Deferred.await(signal));
          if (ledger.get(id) === undefined) return;
        }

        active.set(id, pendingOf(current, "firing"));
        const advanced = advanceRecord(current, now());
        const fire = yield* Deferred.await(fireDeferred);
        const fired = yield* fire(advanced);

        // A cancel (or a new run of the same id) during the fire removes the
        // record and replaces the signal. Do not resurrect the record, and do
        // not race the next iteration against an already-completed signal.
        if (ledger.get(id) === undefined || cancelSignals.get(id) !== signal) {
          active.delete(id);
          return;
        }

        if (!fired) {
          // The occurrence did not happen: the lease stayed busy, the commit
          // did not land, or the fire failed. Keep the same due time and try
          // again instead of dropping a one-shot or skipping a tick.
          active.set(id, pendingOf(current, "waiting"));
          yield* Effect.sleep(Duration.millis(retryDelayMs));
          continue;
        }

        ledger.set(id, advanced);
        active.set(id, pendingOf(advanced, "waiting"));
        if (advanced.kind !== "every") return;
      }
    });

  const start = (id: string): Effect.Effect<void> =>
    Effect.suspend(() => {
      const record = ledger.get(id);
      if (record === undefined || isSettled(record) || running.has(id)) return Effect.void;
      running.add(id);
      active.set(id, pendingOf(record, "waiting"));
      cancelSignals.set(id, Deferred.makeUnsafe<void>());
      return loop(id).pipe(
        Effect.ensuring(
          Effect.sync(() => {
            running.delete(id);
            cancelSignals.delete(id);
            active.delete(id);
          }),
        ),
      );
    });

  const run = (declared: TimerOptions<unknown>): Effect.Effect<void> =>
    declare(declared).pipe(Effect.andThen(Effect.suspend(() => start(declared.id))));

  const resume = (record: TimerRecord): Effect.Effect<void> =>
    Effect.suspend(() => {
      if (!ledger.has(record.id)) ledger.set(record.id, record);
      return start(record.id);
    });

  const cancel = (id: string): Effect.Effect<void> =>
    Effect.sync(() => {
      ledger.delete(id);
      active.delete(id);
      const signal = cancelSignals.get(id);
      cancelSignals.delete(id);
      if (signal !== undefined) Deferred.doneUnsafe(signal, Effect.void);
    });

  return {
    run,
    declare,
    resume,
    cancel,
    restored: () =>
      Array.from(ledger.values())
        .filter((record) => !isSettled(record))
        .sort(inDueOrder),
    records: () => Array.from(ledger.values()).sort(inDueOrder),
    pending: () =>
      Array.from(active.values()).sort((left, right) =>
        left.dueAt === right.dueAt ? left.id.localeCompare(right.id) : left.dueAt - right.dueAt,
      ),
    bind: (fire) => Deferred.succeed(fireDeferred, fire).pipe(Effect.asVoid),
  };
};

/** A timer that fires once after `delay`. */
export const after = <Msg>(id: string, delay: TimerDuration, message: Msg): TimerOptions<Msg> => ({
  id,
  schedule: { kind: "after", delay },
  message,
});

/** A timer that fires every `interval`. */
export const every = <Msg>(
  id: string,
  interval: TimerDuration,
  message: Msg,
): TimerOptions<Msg> => ({ id, schedule: { kind: "every", interval }, message });

/** A timer that fires once at `at`. */
export const at = <Msg>(id: string, when: TimerInstant, message: Msg): TimerOptions<Msg> => ({
  id,
  schedule: { kind: "at", at: when },
  message,
});

/** First-class durable timers: `after`, `every` and `at`. */
export const Timer = { after, every, at } as const;

/**
 * Binds a runtime to a mounted tree for hosts without a durable session.
 *
 * The timer message is sent to the root component and the runtime waits for
 * the next platform commit before considering the fire delivered.
 */
export const bindMessageTimers = (
  timers: TimersShape,
  root: { readonly send: (message: unknown) => RootSend },
  host: {
    readonly commits: number;
    readonly waitForCommit: (after: number, timeoutMs?: number) => Effect.Effect<void>;
  },
): Effect.Effect<void> =>
  timers.bind((timer) =>
    Effect.gen(function* () {
      const before = host.commits;
      const outcome = root.send(timer.message);
      if (RootSend.$is("Closed")(outcome)) return false;
      if (RootSend.$is("Rejected")(outcome)) {
        // The declaration does not fit the component's message schema. Retrying
        // cannot succeed, so settle it and leave a trace instead of spinning.
        yield* Effect.logWarning(`Timer ${timer.id} did not match the component message schema`);
        return true;
      }
      yield* host.waitForCommit(before, 1_000);
      return host.commits > before;
    }),
  );

/**
 * Starts every declared timer and every restored record in the root's Scope,
 * so closing the root stops their loops.
 */
export const scheduleTimers = (
  timers: TimersShape,
  root: { readonly attach: (effect: Effect.Effect<void, never>) => Effect.Effect<void> },
  declarations: ReadonlyArray<TimerOptions<unknown>> | undefined,
): Effect.Effect<void> =>
  Effect.gen(function* () {
    const declared = declarations ?? [];
    const ids = new Set(declared.map((timer) => timer.id));
    for (const timer of declared) {
      // Validate here so a bad declaration fails at mount instead of inside a
      // forked fiber the host never sees.
      yield* timers.declare(timer);
      yield* root.attach(timers.run(timer));
    }
    for (const record of timers.restored()) {
      if (ids.has(record.id)) continue;
      yield* root.attach(timers.resume(record));
    }
  });

/** Replaces one timer record by id, preserving the order of the rest. */
export const upsertTimer = (
  records: ReadonlyArray<TimerRecord> | undefined,
  next: TimerRecord,
): ReadonlyArray<TimerRecord> => {
  const out = (records ?? []).filter((record) => record.id !== next.id);
  out.push(next);
  return out;
};

/** Whether a stored record already covers the occurrence a new fire would claim. */
export const alreadyFired = (stored: TimerRecord | undefined, next: TimerRecord): boolean => {
  if (stored === undefined) return false;
  if (next.kind !== "every") return stored.firedAt !== undefined;
  return stored.dueAt >= next.dueAt;
};

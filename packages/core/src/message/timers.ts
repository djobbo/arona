import { Context, Deferred, Duration, Effect, Layer, Option } from "effect";
import type { TimerKind, TimerRecord } from "../session/schema";
import { nowMillis } from "../session/schema";

/** A duration for `after` and `every`. */
export type TimerDuration = Duration.Input;

/** When a durable timer should fire. */
export type TimerSchedule =
  | { readonly kind: "after"; readonly delay: TimerDuration }
  | { readonly kind: "every"; readonly interval: TimerDuration }
  | { readonly kind: "at"; readonly at: Date | number };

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
 * Delivers a due timer. `true` means the message was dispatched; `false`
 * means another writer already fired this occurrence or the root closed.
 */
export type TimerFire = (timer: TimerRecord) => Effect.Effect<boolean>;

/** The runtime a mounted component sees for durable timers. */
export interface TimersShape {
  /** Schedules one declaration and returns when a one-shot is finished. */
  readonly run: (timer: TimerOptions<unknown>) => Effect.Effect<void>;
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
}

const durationMillis = (input: TimerDuration): number => {
  const duration = Duration.fromInput(input);
  if (Option.isNone(duration)) {
    throw new Error(`Invalid timer duration: ${String(input)}`);
  }
  const millis = Duration.toMillis(duration.value);
  if (!Number.isFinite(millis)) {
    throw new Error(`Timer duration must be finite: ${String(input)}`);
  }
  return millis;
};

const atMillis = (at: Date | number): number => {
  const millis = at instanceof Date ? at.getTime() : at;
  if (!Number.isFinite(millis)) {
    throw new Error(`Invalid timer date: ${String(at)}`);
  }
  return millis;
};

/** The first `origin + n * interval` strictly after `now`. */
const nextInterval = (origin: number, interval: number, now: number): number => {
  const elapsed = now - origin;
  const steps = Math.max(1, Math.ceil(elapsed / interval));
  return origin + steps * interval;
};

const resolveDue = (schedule: TimerSchedule, origin: number, now: number): number =>
  schedule.kind === "after"
    ? origin + durationMillis(schedule.delay)
    : schedule.kind === "at"
      ? atMillis(schedule.at)
      : nextInterval(origin, durationMillis(schedule.interval), now);

const intervalOf = (schedule: TimerSchedule): number | undefined => {
  if (schedule.kind !== "every") return undefined;
  const interval = durationMillis(schedule.interval);
  if (interval <= 0) {
    throw new Error(`Timer interval must be positive: ${String(schedule.interval)}`);
  }
  return interval;
};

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
  const records = new Map<string, TimerRecord>();
  for (const record of options.records ?? []) records.set(record.id, record);
  const active = new Map<string, PendingTimer>();
  const fireDeferred = Deferred.makeUnsafe<TimerFire>();

  const resolve = (declared: TimerOptions<unknown>): TimerRecord => {
    const kind = declared.schedule.kind;
    const existing = records.get(declared.id);
    if (existing !== undefined && existing.kind === kind) {
      return {
        ...existing,
        message: declared.message,
        ...(kind === "every"
          ? { intervalMs: intervalOf(declared.schedule) ?? existing.intervalMs }
          : {}),
      };
    }
    const intervalMs = intervalOf(declared.schedule);
    return {
      id: declared.id,
      kind,
      dueAt: resolveDue(declared.schedule, options.origin, now()),
      ...(intervalMs === undefined ? {} : { intervalMs }),
      message: declared.message,
    };
  };

  const run = (declared: TimerOptions<unknown>): Effect.Effect<void> =>
    Effect.suspend(() => {
      const record = resolve(declared);
      records.set(record.id, record);
      active.set(record.id, pendingOf(record, "waiting"));

      const loop = Effect.gen(function* () {
        while (true) {
          const current = records.get(record.id);
          if (current === undefined) return;
          if (current.kind !== "every" && current.firedAt !== undefined) return;

          const wait = current.dueAt - now();
          if (wait > 0) yield* Effect.sleep(Duration.millis(wait));

          active.set(record.id, pendingOf(current, "firing"));
          const advanced = advanceRecord(current, now());
          const fire = yield* Deferred.await(fireDeferred);
          const fired = yield* fire(advanced);

          if (!fired) {
            if (current.kind !== "every") {
              active.delete(record.id);
              return;
            }
            // Another writer advanced this timer, or it stayed busy. Skip
            // this occurrence and wait for the next interval instead of
            // spinning on a due time the session refuses.
            const interval = current.intervalMs ?? 1;
            const skipped: TimerRecord = {
              ...current,
              dueAt: nextInterval(current.dueAt, interval, now()),
            };
            records.set(record.id, skipped);
            active.set(record.id, pendingOf(skipped, "waiting"));
            yield* Effect.sleep(Duration.millis(50));
            continue;
          }

          records.set(record.id, advanced);
          active.set(record.id, pendingOf(advanced, "waiting"));
          if (advanced.kind !== "every") return;
        }
      });

      return loop.pipe(
        Effect.ensuring(
          Effect.sync(() => {
            active.delete(record.id);
          }),
        ),
      );
    });

  return {
    run,
    pending: () => Array.from(active.values()).sort((left, right) => left.dueAt - right.dueAt),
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
export const at = <Msg>(id: string, when: Date | number, message: Msg): TimerOptions<Msg> => ({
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
  root: { readonly send: (message: unknown) => void },
  host: {
    readonly commits: number;
    readonly waitForCommit: (after: number, timeoutMs?: number) => Effect.Effect<void>;
  },
): Effect.Effect<void> =>
  timers.bind((timer) =>
    Effect.gen(function* () {
      const before = host.commits;
      root.send(timer.message);
      yield* host.waitForCommit(before, 1_000);
      return host.commits > before;
    }),
  );

/**
 * Starts every declared timer in the root's Scope, so closing the root stops
 * their loops.
 */
export const scheduleTimers = (
  timers: TimersShape,
  root: { readonly attach: (effect: Effect.Effect<unknown, never>) => Effect.Effect<void> },
  declarations: ReadonlyArray<TimerOptions<unknown>> | undefined,
): Effect.Effect<void> =>
  Effect.forEach(declarations ?? [], (timer) => root.attach(timers.run(timer)), { discard: true });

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

import { Cause, Deferred, Effect, Exit, Schema, Semaphore, type Scope } from "effect";
import {
  targetMachine,
  targetModeMachine,
  transition,
  type TargetMode,
  type TargetState,
} from "../state-machine";
import { TelemetryMetrics, TelemetrySpans, count, withSpan } from "../telemetry";

/** A target could not create or edit a platform message. */
export class MessageTargetError extends Schema.TaggedError<
  MessageTargetError,
  { readonly brand: unique symbol }
>()("MessageTargetError", {
  message: Schema.String,
  cause: Schema.Defect(),
}) {}

/** What a platform target must provide to the shared message lifecycle. */
export interface MessageTarget<Message, Snapshot> {
  /** The first platform message, once it has been created. */
  readonly ready: Effect.Effect<Message, MessageTargetError>;
  /**
   * Drains queued snapshots while the target is open. The effect stays alive
   * after `close()` so the owning mount scope controls when it ends.
   */
  readonly run: Effect.Effect<never>;
  /** Enqueues the newest snapshot. Safe to call from a host commit. */
  queue(snapshot: Snapshot): void;
  /** Fails the in-flight attempt when the host cannot produce a snapshot. */
  fail(error: MessageTargetError): void;
  /** Stops future sends and fails `ready` if no message was created yet. */
  close(): void;
  /** Stops draining queued snapshots until `resume`. */
  readonly pause?: (() => void) | undefined;
  /** Resumes draining the newest queued snapshot. */
  readonly resume?: (() => void) | undefined;
}

/** Scopes a target so `close()` runs when the surrounding scope closes. */
export const acquireMessageTarget = <Message, Snapshot>(
  target: MessageTarget<Message, Snapshot>,
): Effect.Effect<MessageTarget<Message, Snapshot>, never, Scope.Scope> =>
  Effect.acquireRelease(Effect.succeed(target), (current) =>
    Effect.sync(() => {
      current.close();
    }),
  );

/** The shared target surface used by renderers and tests. */
export interface BotMessageTarget<Message, Snapshot> extends MessageTarget<Message, Snapshot> {
  /** The platform this target sends to, such as `discord` or `slack`. */
  readonly platform: string;
  /** The first platform message if it already exists. */
  readonly message: Message | null;
  /** The explicit send lifecycle state. */
  readonly state: TargetState;
  /** Resolves once no request is in flight and no snapshot is queued. */
  readonly whenIdle: Effect.Effect<void>;
  /**
   * Sends one snapshot immediately, even while paused, and invalidates the
   * live fingerprint so the next live snapshot is sent after resume.
   */
  readonly paint?: ((snapshot: Snapshot) => Effect.Effect<Message, MessageTargetError>) | undefined;
}

export interface BotMessageTargetOptions<Message, Snapshot> {
  readonly platform: string;
  /** Creates the first message or edits the existing one. */
  readonly send: (snapshot: Snapshot) => Effect.Effect<Message, MessageTargetError>;
  /** A stable string used to skip snapshots that produce no visible change. */
  readonly fingerprint: (snapshot: Snapshot) => string;
  /** Continues an existing message instead of creating one. */
  readonly seed?: { readonly message: Message; readonly skipInitial?: boolean } | undefined;
}

/**
 * Creates the shared lifecycle for a platform message target.
 *
 * Renderers can commit faster than a chat platform accepts edits, so the
 * target keeps only the newest snapshot and drains it after the in-flight
 * request. This gives last-write-wins semantics without overlapping requests.
 *
 * The send lifecycle is the explicit `idle -> sending -> idle` machine from
 * `state-machine/index.ts`. `lastSent` is only advanced after a successful send, so
 * a failed edit can be retried by queuing the same snapshot again.
 */
export const makeBotMessageTarget = <Message, Snapshot>(
  options: BotMessageTargetOptions<Message, Snapshot>,
): BotMessageTarget<Message, Snapshot> => {
  const ready = Deferred.makeUnsafe<Message, MessageTargetError>();
  let latch: Deferred.Deferred<void> | null = null;
  let message: Message | null = options.seed?.message ?? null;
  let latest: Snapshot | null = null;
  let lastSent: string | null = null;
  let state: TargetState = "idle";
  let settled = false;
  let skipInitial = options.seed === undefined ? false : (options.seed.skipInitial ?? true);
  let started = false;
  let pendingFailure: MessageTargetError | null = null;
  let idleWaiters: Array<Deferred.Deferred<void>> = [];
  let mode: TargetMode = "live";
  let resumeLatch: Deferred.Deferred<void> | null = null;
  // A paused repaint must not overlap the edit already in flight. Both paths
  // take this permit, so a historical snapshot is sent after the live edit
  // settles and before the run loop can pick the next live one.
  const sendLock = Semaphore.makeUnsafe(1);

  const wake = (): void => {
    const current = latch;
    if (current === null) return;
    latch = null;
    Deferred.doneUnsafe(current, Effect.void);
  };

  const isClosed = (): boolean => state === "closed";

  const wakeIdle = (): void => {
    if (state === "sending" || latest !== null || pendingFailure !== null) return;
    const waiters = idleWaiters;
    idleWaiters = [];
    for (const waiter of waiters) Deferred.doneUnsafe(waiter, Effect.void);
  };

  const awaitIdle: Effect.Effect<void> = Effect.suspend(() => {
    if (state !== "sending" && latest === null && pendingFailure === null) return Effect.void;
    const waiter = Deferred.makeUnsafe<void>();
    idleWaiters.push(waiter);
    if (state !== "sending" && latest === null && pendingFailure === null) {
      idleWaiters = idleWaiters.filter((candidate) => candidate !== waiter);
      Deferred.doneUnsafe(waiter, Effect.void);
    }
    return Deferred.await(waiter).pipe(
      Effect.ensuring(
        Effect.sync(() => {
          idleWaiters = idleWaiters.filter((candidate) => candidate !== waiter);
        }),
      ),
    );
  });

  const awaitWork: Effect.Effect<void> = Effect.suspend(() => {
    if (latest !== null || state === "closed") return Effect.void;
    const next = Deferred.makeUnsafe<void>();
    latch = next;
    return Deferred.await(next);
  });

  const awaitResume: Effect.Effect<void> = Effect.suspend(() => {
    if (mode !== "paused" || state === "closed") return Effect.void;
    const next = Deferred.makeUnsafe<void>();
    resumeLatch = next;
    return Deferred.await(next);
  });

  const settleWithMessage = (value: Message): void => {
    if (settled) return;
    settled = true;
    message = value;
    Deferred.doneUnsafe(ready, Exit.succeed(value));
  };

  const settleWithFailure = (cause: Cause.Cause<MessageTargetError>): void => {
    if (settled) return;
    settled = true;
    Deferred.doneUnsafe(ready, Exit.failCause(cause));
  };

  const consumeInitialSnapshot = (fingerprint: string): boolean => {
    if (!skipInitial) return false;
    skipInitial = false;
    lastSent = fingerprint;
    if (message !== null) settleWithMessage(message);
    return true;
  };

  const recordSendResult = (
    fingerprint: string,
    exit: Exit.Exit<Message, MessageTargetError>,
    attributes: Readonly<Record<string, string>>,
  ): Effect.Effect<void> =>
    Effect.gen(function* () {
      // A close during the request wins: the message may exist, but the
      // target must not resolve `ready` or claim the snapshot was shown.
      if (isClosed()) return;
      if (Exit.isSuccess(exit)) {
        lastSent = fingerprint;
        yield* count(TelemetryMetrics.messagesSent, 1, attributes);
        settleWithMessage(exit.value);
        return;
      }
      yield* count(TelemetryMetrics.messageErrors, 1, attributes);
      // Do not poison `lastSent`: the same snapshot may be retried.
      settleWithFailure(exit.cause);
    });

  const finishSending = (event: "sent" | "failed"): void => {
    if (state === "sending") state = transition(targetMachine, state, event) ?? "idle";
    wakeIdle();
  };

  const sendSnapshot = (snapshot: Snapshot, fingerprint: string): Effect.Effect<void> =>
    sendLock.withPermits(1)(
      Effect.gen(function* () {
        const operation = message === null ? "send" : "edit";
        const attributes = {
          "messaging.system": options.platform,
          "messaging.operation": operation,
        };

        const exit = yield* Effect.exit(
          withSpan(options.send(snapshot), TelemetrySpans.messageSend, {
            kind: "client",
            attributes,
          }),
        );

        yield* recordSendResult(fingerprint, exit, attributes);
        finishSending(Exit.isSuccess(exit) ? "sent" : "failed");
      }).pipe(
        Effect.catchCause((cause) => Effect.logError("Message send failed", cause)),
        Effect.ensuring(
          Effect.sync(() => {
            if (state === "sending") finishSending("failed");
          }),
        ),
      ),
    );

  const queue = (snapshot: Snapshot): void => {
    if (state === "closed") return;
    pendingFailure = null;
    latest = snapshot;
    wake();
  };

  const pause = (): void => {
    if (state === "closed") return;
    mode = transition(targetModeMachine, mode, "pause") ?? "paused";
  };

  const resume = (): void => {
    if (state === "closed") return;
    mode = transition(targetModeMachine, mode, "resume") ?? "live";
    const current = resumeLatch;
    resumeLatch = null;
    if (current !== null) Deferred.doneUnsafe(current, Effect.void);
    wake();
  };

  const closedBeforePaint = (): MessageTargetError =>
    new MessageTargetError({
      message: "Message closed before it could paint",
      cause: new Error("Message target closed"),
    });

  const paint = (snapshot: Snapshot): Effect.Effect<Message, MessageTargetError> =>
    sendLock.withPermits(1)(
      Effect.gen(function* () {
        if (isClosed()) return yield* closedBeforePaint();
        lastSent = null;
        const operation = message === null ? "send" : "edit";
        const attributes = {
          "messaging.system": options.platform,
          "messaging.operation": operation,
        };
        // Paint is a send as far as `whenIdle` and the send lifecycle are
        // concerned, so a caller cannot observe the target as idle while the
        // historical snapshot is still in flight.
        if (state === "idle") state = transition(targetMachine, state, "drain") ?? "sending";
        const exit = yield* Effect.exit(
          withSpan(options.send(snapshot), TelemetrySpans.messageSend, {
            kind: "client",
            attributes,
          }),
        );
        // A close during the request wins: the platform may have accepted the
        // edit, but the closed target must not settle or claim it was shown.
        if (isClosed()) {
          finishSending("failed");
          return yield* closedBeforePaint();
        }
        if (Exit.isSuccess(exit)) {
          message = exit.value;
          settleWithMessage(exit.value);
          yield* count(TelemetryMetrics.messagesSent, 1, attributes);
          finishSending("sent");
          return exit.value;
        }
        yield* count(TelemetryMetrics.messageErrors, 1, attributes);
        finishSending("failed");
        return yield* Effect.failCause(exit.cause);
      }).pipe(
        Effect.catchCause((cause) =>
          Effect.logError("Message paint failed", cause).pipe(
            Effect.andThen(Effect.failCause(cause)),
          ),
        ),
      ),
    );

  const fail = (error: MessageTargetError): void => {
    if (state === "closed") return;
    pendingFailure = error;
    latest = null;
    wake();
  };

  const close = (): void => {
    if (state === "closed") return;
    state = transition(targetMachine, state, "close") ?? "closed";
    latest = null;
    pendingFailure = null;
    if (!settled) {
      settled = true;
      Deferred.doneUnsafe(
        ready,
        Exit.fail(
          new MessageTargetError({
            message: "Message closed before it was created",
            cause: new Error("Message target closed"),
          }),
        ),
      );
    }
    wake();
    wakeIdle();
  };

  const run: Effect.Effect<never> = Effect.suspend(() => {
    if (started) return Effect.die(new Error("A message target can only be run once"));
    started = true;
    return Effect.gen(function* () {
      while (state !== "closed") {
        yield* awaitWork;
        if (isClosed()) continue;
        if (mode === "paused") {
          yield* awaitResume;
          continue;
        }

        const failure = pendingFailure;
        if (failure !== null && latest === null) {
          pendingFailure = null;
          if (state === "idle") state = transition(targetMachine, state, "drain") ?? "sending";
          yield* count(TelemetryMetrics.messageErrors, 1, {
            "messaging.system": options.platform,
            "messaging.operation": message === null ? "send" : "edit",
          });
          settleWithFailure(Cause.fail(failure));
          finishSending("failed");
          continue;
        }

        const snapshot = latest;
        if (snapshot === null) continue;
        const fingerprint = options.fingerprint(snapshot);
        if (consumeInitialSnapshot(fingerprint) || fingerprint === lastSent) {
          latest = null;
          wakeIdle();
          continue;
        }
        // Claim `sending` before dropping the queued snapshot, so `whenIdle`
        // cannot observe a gap where nothing looks in flight.
        if (state === "idle") state = transition(targetMachine, state, "drain") ?? "sending";
        latest = null;
        yield* sendSnapshot(snapshot, fingerprint);
      }
      return yield* Effect.never;
    });
  });

  return {
    platform: options.platform,
    get ready() {
      return Deferred.await(ready);
    },
    get run() {
      return run;
    },
    get message() {
      return message;
    },
    get state() {
      return state;
    },
    get whenIdle() {
      return Effect.gen(function* () {
        while (state === "sending" || latest !== null || pendingFailure !== null) {
          yield* awaitIdle;
        }
      });
    },
    queue,
    fail,
    close,
    pause,
    resume,
    paint,
  };
};

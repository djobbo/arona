import { Cause, Deferred, Effect, Exit, Schema } from "effect";
import { targetMachine, transition, type TargetState } from "./state-machine";
import { TelemetryMetrics, TelemetrySpans, count, withSpan } from "./telemetry";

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
  /** Drains queued snapshots until the target closes. */
  readonly run: Effect.Effect<never>;
  /** Enqueues the newest snapshot. Safe to call from a host commit. */
  queue(snapshot: Snapshot): void;
  /** Stops future sends and fails `ready` if no message was created yet. */
  close(): void;
}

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
 * `state-machine.ts`. `lastSent` is only advanced after a successful send, so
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

  const wake = (): void => {
    const current = latch;
    if (current === null) return;
    latch = null;
    Deferred.doneUnsafe(current, Effect.void);
  };

  const isClosed = (): boolean => state === "closed";

  const take = (): Snapshot | null => {
    const snapshot = latest;
    latest = null;
    return snapshot;
  };

  const awaitWork: Effect.Effect<void> = Effect.suspend(() => {
    if (latest !== null || state === "closed") return Effect.void;
    const next = Deferred.makeUnsafe<void>();
    latch = next;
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

  const sendSnapshot = (snapshot: Snapshot): Effect.Effect<void> =>
    Effect.gen(function* () {
      const fingerprint = options.fingerprint(snapshot);
      if (consumeInitialSnapshot(fingerprint) || fingerprint === lastSent) return;

      state = transition(targetMachine, state, "drain") ?? "sending";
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

      if (state === "sending") {
        state = transition(targetMachine, state, "sent") ?? "idle";
      }
    }).pipe(
      Effect.catchCause((cause) => Effect.logError("Message send failed", cause)),
      Effect.ensuring(
        Effect.sync(() => {
          if (state === "sending") state = "idle";
        }),
      ),
    );

  const queue = (snapshot: Snapshot): void => {
    if (state === "closed") return;
    latest = snapshot;
    wake();
  };

  const close = (): void => {
    if (state === "closed") return;
    state = transition(targetMachine, state, "close") ?? "closed";
    latest = null;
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
  };

  const run: Effect.Effect<never> = Effect.suspend(() => {
    if (started) return Effect.die(new Error("A message target can only be run once"));
    started = true;
    return Effect.gen(function* () {
      while (state !== "closed") {
        yield* awaitWork;
        const snapshot = take();
        if (snapshot === null || isClosed()) continue;
        yield* sendSnapshot(snapshot);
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
        while (state === "sending" || latest !== null) {
          yield* Effect.yieldNow;
        }
      });
    },
    queue,
    close,
  };
};

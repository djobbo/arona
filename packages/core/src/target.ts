import { Deferred, Effect, Exit, Schema } from "effect";
import { targetMachine, transition, type TargetState } from "./state-machine";
import { TelemetryMetrics, TelemetrySpans, count, withSpan } from "./telemetry";

/** A target could not create or edit a platform message. */
export class MessageTargetError extends Schema.TaggedError<MessageTargetError, { readonly brand: unique symbol }>()(
  "MessageTargetError",
  {
    message: Schema.String,
    cause: Schema.Defect(),
  },
) {}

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

/**
 * Shared lifecycle for a platform message target.
 *
 * Renderers can commit faster than a chat platform accepts edits, so the
 * target keeps only the newest snapshot and drains it after the in-flight
 * request. This gives last-write-wins semantics without overlapping requests.
 *
 * The send lifecycle is the explicit `idle -> sending -> idle` machine from
 * `state-machine.ts`. `lastSent` is only advanced after a successful send, so
 * a failed edit can be retried by queuing the same snapshot again.
 *
 * Platforms implement `send` for their edit API and `fingerprint` to skip
 * snapshots that did not actually change.
 */
export abstract class BotMessageTarget<Message, Snapshot> implements MessageTarget<Message, Snapshot> {
  /** The platform this target sends to, such as `discord` or `slack`. */
  readonly platform: string;
  readonly #ready = Deferred.makeUnsafe<Message, MessageTargetError>();
  #latch: Deferred.Deferred<void> | null = null;
  #message: Message | null = null;
  #latest: Snapshot | null = null;
  #lastSent: string | null = null;
  #state: TargetState = "idle";
  #settled = false;
  #skipInitial = false;
  #started = false;

  protected constructor(platform = "unknown") {
    this.platform = platform;
  }

  /** The first platform message, once it has been created. */
  get ready(): Effect.Effect<Message, MessageTargetError> {
    return Deferred.await(this.#ready);
  }

  /** The first platform message if it already exists. */
  get message(): Message | null {
    return this.#message;
  }

  /** The explicit send lifecycle state. */
  get state(): TargetState {
    return this.#state;
  }

  /** Resolves once no request is in flight and no snapshot is queued. */
  get whenIdle(): Effect.Effect<void> {
    return Effect.gen({ self: this }, function* () {
      while (this.#state === "sending" || this.#latest !== null) {
        yield* Effect.yieldNow;
      }
    });
  }

  /** The platform message a subclass should edit, if it exists. */
  protected get currentMessage(): Message | null {
    return this.#message;
  }

  protected get closed(): boolean {
    return this.#state === "closed";
  }

  queue(snapshot: Snapshot): void {
    if (this.#state === "closed") return;
    this.#latest = snapshot;
    this.#wake();
  }

  /** Stops future sends and fails `ready` if no message was created yet. */
  close(): void {
    if (this.#state === "closed") return;
    this.#state = transition(targetMachine, this.#state, "close") ?? "closed";
    this.#latest = null;
    if (!this.#settled) {
      this.#settled = true;
      Deferred.doneUnsafe(
        this.#ready,
        Exit.fail(
          new MessageTargetError({
            message: "Message closed before it was created",
            cause: new Error("Message target closed"),
          }),
        ),
      );
    }
    this.#wake();
  }

  /**
   * Continues an existing platform message instead of creating one.
   *
   * `skipInitial` drops the first rendered state: the caller has just
   * restored it from a session and is about to apply an interaction, so the
   * only edit the user should see is the post-interaction one.
   */
  protected seed(message: Message, options: { readonly skipInitial?: boolean } = {}): void {
    if (this.#settled || this.#state === "closed") return;
    this.#message = message;
    this.#skipInitial = options.skipInitial ?? true;
  }

  /** Creates the first message or edits the existing one. */
  protected abstract send(snapshot: Snapshot): Effect.Effect<Message, MessageTargetError>;

  /** A stable string used to skip snapshots that produce no visible change. */
  protected abstract fingerprint(snapshot: Snapshot): string;

  /**
   * Drains queued snapshots until the target closes or the surrounding Scope
   * ends. Fork this once with the message mount's Scope.
   */
  get run(): Effect.Effect<never> {
    return Effect.suspend(() => {
      if (this.#started) {
        return Effect.die(new Error("A message target can only be run once"));
      }
      this.#started = true;
      return Effect.gen({ self: this }, function* () {
        while (!this.closed) {
          yield* this.#awaitWork;
          const snapshot = this.#take();
          if (snapshot === null || this.closed) continue;
          yield* this.#sendSnapshot(snapshot);
        }
        return yield* Effect.never;
      });
    });
  }

  #take(): Snapshot | null {
    const snapshot = this.#latest;
    this.#latest = null;
    return snapshot;
  }

  #wake(): void {
    const latch = this.#latch;
    if (latch === null) return;
    this.#latch = null;
    Deferred.doneUnsafe(latch, Effect.void);
  }

  readonly #awaitWork: Effect.Effect<void> = Effect.suspend(() => {
    if (this.#latest !== null || this.#state === "closed") return Effect.void;
    const latch = Deferred.makeUnsafe<void>();
    this.#latch = latch;
    return Deferred.await(latch);
  });

  #sendSnapshot(snapshot: Snapshot): Effect.Effect<void> {
    return Effect.gen({ self: this }, function* () {
      const fingerprint = this.fingerprint(snapshot);
      if (this.#skipInitial) {
        this.#skipInitial = false;
        this.#lastSent = fingerprint;
        if (!this.#settled && this.#message !== null) {
          this.#settled = true;
          Deferred.doneUnsafe(this.#ready, Exit.succeed(this.#message));
        }
        return;
      }
      if (fingerprint === this.#lastSent) return;

      this.#state = transition(targetMachine, this.#state, "drain") ?? "sending";
      const operation = this.#message === null ? "send" : "edit";
      const attributes = {
        "messaging.system": this.platform,
        "messaging.operation": operation,
      };

      const exit = yield* Effect.exit(
        withSpan(this.send(snapshot), TelemetrySpans.messageSend, {
          kind: "client",
          attributes,
        }),
      );

      // A close during the request wins: the message may exist, but the
      // target must not resolve `ready` or claim the snapshot was shown.
      if (!this.closed) {
        if (Exit.isSuccess(exit)) {
          this.#lastSent = fingerprint;
          yield* count(TelemetryMetrics.messagesSent, 1, attributes);
          if (!this.#settled) {
            this.#settled = true;
            this.#message = exit.value;
            Deferred.doneUnsafe(this.#ready, Exit.succeed(exit.value));
          }
        } else {
          yield* count(TelemetryMetrics.messageErrors, 1, attributes);
          // Do not poison `lastSent`: the same snapshot may be retried.
          if (!this.#settled) {
            this.#settled = true;
            Deferred.doneUnsafe(this.#ready, Exit.failCause(exit.cause));
          }
        }
      }

      if (this.#state === "sending") {
        this.#state = transition(targetMachine, this.#state, "sent") ?? "idle";
      }
    }).pipe(
      Effect.catchCause((cause) => Effect.logError("Message send failed", cause)),
      Effect.ensuring(
        Effect.sync(() => {
          if (this.#state === "sending") this.#state = "idle";
        }),
      ),
    );
  }
}


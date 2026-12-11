// fallow-ignore-file unused-class-member -- public lifecycle accessors for consumers
import type { Renderer } from "effect/ui";
import { Context, Deferred, Duration, Effect, Exit, Predicate, Scope, Semaphore } from "effect";
import { SecureRandom } from "effect/crypto";
import {
  rootMachine,
  rootModeMachine,
  transitionOrThrow,
  type RootMode,
  type RootState,
} from "../state-machine";
import { TelemetryMetrics, TelemetrySpans, count, withSpan } from "../telemetry";
import { RootSend } from "./control";
import type { PendingTimer } from "./timers";
import type { MessageTarget } from "./target";

/** The session a message root is bound to, if it is resumable. */
export interface RootSession {
  readonly id: string;
  readonly version: number;
}

export interface MessageRenderOptions {
  readonly ephemeral?: boolean;
  readonly unmountAfter?: Duration.Input | undefined;
}

/** What a platform client must expose to route and release message roots. */
export interface MessageRootClientShape {
  addRoot?(root: BotMessageRoot<any, any, any, any>): void;
  removeInteractionListener(uuid: string): void;
  registerComponent?(key: string, component: unknown): void;
}

/** The client service a mounted message registers itself with. */
export class MessageRootClient extends Context.Service<MessageRootClient, MessageRootClientShape>()(
  "@arona/core/message/MessageRootClient",
) {}

/** Compatibility alias for the structural client shape. */
export type MessageRootClientLike = MessageRootClientShape;

export interface BotMessageRootOptions<Host, Message, Snapshot, Interaction> {
  /** The Scope that owns the renderer, target and timer fibers. */
  readonly scope: Scope.Closeable;
  readonly host: Host;
  readonly target: MessageTarget<Message, Snapshot>;
  readonly client: MessageRootClientShape | undefined;
  readonly interaction: (
    interaction: Interaction,
    root: BotMessageRoot<Host, Message, Snapshot, Interaction>,
  ) => Effect.Effect<void>;
  /** Sends a message to the root instance, used by durable timers. */
  readonly send?: ((message: unknown) => boolean) | undefined;
  /** Durable timers attached to this mounted component, for inspection. */
  readonly timers?: { readonly pending: () => ReadonlyArray<PendingTimer> } | undefined;
  /** Encodes the mounted tree's current models for a later resume. */
  readonly snapshot: Effect.Effect<Renderer.State>;
  /** Queues the live tree's current snapshot so resume can repaint it. */
  readonly refresh?: (() => void) | undefined;
  readonly session?: RootSession | undefined;
}

/** Reads an own string property without invoking getters. */
const textField = (value: unknown, field: string): string | undefined => {
  if (!Predicate.isObject(value)) return undefined;
  const found = Object.getOwnPropertyDescriptor(value, field)?.value;
  return Predicate.isString(found) && found.length > 0 ? found : undefined;
};

/** The platform a host exposes. */
export const platformOf = (host: unknown): string => textField(host, "platform") ?? "unknown";

/** The name a component exposes. */
export const componentNameOf = (component: unknown): string =>
  textField(component, "name") ?? "unknown";

/** Explicit lifecycle for one rendered platform message. */
export class BotMessageRoot<Host, Message, Snapshot, Interaction> {
  readonly uuid = SecureRandom.uuidV4Unsafe();
  readonly #scope: Scope.Closeable;
  readonly #host: Host;
  readonly #target: MessageTarget<Message, Snapshot>;
  readonly #interaction: (
    interaction: Interaction,
    root: BotMessageRoot<Host, Message, Snapshot, Interaction>,
  ) => Effect.Effect<void>;
  readonly #client: MessageRootClientShape | undefined;
  readonly #send: ((message: unknown) => boolean) | undefined;
  readonly #timers: { readonly pending: () => ReadonlyArray<PendingTimer> } | undefined;
  readonly #snapshot: Effect.Effect<Renderer.State>;
  readonly #refresh: (() => void) | undefined;
  readonly #interactionLock = Semaphore.makeUnsafe(1);
  readonly #closed = Deferred.makeUnsafe<void>();
  readonly sessionId: string | undefined;
  #sessionVersion: number;
  #state: RootState = "open";
  #mode: RootMode = "live";

  private constructor(options: BotMessageRootOptions<Host, Message, Snapshot, Interaction>) {
    this.#scope = options.scope;
    this.#host = options.host;
    this.#target = options.target;
    this.#interaction = options.interaction;
    this.#client = options.client;
    this.#send = options.send;
    this.#timers = options.timers;
    this.#snapshot = options.snapshot;
    this.#refresh = options.refresh;
    this.sessionId = options.session?.id;
    this.#sessionVersion = options.session?.version ?? 0;
  }

  /** Creates a root. Mount code owns the lifecycle; direct construction is not public. */
  static make<Host, Message, Snapshot, Interaction>(
    options: BotMessageRootOptions<Host, Message, Snapshot, Interaction>,
  ): BotMessageRoot<Host, Message, Snapshot, Interaction> {
    return new BotMessageRoot(options);
  }

  get host(): Host {
    return this.#host;
  }

  /** `true` while closing or after close, so callers never use a closing root. */
  get closed(): boolean {
    return this.#state !== "open";
  }

  /** The explicit root lifecycle state. */
  get state(): RootState {
    return this.#state;
  }

  /** The state version the platform message currently shows. */
  get sessionVersion(): number {
    return this.#sessionVersion;
  }

  /** Updates the version the host stamps on the next commit. */
  setSessionVersion(version: number): void {
    this.#sessionVersion = version;
  }

  /**
   * Sends a message to the root component, as a durable timer or another
   * host-side event would. A closed root rejects the message instead of
   * throwing.
   */
  send(message: unknown): RootSend {
    if (this.#state !== "open") return RootSend.Closed();
    if (this.#send === undefined) return RootSend.Rejected();
    return this.#send(message) ? RootSend.Sent() : RootSend.Rejected();
  }

  /** Durable timers waiting on this root, in due order. */
  get timers(): ReadonlyArray<PendingTimer> {
    return this.#timers?.pending() ?? [];
  }

  /**
   * Runs an effect in the root's Scope. The fiber is interrupted when the
   * root closes, which is how durable timer loops are owned.
   */
  attach(effect: Effect.Effect<void, never>): Effect.Effect<void> {
    return Effect.forkIn(this.#scope)(effect).pipe(Effect.asVoid);
  }

  /** Encodes every mounted instance's model, for a later `mount({ state })`. */
  get snapshot(): Effect.Effect<Renderer.State> {
    return this.#snapshot;
  }

  /** Whether platform interactions and live edits are paused. */
  get paused(): boolean {
    return this.#mode === "paused";
  }

  /** Freezes live edits and drops platform interactions until `resume`. */
  pause(): void {
    if (this.#state !== "open" || this.#mode === "paused") return;
    this.#mode = transitionOrThrow(rootModeMachine, this.#mode, "pause");
    this.#target.pause?.();
    // Keep the live tree as the snapshot resume repaints, so a pause with no
    // later edit still returns to the live ids and enabled controls.
    this.#refresh?.();
  }

  /** Resumes live edits and platform interactions. */
  resume(): void {
    if (this.#state !== "open" || this.#mode === "live") return;
    this.#mode = transitionOrThrow(rootModeMachine, this.#mode, "resume");
    this.#target.resume?.();
    // Queue the live tree again, so resume restores it even when the pause
    // happened before a paint or the target could not hold the first one.
    this.#refresh?.();
  }

  /** Routes one platform interaction through the root's serialized handler. */
  get interactionListener(): (interaction: Interaction) => Effect.Effect<void> {
    return (interaction) =>
      this.#mode === "paused"
        ? Effect.void
        : this.#interactionLock.withPermits(1)(
            Effect.suspend(() => {
              if (this.#state !== "open" || this.#mode === "paused") return Effect.void;
              const platform = platformOf(this.#host);
              return withSpan(
                this.#interaction(interaction, this),
                TelemetrySpans.messageInteraction,
                {
                  kind: "consumer",
                  attributes: {
                    "messaging.system": platform,
                    "arona.message.uuid": this.uuid,
                  },
                },
              );
            }),
          );
  }

  /**
   * Explicitly releases the renderer, platform cache, target, timer and client
   * registration. The returned Effect is single-flight: every caller gets the
   * same close, and a second close after completion is a no-op.
   */
  get close(): Effect.Effect<void> {
    return Effect.suspend(() => {
      if (this.#state === "closed") return Effect.void;
      if (this.#state === "closing") return Deferred.await(this.#closed);

      this.#state = transitionOrThrow(rootMachine, this.#state, "close");
      const platform = platformOf(this.#host);
      return Effect.gen({ self: this }, function* () {
        this.#target.close();
        this.#client?.removeInteractionListener(this.uuid);
        yield* count(TelemetryMetrics.messagesClosed, 1, {
          "messaging.system": platform,
        });
        yield* Scope.close(this.#scope, Exit.void);
      }).pipe(
        Effect.uninterruptible,
        Effect.withSpan(TelemetrySpans.messageClose, {
          attributes: {
            "messaging.system": platform,
            "arona.message.uuid": this.uuid,
          },
        }),
        Effect.ensuring(
          Effect.sync(() => {
            this.#state = transitionOrThrow(rootMachine, this.#state, "closed");
            Deferred.doneUnsafe(this.#closed, Effect.void);
          }),
        ),
      );
    });
  }
}
